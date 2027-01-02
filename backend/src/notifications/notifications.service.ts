import { Inject, Injectable, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { MailService } from '../mail/mail.service';
import { SlaScheduleService } from '../tickets/sla-schedule.service';

export type NotificationRecipientType = 'client' | 'staff';

export type TicketNotificationRef = {
  id?: bigint | number | string | null;
  ticketId?: bigint | number | string | null;
  number?: string | null;
  subject?: string | null;
  requesterName?: string | null;
  department?: string | null;
  statusName?: string | null;
  priority?: string | null;
  dueAt?: string | null;
  slaName?: string | null;
};

type NotificationEntry = {
  recipientType: NotificationRecipientType;
  recipientId: bigint | number | string;
  ticketId?: bigint | number | string | null;
  ticketNumber?: string | null;
  type: string;
  title: string;
  body?: string | null;
  link?: string | null;
  dedupeKey?: string | null;
};

type TicketEmitOptions = {
  audience?: 'all' | 'clients' | 'staff';
  clientTitle?: string;
  clientBody?: string | null;
  staffTitle?: string;
  staffBody?: string | null;
  excludeStaffIds?: Array<number | bigint | string>;
  excludeClientIds?: Array<number | bigint | string>;
  staffIds?: Array<number | bigint | string>;
  clientIds?: Array<number | bigint | string>;
};

export type SlaDueStage = 'half' | 'quarter';

export type TaskNotificationRef = {
  id: bigint | number | string;
  number?: string | null;
  title?: string | null;
  deptId?: bigint | number | string | null;
  departmentName?: string | null;
  assigneeId?: bigint | number | string | null;
  assigneeName?: string | null;
  teamId?: bigint | number | string | null;
  teamName?: string | null;
  dueAt?: string | null;
};

const bi = (value: unknown) => BigInt(String(value || 0));
const biOrNull = (value: unknown): bigint | null => {
  const raw = String(value ?? '').trim();
  if (!/^\d+$/.test(raw)) return null;
  const parsed = BigInt(raw);
  return parsed > 0n ? parsed : null;
};
const clean = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();

function truncate(value: unknown, max = 180) {
  const text = clean(value);
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text;
}

function formatWhen(value: Date | string | null | undefined) {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(date);
}

function formatRemaining(ms: number) {
  const totalMinutes = Math.max(1, Math.round(ms / 60000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) return `${totalMinutes} minute${totalMinutes === 1 ? '' : 's'}`;
  const hourPart = `${hours} hour${hours === 1 ? '' : 's'}`;
  if (minutes <= 0) return hourPart;
  return `${hourPart} ${minutes} minute${minutes === 1 ? '' : 's'}`;
}

function ticketIdOf(ref: TicketNotificationRef): bigint | null {
  return biOrNull(ref.id) || biOrNull(ref.ticketId);
}

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(forwardRef(() => SlaScheduleService)) private readonly slaSchedule: SlaScheduleService,
    @Inject(MailService) private readonly mail: MailService,
  ) {}

  private async emit(entries: NotificationEntry[]): Promise<number> {
    if (!entries.length) return 0;
    const seen = new Set<string>();
    const rows: Array<{
      recipient_type: NotificationRecipientType;
      recipient_id: bigint;
      ticket_id: bigint | null;
      ticket_number: string | null;
      type: string;
      title: string;
      body: string | null;
      link: string | null;
      dedupe_key: string | null;
    }> = [];
    for (const entry of entries) {
      if (entry.recipientType !== 'client' && entry.recipientType !== 'staff') continue;
      const recipientId = biOrNull(entry.recipientId);
      if (!recipientId) continue;
      const dedupeKey = entry.dedupeKey ? clean(entry.dedupeKey).slice(0, 191) : null;
      const title = clean(entry.title).slice(0, 255) || 'Notification';
      const batchKey = `${entry.recipientType}:${recipientId}:${dedupeKey || ''}:${title}:${rows.length && !dedupeKey ? entry.type : ''}`;
      if (seen.has(batchKey)) continue;
      seen.add(batchKey);
      rows.push({
        recipient_type: entry.recipientType,
        recipient_id: recipientId,
        ticket_id: biOrNull(entry.ticketId),
        ticket_number: entry.ticketNumber ? clean(entry.ticketNumber).slice(0, 20) : null,
        type: clean(entry.type).slice(0, 40) || 'general',
        title,
        body: entry.body ? String(entry.body) : null,
        link: entry.link ? clean(entry.link).slice(0, 255) : null,
        dedupe_key: dedupeKey,
      });
    }
    if (!rows.length) return 0;
    try {
      const result = await this.prisma.notification.createMany({ data: rows, skipDuplicates: true });
      return result.count;
    } catch (error) {
      console.warn('[notifications] could not persist notifications', error);
      return 0;
    }
  }

  private async teamAlertStaffIds(
    teamId: bigint | number | string | null | undefined,
    options?: {
      respectEnabled?: boolean;
      respectTeamNoAlerts?: boolean;
      respectMemberAlerts?: boolean;
      includeLead?: boolean;
    },
  ): Promise<{ teamName: string; leadId: number | null; staffIds: number[] }> {
    const id = biOrNull(teamId);
    if (!id) return { teamName: '', leadId: null, staffIds: [] };
    const team = await this.prisma.team.findUnique({ where: { team_id: id } });
    if (!team) return { teamName: '', leadId: null, staffIds: [] };

    const flags = Number(team.flags || 0);
    const respectEnabled = options?.respectEnabled ?? true;
    const respectTeamNoAlerts = options?.respectTeamNoAlerts ?? true;
    const respectMemberAlerts = options?.respectMemberAlerts ?? true;
    const includeLead = options?.includeLead ?? true;

    if (respectEnabled && (flags & 1) === 0) {
      return { teamName: team.name || '', leadId: Number(team.lead_id || 0) || null, staffIds: [] };
    }
    if (respectTeamNoAlerts && (flags & 2) !== 0) {
      return { teamName: team.name || '', leadId: Number(team.lead_id || 0) || null, staffIds: [] };
    }

    const members = await this.prisma.teamMember.findMany({
      where: { team_id: id },
      select: { staff_id: true, flags: true },
    });

    const candidateIds = new Set<number>();
    for (const member of members) {
      const staffId = Number(member.staff_id || 0);
      if (staffId <= 0) continue;
      if (respectMemberAlerts && (Number(member.flags || 0) & 1) === 0) continue;
      candidateIds.add(staffId);
    }
    const leadId = Number(team.lead_id || 0) || null;
    if (includeLead && leadId && leadId > 0) {
      candidateIds.add(leadId);
    }
    if (!candidateIds.size) {
      return { teamName: team.name || '', leadId, staffIds: [] };
    }
    const active = await this.prisma.staff.findMany({
      where: { staff_id: { in: [...candidateIds] }, isactive: 1 },
      select: { staff_id: true },
    });
    return {
      teamName: team.name || '',
      leadId,
      staffIds: active.map((s) => Number(s.staff_id)),
    };
  }

  private async ticketAudience(ticketId: bigint): Promise<{ clients: bigint[]; staff: number[] }> {
    const row = await this.prisma.ticket.findUnique({ where: { ticket_id: ticketId } });
    if (!row) return { clients: [], staff: [] };
    const clientIds = new Set<string>();
    if (row.user_id > 0n) clientIds.add(String(row.user_id));
    const thread = await this.prisma.thread.findUnique({
      where: { object_id_object_type: { object_id: ticketId, object_type: 'T' } },
    });
    if (thread) {
      const collaborators = await this.prisma.threadCollaborator.findMany({ where: { thread_id: Number(thread.id) } });
      for (const collaborator of collaborators) {
        if ((Number(collaborator.flags || 0) & 1) && Number(collaborator.user_id) > 0) {
          clientIds.add(String(collaborator.user_id));
        }
      }
    }
    let staffIds: number[] = [];
    if (Number(row.staff_id) > 0) {
      staffIds = [Number(row.staff_id)];
    } else {
      const teamStaff = Number(row.team_id) > 0
        ? (await this.teamAlertStaffIds(row.team_id, {
            respectEnabled: true,
            respectTeamNoAlerts: false,
            respectMemberAlerts: true,
            includeLead: true,
          })).staffIds
        : [];
      if (teamStaff.length) {
        staffIds = teamStaff;
      } else {
        const deptId = Number(row.dept_id || 0);
        const [superAdmins, deptStaff, deptAccess] = await Promise.all([
          this.prisma.staff.findMany({
            where: { isactive: 1, issuperadmin: 1 },
            select: { staff_id: true },
          }),
          deptId > 0
            ? this.prisma.staff.findMany({
                where: { isactive: 1, issuperadmin: 0, dept_id: deptId },
                select: { staff_id: true },
              })
            : Promise.resolve([]),
          deptId > 0
            ? this.prisma.staffDeptAccess.findMany({
                where: { dept_id: deptId },
                select: { staff_id: true },
              })
            : Promise.resolve([]),
        ]);
        const ids = new Set<number>([
          ...superAdmins.map((s) => Number(s.staff_id)),
          ...deptStaff.map((s) => Number(s.staff_id)),
        ]);
        const accessIds = deptAccess
          .map((a) => Number(a.staff_id))
          .filter((id) => id > 0 && !ids.has(id));
        if (accessIds.length) {
          const activeDeptAgents = await this.prisma.staff.findMany({
            where: {
              staff_id: { in: accessIds },
              isactive: 1,
              isadmin: 0,
              issuperadmin: 0,
            },
            select: { staff_id: true },
          });
          for (const agent of activeDeptAgents) ids.add(Number(agent.staff_id));
        }
        staffIds = [...ids];
      }
    }
    return {
      clients: [...clientIds].map((id) => BigInt(id)),
      staff: staffIds,
    };
  }

  private async slaNotificationStaffIds(
    row: {
      dept_id?: bigint | number | null;
      staff_id?: bigint | number | null;
      team_id?: bigint | number | null;
    },
    includeSuperAdmins = true,
  ): Promise<number[]> {
    const ids = new Set<number>();
    const deptId = Number(row.dept_id || 0);
    const assignedStaffId = Number(row.staff_id || 0);
    const assignedTeamId = Number(row.team_id || 0);

    const [superAdmins, deptAdmins] = await Promise.all([
      includeSuperAdmins
        ? this.prisma.staff.findMany({
            where: { isactive: 1, issuperadmin: 1 },
            select: { staff_id: true },
          })
        : Promise.resolve([]),
      deptId > 0
        ? this.prisma.staff.findMany({
            where: { isactive: 1, isadmin: 1, issuperadmin: 0, dept_id: deptId },
            select: { staff_id: true },
          })
        : Promise.resolve([]),
    ]);

    for (const staff of superAdmins) ids.add(Number(staff.staff_id));
    for (const admin of deptAdmins) ids.add(Number(admin.staff_id));

    if (assignedStaffId > 0) {
      const assigned = await this.prisma.staff.findFirst({
        where: { staff_id: assignedStaffId, isactive: 1 },
        select: { staff_id: true },
      });
      if (assigned) ids.add(Number(assigned.staff_id));
    } else if (assignedTeamId > 0) {
      const { staffIds: teamStaffIds } = await this.teamAlertStaffIds(assignedTeamId, {
        respectEnabled: true,
        respectTeamNoAlerts: false,
        respectMemberAlerts: true,
        includeLead: true,
      });
      for (const id of teamStaffIds) ids.add(id);
    } else if (deptId > 0) {
      const [deptStaff, deptAccess] = await Promise.all([
        this.prisma.staff.findMany({
          where: { isactive: 1, issuperadmin: 0, dept_id: deptId },
          select: { staff_id: true },
        }),
        this.prisma.staffDeptAccess.findMany({
          where: { dept_id: deptId },
          select: { staff_id: true },
        }),
      ]);
      for (const staff of deptStaff) ids.add(Number(staff.staff_id));
      const accessIds = deptAccess
        .map((access) => Number(access.staff_id))
        .filter((id) => id > 0 && !ids.has(id));
      if (accessIds.length) {
        const activeDeptAgents = await this.prisma.staff.findMany({
          where: {
            staff_id: { in: accessIds },
            isactive: 1,
            isadmin: 0,
            issuperadmin: 0,
          },
          select: { staff_id: true },
        });
        for (const agent of activeDeptAgents) ids.add(Number(agent.staff_id));
      }
    }

    return [...ids];
  }

  private async resolveEffectiveDeadline(row: {
    sla_id: bigint;
    dept_id: bigint;
    created: Date;
    sla_start?: Date | null;
    duedate: Date | null;
    est_duedate: Date | null;
  }) {
    const sla = Number(row.sla_id) > 0
      ? await this.prisma.sla.findUnique({ where: { id: Number(row.sla_id) } })
      : null;
    const calculatedEstDue = sla && (Number(sla.flags) & 1) && Number(sla.grace_period || 0) > 0
      ? await this.slaSchedule.estimateDueDate({
          slaId: row.sla_id,
          start: row.sla_start ?? row.created,
          departmentId: row.dept_id,
        })
      : null;
    const estDueAt = calculatedEstDue ?? row.est_duedate ?? null;
    const due = row.duedate && estDueAt
      ? (row.duedate.getTime() > estDueAt.getTime() ? row.duedate : estDueAt)
      : (row.duedate || estDueAt || null);
    return { due, estDueAt, calculatedEstDue, sla };
  }

  private clientLink(ticketId: bigint | null, ticketNumber?: string | null) {
    const id = ticketId ? String(ticketId) : clean(ticketNumber);
    return id ? `/tickets/${encodeURIComponent(id)}` : '/tickets';
  }

  private staffLink(ticketId: bigint | null, ticketNumber?: string | null) {
    const id = ticketId ? String(ticketId) : clean(ticketNumber);
    return id ? `/scp/tickets/${encodeURIComponent(id)}` : '/scp/tickets';
  }

  private async emitForTicket(
    ref: TicketNotificationRef,
    fields: { type: string; title: string; body?: string | null; dedupeKey?: string | null },
    options: TicketEmitOptions = {},
  ) {
    const ticketId = ticketIdOf(ref);
    const audienceMode = options.audience || 'all';
    let resolvedClients: bigint[] = [];
    let resolvedStaff: number[] = [];
    if (ticketId) {
      const audience = await this.ticketAudience(ticketId);
      resolvedClients = audience.clients;
      resolvedStaff = audience.staff;
    }
    if (options.clientIds) resolvedClients = options.clientIds.map((id) => bi(id)).filter((id) => id > 0n);
    if (options.staffIds) resolvedStaff = options.staffIds.map((id) => Number(id)).filter((id) => id > 0);
    const excludeClients = new Set((options.excludeClientIds || []).map((id) => String(id)));
    const excludeStaff = new Set((options.excludeStaffIds || []).map((id) => Number(id)));
    const entries: NotificationEntry[] = [];
    if (audienceMode === 'all' || audienceMode === 'clients') {
      for (const clientId of resolvedClients) {
        if (excludeClients.has(String(clientId))) continue;
        entries.push({
          recipientType: 'client',
          recipientId: clientId,
          ticketId,
          ticketNumber: ref.number,
          type: fields.type,
          title: options.clientTitle || fields.title,
          body: options.clientBody !== undefined ? options.clientBody : fields.body,
          link: this.clientLink(ticketId, ref.number),
          dedupeKey: fields.dedupeKey,
        });
      }
    }
    if (audienceMode === 'all' || audienceMode === 'staff') {
      for (const staffId of resolvedStaff) {
        if (excludeStaff.has(Number(staffId))) continue;
        entries.push({
          recipientType: 'staff',
          recipientId: staffId,
          ticketId,
          ticketNumber: ref.number,
          type: fields.type,
          title: options.staffTitle || fields.title,
          body: options.staffBody !== undefined ? options.staffBody : fields.body,
          link: this.staffLink(ticketId, ref.number),
          dedupeKey: fields.dedupeKey,
        });
      }
    }
    return this.emit(entries);
  }

  private async ticketCreatedStaffIds(ticketId: bigint | null): Promise<number[]> {
    if (!ticketId) return [];
    const row = await this.prisma.ticket.findUnique({
      where: { ticket_id: ticketId },
      select: { dept_id: true, team_id: true },
    });
    if (!row) return [];
    const deptId = Number(row.dept_id || 0);
    const teamId = Number(row.team_id || 0);
    const ids = new Set<number>();

    const [superAdmins, deptStaff, deptAccess] = await Promise.all([
      this.prisma.staff.findMany({
        where: { isactive: 1, issuperadmin: 1 },
        select: { staff_id: true },
      }),
      deptId > 0
        ? this.prisma.staff.findMany({
            where: { isactive: 1, issuperadmin: 0, dept_id: deptId },
            select: { staff_id: true },
          })
        : Promise.resolve([]),
      deptId > 0
        ? this.prisma.staffDeptAccess.findMany({
            where: { dept_id: deptId },
            select: { staff_id: true },
          })
        : Promise.resolve([]),
    ]);

    for (const staff of superAdmins) ids.add(Number(staff.staff_id));
    for (const staff of deptStaff) ids.add(Number(staff.staff_id));

    const accessStaffIds = deptAccess
      .map((access) => Number(access.staff_id))
      .filter((id) => id > 0 && !ids.has(id));
    if (accessStaffIds.length) {
      const activeDeptAgents = await this.prisma.staff.findMany({
        where: {
          staff_id: { in: accessStaffIds },
          isactive: 1,
          isadmin: 0,
          issuperadmin: 0,
        },
        select: { staff_id: true },
      });
      for (const agent of activeDeptAgents) ids.add(Number(agent.staff_id));
    }

    if (teamId > 0) {
      const { staffIds: teamStaffIds } = await this.teamAlertStaffIds(teamId, {
        respectEnabled: true,
        respectTeamNoAlerts: true,
        respectMemberAlerts: true,
        includeLead: true,
      });
      for (const id of teamStaffIds) ids.add(id);
    }

    return [...ids];
  }

  async notifyTicketCreated(
    ref: TicketNotificationRef,
    options?: { collaboratorNotice?: 'all' | 'user' | 'none' },
  ) {
    try {
      const ticketId = ticketIdOf(ref);
      const staffIds = await this.ticketCreatedStaffIds(ticketId);
      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      const requester = clean(ref.requesterName);
      const key = ticketId ? `ticket-created:${ticketId}` : null;
      const noticeMode = options?.collaboratorNotice || 'all';
      let audience: 'all' | 'staff' = 'all';
      let clientIds: bigint[] | undefined;
      if (noticeMode === 'none') {
        audience = 'staff';
      } else if (noticeMode === 'user' && ticketId) {
        const row = await this.prisma.ticket.findUnique({
          where: { ticket_id: ticketId },
          select: { user_id: true },
        });
        if (row && row.user_id > 0n) {
          clientIds = [row.user_id];
        } else {
          audience = 'staff';
        }
      }
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_created',
          title: `New ticket #${number}`,
          body: `${requester || 'A customer'} opened "${subject}"${ref.department ? ` in ${ref.department}` : ''}.`,
          dedupeKey: key,
        },
        {
          audience,
          staffIds,
          clientIds,
          clientTitle: `Ticket #${number} received`,
          clientBody: `We received your request "${subject}". We will notify you as it progresses.`,
        },
      );
    } catch (error) {
      console.warn('[notifications] ticket created failed', error);
    }
  }

  async notifyTicketReply(
    ref: TicketNotificationRef,
    info: {
      entryId?: bigint | number | string | null;
      from: 'staff' | 'client';
      actorName?: string | null;
      actorUserId?: bigint | number | string | null;
      isCollaborator?: boolean;
      recipients?: string[] | null;
      message?: string | null;
      internal?: boolean;
    },
  ) {
    try {
      if (info.internal) return;
      const number = clean(ref.number);
      const actor = clean(info.actorName) || (info.from === 'staff' ? 'Support' : 'Customer');
      const message = truncate(info.message);
      const dedupeKey = info.entryId ? `reply:${info.entryId}` : null;
      if (info.from === 'staff') {
        let clientIds: bigint[] | undefined;
        if (Array.isArray(info.recipients)) {
          const normalized = Array.from(
            new Set(
              info.recipients
                .map((addr) => String(addr || '').trim().toLowerCase())
                .filter(Boolean),
            ),
          );
          if (!normalized.length) return;
          const matchedEmails = await this.prisma.userEmail.findMany({
            where: {
              OR: normalized.map((address) => ({
                address: { equals: address, mode: 'insensitive' as const },
              })),
            },
            select: { user_id: true },
          });
          clientIds = Array.from(
            new Set(matchedEmails.map((row) => row.user_id).filter((id) => id > 0n)),
          );
          if (!clientIds.length) return;
        }
        await this.emitForTicket(
          ref,
          {
            type: 'ticket_reply',
            title: `New reply on ticket #${number}`,
            body: `${actor} replied: ${message}`,
            dedupeKey,
          },
          { audience: 'clients', clientIds },
        );
      } else {
        await this.emitForTicket(
          ref,
          {
            type: 'ticket_reply',
            title: `New ${info.isCollaborator ? 'collaborator' : 'customer'} reply on ticket #${number}`,
            body: `${actor} replied: ${message}`,
            dedupeKey,
          },
          { audience: 'staff' },
        );
        await this.emitForTicket(
          ref,
          {
            type: 'ticket_reply',
            title: `New reply on ticket #${number}`,
            body: `${actor} replied: ${message}`,
            dedupeKey: info.entryId ? `reply-participant:${info.entryId}` : null,
          },
          {
            audience: 'clients',
            excludeClientIds: info.actorUserId ? [info.actorUserId] : [],
          },
        );
      }
    } catch (error) {
      console.warn('[notifications] ticket reply failed', error);
    }
  }

  async notifyTicketStatusChanged(
    ref: TicketNotificationRef,
    info: {
      from?: string | null;
      to?: string | null;
      excludeStaffIds?: Array<number | bigint | string>;
      excludeClientIds?: Array<number | bigint | string>;
      dedupeKey?: string | null;
    },
  ) {
    try {
      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      const from = clean(info.from) || 'Previous';
      const to = clean(info.to) || clean(ref.statusName) || 'Updated';
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_status',
          title: `Ticket #${number} status changed to ${to}`,
          body: `Status changed from ${from} to ${to} for "${subject}".`,
          dedupeKey: info.dedupeKey || null,
        },
        {
          audience: 'all',
          excludeStaffIds: info.excludeStaffIds,
          excludeClientIds: info.excludeClientIds,
        },
      );
    } catch (error) {
      console.warn('[notifications] ticket status failed', error);
    }
  }

  async notifyTicketAssigned(ref: TicketNotificationRef, info: { staffId: number | bigint | string; assigneeName?: string | null }) {
    try {
      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      const requester = clean(ref.requesterName);
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_assigned',
          title: `Ticket #${number} assigned to you`,
          body: `"${subject}"${requester ? ` from ${requester}` : ''} has been assigned to you.`,
        },
        { audience: 'staff', staffIds: [info.staffId] },
      );
    } catch (error) {
      console.warn('[notifications] ticket assignment failed', error);
    }
  }

  async notifyTicketAssignedToTeam(
    ref: TicketNotificationRef,
    info: {
      teamId: number | bigint | string;
      teamName?: string | null;
      excludeStaffIds?: Array<number | bigint | string>;
      actorName?: string | null;
      dedupeKey?: string | null;
    },
  ) {
    try {
      const { teamName: resolvedTeamName, staffIds } = await this.teamAlertStaffIds(info.teamId, {
        respectEnabled: true,
        respectTeamNoAlerts: true,
        respectMemberAlerts: true,
        includeLead: true,
      });
      if (!staffIds.length) return;
      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      const requester = clean(ref.requesterName);
      const teamLabel = clean(info.teamName) || resolvedTeamName || 'your team';
      const byActor = clean(info.actorName);
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_assigned',
          title: `Ticket #${number} assigned to ${teamLabel}`,
          body: `"${subject}"${requester ? ` from ${requester}` : ''} was assigned to team ${teamLabel}${byActor ? ` by ${byActor}` : ''}.`,
          dedupeKey: info.dedupeKey || null,
        },
        {
          audience: 'staff',
          staffIds,
          excludeStaffIds: info.excludeStaffIds,
        },
      );
    } catch (error) {
      console.warn('[notifications] ticket team assignment failed', error);
    }
  }

  async notifyTeamLifecycle(info: {
    action: 'created' | 'updated' | 'deleted' | 'enabled' | 'disabled';
    teamId: string | number | bigint;
    teamName: string;
    actorStaffId?: number | string;
    actorName?: string | null;
    leadId?: string | number | bigint | null;
    previousLeadId?: string | number | bigint | null;
    addedMemberIds?: Array<string | number | bigint>;
    removedMemberIds?: Array<string | number | bigint>;
    existingMemberIds?: Array<string | number | bigint>;
    statusChangedTo?: 'enabled' | 'disabled' | null;
  }) {
    try {
      const teamName = clean(info.teamName) || `Team #${String(info.teamId)}`;
      const actor = clean(info.actorName) || 'An administrator';
      const actorIdStr = info.actorStaffId != null ? String(info.actorStaffId) : '';
      const toNumList = (list?: Array<string | number | bigint>) =>
        Array.from(new Set((list || []).map((v) => Number(v || 0)).filter((n) => n > 0)));

      const newLeadNum = Number(info.leadId || 0);
      const prevLeadNum = Number(info.previousLeadId || 0);
      const addedNums = toNumList(info.addedMemberIds);
      const removedNums = toNumList(info.removedMemberIds);
      const existingNums = toNumList(info.existingMemberIds);

      const candidateIds = new Set<number>([
        ...addedNums,
        ...removedNums,
        ...existingNums,
        ...(newLeadNum > 0 ? [newLeadNum] : []),
        ...(prevLeadNum > 0 ? [prevLeadNum] : []),
      ]);

      const activeSet = new Set<number>();
      if (candidateIds.size) {
        const activeRows = await this.prisma.staff.findMany({
          where: { staff_id: { in: [...candidateIds] }, isactive: 1 },
          select: { staff_id: true },
        });
        for (const row of activeRows) activeSet.add(Number(row.staff_id));
      }

      const notified = new Set<number>();
      const entries: NotificationEntry[] = [];
      const stamp = Date.now();
      const canNotify = (id: number) => id > 0 && activeSet.has(id) && String(id) !== actorIdStr;

      // 1. Lead appointed
      const leadAppointed =
        newLeadNum > 0 &&
        (info.action === 'created' || (info.action === 'updated' && newLeadNum !== prevLeadNum));
      if (leadAppointed && canNotify(newLeadNum)) {
        notified.add(newLeadNum);
        entries.push({
          recipientType: 'staff',
          recipientId: newLeadNum,
          type: 'team_lead_assigned',
          title: `Appointed Team Lead for ${teamName}`,
          body: `${actor} appointed you as Team Lead for "${teamName}".`,
          link: '/scp/tickets',
          dedupeKey: `team-lead-add:${info.teamId}:${newLeadNum}:${stamp}`,
        });
      }

      // 2. Previous lead removed/replaced
      if (info.action === 'updated' && prevLeadNum > 0 && prevLeadNum !== newLeadNum && canNotify(prevLeadNum)) {
        notified.add(prevLeadNum);
        entries.push({
          recipientType: 'staff',
          recipientId: prevLeadNum,
          type: 'team_lead_removed',
          title: `Team Lead role updated for ${teamName}`,
          body: `${actor} updated the Team Lead for "${teamName}". You are no longer the Team Lead.`,
          link: '/scp/tickets',
          dedupeKey: `team-lead-rem:${info.teamId}:${prevLeadNum}:${stamp}`,
        });
      }

      // 3. Added members
      for (const id of addedNums) {
        if (!canNotify(id) || (leadAppointed && id === newLeadNum)) continue;
        notified.add(id);
        entries.push({
          recipientType: 'staff',
          recipientId: id,
          type: 'team_member_added',
          title: `Added to team ${teamName}`,
          body: `${actor} added you to team "${teamName}".`,
          link: '/scp/tickets',
          dedupeKey: `team-member-add:${info.teamId}:${id}:${stamp}`,
        });
      }

      // 4. Removed members
      for (const id of removedNums) {
        if (!canNotify(id)) continue;
        notified.add(id);
        entries.push({
          recipientType: 'staff',
          recipientId: id,
          type: 'team_member_removed',
          title: `Removed from team ${teamName}`,
          body: `${actor} removed you from team "${teamName}".`,
          link: '/scp/tickets',
          dedupeKey: `team-member-rem:${info.teamId}:${id}:${stamp}`,
        });
      }

      // 5. Team deleted or enabled/disabled -> notify existing members & lead
      if (info.action === 'deleted' || info.action === 'enabled' || info.action === 'disabled' || info.statusChangedTo) {
        const statusWord = info.action === 'deleted' ? 'deleted' : info.statusChangedTo || info.action;
        const memberTargets = new Set<number>([...existingNums, ...(newLeadNum > 0 ? [newLeadNum] : [])]);
        for (const id of memberTargets) {
          if (!canNotify(id) || notified.has(id)) continue;
          notified.add(id);
          entries.push({
            recipientType: 'staff',
            recipientId: id,
            type: `team_${statusWord}`,
            title: `Team "${teamName}" ${statusWord}`,
            body: info.action === 'deleted'
              ? `${actor} deleted team "${teamName}". Any assigned tickets or tasks were unassigned.`
              : `${actor} ${statusWord} team "${teamName}".`,
            link: '/scp/tickets',
            dedupeKey: `team-${statusWord}:${info.teamId}:${id}:${stamp}`,
          });
        }
      }

      // 6. Other administrators & superadmins (audit awareness for every stakeholder)
      const admins = await this.prisma.staff.findMany({
        where: { isactive: 1, OR: [{ issuperadmin: 1 }, { isadmin: 1 }] },
        select: { staff_id: true },
      });
      for (const admin of admins) {
        const adminId = Number(admin.staff_id);
        if (String(adminId) === actorIdStr || notified.has(adminId)) continue;
        entries.push({
          recipientType: 'staff',
          recipientId: adminId,
          type: `team_${info.action}`,
          title: `Team "${teamName}" ${info.action}`,
          body: `${actor} ${info.action} team "${teamName}".`,
          link: '/scp/admin/teams',
          dedupeKey: `team-admin-${info.action}:${info.teamId}:${adminId}:${stamp}`,
        });
      }

      await this.emit(entries);
    } catch (error) {
      console.warn('[notifications] team lifecycle notification failed', error);
    }
  }

  async notifyTicketChange(
    ref: TicketNotificationRef,
    info: {
      type: string;
      title: string;
      body?: string | null;
      dedupeKey?: string | null;
      excludeStaffIds?: Array<number | bigint | string>;
      excludeClientIds?: Array<number | bigint | string>;
      audience?: 'all' | 'clients' | 'staff';
    },
  ) {
    try {
      await this.emitForTicket(
        ref,
        { type: info.type, title: info.title, body: info.body, dedupeKey: info.dedupeKey || null },
        { audience: info.audience || 'all', excludeStaffIds: info.excludeStaffIds, excludeClientIds: info.excludeClientIds },
      );
    } catch (error) {
      console.warn('[notifications] ticket change failed', error);
    }
  }

  async notifyTicketTransferred(
    ref: TicketNotificationRef,
    info: {
      fromDepartment?: string | null;
      toDepartment: string;
      toDeptId?: bigint | number | string | null;
      actorName?: string | null;
      dedupeKey?: string | null;
      excludeStaffIds?: Array<number | bigint | string>;
    },
  ) {
    try {
      const deptId = Number(info.toDeptId || 0);
      if (deptId <= 0) return;
      const [deptStaff, deptAccess] = await Promise.all([
        this.prisma.staff.findMany({
          where: { isactive: 1, dept_id: deptId },
          select: { staff_id: true },
        }),
        this.prisma.staffDeptAccess.findMany({
          where: { dept_id: deptId },
          select: { staff_id: true },
        }),
      ]);
      const ids = new Set<number>(deptStaff.map((s) => Number(s.staff_id)));
      const accessIds = deptAccess
        .map((a) => Number(a.staff_id))
        .filter((id) => id > 0 && !ids.has(id));
      if (accessIds.length) {
        const activeAccess = await this.prisma.staff.findMany({
          where: { staff_id: { in: accessIds }, isactive: 1 },
          select: { staff_id: true },
        });
        for (const s of activeAccess) ids.add(Number(s.staff_id));
      }
      const staffIds = [...ids];
      if (!staffIds.length) return;

      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      const fromDept = clean(info.fromDepartment);
      const toDept = clean(info.toDepartment);
      const actor = clean(info.actorName);
      const movedText = fromDept
        ? `Transferred from ${fromDept} to ${toDept}`
        : `Transferred to ${toDept}`;
      const byText = actor ? ` by ${actor}` : '';
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_department',
          title: `Ticket #${number} transferred`,
          body: `${movedText}${byText} for "${subject}".`,
          dedupeKey: info.dedupeKey || null,
        },
        {
          audience: 'staff',
          staffIds,
          excludeStaffIds: info.excludeStaffIds,
        },
      );
    } catch (error) {
      console.warn('[notifications] ticket transfer failed', error);
    }
  }

  private async deadlineUpdateStaffIds(ticketId: bigint | null): Promise<number[]> {
    if (!ticketId) return [];
    const row = await this.prisma.ticket.findUnique({
      where: { ticket_id: ticketId },
      select: { staff_id: true, dept_id: true },
    });
    if (!row) return [];
    const ids = new Set<number>();
    const assignedStaffId = Number(row.staff_id || 0);
    const deptId = Number(row.dept_id || 0);

    const [assigned, deptAdmins] = await Promise.all([
      assignedStaffId > 0
        ? this.prisma.staff.findFirst({
            where: { staff_id: assignedStaffId, isactive: 1, issuperadmin: 0 },
            select: { staff_id: true },
          })
        : Promise.resolve(null),
      deptId > 0
        ? this.prisma.staff.findMany({
            where: { isactive: 1, isadmin: 1, issuperadmin: 0, dept_id: deptId },
            select: { staff_id: true },
          })
        : Promise.resolve([]),
    ]);

    if (assigned) ids.add(Number(assigned.staff_id));
    for (const admin of deptAdmins) ids.add(Number(admin.staff_id));
    return [...ids];
  }

  async notifyDeadlineChanged(
    ref: TicketNotificationRef,
    info: {
      dueAt?: string | Date | null;
      slaName?: string | null;
      explicitDue?: boolean;
      audience?: 'all' | 'clients' | 'staff';
      excludeStaffIds?: Array<number | bigint | string>;
      dedupeKey?: string | null;
    },
  ) {
    try {
      const ticketId = ticketIdOf(ref);
      const staffIds = await this.deadlineUpdateStaffIds(ticketId);
      if (!staffIds.length) return;
      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      const when = formatWhen(info.dueAt);
      const sla = clean(info.slaName);
      const body = when
        ? info.explicitDue
          ? `The explicit due date for "${subject}" has been updated to ${when} (overrides SLA${sla ? `: ${sla}` : ''}).`
          : `The deadline for "${subject}" is now ${when}${sla ? ` (${sla})` : ''}.`
        : `The deadline for "${subject}" has been removed.`;
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_deadline',
          title: info.explicitDue && when
            ? `Explicit due date updated for ticket #${number}`
            : `Deadline updated for ticket #${number}`,
          body,
          dedupeKey: info.dedupeKey || null,
        },
        { audience: 'staff', staffIds, excludeStaffIds: info.excludeStaffIds },
      );
    } catch (error) {
      console.warn('[notifications] ticket deadline failed', error);
    }
  }

  async notifyCollaboratorsAdded(ref: TicketNotificationRef, userIds: Array<bigint | number | string>) {
    try {
      if (!userIds.length) return;
      const number = clean(ref.number);
      const subject = clean(ref.subject) || '(no subject)';
      await this.emitForTicket(
        ref,
        {
          type: 'ticket_collaborator',
          title: `Added to ticket #${number}`,
          body: `You were added as a collaborator on "${subject}".`,
        },
        { audience: 'clients', clientIds: userIds },
      );
    } catch (error) {
      console.warn('[notifications] collaborator notification failed', error);
    }
  }

  async notifyTicketDueSoon(ticketId: bigint, due: Date, stage: SlaDueStage = 'half'): Promise<number> {
    try {
      if (!due || Number.isNaN(due.getTime())) return 0;
      const dedupeKey = `due-soon:${stage}:${ticketId}:${due.toISOString()}`;
      const existing = await this.prisma.notification.count({ where: { dedupe_key: dedupeKey } });
      if (existing > 0) return 0;
      const row = await this.prisma.ticket.findUnique({ where: { ticket_id: ticketId } });
      if (!row) return 0;
      const status = await this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } });
      if (String(status?.state || status?.name || '').toLowerCase() === 'closed') return 0;
      const sla = Number(row.sla_id) > 0 ? await this.prisma.sla.findUnique({ where: { id: Number(row.sla_id) } }) : null;
      if (sla && (Number(sla.flags) & 4)) return 0;
      const staffIds = await this.slaNotificationStaffIds(row, true);
      if (!staffIds.length) return 0;
      const data = await this.prisma.ticketCdata.findUnique({ where: { ticket_id: ticketId } });
      const number = clean(row.number) || String(ticketId);
      const subject = clean(data?.subject) || '(no subject)';
      const remainingText = formatRemaining(due.getTime() - Date.now());
      const slaLabel = sla?.name ? `, ${sla.name}` : '';
      const title = stage === 'quarter'
        ? `SLA urgent warning for ticket #${number}`
        : `SLA halfway warning for ticket #${number}`;
      const stagePhrase = stage === 'quarter'
        ? 'a quarter of its SLA time left'
        : 'half of its SLA time left';
      return await this.emitForTicket(
        { id: ticketId, number, subject, dueAt: due.toISOString(), slaName: sla?.name || '' },
        {
          type: 'ticket_due_soon',
          title,
          body: `"${subject}" has ${stagePhrase} (${remainingText} remaining${slaLabel}) — due ${formatWhen(due)}.`,
          dedupeKey,
        },
        { audience: 'staff', staffIds },
      );
    } catch (error) {
      console.warn('[notifications] due-soon sweep failed for ticket', ticketId, error);
      return 0;
    }
  }

  async notifyTicketOverdue(ticketId: bigint, dueOverride?: Date | null): Promise<number> {
    try {
      const row = await this.prisma.ticket.findUnique({ where: { ticket_id: ticketId } });
      if (!row) return 0;
      const status = await this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } });
      if (String(status?.state || status?.name || '').toLowerCase() === 'closed') return 0;
      const resolved = await this.resolveEffectiveDeadline(row);
      const due = dueOverride || resolved.due || null;
      if (resolved.sla && (Number(resolved.sla.flags) & 4)) return 0;
      const dedupeKey = `overdue:${ticketId}:${due ? due.toISOString() : 'none'}`;
      const existing = await this.prisma.notification.count({ where: { dedupe_key: dedupeKey } });
      if (existing > 0) return 0;
      const staffIds = await this.slaNotificationStaffIds(row, true);
      if (!staffIds.length) return 0;
      const data = await this.prisma.ticketCdata.findUnique({ where: { ticket_id: ticketId } });
      const number = clean(row.number) || String(ticketId);
      const subject = clean(data?.subject) || '(no subject)';
      const when = formatWhen(due);
      return await this.emitForTicket(
        { id: ticketId, number, subject, dueAt: due?.toISOString(), slaName: resolved.sla?.name || '' },
        {
          type: 'ticket_overdue',
          title: `Ticket #${number} is overdue`,
          body: `"${subject}" has passed its deadline${when ? ` (${when}${resolved.sla?.name ? `, ${resolved.sla.name}` : ''})` : ''}.`,
          dedupeKey,
        },
        { audience: 'staff', staffIds },
      );
    } catch (error) {
      console.warn('[notifications] overdue notification failed for ticket', ticketId, error);
      return 0;
    }
  }

  async notifyAccountRegistered(userId: bigint | number | string, name?: string | null, email?: string | null) {
    try {
      const entries: NotificationEntry[] = [];
      const userIdBig = biOrNull(userId);
      if (userIdBig) {
        entries.push({
          recipientType: 'client',
          recipientId: userIdBig,
          type: 'account_registered',
          title: 'Registration received',
          body: `Thanks${name ? `, ${clean(name)}` : ''}! Your account is pending administrator approval. We will notify you once it is reviewed.`,
          link: '/',
        });
      }
      const admins = await this.prisma.staff.findMany({ where: { isactive: 1, OR: [{ isadmin: 1 }, { issuperadmin: 1 }] }, select: { staff_id: true } });
      for (const admin of admins) {
        entries.push({
          recipientType: 'staff',
          recipientId: admin.staff_id,
          type: 'account_pending',
          title: 'New account pending verification',
          body: `${clean(name) || clean(email) || 'A new user'} (${clean(email) || 'no email'}) registered and is waiting for verification.`,
          link: '/scp/admin/users',
        });
      }
      await this.emit(entries);
    } catch (error) {
      console.warn('[notifications] registration notification failed', error);
    }
  }

  async notifyOverlimit(
    userId: bigint | number | string,
    maxOpenTickets: number,
    openCount: number,
  ) {
    try {
      const userIdBig = biOrNull(userId);
      if (!userIdBig) return;
      await this.emit([
        {
          recipientType: 'client',
          recipientId: userIdBig,
          type: 'ticket_overlimit',
          title: 'Maximum open tickets limit reached',
          body: `You have reached the maximum allowed limit of ${maxOpenTickets} open ticket${maxOpenTickets === 1 ? '' : 's'} (currently ${openCount} open). Please wait until an existing ticket is resolved or closed before opening a new one.`,
          link: '/tickets',
        },
      ]);
    } catch (error) {
      console.warn('[notifications] overlimit notification failed', error);
    }
  }

  async notifyAccountVerification(userId: bigint | number | string, status: 'approved' | 'rejected' | string) {
    try {
      const userIdBig = biOrNull(userId);
      if (!userIdBig) return;
      const approved = status === 'approved';
      await this.emit([
        {
          recipientType: 'client',
          recipientId: userIdBig,
          type: 'account_verification',
          title: approved ? 'Account approved' : 'Account verification rejected',
          body: approved
            ? 'Your account has been approved. You can now sign in and open tickets.'
            : 'Your account verification was not approved. Please contact support if you believe this is a mistake.',
          link: approved ? '/login' : '/',
        },
      ]);
    } catch (error) {
      console.warn('[notifications] verification notification failed', error);
    }
  }

  private async purgeStaleTicketNotifications() {
    const rows = await this.prisma.notification.findMany({
      where: { OR: [{ ticket_id: { not: null } }, { ticket_number: { not: null } }] },
      select: { id: true, ticket_id: true, ticket_number: true },
    });
    if (!rows.length) return;

    const ticketIds = [...new Set(rows.flatMap((row) => (row.ticket_id === null ? [] : [row.ticket_id])))];
    const ticketNumbers = [...new Set(rows.flatMap((row) => (row.ticket_id === null && row.ticket_number ? [row.ticket_number] : [])))];
    const [existingTickets, existingNumbers] = await Promise.all([
      ticketIds.length
        ? this.prisma.ticket.findMany({ where: { ticket_id: { in: ticketIds } }, select: { ticket_id: true } })
        : Promise.resolve([]),
      ticketNumbers.length
        ? this.prisma.ticket.findMany({ where: { number: { in: ticketNumbers } }, select: { number: true } })
        : Promise.resolve([]),
    ]);
    const existingIds = new Set(existingTickets.map((row) => row.ticket_id.toString()));
    const existingNumberSet = new Set(existingNumbers.map((row) => String(row.number || '')));
    const staleIds = rows
      .filter((row) => {
        if (row.ticket_id !== null) return !existingIds.has(row.ticket_id.toString());
        return row.ticket_number ? !existingNumberSet.has(row.ticket_number) : false;
      })
      .map((row) => row.id);
    if (staleIds.length) {
      await this.prisma.notification.deleteMany({ where: { id: { in: staleIds } } });
    }
  }

  private normalizeTicketState(state?: string | null, name?: string | null): 'open' | 'pending' | 'closed' {
    const raw = String(state || name || 'open').toLowerCase();
    return raw === 'pending' || raw === 'closed' ? raw : 'open';
  }

  private async clientTicketStatusSummary(userId: bigint): Promise<{ open: number; pending: number; closed: number; total: number }> {
    const ticketIdSet = new Set<string>();
    const owned = await this.prisma.ticket.findMany({
      where: { user_id: userId },
      select: { ticket_id: true, status_id: true },
    });
    const rows: Array<{ ticket_id: bigint; status_id: bigint }> = [...owned];
    for (const row of owned) ticketIdSet.add(row.ticket_id.toString());

    const numericUserId = Number(userId);
    if (Number.isSafeInteger(numericUserId) && numericUserId > 0 && numericUserId <= 2147483647) {
      const collabs = await this.prisma.threadCollaborator.findMany({
        where: { user_id: numericUserId },
        select: { thread_id: true, flags: true },
      });
      const activeThreadIds = collabs
        .filter((c) => Number(c.flags || 0) & 1)
        .map((c) => BigInt(c.thread_id));
      if (activeThreadIds.length) {
        const threads = await this.prisma.thread.findMany({
          where: { id: { in: activeThreadIds }, object_type: 'T' },
          select: { object_id: true },
        });
        const extraTicketIds = threads
          .map((t) => t.object_id)
          .filter((id) => !ticketIdSet.has(id.toString()));
        if (extraTicketIds.length) {
          const collabTickets = await this.prisma.ticket.findMany({
            where: { ticket_id: { in: extraTicketIds } },
            select: { ticket_id: true, status_id: true },
          });
          rows.push(...collabTickets);
        }
      }
    }

    if (!rows.length) return { open: 0, pending: 0, closed: 0, total: 0 };

    const statuses = await this.prisma.ticketStatus.findMany({
      select: { id: true, name: true, state: true },
    });
    const statusMap = new Map(statuses.map((s) => [s.id.toString(), this.normalizeTicketState(s.state, s.name)]));

    let open = 0;
    let pending = 0;
    let closed = 0;
    for (const row of rows) {
      const state = statusMap.get(row.status_id.toString()) || 'open';
      if (state === 'pending') pending += 1;
      else if (state === 'closed') closed += 1;
      else open += 1;
    }
    return { open, pending, closed, total: open + pending + closed };
  }

  async listFor(recipientType: NotificationRecipientType, recipientId: bigint) {
    // Defense-in-depth for tickets deleted before notification cleanup existed:
    // never return (or count) notifications pointing at missing tickets, and
    // clear orphaned rows for every recipient so no account sees stale links.
    await this.purgeStaleTicketNotifications();
    const [rows, unreadCount, ticketStatusSummary] = await Promise.all([
      this.prisma.notification.findMany({
        where: { recipient_type: recipientType, recipient_id: recipientId },
        orderBy: { created: 'desc' },
        take: 50,
      }),
      this.prisma.notification.count({
        where: { recipient_type: recipientType, recipient_id: recipientId, read_at: null },
      }),
      recipientType === 'client' ? this.clientTicketStatusSummary(recipientId) : Promise.resolve(undefined),
    ]);

    const ticketIds = [...new Set(rows.flatMap((row) => (row.ticket_id === null ? [] : [row.ticket_id])))];
    const ticketNumbers = [...new Set(rows.flatMap((row) => (row.ticket_id === null && row.ticket_number ? [row.ticket_number] : [])))];
    const [ticketsById, ticketsByNumber, statuses] = await Promise.all([
      ticketIds.length
        ? this.prisma.ticket.findMany({ where: { ticket_id: { in: ticketIds } }, select: { ticket_id: true, status_id: true } })
        : Promise.resolve([] as Array<{ ticket_id: bigint; status_id: bigint }>),
      ticketNumbers.length
        ? this.prisma.ticket.findMany({ where: { number: { in: ticketNumbers } }, select: { number: true, status_id: true } })
        : Promise.resolve([] as Array<{ number: string | null; status_id: bigint }>),
      ticketIds.length || ticketNumbers.length
        ? this.prisma.ticketStatus.findMany({ select: { id: true, name: true, state: true } })
        : Promise.resolve([] as Array<{ id: bigint; name: string | null; state: string | null }>),
    ]);
    const statusById = new Map<string, { name: string; state: 'open' | 'pending' | 'closed' }>();
    for (const s of statuses) {
      statusById.set(s.id.toString(), {
        name: clean(s.name || s.state) || 'Open',
        state: this.normalizeTicketState(s.state, s.name),
      });
    }
    const ticketStatusById = new Map<string, { name: string; state: 'open' | 'pending' | 'closed' } | undefined>();
    for (const t of ticketsById) ticketStatusById.set(t.ticket_id.toString(), statusById.get(t.status_id.toString()));
    const ticketStatusByNumber = new Map<string, { name: string; state: 'open' | 'pending' | 'closed' } | undefined>();
    for (const t of ticketsByNumber) ticketStatusByNumber.set(String(t.number || ''), statusById.get(t.status_id.toString()));

    return {
      unreadCount,
      ...(ticketStatusSummary ? { ticketStatusSummary } : {}),
      notifications: rows.map((row) => {
        const ticketStatus = row.ticket_id !== null
          ? ticketStatusById.get(row.ticket_id.toString())
          : row.ticket_number
            ? ticketStatusByNumber.get(row.ticket_number)
            : undefined;
        return {
          id: String(row.id),
          type: row.type,
          title: row.title,
          body: row.body || '',
          link: (row.link && row.link.startsWith('/staff/tasks/')
            ? row.link.replace(/^\/staff\/tasks\//, '/scp/tasks/')
            : row.link) || (recipientType === 'client' ? '/tickets' : '/scp/tickets'),
          ticketNumber: row.ticket_number || '',
          ticketStatus: ticketStatus?.name || '',
          ticketStatusState: ticketStatus?.state || '',
          read: Boolean(row.read_at),
          createdAt: row.created instanceof Date ? row.created.toISOString() : new Date(row.created).toISOString(),
        };
      }),
    };
  }

  async markRead(id: bigint, recipientType: NotificationRecipientType, recipientId: bigint) {
    await this.prisma.notification.updateMany({
      where: { id, recipient_type: recipientType, recipient_id: recipientId, read_at: null },
      data: { read_at: new Date() },
    });
    const unreadCount = await this.prisma.notification.count({
      where: { recipient_type: recipientType, recipient_id: recipientId, read_at: null },
    });
    return { read: true, unreadCount };
  }

  async markAllRead(recipientType: NotificationRecipientType, recipientId: bigint) {
    await this.prisma.notification.updateMany({
      where: { recipient_type: recipientType, recipient_id: recipientId, read_at: null },
      data: { read_at: new Date() },
    });
    return { read: true, unreadCount: 0 };
  }

  async sweepDeadlines(): Promise<number> {
    const now = new Date();
    const statuses = await this.prisma.ticketStatus.findMany({ select: { id: true, state: true, name: true } });
    const openStatusIds = statuses
      .filter((status) => String(status.state || status.name || '').toLowerCase() !== 'closed')
      .map((status) => status.id);
    if (!openStatusIds.length) return 0;
    const rows = await this.prisma.ticket.findMany({
      where: {
        status_id: { in: openStatusIds },
        isoverdue: 0,
        OR: [{ duedate: { not: null } }, { est_duedate: { not: null } }, { sla_id: { gt: 0 } }],
      },
      orderBy: { ticket_id: 'asc' },
      take: 250,
    });
    let notified = 0;
    const nowMs = now.getTime();
    for (const row of rows) {
      const { due, calculatedEstDue, sla } = await this.resolveEffectiveDeadline(row);
      if (calculatedEstDue) {
        const prevTime = row.est_duedate ? row.est_duedate.getTime() : null;
        if (prevTime !== calculatedEstDue.getTime()) {
          await this.prisma.ticket.update({
            where: { ticket_id: row.ticket_id },
            data: { est_duedate: calculatedEstDue, updated: now },
          });
        }
      }
      if (!due || (sla && (Number(sla.flags) & 4))) continue;
      const dueMs = due.getTime();
      const totalMs = dueMs - (row.sla_start ?? row.created).getTime();
      const remainingMs = dueMs - nowMs;
      if (totalMs <= 0 || remainingMs <= 0) continue;

      if (remainingMs <= totalMs * 0.25) {
        notified += await this.notifyTicketDueSoon(row.ticket_id, due, 'quarter');
      } else if (remainingMs <= totalMs * 0.5) {
        notified += await this.notifyTicketDueSoon(row.ticket_id, due, 'half');
      }
    }
    notified += await this.sweepTaskOverdue(now);
    return notified;
  }

  private async sweepTaskOverdue(now: Date): Promise<number> {
    const flags = await this.taskAlertFlags();
    if (flags.get('tasks_enabled') === false || flags.get('task_overdue_alert_active') === false) {
      return 0;
    }
    const overdueTasks = await this.prisma.task
      .findMany({
        where: {
          closed: null,
          duedate: { lt: now },
        },
        orderBy: { id: 'asc' },
        take: 250,
      });
    if (!overdueTasks.length) return 0;

    const candidates = overdueTasks.filter(
      (t) => (Number(t.flags) & 1) !== 0 && (Number(t.flags) & 2) === 0,
    );
    if (!candidates.length) return 0;

    const cdata = await this.prisma.taskCdata
      .findMany({ where: { task_id: { in: candidates.map((t) => t.id) } } });
    const titles = new Map(cdata.map((c) => [String(c.task_id), c.title || '']));

    let count = 0;
    for (const task of candidates) {
      await this.prisma.task
        .update({
          where: { id: task.id },
          data: { flags: BigInt(Number(task.flags) | 2), updated: now },
        })
        .catch(() => undefined);
      await this.notifyTaskOverdue({
        id: task.id,
        number: task.number,
        title: titles.get(String(task.id)) || '(untitled task)',
        deptId: task.dept_id,
        assigneeId: task.staff_id,
        teamId: task.team_id,
      });
      count++;
    }
    return count;
  }

  private async deptStaffIds(deptId: number): Promise<number[]> {
    if (deptId <= 0) return [];
    const [deptStaff, deptAccess] = await Promise.all([
      this.prisma.staff.findMany({ where: { isactive: 1, dept_id: deptId }, select: { staff_id: true } }),
      this.prisma.staffDeptAccess.findMany({ where: { dept_id: deptId }, select: { staff_id: true } }),
    ]);
    const ids = new Set<number>();
    for (const s of deptStaff) ids.add(Number(s.staff_id));
    if (deptAccess.length) {
      const accessStaff = await this.prisma.staff.findMany({
        where: { isactive: 1, staff_id: { in: deptAccess.map((a) => a.staff_id) } },
        select: { staff_id: true },
      });
      for (const s of accessStaff) ids.add(Number(s.staff_id));
    }
    return [...ids];
  }

  private async taskAudienceStaffIds(
    ref: TaskNotificationRef,
    excludeStaffIds: Array<number | bigint | string> = [],
  ): Promise<number[]> {
    const exclude = new Set(excludeStaffIds.map((id) => String(id)));
    const ids = new Set<number>();
    const assigneeId = Number(ref.assigneeId || 0);
    const teamId = Number(ref.teamId || 0);
    const deptId = Number(ref.deptId || 0);

    // Superadmins oversee everyone.
    const superAdmins = await this.prisma.staff.findMany({
      where: { isactive: 1, issuperadmin: 1 },
      select: { staff_id: true },
    });
    for (const sa of superAdmins) ids.add(Number(sa.staff_id));

    // Every active stakeholder in the task's department (admins and agents in that department only).
    if (deptId > 0) {
      for (const id of await this.deptStaffIds(deptId)) ids.add(id);
    }

    // Assigned agent (if any).
    if (assigneeId > 0) {
      const staff = await this.prisma.staff.findFirst({
        where: { staff_id: assigneeId, isactive: 1 },
        select: { staff_id: true },
      });
      if (staff) ids.add(Number(staff.staff_id));
    }

    // Assigned team members (if any).
    if (teamId > 0) {
      const { staffIds: teamStaffIds } = await this.teamAlertStaffIds(teamId, {
        respectEnabled: true,
        respectTeamNoAlerts: false,
        respectMemberAlerts: true,
        includeLead: true,
      });
      for (const id of teamStaffIds) ids.add(id);
    }

    // Fallback only if task has no department, assignee, or team.
    if (deptId <= 0 && assigneeId <= 0 && teamId <= 0) {
      const active = await this.prisma.staff.findMany({
        where: { isactive: 1 },
        select: { staff_id: true },
      });
      for (const s of active) ids.add(Number(s.staff_id));
    }

    return [...ids].filter((id) => !exclude.has(String(id)));
  }

  private async emitForTask(
    ref: TaskNotificationRef,
    payload: { type: string; title: string; body?: string | null; dedupeKey?: string | null },
    staffIds: number[],
  ) {
    const deptId = Number(ref.deptId || 0);
    let scopedStaffIds = [...new Set(staffIds)];
    if (deptId > 0 && scopedStaffIds.length) {
      const deptMemberIds = new Set(await this.deptStaffIds(deptId));
      scopedStaffIds = scopedStaffIds.filter((id) => deptMemberIds.has(id));
    }
    if (!scopedStaffIds.length) return;

    const link = `/scp/tasks/${String(ref.id)}`;
    await this.emit(
      scopedStaffIds.map((staffId) => ({
        recipientType: 'staff' as const,
        recipientId: staffId,
        type: payload.type,
        title: payload.title,
        body: payload.body ?? null,
        link,
        dedupeKey: payload.dedupeKey || null,
      })),
    );

    const staffRows = await this.prisma.staff
      .findMany({
        where: { staff_id: { in: scopedStaffIds }, isactive: 1 },
        select: { email: true },
      })
      .catch(() => []);
    const recipients = new Set<string>();
    for (const row of staffRows) {
      const email = String(row.email || '').trim().toLowerCase();
      if (email) recipients.add(email);
    }
    if (recipients.size > 0) {
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const taskTitle = clean(ref.title) || '(untitled task)';
      const lines = [
        payload.title,
        '',
        ...(payload.body ? [payload.body, ''] : []),
        `Task: ${label} — ${taskTitle}`,
        ...(ref.departmentName ? [`Department: ${ref.departmentName}`] : []),
        `Link: ${link}`,
      ];
      void this.mail.sendNotice([...recipients], payload.title, lines.join('\n'), clean(ref.number) || undefined);
    }
  }

  private async taskAlertFlags(): Promise<Map<string, boolean>> {
    const rows = await this.prisma.config
      .findMany({
        where: {
          namespace: 'core',
          key: {
            in: [
              'tasks_enabled',
              'task_alert_active',
              'task_alert_admin',
              'task_alert_dept_manager',
              'task_alert_dept_members',
              'task_activity_alert_active',
              'task_activity_alert_laststaff',
              'task_activity_alert_assigned',
              'task_activity_alert_dept_manager',
              'task_assignment_alert_active',
              'task_assignment_alert_staff',
              'task_assignment_alert_team_lead',
              'task_assignment_alert_team_members',
              'task_transfer_alert_active',
              'task_transfer_alert_assigned',
              'task_transfer_alert_dept_manager',
              'task_transfer_alert_dept_members',
              'task_overdue_alert_active',
              'task_overdue_alert_assigned',
              'task_overdue_alert_dept_manager',
              'task_overdue_alert_dept_members',
            ],
          },
        },
      })
      .catch(() => []);
    const map = new Map<string, boolean>();
    for (const row of rows) {
      map.set(row.key, ['1', 'true', 'yes', 'on', 'enabled'].includes(String(row.value || '').trim().toLowerCase()));
    }
    return map;
  }

  private async deptManagerStaffId(deptId: number): Promise<number | null> {
    if (deptId <= 0) return null;
    const dept = await this.prisma.department
      .findUnique({ where: { id: BigInt(deptId) }, select: { manager_id: true } })
      .catch(() => null);
    const managerId = Number(dept?.manager_id || 0);
    if (managerId <= 0) return null;
    const staff = await this.prisma.staff
      .findFirst({ where: { staff_id: managerId, isactive: 1 }, select: { staff_id: true } })
      .catch(() => null);
    return staff ? Number(staff.staff_id) : null;
  }

  private async lastTaskRespondentStaffId(taskId: number | bigint | string): Promise<number | null> {
    const numericId = Number(taskId || 0);
    if (numericId <= 0) return null;
    const thread = await this.prisma.thread
      .findFirst({ where: { object_id: BigInt(numericId), object_type: 'A' }, select: { id: true } })
      .catch(() => null);
    if (!thread) return null;
    const lastEntry = await this.prisma.threadEntry
      .findFirst({
        where: { thread_id: thread.id, staff_id: { gt: 0n } },
        orderBy: { id: 'desc' },
        select: { staff_id: true },
      })
      .catch(() => null);
    return lastEntry ? Number(lastEntry.staff_id) : null;
  }

  private async assignedTaskStaffIds(ref: TaskNotificationRef): Promise<number[]> {
    const ids = new Set<number>();
    const assigneeId = Number(ref.assigneeId || 0);
    if (assigneeId > 0) {
      const staff = await this.prisma.staff
        .findFirst({ where: { staff_id: assigneeId, isactive: 1 }, select: { staff_id: true } })
        .catch(() => null);
      if (staff) ids.add(Number(staff.staff_id));
    }
    const teamId = Number(ref.teamId || 0);
    if (teamId > 0) {
      const { staffIds } = await this.teamAlertStaffIds(teamId, {
        respectEnabled: true,
        respectTeamNoAlerts: false,
        respectMemberAlerts: true,
        includeLead: true,
      });
      for (const id of staffIds) ids.add(id);
    }
    return [...ids];
  }

  async notifyTaskCreated(ref: TaskNotificationRef, actorStaffId?: number | string) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_alert_active') === false) return;
      const exclude = new Set([String(actorStaffId ?? '')]);
      const ids = new Set<number>();

      if (flags.get('task_alert_admin') !== false) {
        const admins = await this.prisma.staff.findMany({
          where: { isactive: 1, OR: [{ issuperadmin: 1 }, { isadmin: 1 }] },
          select: { staff_id: true },
        });
        for (const a of admins) ids.add(Number(a.staff_id));
      }

      const deptId = Number(ref.deptId || 0);
      if (deptId > 0) {
        if (flags.get('task_alert_dept_manager') !== false) {
          const managerId = await this.deptManagerStaffId(deptId);
          if (managerId) ids.add(managerId);
        }
        if (flags.get('task_alert_dept_members') === true) {
          for (const id of await this.deptStaffIds(deptId)) ids.add(id);
        }
      }

      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const title = clean(ref.title) || '(untitled task)';
      const staffIds = [...ids].filter((id) => !exclude.has(String(id)));
      await this.emitForTask(
        ref,
        {
          type: 'task_created',
          title: `New task ${label}`,
          body: `"${title}"${ref.departmentName ? ` in ${ref.departmentName}` : ''}.`,
          dedupeKey: `task-created:${String(ref.id)}`,
        },
        staffIds,
      );
    } catch (error) {
      console.warn('[notifications] task created failed', error);
    }
  }

  async notifyTaskAssigned(
    ref: TaskNotificationRef,
    info: { staffId?: number | bigint | string; teamId?: number | bigint | string; teamName?: string | null; actorStaffId?: number | string },
  ) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_assignment_alert_active') === false) return;
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const title = clean(ref.title) || '(untitled task)';
      const assigneeId = Number(info.staffId || 0);
      if (flags.get('task_assignment_alert_staff') !== false && assigneeId > 0 && String(assigneeId) !== String(info.actorStaffId ?? '')) {
        await this.emitForTask(
          ref,
          {
            type: 'task_assigned',
            title: `Task ${label} assigned to you`,
            body: `"${title}" has been assigned to you.`,
          },
          [assigneeId],
        );
      }
      const teamId = Number(info.teamId || 0);
      const notifyLead = flags.get('task_assignment_alert_team_lead') === true;
      const notifyMembers = flags.get('task_assignment_alert_team_members') === true;
      if (teamId > 0 && (notifyLead || notifyMembers)) {
        const ids = new Set<number>();
        if (notifyMembers) {
          const { staffIds } = await this.teamAlertStaffIds(teamId, {
            respectEnabled: true,
            respectTeamNoAlerts: true,
            respectMemberAlerts: true,
            includeLead: notifyLead,
          });
          for (const id of staffIds) ids.add(id);
        } else if (notifyLead) {
          const team = await this.prisma.team
            .findUnique({ where: { team_id: BigInt(teamId) }, select: { lead_id: true } })
            .catch(() => null);
          const leadId = Number(team?.lead_id || 0);
          if (leadId > 0) ids.add(leadId);
        }
        const teamStaffIds = [...ids].filter(
          (id) => String(id) !== String(info.actorStaffId ?? '') && id !== assigneeId,
        );
        if (teamStaffIds.length) {
          const team = await this.prisma.team
            .findUnique({ where: { team_id: BigInt(teamId) }, select: { name: true } })
            .catch(() => null);
          const teamLabel = clean(info.teamName) || clean(team?.name) || 'your team';
          await this.emitForTask(
            ref,
            {
              type: 'task_assigned',
              title: `Task ${label} assigned to ${teamLabel}`,
              body: `"${title}" was assigned to ${teamLabel}.`,
            },
            teamStaffIds,
          );
        }
      }
    } catch (error) {
      console.warn('[notifications] task assigned failed', error);
    }
  }

  async notifyTaskStatusChanged(
    ref: TaskNotificationRef,
    info: { from?: string; to: string; actorStaffId?: number | string; actorName?: string | null },
  ) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_activity_alert_active') === false) return;
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const title = clean(ref.title) || '(untitled task)';
      const to = clean(info.to) || 'updated';
      const actor = clean(info.actorName) || 'Staff';
      const exclude = new Set([String(info.actorStaffId ?? '')]);
      const ids = new Set<number>();

      if (flags.get('task_activity_alert_laststaff') !== false) {
        const lastStaffId = await this.lastTaskRespondentStaffId(ref.id);
        if (lastStaffId) ids.add(lastStaffId);
      }
      if (flags.get('task_activity_alert_assigned') !== false) {
        for (const id of await this.assignedTaskStaffIds(ref)) ids.add(id);
      }
      if (flags.get('task_activity_alert_dept_manager') === true) {
        const managerId = await this.deptManagerStaffId(Number(ref.deptId || 0));
        if (managerId) ids.add(managerId);
      }

      const staffIds = [...ids].filter((id) => !exclude.has(String(id)));
      await this.emitForTask(
        ref,
        {
          type: 'task_status',
          title: `Task ${label} ${to}`,
          body: `"${title}" was ${to} by ${actor}.`,
        },
        staffIds,
      );
    } catch (error) {
      console.warn('[notifications] task status failed', error);
    }
  }

  async notifyTaskTransferred(
    ref: TaskNotificationRef,
    info: { fromDepartment?: string | null; toDepartment: string; toDeptId?: bigint | number | string | null; actorStaffId?: number | string },
  ) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_transfer_alert_active') === false) return;
      const deptId = Number(info.toDeptId || 0);
      if (deptId <= 0) return;
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const title = clean(ref.title) || '(untitled task)';
      const exclude = new Set([String(info.actorStaffId ?? '')]);
      const ids = new Set<number>();

      if (flags.get('task_transfer_alert_assigned') !== false) {
        for (const id of await this.assignedTaskStaffIds(ref)) ids.add(id);
      }
      if (flags.get('task_transfer_alert_dept_manager') !== false) {
        const managerId = await this.deptManagerStaffId(deptId);
        if (managerId) ids.add(managerId);
      }
      if (flags.get('task_transfer_alert_dept_members') === true) {
        for (const id of await this.deptStaffIds(deptId)) ids.add(id);
      }

      const staffIds = [...ids].filter((id) => !exclude.has(String(id)));
      await this.emitForTask(
        ref,
        {
          type: 'task_transferred',
          title: `Task ${label} transferred to ${clean(info.toDepartment)}`,
          body: `"${title}" was moved${info.fromDepartment ? ` from ${clean(info.fromDepartment)}` : ''} to ${clean(info.toDepartment)}.`,
        },
        staffIds,
      );
    } catch (error) {
      console.warn('[notifications] task transfer failed', error);
    }
  }

  async notifyTaskMessage(
    ref: TaskNotificationRef,
    info: { entryId?: bigint | number | string | null; actorStaffId?: number | string; actorName?: string | null; message?: string | null; internal?: boolean },
  ) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_activity_alert_active') === false) return;
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const actor = clean(info.actorName) || 'Staff';
      const exclude = new Set([String(info.actorStaffId ?? '')]);
      const ids = new Set<number>();

      if (flags.get('task_activity_alert_laststaff') !== false) {
        const lastStaffId = await this.lastTaskRespondentStaffId(ref.id);
        if (lastStaffId) ids.add(lastStaffId);
      }
      if (flags.get('task_activity_alert_assigned') !== false) {
        for (const id of await this.assignedTaskStaffIds(ref)) ids.add(id);
      }
      if (flags.get('task_activity_alert_dept_manager') === true) {
        const managerId = await this.deptManagerStaffId(Number(ref.deptId || 0));
        if (managerId) ids.add(managerId);
      }

      const staffIds = [...ids].filter((id) => !exclude.has(String(id)));
      await this.emitForTask(
        ref,
        {
          type: 'task_message',
          title: `${info.internal ? 'New internal note' : 'New update'} on task ${label}`,
          body: `${actor}: ${truncate(info.message)}`,
          dedupeKey: info.entryId ? `task-msg:${String(info.entryId)}` : null,
        },
        staffIds,
      );
    } catch (error) {
      console.warn('[notifications] task message failed', error);
    }
  }

  async notifyTaskOverdue(ref: TaskNotificationRef) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_overdue_alert_active') === false) return;
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const title = clean(ref.title) || '(untitled task)';
      const ids = new Set<number>();

      if (flags.get('task_overdue_alert_assigned') !== false) {
        for (const id of await this.assignedTaskStaffIds(ref)) ids.add(id);
      }
      const deptId = Number(ref.deptId || 0);
      if (deptId > 0) {
        if (flags.get('task_overdue_alert_dept_manager') !== false) {
          const managerId = await this.deptManagerStaffId(deptId);
          if (managerId) ids.add(managerId);
        }
        if (flags.get('task_overdue_alert_dept_members') === true) {
          for (const id of await this.deptStaffIds(deptId)) ids.add(id);
        }
      }

      await this.emitForTask(
        ref,
        {
          type: 'task_overdue',
          title: `Task ${label} is overdue`,
          body: `"${title}" has passed its due date.`,
          dedupeKey: `task-overdue:${String(ref.id)}`,
        },
        [...ids],
      );
    } catch (error) {
      console.warn('[notifications] task overdue failed', error);
    }
  }

  async notifyTaskDeadlineChanged(
    ref: TaskNotificationRef,
    info: { dueAt?: string | Date | null; actorStaffId?: number | string },
  ) {
    try {
      const flags = await this.taskAlertFlags();
      if (flags.get('task_activity_alert_active') === false) return;
      const label = clean(ref.number) ? `#${clean(ref.number)}` : `#${String(ref.id)}`;
      const title = clean(ref.title) || '(untitled task)';
      const when = formatWhen(info.dueAt);
      const exclude = new Set([String(info.actorStaffId ?? '')]);
      const ids = new Set<number>();

      if (flags.get('task_activity_alert_assigned') !== false) {
        for (const id of await this.assignedTaskStaffIds(ref)) ids.add(id);
      }
      if (flags.get('task_activity_alert_dept_manager') === true) {
        const managerId = await this.deptManagerStaffId(Number(ref.deptId || 0));
        if (managerId) ids.add(managerId);
      }

      const staffIds = [...ids].filter((id) => !exclude.has(String(id)));
      await this.emitForTask(
        ref,
        {
          type: 'task_deadline',
          title: when ? `Due date set on task ${label}` : `Due date cleared on task ${label}`,
          body: when ? `"${title}" is due ${when}.` : `Due date was cleared for "${title}".`,
        },
        staffIds,
      );
    } catch (error) {
      console.warn('[notifications] task deadline failed', error);
    }
  }
}

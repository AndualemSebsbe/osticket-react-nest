import { Inject, BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService } from '../common/api-security.service';
import { MailService } from '../mail/mail.service';
import { BUILTIN_TICKET_QUEUES } from './queue-defaults';
import { SlaScheduleService } from './sla-schedule.service';
import { NotificationsService } from '../notifications/notifications.service';
import { FiltersService } from '../admin/filters.service';
import { SyslogLogTypeEnum } from '@prisma/client';
import { TICKET_DELETION_LOGGER } from '../common/audit-log.constants';

type TicketDeleteActor = {
  staffId: number | bigint | string;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  ipAddress?: string | null;
};

const bi = (v: unknown) => BigInt(String(v || 0));
const idOrZero = (v: unknown) => /^\d+$/.test(String(v ?? '')) ? BigInt(String(v)) : 0n;
const parse = (s?: string | null) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
function encodePassword(password: string) { const salt = randomBytes(16); return 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(password, salt, 64).toString('base64url'); }
const parseDueDate = (value: unknown) => {
  if (value === null || value === undefined || value === '') return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
};

const TOPIC_FLAG_CUSTOM_NUMBERS = 0x0001;

function sequenceDigitCount(format: string) {
  return (format.match(/(?<!\\)#/g) || []).length;
}

/**
 * Mirrors osTicket's Sequence::format(). Hash groups are replaced with digits
 * from the (left-padded) sequence value. Escaped hashes (\#) are literal.
 */
function formatSequenceNumber(format: string, value: string, padding = '0') {
  const source = format || '######';
  const groups = Array.from(source.matchAll(/(?<!\\)(#+)/g));
  const total = groups.reduce((sum, match) => sum + match[1].length, 0);
  const pad = padding || '0';
  let padded = String(value);
  while (padded.length < total) padded = pad + padded;

  let output = '';
  let start = 0;
  let offset = 0;
  for (const group of groups) {
    const index = group.index ?? 0;
    const size = group[1].length;
    output += source.slice(start, index).replace(/\\#/g, '#');
    output += padded.slice(offset, offset + size);
    start = index + size;
    offset += size;
  }
  if (padded.length > offset) output += padded.slice(offset);
  output += source.slice(start).replace(/\\#/g, '#');
  return output;
}

function randomSequenceNumber(digits: number) {
  let value = '';
  for (let index = 0; index < digits; index++) {
    value += String(index === 0 ? 1 + Math.floor(Math.random() * 9) : Math.floor(Math.random() * 10));
  }
  return BigInt(value || '0');
}

@Injectable()
export class TicketsService {
  constructor(@Inject(PrismaService) private prisma: PrismaService, @Inject(ApiSecurityService) private security: ApiSecurityService, @Inject(MailService) private mail: MailService, @Inject(SlaScheduleService) private slaSchedule: SlaScheduleService, @Inject(NotificationsService) private notifications: NotificationsService, @Inject(FiltersService) private filters: FiltersService) {}

  private async view(row: any) {
    const [data, userEmail, user, dept, topic, status, staff, thread, sla] = await Promise.all([
      this.prisma.ticketCdata.findUnique({ where: { ticket_id: row.ticket_id } }),
      this.prisma.userEmail.findUnique({ where: { id: row.user_email_id } }),
      this.prisma.user.findUnique({ where: { id: row.user_id } }),
      this.prisma.department.findUnique({ where: { id: row.dept_id } }),
      this.prisma.helpTopic.findUnique({ where: { topic_id: row.topic_id } }),
      this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } }),
      row.staff_id ? this.prisma.staff.findUnique({ where: { staff_id: Number(row.staff_id) } }) : null,
      this.prisma.thread.findUnique({ where: { object_id_object_type: { object_id: row.ticket_id, object_type: 'T' } } }),
      Number(row.sla_id) > 0 ? this.prisma.sla.findUnique({ where: { id: Number(row.sla_id) } }) : null,
    ]);
    const entries = thread ? await this.prisma.threadEntry.findMany({ where: { thread_id: thread.id }, orderBy: { created: 'asc' } }) : [];
    const entryStaffIds = Array.from(new Set(entries.map(e => Number(e.staff_id || 0)).filter(id => id > 0)));
    const entryUserIds = Array.from(new Set(entries.map(e => Number(e.user_id || 0)).filter(id => id > 0)));
    const [entryStaffRows, entryUserEmailRows, attachments] = await Promise.all([
      entryStaffIds.length ? this.prisma.staff.findMany({ where: { staff_id: { in: entryStaffIds } }, select: { staff_id: true, email: true } }) : Promise.resolve([]),
      entryUserIds.length ? this.prisma.userEmail.findMany({ where: { user_id: { in: entryUserIds.map(id => BigInt(id)) } }, select: { user_id: true, address: true }, orderBy: { id: 'asc' } }) : Promise.resolve([]),
      entries.length ? this.prisma.attachment.findMany({ where: { object_id: { in: entries.map(entry => entry.id) }, type: 'H' } }) : Promise.resolve([]),
    ]);
    const entryStaffEmail = new Map<number, string>(entryStaffRows.map((s: { staff_id: number; email: string | null }): [number, string] => [Number(s.staff_id), s.email || '']))
    const entryUserEmail = new Map<number, string>();
    for (const row of entryUserEmailRows as Array<{ user_id: bigint; address: string }>) {
      const key = Number(row.user_id);
      if (!entryUserEmail.has(key)) entryUserEmail.set(key, row.address || '');
    }
    const files = await Promise.all(attachments.map(async a=>({id:String(a.id),entryId:String(a.object_id),name:a.name||'',file:await this.prisma.file.findUnique({where:{id:a.file_id}})}))); 
    const collaborators = thread ? await this.prisma.threadCollaborator.findMany({ where: { thread_id: Number(thread.id) } }) : [];
    const branch = data?.branch_id ? await this.prisma.branch.findUnique({ where: { id: data.branch_id } }) : null;
    const threadExtra = parse(thread?.extra);
    const collaboratorViews = await Promise.all(collaborators.map(async c => {
      const email = await this.prisma.userEmail.findFirst({ where: { user_id: bi(c.user_id) } });
      const userRow = email ? await this.prisma.user.findUnique({ where: { id: email.user_id } }) : null;
      return { name: userRow?.name || email?.address || '', email: email?.address || '', active: Boolean(c.flags & 1), userId: String(c.user_id) };
    }));
    const statusName = status?.name || status?.state || 'Open';
    const rawState = String(status?.state || status?.name || 'open').toLowerCase();
    const statusState = ['open', 'pending', 'closed'].includes(rawState) ? rawState : 'open';
    const priorityName = (data?.priority || 'normal').toLowerCase();
    const calculatedEstDue = Number(row.sla_id) > 0 && sla && (Number(sla.flags) & 1) && Number(sla.grace_period || 0) > 0
      ? await this.slaSchedule.estimateDueDate({ slaId: row.sla_id, start: row.created, departmentId: row.dept_id })
      : null;
    const estDueAt = calculatedEstDue ?? row.est_duedate ?? null;
    const dueAt = row.duedate && estDueAt
      ? (row.duedate.getTime() > estDueAt.getTime() ? row.duedate : estDueAt)
      : (row.duedate || estDueAt || null);
    const overdue = Boolean(row.isoverdue) || (statusState !== 'closed' && Boolean(dueAt) && dueAt.getTime() <= Date.now());
    const accessHash = parse(thread?.extra).accessHash;
    let lockInfo: any = null;
    if (row.lock_id && Number(row.lock_id) > 0) {
      const lock = await this.prisma.lock.findUnique({ where: { lock_id: Number(row.lock_id) } });
      if (lock && (!lock.expire || lock.expire.getTime() > Date.now())) {
        const lockStaff = lock.staff_id ? await this.prisma.staff.findUnique({ where: { staff_id: lock.staff_id } }) : null;
        lockInfo = { lock_id: lock.lock_id, staff_id: lock.staff_id, staff_name: lockStaff ? [lockStaff.firstname, lockStaff.lastname].filter(Boolean).join(' ') : '', expire: lock.expire?.toISOString() };
      }
    }
    const children = await this.prisma.ticket.findMany({ where: { ticket_pid: row.ticket_id }, select: { ticket_id: true } });
    const parentId = row.ticket_pid ? String(row.ticket_pid) : null;
    return {
      id: String(row.ticket_id), number: row.number || String(row.ticket_id), subject: data?.subject || '(no subject)',
      requesterName: user?.name || '', requesterEmail: userEmail?.address || '', requesterUserId: String(row.user_id || ''), status: statusState, statusId: status ? String(status.id) : '', statusName,
      priority: priorityName, department: dept?.name || '', departmentId: String(row.dept_id),
      topic: topic?.topic || '', topicId: String(row.topic_id), branchId: String(data?.branch_id || ''),
      branchName: branch?.name || '', assignee: staff ? [staff.firstname, staff.lastname].filter(Boolean).join(' ') : '',
      assigneeEmail: staff?.email || '', assigneeStaffId: String(row.staff_id || ''),
      overdue, createdAt: row.created.toISOString(), updatedAt: row.updated.toISOString(),
      collaborators: collaboratorViews, accessHash, fromEmail: threadExtra.fromEmail || '', collaboratorNotice: threadExtra.collaboratorNotice || 'all',
      source: row.source || 'WEB', employeeId: data?.employee_id || '',
      parentTicketId: parentId || undefined,
      mergedTicketIds: children.map(c => String(c.ticket_id)),
      lock: lockInfo, lockedBy: lockInfo?.staff_id ? String(lockInfo.staff_id) : undefined, lockedByName: lockInfo?.staff_name || undefined, lockExpires: lockInfo?.expire,
      dueAt: dueAt ? dueAt.toISOString() : undefined,
      duedate: row.duedate ? row.duedate.toISOString() : undefined,
      estDueAt: estDueAt ? estDueAt.toISOString() : undefined,
      slaId: String(row.sla_id || 0), slaName: sla?.name || '',
      messages: entries.map(e => {
        const attached = files.filter(f => f.entryId === String(e.id));
        const staffIdNum = Number(e.staff_id || 0);
        const userIdNum = Number(e.user_id || 0);
        const authorEmail = staffIdNum > 0
          ? entryStaffEmail.get(staffIdNum) || ''
          : userIdNum > 0
            ? entryUserEmail.get(userIdNum) || ''
            : '';
        return { id: String(e.id), author: e.poster, authorEmail, kind: e.type === 'R' ? 'agent' : e.type === 'N' ? 'note' : 'client', internal: e.type === 'N', body: e.body, attachments: attached.map(f => f.name), attachmentFiles: attached.map(f => ({ id: f.id, name: f.name })), recipients: parse(e.recipients).list || [], createdAt: e.created.toISOString() };
      }),
    };
  }

  async listApi(staffId?: number) {
    let rows = await this.prisma.ticket.findMany({ orderBy: { updated: 'desc' }, take: 1000 });
    if (typeof staffId === 'number') {
      const scope = await this.ticketScope(staffId);
      if (!scope.isSuperadmin) {
        rows = rows.filter(row => {
          if (scope.isAdmin) {
            return scope.deptIds.has(Number(row.dept_id));
          }
          const mine = Number(row.staff_id) === scope.staffId ||
            (Number(row.team_id) !== 0 && scope.teamIds.has(Number(row.team_id)));
          if (scope.assignedOnly) return mine;
          // Agents see tickets related to them, plus unassigned tickets in their
          // department that they can claim. Tickets outside their jurisdiction
          // (including other departments / unrelated help topics) are hidden.
          return mine || (Number(row.staff_id) === 0 && scope.deptIds.has(Number(row.dept_id)));
        });
      }
    }
    return Promise.all(rows.map(async t => { const v=await this.view(t); const {accessHash,...safe}=v; return safe; }));
  }

  private async ticketScope(staffId: number) {
    const staff = await this.prisma.staff.findUnique({ where: { staff_id: staffId } });
    if (!staff || !Number(staff.isactive)) throw new UnauthorizedException('Active staff session required.');
    const isSuperadmin = Boolean(Number(staff.issuperadmin));
    const isAdmin = isSuperadmin || Boolean(Number(staff.isadmin));
    const deptAccess = await this.prisma.staffDeptAccess.findMany({ where: { staff_id: staffId } });
    const teamMembers = await this.prisma.teamMember.findMany({ where: { staff_id: BigInt(staffId) } });
    // Administrators are fixed to the department assigned by the superadmin.
    const deptIds = isAdmin
      ? new Set<number>([Number(staff.dept_id)].filter(Boolean))
      : new Set<number>([Number(staff.dept_id), ...deptAccess.map(access => Number(access.dept_id))].filter(Boolean));
    const teamIds = new Set<number>(teamMembers.map(member => Number(member.team_id)));
    // Administrators see every ticket in their department, even when the
    // account has the agent-only assigned-tickets preference set.
    return { isSuperadmin, isAdmin, deptIds, teamIds, assignedOnly: !isAdmin && Boolean(Number(staff.assigned_only)), staffId };
  }

  async assertStaffTicketAccess(number: string, staffId: number) {
    const { row } = await this.get(number);
    const scope = await this.ticketScope(staffId);
    if (scope.isSuperadmin) return;
    if (scope.isAdmin) {
      if (!scope.deptIds.has(Number(row.dept_id))) {
        throw new ForbiddenException('That ticket is outside your department jurisdiction.');
      }
      return row;
    }
    const mine = Number(row.staff_id) === scope.staffId || (Number(row.team_id) !== 0 && scope.teamIds.has(Number(row.team_id)));
    const allowed = scope.assignedOnly
      ? mine
      : mine || (Number(row.staff_id) === 0 && scope.deptIds.has(Number(row.dept_id)));
    if (!allowed) throw new ForbiddenException('That ticket is outside your department jurisdiction.');
    return row;
  }

  async queueDefinitions() {
    const [queues, columns, sorts, links, sortLinks, saved] = await Promise.all([
      this.prisma.queue.findMany({ orderBy: [{ sort: 'asc' }, { title: 'asc' }] }),
      this.prisma.queueColumn.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
      this.prisma.queueSort.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
      this.prisma.queueColumns.findMany({ orderBy: [{ queue_id: 'asc' }, { sort: 'asc' }] }),
      this.prisma.queueSorts.findMany({ orderBy: [{ queue_id: 'asc' }, { sort: 'asc' }] }),
      this.prisma.config.findMany({ where: { namespace: 'react_app_state', key: 'queues' } }),
    ]);
    let custom: any[] = [];
    try { custom = JSON.parse(saved[0]?.value || '[]'); } catch { /* Ignore malformed optional app queue settings. */ }
    const builtinQueues = BUILTIN_TICKET_QUEUES.map(queue => ({
      id: queue.id,
      title: queue.title,
      parentId: queue.parentId,
      filter: queue.filter,
      root: queue.root,
      sort: queue.sort,
      flags: queue.flags,
      staffId: '0',
      builtin: true,
      columns: queue.columns.map((column, index) => ({ id: `${queue.id}-${column.path}`, heading: column.label, field: column.path, width: String(column.width || ''), sort: index + 1 })),
      sorting: [{ id: `${queue.id}-sort`, name: queue.sortBy.field, field: queue.sortBy.field, sort: 0, direction: queue.sortBy.direction }],
    }));
    return {
      queues: [
        ...builtinQueues,
        ...queues.map(queue => ({ id: String(queue.id), title: queue.title || 'Untitled queue', parentId: String(queue.parent_id || ''), filter: queue.filter || '', root: queue.root || '', sort: Number(queue.sort), flags: Number(queue.flags || 0), staffId: String(queue.staff_id || 0), columns: links.filter(link => link.queue_id === queue.id).map(link => { const column = columns.find(item => item.id === link.column_id); return column && { id: String(column.id), heading: column.heading || column.name || '', field: column.name || '', width: column.width || '', sort: Number(link.sort) }; }).filter(Boolean), sorting: sortLinks.filter(link => link.queue_id === queue.id).map(link => { const sort = sorts.find(item => item.id === link.sort_id); return sort && { id: String(sort.id), name: sort.name || '', field: sort.field || '', sort: Number(link.sort) }; }).filter(Boolean) })),
      ],
      customQueues: Array.isArray(custom) ? custom : [],
    };
  }

  async advancedSearch(input: any) {
    const q = String(input.q || '').trim();
    const filters = input.filters && typeof input.filters === 'object' ? input.filters : {};
    const rows = await this.prisma.ticket.findMany({ orderBy: { updated: 'desc' } });
    const matched: any[] = [];
    const keyword = q.toLocaleLowerCase();
    const entriesCache = new Map<string, string>();
    for (const row of rows) {
      const v = await this.view(row);
      const values: Record<string, string> = { number: v.number, subject: v.subject, status: v.status, priority: v.priority, department: v.department, topic: v.topic, requester: v.requesterName, email: v.requesterEmail, assignee: v.assignee || '', source: String((row as any).source || ''), created: v.createdAt.slice(0,10), updated: v.updatedAt.slice(0,10) };
      let ok = !keyword || Object.values(values).some(x => x.toLocaleLowerCase().includes(keyword));
      if (keyword && !ok) {
        const thread = await this.prisma.thread.findUnique({ where: { object_id_object_type: { object_id: row.ticket_id, object_type: 'T' } } });
        if (thread) {
          let content = entriesCache.get(String(row.ticket_id));
          if (content === undefined) { content = (await this.prisma.threadEntry.findMany({ where: { thread_id: thread.id }, select: { body: true, title: true } })).map(e => `${e.title || ''} ${e.body}`).join(' ').toLocaleLowerCase(); entriesCache.set(String(row.ticket_id), content); }
          ok = content.includes(keyword);
        }
      }
      for (const [field, expected] of Object.entries(filters)) {
        if (expected === '' || expected == null) continue;
        const actual = values[field];
        if (['createdFrom','createdTo','updatedFrom','updatedTo'].includes(field)) {
          const dateField = field.startsWith('created') ? 'created' : 'updated';
          if (field.endsWith('From') ? values[dateField] < String(expected) : values[dateField] > String(expected)) { ok = false; break; }
        } else if (actual == null || !actual.toLocaleLowerCase().includes(String(expected).toLocaleLowerCase())) { ok = false; break; }
      }
      if (ok) matched.push(v);
    }
    return matched;
  }

  async listForClient(email: string, userId?: string) {
    const addresses = await this.prisma.userEmail.findMany({ where: { user_id: userId ? bi(userId) : undefined } });
    const threadIds = await this.prisma.threadCollaborator.findMany({ where: { user_id: { in: addresses.map(a => Number(a.user_id)) }, flags: { not: 0 } } });
    const thread = await this.prisma.thread.findMany({ where: { id: { in: threadIds.map(c => bi(c.thread_id)) }, object_type: 'T' } });
    const rows = await this.prisma.ticket.findMany({ where: { OR: [{ user_id: userId ? bi(userId) : undefined }, { user_email_id: { in: addresses.map(a => a.id) } }, { ticket_id: { in: thread.map(t => t.object_id) } }] }, orderBy: { updated: 'desc' }, take: 500 });
    return Promise.all(rows.map(async t => { const v=await this.view(t); const {accessHash,requesterEmail,...safe}=v; return safe; }));
  }

  async getForClient(ticketNumber: string, userId: string) {
    const { row, view } = await this.get(ticketNumber);
    // Verify the authenticated client owns or collaborates on this ticket
    const userEmails = await this.prisma.userEmail.findMany({ where: { user_id: bi(userId) } });
    const emailAddresses = userEmails.map(e => e.address.toLowerCase());
    const isRequester = emailAddresses.includes(view.requesterEmail.toLowerCase());
    let isCollaborator = false;
    if (!isRequester) {
      const thread = await this.prisma.thread.findUnique({
        where: { object_id_object_type: { object_id: row.ticket_id, object_type: 'T' } },
      });
      if (thread) {
        const collaborators = await this.prisma.threadCollaborator.findMany({
          where: { thread_id: Number(thread.id), user_id: Number(userId) },
        });
        isCollaborator = collaborators.length > 0;
      }
    }
    if (!isRequester && !isCollaborator) {
      throw new UnauthorizedException('You do not have access to this ticket.');
    }
    const { accessHash, requesterEmail, ...safe } = view;
    return {
      ticket: safe,
      messages: safe.messages.filter(m => !m.internal).map(m => ({ ...m, ticketNumber: safe.number })),
    };
  }

  async getAttachment(number:string, attachmentId:string, includeInternal = false) {
    const {row}=await this.get(number); const thread=await this.threadFor(row.ticket_id); const entries=await this.prisma.threadEntry.findMany({where:{thread_id:thread.id,...(includeInternal?{}:{type:{not:'N'}})},select:{id:true}}); const scope={object_id:{in:entries.map(e=>e.id)},type:'H' as const}; const attachment=attachmentId.startsWith('name:')?await this.prisma.attachment.findFirst({where:{...scope,name:attachmentId.slice(5)}}):await this.prisma.attachment.findFirst({where:{...scope,id:bi(attachmentId)}}); if(!attachment) throw new NotFoundException('Attachment not found.'); const file=await this.prisma.file.findUnique({where:{id:attachment.file_id}}); if(!file) throw new NotFoundException('Attachment not found.'); const chunks=await this.prisma.fileChunk.findMany({where:{file_id:file.id},orderBy:{chunk_id:'asc'}}); return {name:attachment.name||file.name,type:file.type||'application/octet-stream',data:Buffer.concat(chunks.map(chunk=>Buffer.from(chunk.filedata)))};
  }

  async get(number: string) {
    const row = await this.prisma.ticket.findFirst({ where: { OR: [{ number }, ...( /^\d+$/.test(number) ? [{ ticket_id: bi(number) }] : [])] } });
    if (!row) throw new NotFoundException('Ticket not found.');
    return { row, view: await this.view(row) };
  }

  private async threadFor(ticketId: bigint) {
    return this.prisma.thread.upsert({ where: { object_id_object_type: { object_id: ticketId, object_type: 'T' } }, create: { object_id: ticketId, object_type: 'T', created: new Date() }, update: {} });
  }

  private async ensureReopenedStatus() {
    const existing = await this.prisma.ticketStatus.findFirst({
      where: { name: { equals: 'Reopened', mode: 'insensitive' } },
    });
    if (existing) return existing;
    const last = await this.prisma.ticketStatus.findFirst({
      orderBy: [{ sort: 'desc' }, { id: 'desc' }],
      select: { sort: true },
    });
    const now = new Date();
    try {
      return await this.prisma.ticketStatus.create({
        data: {
          name: 'Reopened',
          state: 'open',
          mode: 3,
          flags: 0,
          sort: BigInt(Number(last?.sort || 0) + 1),
          properties: JSON.stringify({ reopenable: true, description: 'Reopened tickets.' }),
          created: now,
          updated: now,
        },
      });
    } catch {
      return this.prisma.ticketStatus.findFirst({
        where: { name: { equals: 'Reopened', mode: 'insensitive' } },
      });
    }
  }

  private async ensurePendingStatus() {
    const existing = await this.prisma.ticketStatus.findFirst({
      where: {
        OR: [
          { name: { equals: 'Pending', mode: 'insensitive' } },
          { state: { equals: 'pending', mode: 'insensitive' } },
        ],
      },
    });
    if (existing) return existing;
    const last = await this.prisma.ticketStatus.findFirst({
      orderBy: [{ sort: 'desc' }, { id: 'desc' }],
      select: { sort: true },
    });
    const now = new Date();
    try {
      return await this.prisma.ticketStatus.create({
        data: {
          name: 'Pending',
          state: 'pending',
          mode: 3,
          flags: 0,
          sort: BigInt(Number(last?.sort || 0) + 1),
          properties: JSON.stringify({ description: 'Pending tickets.' }),
          created: now,
          updated: now,
        },
      });
    } catch {
      return this.prisma.ticketStatus.findFirst({
        where: {
          OR: [
            { name: { equals: 'Pending', mode: 'insensitive' } },
            { state: { equals: 'pending', mode: 'insensitive' } },
          ],
        },
      });
    }
  }

  private async resolveStatus(statusId: unknown, statusValue: unknown) {
    const rawId = statusId !== undefined && statusId !== null ? String(statusId) : '';
    const value = String(statusValue ?? '').trim();
    if (rawId && /^\d+$/.test(rawId)) {
      const status = await this.prisma.ticketStatus.findUnique({ where: { id: BigInt(rawId) } });
      if (!status) throw new BadRequestException('Choose a valid ticket status.');
      return status;
    }
    if (!value) throw new BadRequestException('Choose a valid ticket status.');
    const byName = await this.prisma.ticketStatus.findFirst({ where: { name: { equals: value, mode: 'insensitive' } } });
    if (byName) return byName;
    if (value.toLowerCase() === 'reopened' || value.toLowerCase() === 'reopen') {
      const reopened = await this.ensureReopenedStatus();
      if (reopened) return reopened;
    }
    if (value.toLowerCase() === 'pending') {
      const pending = await this.ensurePendingStatus();
      if (pending) return pending;
    }
    const byState = await this.prisma.ticketStatus.findFirst({ where: { state: { equals: value, mode: 'insensitive' } }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
    if (!byState) throw new BadRequestException('Choose a valid ticket status.');
    return byState;
  }

  async getForStaff(number: string, staffId?: number) {
    if (typeof staffId === 'number') await this.assertStaffTicketAccess(number, staffId);
    const { view } = await this.get(number);
    const { accessHash: _accessHash, ...ticket } = view;
    return { ticket, messages: ticket.messages.map(message => ({ ...message, ticketNumber: ticket.number })) };
  }

  async merge(primaryNumber: string, secondaryNumber: string, staffId: number, staffName: string) {
    await this.assertStaffTicketAccess(primaryNumber, staffId);
    await this.assertStaffTicketAccess(secondaryNumber, staffId);
    const { row: primary } = await this.get(primaryNumber);
    const { row: secondary } = await this.get(secondaryNumber);
    if (primary.ticket_id === secondary.ticket_id) throw new BadRequestException('Select a different ticket number to merge.');
    if (secondary.ticket_pid) throw new ConflictException('Ticket #' + secondary.number + ' is already merged into another ticket.');
    if (primary.ticket_pid) throw new ConflictException('A merged ticket cannot receive another merge.');
    const children = await this.prisma.ticket.count({ where: { ticket_pid: secondary.ticket_id } });
    if (children) throw new ConflictException('Unmerge the child tickets of #' + secondary.number + ' first.');
    const now = new Date();
    const closed = await this.prisma.ticketStatus.findFirst({ where: { state: { equals: 'closed', mode: 'insensitive' } }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
    const primaryThread = await this.threadFor(primary.ticket_id);
    await this.prisma.$transaction(async tx => {
      const secondaryThread = await tx.thread.findUnique({ where: { object_id_object_type: { object_id: secondary.ticket_id, object_type: 'T' } } });
      if (secondaryThread) {
        await tx.threadEntry.updateMany({ where: { thread_id: secondaryThread.id }, data: { thread_id: primaryThread.id } });
        await tx.threadEvent.updateMany({ where: { thread_id: secondaryThread.id }, data: { thread_id: primaryThread.id } });
        const collaborators = await tx.threadCollaborator.findMany({ where: { thread_id: Number(secondaryThread.id) } });
        for (const collaborator of collaborators) {
          const existing = await tx.threadCollaborator.findFirst({ where: { thread_id: Number(primaryThread.id), user_id: collaborator.user_id } });
          if (!existing) await tx.threadCollaborator.create({ data: { thread_id: Number(primaryThread.id), user_id: collaborator.user_id, flags: collaborator.flags, role: collaborator.role, created: collaborator.created, updated: now } });
        }
        await tx.threadCollaborator.deleteMany({ where: { thread_id: Number(secondaryThread.id) } });
        await tx.thread.delete({ where: { id: secondaryThread.id } });
      }
      await tx.ticket.update({ where: { ticket_id: secondary.ticket_id }, data: { ticket_pid: primary.ticket_id, ...(closed ? { status_id: closed.id } : {}), closed: now, isoverdue: 0, updated: now } });
      await tx.ticket.update({ where: { ticket_id: primary.ticket_id }, data: { updated: now } });
      await tx.threadEvent.create({ data: { thread_id: primaryThread.id, thread_type: 'T', event_id: 13n, staff_id: BigInt(staffId || 0), team_id: primary.team_id, dept_id: primary.dept_id, topic_id: primary.topic_id, username: staffName || 'SYSTEM', uid: BigInt(staffId || 0), uid_type: 'S', timestamp: now } });
    });
    const parent = await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: primary.ticket_id } });
    const child = await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: secondary.ticket_id } });
    return { ticket: await this.view(parent), merged: await this.view(child) };
  }

  async acquireLock(number: string, staffId: number) {
    await this.assertStaffTicketAccess(number, staffId);
    const { row } = await this.get(number);
    const staff = await this.prisma.staff.findUnique({ where: { staff_id: staffId } });
    if (!staff) throw new ForbiddenException('Active staff account required.');
    const now = new Date();
    const existing = row.lock_id ? await this.prisma.lock.findUnique({ where: { lock_id: Number(row.lock_id) } }) : null;
    if (existing?.expire && existing.expire.getTime() > now.getTime() && existing.staff_id !== staffId) {
      const owner = existing.staff_id ? await this.prisma.staff.findUnique({ where: { staff_id: existing.staff_id } }) : null;
      throw new ConflictException('This ticket is locked by ' + ([owner?.firstname, owner?.lastname].filter(Boolean).join(' ') || 'another agent') + '.');
    }
    const expire = new Date(now.getTime() + 10 * 60 * 1000);
    const code = randomBytes(8).toString('hex');
    const lock = await this.prisma.$transaction(async tx => {
      const saved = existing
        ? await tx.lock.update({ where: { lock_id: existing.lock_id }, data: { staff_id: staffId, expire, code } })
        : await tx.lock.create({ data: { staff_id: staffId, expire, code, created: now } });
      await tx.ticket.update({ where: { ticket_id: row.ticket_id }, data: { lock_id: BigInt(saved.lock_id), updated: now } });
      return saved;
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: row.ticket_id } });
    return { ticket: await this.view(refreshed), lock: { id: String(lock.lock_id), code, expiresAt: expire.toISOString() } };
  }

  async releaseLock(number: string, staffId: number, isAdmin = false) {
    await this.assertStaffTicketAccess(number, staffId);
    const { row } = await this.get(number);
    if (!row.lock_id) return { released: false, ticket: await this.view(row) };
    const lock = await this.prisma.lock.findUnique({ where: { lock_id: Number(row.lock_id) } });
    if (lock && lock.staff_id !== staffId && !isAdmin) throw new ForbiddenException('This ticket is locked by another agent.');
    await this.prisma.$transaction(async tx => {
      await tx.ticket.update({ where: { ticket_id: row.ticket_id }, data: { lock_id: 0n } });
      if (lock) await tx.lock.delete({ where: { lock_id: lock.lock_id } });
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: row.ticket_id } });
    return { released: true, ticket: await this.view(refreshed) };
  }

  private async topicTicketNumber(topic: any) {
    if (!topic || !(Number(topic.flags || 0) & TOPIC_FLAG_CUSTOM_NUMBERS)) return null;
    const format = String(topic.number_format || '######');
    const digits = Math.max(6, sequenceDigitCount(format));
    let sequence: any = null;
    if (Number(topic.sequence_id || 0) > 0) {
      sequence = await this.prisma.sequence.findUnique({ where: { id: BigInt(String(topic.sequence_id)) } });
    }
    for (let attempt = 0; attempt < 50; attempt++) {
      let value: bigint;
      let padding = '0';
      if (sequence) {
        value = sequence.next;
        const increment = BigInt(sequence.increment || 1);
        await this.prisma.sequence.update({ where: { id: sequence.id }, data: { next: value + increment, updated: new Date() } });
        padding = sequence.padding || '0';
        sequence = { ...sequence, next: value + increment };
      } else {
        value = randomSequenceNumber(digits);
      }
      const candidate = formatSequenceNumber(format, value.toString(), padding);
      if (candidate.length > 20) throw new BadRequestException('The generated ticket number is longer than the 20 character limit.');
      const duplicate = await this.prisma.ticket.findUnique({ where: { number: candidate }, select: { ticket_id: true } });
      if (!duplicate) return candidate;
    }
    return this.generateSixDigitTicketNumber();
  }

  private async generateSixDigitTicketNumber(): Promise<string> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidate = String(Math.floor(100000 + Math.random() * 900000));
      const duplicate = await this.prisma.ticket.findUnique({ where: { number: candidate }, select: { ticket_id: true } });
      if (!duplicate) return candidate;
    }
    throw new BadRequestException('Failed to generate a unique 6-digit ticket number.');
  }

  async create(input: any, ip = '', uploads: Array<{originalname:string;mimetype:string;buffer:Buffer;size:number}> = [], opts: { staffCreated?: boolean; staffId?: number } = {}) {
    const data = typeof input.ticket === 'string' ? JSON.parse(input.ticket) : input;
    const email = this.security.email(data.email || data.requesterEmail), name = this.security.clean(data.name || data.requesterName, 128);
    const subject = this.security.clean(data.subject, 255), message = this.security.clean(data.message || data.body, 20000);
    if (!name || !this.security.validEmail(email) || !subject || !message) throw new BadRequestException('Name, valid email, subject, and message are required.');
    const creator = opts.staffCreated && opts.staffId
      ? await this.prisma.staff.findUnique({ where: { staff_id: opts.staffId } })
      : null;
    if (creator) {
      const otherStaff = await this.prisma.staff.findFirst({
        where: { email: { equals: email, mode: 'insensitive' }, NOT: { staff_id: creator.staff_id } },
        select: { staff_id: true },
      });
      if (otherStaff) throw new ForbiddenException('Tickets can only be created on behalf of clients or yourself.');
    }

    // Verify that the creator is either a staff member in ost_staff OR a registered client in ost_user_account
    const isStaff = await this.prisma.staff.findFirst({
      where: {
        email: { equals: email, mode: 'insensitive' },
        isactive: 1,
      },
    });

    let isRegisteredClient = false;
    if (!isStaff) {
      const emailRow = await this.prisma.userEmail.findFirst({
        where: { address: { equals: email, mode: 'insensitive' } },
      });
      if (emailRow) {
        const clientAccount = await this.prisma.userAccount.findUnique({
          where: { user_id: emailRow.user_id },
        });
        if (clientAccount) {
          isRegisteredClient = true;
        }
      }
    }

    if (!isStaff && !isRegisteredClient) {
      if (!opts.staffCreated) {
        throw new UnauthorizedException(
          'Only registered clients in ost_user_account or active staff in ost_staff can open tickets. Please sign in.',
        );
      }
      await this.ensurePendingClientAccount({
        name,
        email,
        phone: this.security.clean(data.phone, 64),
        employeeId: this.security.clean(data.employeeId, 64),
        branchId: this.security.clean(data.branchId, 32),
      });
    }
    const banConfig = await this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_app_state', key: 'banlist' } } });
    const banlist = parse(banConfig?.value);
    if (Array.isArray(banlist) && banlist.some((item: any) => String(item.email || '').toLowerCase() === email.toLowerCase())) throw new ForbiddenException('This email address is on the ban list.');
    const userId = await this.ensureUser(name, email);
    const address = await this.prisma.userEmail.findUnique({ where: { address: email } });
    const defaultStatus = await this.prisma.ticketStatus.findFirst({ where: { state: { equals: 'open', mode: 'insensitive' } }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] }) || await this.prisma.ticketStatus.findFirst({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
    if (!address || !defaultStatus) throw new BadRequestException('Ticket system is missing the requester email or an initial status.');

    const rawTopicId = data.topicId === undefined || data.topicId === null ? '' : String(data.topicId).trim();
    if (rawTopicId && !/^\d+$/.test(rawTopicId)) throw new BadRequestException('Choose a valid help topic.');
    const helpTopic = rawTopicId
      ? await this.prisma.helpTopic.findUnique({ where: { topic_id: BigInt(rawTopicId) } })
      : data.topic
        ? await this.prisma.helpTopic.findFirst({ where: { topic: { equals: String(data.topic), mode: 'insensitive' } } })
        : null;
    if ((rawTopicId || data.topic) && !helpTopic) throw new BadRequestException('Choose a valid help topic.');
    const topicStatus = helpTopic && Number(helpTopic.status_id) > 0
      ? await this.prisma.ticketStatus.findUnique({ where: { id: helpTopic.status_id } })
      : null;
    let status = topicStatus || defaultStatus;

    const rawDeptId = data.departmentId === undefined || data.departmentId === null ? '' : String(data.departmentId).trim();
    if (rawDeptId && !/^\d+$/.test(rawDeptId)) throw new BadRequestException('Choose a valid department.');
    const dept = rawDeptId && rawDeptId !== '0'
      ? await this.prisma.department.findUnique({ where: { id: BigInt(rawDeptId) } })
      : data.department
        ? await this.prisma.department.findFirst({ where: { name: { equals: String(data.department), mode: 'insensitive' } } })
        : null;
    const topicDept = helpTopic && Number(helpTopic.dept_id) > 0
      ? await this.prisma.department.findUnique({ where: { id: helpTopic.dept_id } })
      : null;
    let effectiveDept = dept || topicDept;
    const topicPriority = helpTopic && Number(helpTopic.priority_id) > 0
      ? await this.prisma.ticketPriority.findUnique({ where: { priority_id: Number(helpTopic.priority_id) } })
      : null;
    let priority = this.security.clean(data.priority, 32) || topicPriority?.priority || 'normal';
    const rawBranchId = data.branchId === undefined || data.branchId === null ? '' : String(data.branchId).trim();
    if (rawBranchId && !/^\d+$/.test(rawBranchId)) throw new BadRequestException('Selected branch is unavailable.');
    const branch = rawBranchId && rawBranchId !== '0' ? await this.prisma.branch.findFirst({ where: { id: BigInt(rawBranchId), active: 1 } }) : null;
    if (rawBranchId && rawBranchId !== '0' && !branch) throw new BadRequestException('Selected branch is unavailable.');
    const assigneeEmail=this.security.email(data.assigneeEmail); const assignee=assigneeEmail?await this.prisma.staff.findFirst({where:{email:{equals:assigneeEmail,mode:'insensitive'},isactive:1}}):null;
    if(assigneeEmail&&!assignee) throw new BadRequestException('Choose an active agent or administrator.');
    if (assigneeEmail && creator) {
      const creatorEmail = this.security.email(creator.email);
      const creatorRole = Number(creator.issuperadmin) ? 'superadmin' : Number(creator.isadmin) ? 'admin' : 'agent';
      if (creatorRole === 'agent' && assigneeEmail !== creatorEmail) {
        throw new ForbiddenException('Agents can only assign tickets to themselves.');
      }
      if (creatorRole === 'admin' && assigneeEmail !== creatorEmail && Number(assignee?.dept_id || 0) !== Number(creator.dept_id || 0)) {
        throw new ForbiddenException('Administrators can only assign tickets to themselves or agents in their department.');
      }
    }
    const topicStaff = helpTopic && Number(helpTopic.staff_id) > 0
      ? await this.prisma.staff.findFirst({ where: { staff_id: Number(helpTopic.staff_id), isactive: 1 } })
      : null;
    const topicTeam = helpTopic && Number(helpTopic.team_id) > 0
      ? await this.prisma.team.findUnique({ where: { team_id: helpTopic.team_id } })
      : null;
    let staffId = assignee?.staff_id ? BigInt(assignee.staff_id) : topicStaff?.staff_id ? BigInt(topicStaff.staff_id) : 0n;
    let teamId = !staffId && topicTeam ? topicTeam.team_id : 0n;
    let effectiveTopic = helpTopic;
    const rawSlaId = String(data.slaId ?? '');
    const explicitSlaId = /^\d+$/.test(rawSlaId) && rawSlaId !== '0' ? Number(rawSlaId) : 0;
    if (explicitSlaId) {
      const chosen = await this.slaSchedule.getSla(explicitSlaId);
      if (!chosen || !(Number(chosen.flags) & 1)) throw new BadRequestException('Choose an active SLA plan.');
    }
    let slaIdNumber = await this.slaSchedule.resolveSlaId({
      explicitSlaId,
      source: data.source,
      topicSlaId: effectiveTopic?.sla_id,
      departmentSlaId: effectiveDept?.sla_id,
    });
    const customFields: Record<string, string> = {};
    if (data.formValues && typeof data.formValues === 'object') {
      for (const formMap of Object.values(data.formValues as Record<string, Record<string, unknown>>)) {
        if (!formMap || typeof formMap !== 'object') continue;
        for (const [fieldId, val] of Object.entries(formMap)) {
          if (val !== undefined && val !== null) customFields[`field.${fieldId}`] = String(val);
        }
      }
    }
    const filterSource = data.source === 'email' ? 'Email' : data.source === 'api' ? 'API' : data.source === 'phone' ? 'Phone' : 'Web';
    const filterResult = await this.filters.evaluate({
      source: filterSource,
      emailId: data.emailId ? Number(data.emailId) : undefined,
      name,
      email,
      subject,
      body: message,
      replyTo: this.security.email(data.replyTo),
      replyToName: this.security.clean(data.replyToName, 128),
      addressee: this.security.clean(data.addressee || data.to, 512),
      topicId: effectiveTopic?.topic_id,
      customFields,
    });
    if (filterResult.rejected) {
      throw new ForbiddenException(`This ticket was rejected by ticket filter "${filterResult.rejectedBy || 'Filter'}".`);
    }
    if (filterResult.topicId) {
      const filteredTopic = await this.prisma.helpTopic.findUnique({ where: { topic_id: filterResult.topicId } });
      if (filteredTopic) effectiveTopic = filteredTopic;
    }
    if (filterResult.deptId) {
      const filteredDept = await this.prisma.department.findUnique({ where: { id: filterResult.deptId } });
      if (filteredDept) effectiveDept = filteredDept;
    }
    if (filterResult.statusId) {
      const filteredStatus = await this.prisma.ticketStatus.findUnique({ where: { id: filterResult.statusId } });
      if (filteredStatus) status = filteredStatus;
    }
    if (filterResult.priority) {
      priority = filterResult.priority;
    }
    if (filterResult.staffId) {
      const filteredStaff = await this.prisma.staff.findFirst({ where: { staff_id: Number(filterResult.staffId), isactive: 1 } });
      if (filteredStaff) staffId = BigInt(filteredStaff.staff_id);
    }
    if (filterResult.teamId) {
      const filteredTeam = await this.prisma.team.findUnique({ where: { team_id: filterResult.teamId } });
      if (filteredTeam) teamId = filteredTeam.team_id;
    }
    if (filterResult.slaId) {
      slaIdNumber = filterResult.slaId;
    }
    const slaId = BigInt(slaIdNumber || 0);
    const explicitDue = parseDueDate(data.dueAt ?? data.duedate);

    const timestamp = new Date();
    const creatorStaff = opts.staffId
      ? await this.prisma.staff.findUnique({ where: { staff_id: Number(opts.staffId) }, select: { staff_id: true, firstname: true, lastname: true, username: true } })
      : null;
    const creatorStaffName = creatorStaff
      ? [creatorStaff.firstname, creatorStaff.lastname].filter(Boolean).join(' ') || creatorStaff.username || ''
      : '';
    const assignedStaffOnCreate = staffId > 0n
      ? await this.prisma.staff.findUnique({ where: { staff_id: Number(staffId) }, select: { staff_id: true, firstname: true, lastname: true, username: true } })
      : null;
    const assignedStaffOnCreateName = assignedStaffOnCreate
      ? [assignedStaffOnCreate.firstname, assignedStaffOnCreate.lastname].filter(Boolean).join(' ') || assignedStaffOnCreate.username || ''
      : '';
    const estimatedDue = slaIdNumber
      ? await this.slaSchedule.estimateDueDate({ slaId: slaIdNumber, start: timestamp, departmentId: effectiveDept?.id })
      : null;
    const requestedNumber = this.security.clean(data.number, 20);
    let number = '';
    if (/^\d{6}$/.test(requestedNumber)) {
      const existing = await this.prisma.ticket.findUnique({ where: { number: requestedNumber } });
      if (!existing) {
        number = requestedNumber;
      }
    }
    if (!number) {
      const topicNumber = await this.topicTicketNumber(helpTopic);
      if (topicNumber && /^\d{6}$/.test(topicNumber)) {
        number = topicNumber;
      } else {
        number = await this.generateSixDigitTicketNumber();
      }
    }
    const duplicate = await this.prisma.ticket.findUnique({ where: { number } });
    if (duplicate) { const owner=await this.prisma.userEmail.findUnique({where:{id:duplicate.user_email_id}}); if(owner?.address.toLowerCase()!==email) throw new BadRequestException('Ticket number is already in use.'); return {duplicate:true}; }
    const accessToken = randomBytes(32).toString('base64url');
    const ticket = await this.prisma.$transaction(async tx => {
      const t = await tx.ticket.create({ data: { number, user_id: userId, user_email_id: address.id, status_id: status.id, dept_id: effectiveDept?.id || 0n, topic_id: effectiveTopic?.topic_id || 0n, staff_id: staffId, team_id: teamId, sla_id: slaId, duedate: explicitDue, est_duedate: estimatedDue, source: data.source === 'email' ? 'EMAIL' : data.source === 'phone' ? 'PHONE' : data.source === 'api' ? 'API' : 'WEB', ip_address: ip, created: timestamp, updated: timestamp } });
      await tx.ticketCdata.create({ data: { ticket_id: t.ticket_id, subject, priority, employee_id: String(data.employeeId || ''), branch_id: branch ? branch.id : 0n } });
      if (data.phone) {
        const cleanPhone = this.security.clean(String(data.phone), 64);
        if (cleanPhone) {
          await tx.userCdata.upsert({
            where: { user_id: userId },
            create: { user_id: userId, name, email, phone: cleanPhone },
            update: { phone: cleanPhone }
          }).catch(() => {});
        }
      }
      const th = await tx.thread.create({ data: { object_id: t.ticket_id, object_type: 'T', extra: JSON.stringify({ accessHash: createHash('sha256').update(accessToken).digest('hex'), fromEmail: this.security.clean(data.fromEmail,254), collaboratorNotice: ['all','user','none'].includes(data.collaboratorNotice)?data.collaboratorNotice:'all' }), created: timestamp } });
      const entry = await tx.threadEntry.create({ data: { thread_id: th.id, user_id: userId, type: 'M', poster: name, title: subject, body: message, ip_address: ip, created: timestamp, updated: timestamp } });
      await tx.threadEvent.create({
        data: {
          thread_id: th.id,
          thread_type: 'T',
          event_id: 1n,
          staff_id: staffId,
          team_id: teamId,
          dept_id: effectiveDept?.id || 0n,
          topic_id: effectiveTopic?.topic_id || 0n,
          username: name || 'SYSTEM',
          uid: userId,
          uid_type: 'U',
          timestamp,
        },
      });
      if (staffId) {
        const isClaimedOnCreate = Boolean(opts.staffId && BigInt(opts.staffId) === staffId);
        const assignActorName = opts.staffId ? (creatorStaffName || `Staff #${opts.staffId}`) : 'SYSTEM';
        const assignAction = isClaimedOnCreate ? 'claimed' : opts.staffId ? 'assigned' : 'auto_assigned';
        await tx.threadEvent.create({
          data: {
            thread_id: th.id,
            thread_type: 'T',
            event_id: 4n,
            staff_id: staffId,
            team_id: teamId,
            dept_id: effectiveDept?.id || 0n,
            topic_id: effectiveTopic?.topic_id || 0n,
            username: assignActorName.slice(0, 128),
            uid: opts.staffId ? BigInt(opts.staffId) : 0n,
            uid_type: 'S',
            data: JSON.stringify({
              action: assignAction,
              assignedTo: assignedStaffOnCreateName || `Staff #${String(staffId)}`,
              assignedBy: assignActorName,
            }).slice(0, 1024),
            timestamp,
          },
        });
      }
      await this.saveAttachments(tx, entry.id, uploads, timestamp);
      const collaborators=Array.isArray(data.collaborators)?data.collaborators:[];
      for(const person of collaborators){ const collaboratorEmail=this.security.email(person?.email); if(!this.security.validEmail(collaboratorEmail)||collaboratorEmail===email||person?.active===false) continue; const collaboratorId=await this.ensureUser(this.security.clean(person?.name,128)||collaboratorEmail,collaboratorEmail); await tx.threadCollaborator.create({data:{thread_id:Number(th.id),user_id:Number(collaboratorId),flags:1,created:timestamp,updated:timestamp}}); }
      // Save custom form field values to ost_form_entry + ost_form_entry_values
      const formValues: Record<string, Record<string, string>> = (data.formValues && typeof data.formValues === 'object') ? data.formValues : {};
      if (helpTopic && Object.keys(formValues).length > 0) {
        const topicFormLinks = await tx.helpTopicForm.findMany({ where: { topic_id: helpTopic.topic_id }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
        for (const link of topicFormLinks) {
          const formIdStr = String(link.form_id);
          const values = formValues[formIdStr];
          if (!values || typeof values !== 'object') continue;
          const formFields = await tx.formField.findMany({ where: { form_id: link.form_id }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
          const hasValues = formFields.some(field => values[String(field.id)] !== undefined && String(values[String(field.id)]).trim() !== '');
          if (!hasValues) continue;
          const formEntry = await tx.formEntry.create({ data: { form_id: link.form_id, object_id: t.ticket_id, object_type: 'T', sort: link.sort || 1n, created: timestamp, updated: timestamp } });
          for (const field of formFields) {
            const fieldId = String(field.id);
            const val = values[fieldId];
            if (val === undefined || val === null) continue;
            const cleaned = this.security.clean(String(val), 2000);
            if (!cleaned) continue;
            await tx.formEntryValues.upsert({ where: { entry_id_field_id: { entry_id: formEntry.id, field_id: field.id } }, create: { entry_id: formEntry.id, field_id: field.id, value: cleaned }, update: { value: cleaned } });
          }
        }
      }
      if (filterResult.cannedResponseId) {
        const canned = await tx.cannedResponse.findUnique({ where: { canned_id: filterResult.cannedResponseId } });
        if (canned && canned.isenabled === 1 && canned.response.trim()) {
          await tx.threadEntry.create({
            data: {
              thread_id: th.id,
              user_id: 0n,
              staff_id: 0n,
              type: 'R',
              poster: 'SYSTEM',
              title: canned.title,
              body: canned.response,
              ip_address: '',
              created: timestamp,
              updated: timestamp,
            },
          });
        }
      }
      return t;
    });
    const view = await this.view(ticket);
    await this.notifications.notifyTicketCreated(view);
    if (!effectiveTopic?.noautoresp && !filterResult.disableAutoResponse) {
      void this.mail.sendNotice(email, 'Ticket #' + number + ' received', 'Your ticket has been created: ' + subject + '\n\n' + message, number);
    }
    for (const outgoing of filterResult.emailsToSend) {
      const recipients = outgoing.recipients
        .split(',')
        .map(r => r.trim().replace(/%\{user\}/g, email))
        .filter(r => this.security.validEmail(r));
      const renderedSubject = outgoing.subject.replace(/%\{ticket\.number\}/g, number).replace(/%\{subject\}/g, subject);
      const renderedBody = outgoing.message.replace(/%\{ticket\.number\}/g, number).replace(/%\{subject\}/g, subject).replace(/%\{user\}/g, name);
      for (const to of recipients) {
        void this.mail.sendNotice(to, renderedSubject, renderedBody, number);
      }
    }
    const thankYouPage = effectiveTopic && Number(effectiveTopic.page_id) > 0
      ? await this.prisma.content.findUnique({ where: { id: effectiveTopic.page_id } })
      : null;
    const { accessHash, requesterEmail, ...safeTicket } = view;
    return {
      ticket: safeTicket,
      accessToken,
      thankYouPage: thankYouPage ? { id: String(thankYouPage.id), name: thankYouPage.name, body: thankYouPage.body } : null,
    };
  }

  private async ensureUser(name: string, email: string) {
    const old = await this.prisma.userEmail.findUnique({ where: { address: email } });
    if (old) return old.user_id;
    return this.prisma.$transaction(async tx => {
      const u = await tx.user.create({ data: { name, created: new Date(), updated: new Date() } });
      const e = await tx.userEmail.create({ data: { user_id: u.id, address: email } });
      await tx.user.update({ where: { id: u.id }, data: { default_email_id: e.id } });
      await tx.userCdata.create({ data: { user_id: u.id, name, email } });
      return u.id;
    });
  }

  private async ensurePendingClientAccount(input: { name: string; email: string; phone?: string; employeeId?: string; branchId?: string }) {
    const email = input.email.toLowerCase();
    const userId = await this.ensureUser(input.name || email, email);
    const existing = await this.prisma.userAccount.findUnique({ where: { user_id: userId } });
    if (existing) return userId;

    const rawBranchId = String(input.branchId || '').trim();
    const branch = rawBranchId && /^\d+$/.test(rawBranchId)
      ? await this.prisma.branch.findFirst({ where: { id: BigInt(rawBranchId), active: 1 } })
      : null;
    const extra = JSON.stringify({
      verificationStatus: 'pending',
      role: 'client',
      employeeId: input.employeeId || '',
      branchId: branch ? String(branch.id) : '',
      phone: input.phone || '',
      createdByStaffTicket: true,
    });

    await this.prisma.$transaction([
      this.prisma.userAccount.create({
        data: {
          user_id: userId,
          status: 0n,
          username: email,
          passwd: encodePassword('12345678@A'),
          backend: 'react',
          extra,
          registered: new Date(),
        },
      }),
      this.prisma.config.upsert({
        where: { namespace_key: { namespace: 'react_user_verification', key: email } },
        create: { namespace: 'react_user_verification', key: email, value: 'pending' },
        update: { value: 'pending', updated: new Date() },
      }),
      this.prisma.userCdata.upsert({
        where: { user_id: userId },
        create: { user_id: userId, email, name: input.name || email, phone: input.phone || undefined },
        update: {
          name: input.name || email,
          email,
          phone: input.phone || undefined,
        },
      }),
    ]);
    return userId;
  }

  private async saveAttachments(tx: any, entryId: bigint, uploads: Array<{ originalname: string; mimetype: string; buffer: Buffer; size: number }>, timestamp: Date) {
    if (uploads.length > 5 || uploads.some(file => file.size > 8 * 1024 * 1024)) throw new BadRequestException('You can attach up to five files of 8 MB each.');
    let total = 0;
    for (const upload of uploads) {
      const filename = String(upload.originalname || 'attachment').replace(/[\\/\x00-\x1f\x7f]/g, '_').slice(0, 255);
      const ext = filename.split('.').pop()?.toLowerCase() || '';
      if (!['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'zip'].includes(ext)) throw new BadRequestException('Unsupported attachment type.');
      total += upload.size;
      const file = await tx.file.create({ data: { name: filename, type: /^[\w.+-]+\/[\w.+-]+$/.test(upload.mimetype) ? upload.mimetype : 'application/octet-stream', size: BigInt(upload.size), key: randomBytes(32).toString('hex'), signature: createHash('sha256').update(upload.buffer).digest('hex'), created: timestamp } });
      await tx.fileChunk.create({ data: { file_id: file.id, chunk_id: 0, filedata: Uint8Array.from(upload.buffer) } });
      await tx.attachment.create({ data: { object_id: entryId, type: 'H', file_id: file.id, name: filename } });
    }
    if (total > 15 * 1024 * 1024) throw new BadRequestException('Combined attachments are too large.');
  }

  async reply(number: string, body: any, sessionToken: string, accessToken: string, uploads: Array<{ originalname: string; mimetype: string; buffer: Buffer; size: number }> = []) {
    const { row, view } = await this.get(number);
    const session = await this.security.readSession(sessionToken);
    const actor = session ? await this.prisma.userEmail.findFirst({ where: { address: { equals: session.email, mode: 'insensitive' } } }) : null;
    const staffRow = session ? await this.prisma.staff.findFirst({ where: { email: { equals: session.email, mode: 'insensitive' }, isactive: 1 } }) : null;
    const staffExtra = parse(staffRow?.extra), staff = Boolean(staffRow && Number(staffExtra.authVersion || 0) === session?.sessionVersion);
    if (staff && staffRow) await this.assertStaffTicketAccess(number, staffRow.staff_id);
    const actorAccount = actor ? await this.prisma.userAccount.findUnique({ where: { user_id: actor.user_id } }) : null;
    const clientExtra = parse(actorAccount?.extra);
    const verification = actor ? await this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_user_verification', key: session?.email.toLowerCase() || '' } } }) : null;
    const client = Boolean(actorAccount?.backend === 'react' && actorAccount.status !== 0n && (clientExtra.role || 'client') === 'client' && (verification?.value || clientExtra.verificationStatus) === 'approved' && Number(clientExtra.authVersion || 0) === session?.sessionVersion);
    const email = this.security.email(body.requesterEmail || body.authorEmail || session?.email);
    const collaborator = view.collaborators.find((person: any) => person.active && person.email.toLowerCase() === email);
    const authenticatedRequester = Boolean(client && session?.email.toLowerCase() === email && (email === view.requesterEmail.toLowerCase() || collaborator));
    const hash = parse((await this.threadFor(row.ticket_id)).extra).accessHash;
    const given = createHash('sha256').update(accessToken || '').digest(), expected = Buffer.from(hash || '', 'hex');
    const validAccess = expected.length > 0 && expected.length === given.length && timingSafeEqual(expected, given) && email === view.requesterEmail.toLowerCase();
    if (!staff && !authenticatedRequester && !validAccess) throw new ForbiddenException('A valid ticket access token or signed-in requester account is required to reply.');
    const message = this.security.clean(body.message, 20000);
    if (!message) throw new BadRequestException('Reply message is required.');
    const timestamp = new Date(), thread = await this.threadFor(row.ticket_id);
    const internal = staff && body.internal === true;
    const entry = await this.prisma.$transaction(async tx => {
      const created = await tx.threadEntry.create({ data: { thread_id: thread.id, user_id: actor?.user_id || 0n, staff_id: BigInt(staffRow?.staff_id || 0), type: staff ? (internal ? 'N' : 'R') : 'M', poster: staff ? [staffRow?.firstname, staffRow?.lastname].filter(Boolean).join(' ') : collaborator?.name || view.requesterName, title: null, body: message, recipients: JSON.stringify(body.recipients || []), ip_address: '', created: timestamp, updated: timestamp } });
      await this.saveAttachments(tx, created.id, uploads, timestamp);
      return created;
    });
    const update: any = { updated: timestamp };
    if (staff && !internal) update.isanswered = 1;
    let transitionEventId: bigint | null = null;
    let statusTransition: { from: string; to: string } | null = null;
    if (!staff && view.status === 'closed') {
      const open = await this.prisma.ticketStatus.findFirst({ where: { state: { equals: 'open', mode: 'insensitive' } }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
      if (open) {
        update.status_id = open.id;
        update.reopened = timestamp;
        update.closed = null;
        transitionEventId = 3n; // reopened
        statusTransition = { from: view.statusName, to: open.name || open.state || 'Open' };
      }
    }
    if (staff && ['open','pending','closed'].includes(String(body.status))) {
      const next = await this.prisma.ticketStatus.findFirst({ where: { state: { equals: String(body.status), mode: 'insensitive' } }, orderBy: [{ sort: 'asc' }, { id: 'asc' }] });
      if (next) {
        update.status_id = next.id;
        if (next.id !== row.status_id) {
          const currentStatus = await this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } });
          statusTransition = { from: currentStatus?.name || currentStatus?.state || 'Previous', to: next.name || next.state || String(body.status) };
        }
        if (String(body.status) === 'closed' && view.status !== 'closed') {
          update.closed = timestamp;
          update.isoverdue = 0;
          transitionEventId = 2n; // closed
        } else if (String(body.status) !== 'closed' && view.status === 'closed') {
          update.reopened = timestamp;
          update.closed = null;
          transitionEventId = 3n; // reopened
        }
      }
    }
    await this.prisma.ticket.update({ where: { ticket_id: row.ticket_id }, data: update });
    if (transitionEventId) {
      await this.prisma.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: 'T',
          event_id: transitionEventId,
          staff_id: BigInt(staffRow?.staff_id || row.staff_id || 0),
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username: staff ? [staffRow?.firstname, staffRow?.lastname].filter(Boolean).join(' ') : (collaborator?.name || view.requesterName || 'SYSTEM'),
          uid: staff ? BigInt(staffRow?.staff_id || 0) : (actor?.user_id || 0n),
          uid_type: staff ? 'S' : 'U',
          timestamp,
        },
      });
    }
    const recipients = staff ? (Array.isArray(body.recipients) ? body.recipients : [view.requesterEmail]) : [view.requesterEmail];
    if (!internal) void this.mail.sendNotice(recipients, (staff ? 'Reply to' : 'Customer reply on') + ' ticket #' + number, message, number);
    const refreshedView = await this.view(await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: row.ticket_id } }));
    await this.notifications.notifyTicketReply(refreshedView, { entryId: entry.id, from: staff ? 'staff' : 'client', actorName: entry.poster, message, internal });
    if (statusTransition) {
      await this.notifications.notifyTicketStatusChanged(refreshedView, {
        from: statusTransition.from,
        to: statusTransition.to,
        excludeStaffIds: staff && staffRow ? [staffRow.staff_id] : [],
        excludeClientIds: !staff && actor ? [actor.user_id] : [],
        dedupeKey: `status-reply:${row.ticket_id}:${timestamp.getTime()}`,
      });
    }
    const attached = await this.prisma.attachment.findMany({ where: { object_id: entry.id, type: 'H' }, orderBy: { id: 'asc' } });
    return { message: { id: String(entry.id), ticketNumber: number, author: entry.poster, authorEmail: staff ? session!.email : email, kind: staff ? 'agent' : collaborator ? 'collaborator' : 'client', internal, body: message, attachments: attached.map(item => item.name || ''), attachmentFiles: attached.map(item => ({ id: String(item.id), name: item.name || '' })), recipients, createdAt: timestamp.toISOString() }, ticket: refreshedView };
  }

  async update(number: string, input: any, actorStaffId?: number) {
    if (typeof actorStaffId === 'number') await this.assertStaffTicketAccess(number, actorStaffId);
    const scope = typeof actorStaffId === 'number' ? await this.ticketScope(actorStaffId) : null;
    if (scope && !scope.isAdmin) {
      const restricted = ['priority', 'subject', 'department', 'topic', 'slaId', 'dueAt', 'duedate'];
      if (restricted.some((field) => input?.[field] !== undefined)) {
        throw new ForbiddenException('Agents can only change the ticket status.');
      }
    }
    const { row, view: before } = await this.get(number);
    const now = new Date();
    const ticketUpdate: any = { updated: now };
    const eventsToCreate: Array<{
      event_id: bigint;
      staff_id?: bigint;
      team_id?: bigint;
      dept_id?: bigint;
      topic_id?: bigint;
      data?: string | null;
    }> = [];
    let statusTransition: { from: string; to: string } | null = null;
    let assignedStaff: { staffId: number; name: string } | null = null;
    let departmentChanged: string | null = null;
    let priorityChanged: string | null = null;

    if (input.statusId !== undefined || input.status !== undefined) {
      const status = await this.resolveStatus(input.statusId, input.status);
      ticketUpdate.status_id = status.id;
      const nextState = String(status.state || status.name || '').toLowerCase();
      const isReopenedStatus = String(status.name || '').trim().toLowerCase() === 'reopened';
      const currentStatusRow = await this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } });
      const currentState = String(currentStatusRow?.state || currentStatusRow?.name || 'open').toLowerCase();
      if (status.id !== row.status_id) {
        statusTransition = {
          from: currentStatusRow?.name || currentStatusRow?.state || 'Previous',
          to: status.name || status.state || 'Updated',
        };
      }
      if (isReopenedStatus) {
        // Explicitly marking a ticket as Reopened records a reopen event even
        // when it was not in a closed status, and clears any closed timestamp.
        if (status.id !== row.status_id) {
          ticketUpdate.reopened = now;
          ticketUpdate.closed = null;
          eventsToCreate.push({ event_id: 3n });
        }
      } else if (nextState === 'closed' && currentState !== 'closed') {
        ticketUpdate.closed = now;
        ticketUpdate.isoverdue = 0;
        eventsToCreate.push({ event_id: 2n });
      } else if (nextState !== 'closed' && currentState === 'closed') {
        ticketUpdate.reopened = now;
        ticketUpdate.closed = null;
        eventsToCreate.push({ event_id: 3n });
      }
    }
    if (input.overdue !== undefined) {
      ticketUpdate.isoverdue = input.overdue ? 1 : 0;
      if (input.overdue && !row.isoverdue) {
        eventsToCreate.push({ event_id: 8n });
      }
    }
    if (input.assigneeEmail !== undefined) {
      const staff = input.assigneeEmail ? await this.prisma.staff.findFirst({ where: { email: { equals: String(input.assigneeEmail), mode: 'insensitive' }, isactive: 1 } }) : null;
      if (input.assigneeEmail && !staff) throw new BadRequestException('Choose an active agent or administrator.');
      if (staff && Number(staff.isadmin) && !scope?.isSuperadmin) {
        throw new ForbiddenException('Only an agent in your department can be assigned this ticket.');
      }
      if (staff && scope && !scope.isSuperadmin && !scope.deptIds.has(Number(staff.dept_id))) {
        throw new ForbiddenException('That agent is outside your department jurisdiction.');
      }
      if (scope && !scope.isAdmin) {
        if (staff) {
          if (staff.staff_id !== scope.staffId) {
            throw new ForbiddenException('Agents can only claim tickets for themselves.');
          }
          if (Number(row.staff_id) !== 0 && Number(row.staff_id) !== scope.staffId) {
            throw new ForbiddenException('This ticket is already assigned to another agent.');
          }
        } else if (Number(row.staff_id) !== scope.staffId) {
          throw new ForbiddenException('Agents cannot unassign tickets assigned to another agent.');
        }
      }
      ticketUpdate.staff_id = BigInt(staff?.staff_id || 0);
      if (staff && BigInt(staff.staff_id) !== row.staff_id) {
        eventsToCreate.push({ event_id: 4n, staff_id: BigInt(staff.staff_id) });
        assignedStaff = {
          staffId: staff.staff_id,
          name: [staff.firstname, staff.lastname].filter(Boolean).join(' ') || staff.username || '',
        };
      } else if (!staff && row.staff_id > 0n) {
        eventsToCreate.push({ event_id: 5n, staff_id: 0n });
      }
    } else if (input.assignee !== undefined) throw new BadRequestException('Select an active agent from the staff directory.');
    const cdata: any = {};
    if (input.priority) {
      const priority = await this.prisma.ticketPriority.findFirst({ where: { priority: { equals: String(input.priority), mode: 'insensitive' } } });
      if (!priority) throw new BadRequestException('Choose a valid ticket priority.');
      cdata.priority = priority.priority;
      if (priority.priority.toLowerCase() !== String(before.priority || '').toLowerCase()) {
        priorityChanged = priority.priority;
      }
    }
    if (input.subject !== undefined) cdata.subject = this.security.clean(input.subject, 255);
    if (input.department !== undefined) {
      const d = await this.prisma.department.findFirst({ where: { name: { equals: String(input.department), mode: 'insensitive' } } });
      if (!d) throw new BadRequestException('Choose a valid department.');
      if (scope && !scope.isSuperadmin && !scope.deptIds.has(Number(d.id))) {
        throw new ForbiddenException('You cannot move a ticket outside your department jurisdiction.');
      }
      ticketUpdate.dept_id = d.id;
      if (d.id !== row.dept_id) {
        eventsToCreate.push({ event_id: 6n, dept_id: d.id });
        departmentChanged = d.name;
      }
    }
    if (input.topic !== undefined) {
      const topic = await this.prisma.helpTopic.findFirst({ where: { topic: { equals: String(input.topic), mode: 'insensitive' } } });
      if (!topic) throw new BadRequestException('Choose a valid help topic.');
      ticketUpdate.topic_id = topic.topic_id;
    }
    let slaIdChanged = false;
    if (input.slaId !== undefined) {
      const requested = String(input.slaId ?? '');
      const nextId = /^\d+$/.test(requested) && requested !== '0' ? Number(requested) : 0;
      if (nextId) {
        const nextSla = await this.slaSchedule.getSla(nextId);
        if (!nextSla || !(Number(nextSla.flags) & 1)) throw new BadRequestException('Choose an active SLA plan.');
      }
      ticketUpdate.sla_id = BigInt(nextId);
      slaIdChanged = true;
    }
    let dueChanged = false;
    let explicitDueChanged = false;
    if (input.dueAt !== undefined || input.duedate !== undefined) {
      if (scope && !scope.isAdmin) {
        throw new ForbiddenException('Agents cannot override the SLA deadline.');
      }
      const rawDue = input.dueAt !== undefined ? input.dueAt : input.duedate;
      const parsedDue = parseDueDate(rawDue);
      if (rawDue !== null && rawDue !== undefined && rawDue !== '' && !parsedDue) {
        throw new BadRequestException('Choose a valid due date.');
      }
      ticketUpdate.duedate = parsedDue;
      dueChanged = true;
      explicitDueChanged = true;
    }

    // osTicket transient SLA rules: on transfer or help topic change, a
    // transient SLA may be replaced by the new department/topic's
    // non-transient SLA. A permanent SLA stays attached to the ticket.
    if (!slaIdChanged && (ticketUpdate.dept_id !== undefined || ticketUpdate.topic_id !== undefined)) {
      const [changedDepartment, changedTopic] = await Promise.all([
        this.prisma.department.findUnique({ where: { id: ticketUpdate.dept_id !== undefined ? ticketUpdate.dept_id : row.dept_id } }),
        this.prisma.helpTopic.findUnique({ where: { topic_id: ticketUpdate.topic_id !== undefined ? ticketUpdate.topic_id : row.topic_id } }),
      ]);
      const currentSla = Number(row.sla_id) > 0 ? await this.slaSchedule.getSla(row.sla_id) : null;
      const currentTransient = currentSla ? Boolean(Number(currentSla.flags) & 2) : false;
      const currentMissing = !(Number(row.sla_id) > 0);
      const candidateId = await this.slaSchedule.resolveSlaId({
        explicitSlaId: 0,
        // Prefer the department's SLA when the ticket is transferred and the
        // help topic's SLA when the topic changes.
        source: ticketUpdate.dept_id !== undefined ? 'email' : 'web',
        topicSlaId: changedTopic?.sla_id,
        departmentSlaId: changedDepartment?.sla_id,
      });
      if (candidateId && candidateId !== Number(row.sla_id)) {
        const candidate = await this.slaSchedule.getSla(candidateId);
        const candidateActive = candidate ? Boolean(Number(candidate.flags) & 1) : false;
        const candidateTransient = candidate ? Boolean(Number(candidate.flags) & 2) : false;
        if (candidateActive && (currentMissing || (currentTransient && !candidateTransient))) {
          ticketUpdate.sla_id = BigInt(candidateId);
          slaIdChanged = true;
        }
      }
    }

    const nextSlaId = ticketUpdate.sla_id !== undefined ? Number(ticketUpdate.sla_id) : Number(row.sla_id);
    const nextDepartmentId = ticketUpdate.dept_id !== undefined ? Number(ticketUpdate.dept_id) : Number(row.dept_id);
    if (slaIdChanged || ticketUpdate.dept_id !== undefined || (nextSlaId > 0 && !row.est_duedate)) {
      const estimated = nextSlaId
        ? await this.slaSchedule.estimateDueDate({ slaId: nextSlaId, start: row.created, departmentId: nextDepartmentId })
        : null;
      ticketUpdate.est_duedate = estimated;
      dueChanged = true;
    }

    const explicitDue = ticketUpdate.duedate !== undefined ? ticketUpdate.duedate : row.duedate;
    const estimatedDue = ticketUpdate.est_duedate !== undefined ? ticketUpdate.est_duedate : row.est_duedate;
    const effectiveDue = explicitDue && estimatedDue
      ? (explicitDue.getTime() > estimatedDue.getTime() ? explicitDue : estimatedDue)
      : (explicitDue || estimatedDue);
    if (input.overdue === undefined && (slaIdChanged || dueChanged || ticketUpdate.status_id !== undefined)) {
      const resultingStatus = ticketUpdate.status_id !== undefined
        ? await this.prisma.ticketStatus.findUnique({ where: { id: ticketUpdate.status_id } })
        : await this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } });
      const resultingClosed = String(resultingStatus?.state || resultingStatus?.name || 'open').toLowerCase() === 'closed';
      ticketUpdate.isoverdue = !resultingClosed && effectiveDue && effectiveDue.getTime() <= now.getTime() ? 1 : 0;
    }
    const actorStaff = eventsToCreate.length && typeof actorStaffId === 'number'
      ? await this.prisma.staff.findUnique({ where: { staff_id: actorStaffId }, select: { staff_id: true, firstname: true, lastname: true, username: true } })
      : null;
    const actorStaffName = actorStaff
      ? [actorStaff.firstname, actorStaff.lastname].filter(Boolean).join(' ') || actorStaff.username || `Staff #${actorStaffId}`
      : 'SYSTEM';
    await this.prisma.$transaction(async tx => {
      await tx.ticket.update({ where: { ticket_id: row.ticket_id }, data: ticketUpdate });
      if (Object.keys(cdata).length) await tx.ticketCdata.upsert({ where: { ticket_id: row.ticket_id }, create: { ticket_id: row.ticket_id, ...cdata }, update: cdata });
      if (eventsToCreate.length) {
        const thread = await this.threadFor(row.ticket_id);
        for (const ev of eventsToCreate) {
          let eventData = ev.data ?? null;
          if (!eventData && ev.event_id === 4n && assignedStaff) {
            const isClaimed = typeof actorStaffId === 'number' && actorStaffId === assignedStaff.staffId;
            eventData = JSON.stringify({
              action: isClaimed ? 'claimed' : 'assigned',
              assignedTo: assignedStaff.name,
              assignedBy: actorStaffName,
            }).slice(0, 1024);
          } else if (!eventData && ev.event_id === 5n) {
            eventData = JSON.stringify({
              action: 'released',
              releasedBy: actorStaffName,
            }).slice(0, 1024);
          }
          await tx.threadEvent.create({
            data: {
              thread_id: thread.id,
              thread_type: 'T',
              event_id: ev.event_id,
              staff_id: ev.staff_id ?? ticketUpdate.staff_id ?? row.staff_id,
              team_id: ev.team_id ?? row.team_id,
              dept_id: ev.dept_id ?? ticketUpdate.dept_id ?? row.dept_id,
              topic_id: ev.topic_id ?? ticketUpdate.topic_id ?? row.topic_id,
              username: actorStaffName.slice(0, 128),
              uid: typeof actorStaffId === 'number' ? BigInt(actorStaffId) : null,
              uid_type: 'S',
              data: eventData,
              timestamp: now,
            },
          });
        }
      }
    });
    const updatedView = await this.view(await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: row.ticket_id } }));
    const excludeStaffIds = actorStaffId ? [actorStaffId] : [];
    const stampKey = now.getTime();
    if (statusTransition) {
      await this.notifications.notifyTicketStatusChanged(updatedView, {
        from: statusTransition.from,
        to: statusTransition.to,
        excludeStaffIds,
        dedupeKey: `status:${row.ticket_id}:${stampKey}`,
      });
    }
    if (assignedStaff && assignedStaff.staffId !== actorStaffId) {
      await this.notifications.notifyTicketAssigned(updatedView, assignedStaff);
    }
    if (priorityChanged) {
      await this.notifications.notifyTicketChange(updatedView, {
        type: 'ticket_priority',
        title: `Priority changed on ticket #${updatedView.number}`,
        body: `Priority changed from ${before.priority} to ${updatedView.priority} for "${before.subject}".`,
        dedupeKey: `priority:${row.ticket_id}:${stampKey}`,
        excludeStaffIds,
      });
    }
    if (departmentChanged) {
      await this.notifications.notifyTicketChange(updatedView, {
        type: 'ticket_department',
        title: `Ticket #${updatedView.number} transferred`,
        body: `Ticket moved to ${departmentChanged} for "${before.subject}".`,
        dedupeKey: `department:${row.ticket_id}:${stampKey}`,
        excludeStaffIds,
      });
    }
    if ((slaIdChanged || dueChanged) && (updatedView.dueAt !== before.dueAt || updatedView.duedate !== before.duedate || String(updatedView.slaId) !== String(before.slaId))) {
      const explicitDueSet = Boolean(explicitDueChanged && updatedView.duedate);
      await this.notifications.notifyDeadlineChanged(updatedView, {
        dueAt: updatedView.dueAt || null,
        slaName: updatedView.slaName,
        explicitDue: explicitDueSet,
        audience: 'staff',
        excludeStaffIds,
        dedupeKey: `deadline:${row.ticket_id}:${stampKey}`,
      });
    }
    if (input.overdue !== undefined && input.overdue && !row.isoverdue) {
      await this.notifications.notifyTicketOverdue(row.ticket_id);
    }
    return { ticket: updatedView };
  }

  async banEmail(number: string, staffId?: number) {
    if (typeof staffId === 'number') await this.assertStaffTicketAccess(number, staffId);
    const { view } = await this.get(number);
    const email = view.requesterEmail.toLowerCase();
    if (!email) throw new NotFoundException('Ticket requester email was not found.');
    const key = 'banlist';
    const current = await this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_app_state', key } } });
    const banlist = parse(current?.value);
    const records: Array<{ id: string; email: string; reason: string }> = Array.isArray(banlist) ? banlist : [];
    const existing = records.find((item) => String(item.email || '').toLowerCase() === email);
    const entry = existing || { id: `ban-${randomUUID()}`, email, reason: `Banned from ticket #${view.number}` };
    if (!existing) records.push(entry);
    const value = JSON.stringify(records);
    await this.prisma.config.upsert({
      where: { namespace_key: { namespace: 'react_app_state', key } },
      create: { namespace: 'react_app_state', key, value },
      update: { value, updated: new Date() },
    });
    return { banned: true, email, reason: entry.reason };
  }

  async delete(number: string, actor: TicketDeleteActor) {
    if (!actor || !/^\d+$/.test(String(actor.staffId ?? '')) || Number(actor.staffId) <= 0) {
      throw new BadRequestException('Deleting a ticket requires an authenticated staff actor.');
    }
    await this.assertStaffTicketAccess(number, Number(actor.staffId));
    const row = await this.prisma.ticket.findFirst({ where: { OR: [{ number }, ...(/^\d+$/.test(number) ? [{ ticket_id: bi(number) }] : [])] } });
    if (!row) throw new NotFoundException('Ticket not found.');
    const [cdata, requesterEmailRow, requester, department, status] = await Promise.all([
      this.prisma.ticketCdata.findUnique({ where: { ticket_id: row.ticket_id } }),
      this.prisma.userEmail.findUnique({ where: { id: row.user_email_id } }),
      row.user_id > 0n ? this.prisma.user.findUnique({ where: { id: row.user_id } }) : null,
      row.dept_id > 0n ? this.prisma.department.findUnique({ where: { id: row.dept_id } }) : null,
      row.status_id > 0n ? this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } }) : null,
    ]);
    const deletedAt = new Date();
    const actorName = String(actor.name || '').replace(/\s+/g, ' ').trim() || `Staff #${String(actor.staffId)}`;
    const actorEmail = String(actor.email || '').trim() || 'unknown';
    const actorRole = String(actor.role || 'staff');
    const actorIp = String(actor.ipAddress || '').trim() || '127.0.0.1';
    const ticketNumber = String(row.number || row.ticket_id);
    const subject = String(cdata?.subject || '').replace(/\s+/g, ' ').trim() || '(no subject)';
    const requesterName = String(requester?.name || '').replace(/\s+/g, ' ').trim() || 'Unknown requester';
    const requesterEmail = String(requesterEmailRow?.address || '').trim() || 'unknown';
    const departmentName = String(department?.name || '').trim() || `Department #${String(row.dept_id)}`;
    const statusName = String(status?.name || status?.state || '').trim() || `Status #${String(row.status_id)}`;
    const priority = String(cdata?.priority || '').trim() || 'normal';
    await this.prisma.$transaction(async (tx) => {
      const thread = await tx.thread.findUnique({ where: { object_id_object_type: { object_id: row.ticket_id, object_type: 'T' } } });
      await tx.threadEvent.create({
        data: {
          thread_id: thread?.id || 0n,
          thread_type: 'T',
          event_id: 14n,
          staff_id: row.staff_id,
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username: actorName.slice(0, 64),
          timestamp: deletedAt,
        },
      });
      if (thread) {
        const entries = await tx.threadEntry.findMany({ where: { thread_id: thread.id }, select: { id: true } });
        const entryIds = entries.map((entry) => entry.id);
        const attachments = entryIds.length ? await tx.attachment.findMany({ where: { object_id: { in: entryIds } }, select: { file_id: true } }) : [];
        await tx.threadCollaborator.deleteMany({ where: { thread_id: Number(thread.id) } });
        if (entryIds.length) {
          await tx.attachment.deleteMany({ where: { object_id: { in: entryIds } } });
          await tx.threadEntry.deleteMany({ where: { thread_id: thread.id } });
        }
        await tx.thread.delete({ where: { id: thread.id } });
        for (const fileId of [...new Set(attachments.map((attachment) => attachment.file_id.toString()))].map((value) => BigInt(value))) {
          if (!(await tx.attachment.count({ where: { file_id: fileId } }))) {
            await tx.fileChunk.deleteMany({ where: { file_id: fileId } });
            await tx.file.deleteMany({ where: { id: fileId } });
          }
        }
      }
      // Remove every in-app notification that points at the deleted ticket so
      // no bell item can navigate to a missing record.
      await tx.notification.deleteMany({
        where: {
          OR: [
            { ticket_id: row.ticket_id },
            ...(row.number ? [{ ticket_id: null, ticket_number: row.number }] : []),
          ],
        },
      });
      await tx.task.deleteMany({ where: { object_id: row.ticket_id, object_type: 'T' } });
      await tx.ticket.updateMany({ where: { ticket_pid: row.ticket_id }, data: { ticket_pid: null } });
      await tx.ticketCdata.deleteMany({ where: { ticket_id: row.ticket_id } });
      await tx.ticket.delete({ where: { ticket_id: row.ticket_id } });
      // Immutable audit trail for ticket deletion. Written regardless of the
      // configured syslog threshold and protected from delete/purge endpoints.
      await tx.syslog.create({
        data: {
          log_type: SyslogLogTypeEnum.WARNING,
          title: `Ticket #${ticketNumber} deleted by ${actorName}`.slice(0, 255),
          log: [
            'Ticket deletion audit record (immutable)',
            `Deleted by: ${actorName} <${actorEmail}>`,
            `Staff ID: ${String(actor.staffId)}`,
            `Role: ${actorRole}`,
            `IP address: ${actorIp}`,
            `Deleted at: ${deletedAt.toISOString()}`,
            '',
            `Ticket ID: ${String(row.ticket_id)}`,
            `Ticket number: #${ticketNumber}`,
            `Subject: ${subject}`,
            `Requester: ${requesterName} <${requesterEmail}>`,
            `Department: ${departmentName}`,
            `Status: ${statusName}`,
            `Priority: ${priority}`,
            `Source: ${String(row.source)}`,
            `Assigned staff ID: ${String(row.staff_id || 0)}`,
            `Ticket created: ${row.created instanceof Date ? row.created.toISOString() : String(row.created)}`,
          ].join('\n'),
          logger: TICKET_DELETION_LOGGER,
          ip_address: actorIp.slice(0, 64),
          created: deletedAt,
          updated: deletedAt,
        },
      });
    });
    return { deleted: true };
  }

  async setCollaborators(number: string, raw: any[], staffId?: number) {
    if (typeof staffId === 'number') await this.assertStaffTicketAccess(number, staffId);
    const { row } = await this.get(number);
    const requester = (await this.prisma.userEmail.findUnique({ where: { id: row.user_email_id } }))?.address.toLowerCase() || '';
    const unique = new Map<string, { name: string; email: string; active: boolean }>();
    for (const person of Array.isArray(raw) ? raw : []) {
      const email = this.security.email(person?.email);
      if (!this.security.validEmail(email) || email === requester) continue;
      unique.set(email, { name: this.security.clean(person?.name, 128) || email, email, active: person?.active !== false });
    }
    const thread = await this.threadFor(row.ticket_id);
    const existingRows = await this.prisma.threadCollaborator.findMany({ where: { thread_id: Number(thread.id) } });
    const existingActive = new Set(
      existingRows.filter(item => Number(item.flags || 0) & 1).map(item => String(item.user_id)),
    );
    const addedUserIds: bigint[] = [];
    await this.prisma.$transaction(async tx => {
      await tx.threadCollaborator.deleteMany({ where: { thread_id: Number(thread.id) } });
      for (const person of unique.values()) {
        if (!person.active) continue;
        const userId = await this.ensureUser(person.name, person.email);
        if (!existingActive.has(String(userId))) addedUserIds.push(userId);
        await tx.threadCollaborator.create({ data: { thread_id: Number(thread.id), user_id: Number(userId), flags: 1, created: new Date(), updated: new Date() } });
      }
      await tx.ticket.update({ where: { ticket_id: row.ticket_id }, data: { updated: new Date() } });
    });
    if (addedUserIds.length) {
      const cdata = await this.prisma.ticketCdata.findUnique({ where: { ticket_id: row.ticket_id } });
      await this.notifications.notifyCollaboratorsAdded(
        { id: row.ticket_id, number: row.number, subject: cdata?.subject || '' },
        addedUserIds,
      );
    }
    return { collaborators: [...unique.values()] };
  }

  async setBranch(number: string, branchId: string, staffId?: number) {
    if (typeof staffId === 'number') {
      await this.assertStaffTicketAccess(number, staffId);
      const scope = await this.ticketScope(staffId);
      if (!scope.isAdmin) throw new ForbiddenException('Agents can only change the ticket status.');
    }
    const { row } = await this.get(number);
    const branch = branchId ? await this.prisma.branch.findFirst({ where: { id: bi(branchId), active: 1 } }) : null;
    if (branchId && !branch) throw new BadRequestException('Selected branch is unavailable.');
    const data = await this.prisma.ticketCdata.findUnique({ where: { ticket_id: row.ticket_id } });
    await this.prisma.$transaction([
      this.prisma.ticketCdata.update({ where: { ticket_id: row.ticket_id }, data: { branch_id: bi(branchId) } }),
      this.prisma.ticket.update({ where: { ticket_id: row.ticket_id }, data: { updated: new Date() } }),
    ]);
    return { ticket: await this.view(row) };
  }
}

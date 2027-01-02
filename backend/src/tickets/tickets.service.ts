import {
  Inject,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  UnauthorizedException,
} from "@nestjs/common";
import {
  createHash,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { PrismaService } from "../prisma/prisma.service";
import { ApiSecurityService } from "../common/api-security.service";
import { MailService } from "../mail/mail.service";
import { BUILTIN_TICKET_QUEUES } from "./queue-defaults";
import { SlaScheduleService } from "./sla-schedule.service";
import { NotificationsService } from "../notifications/notifications.service";
import { FiltersService } from "../admin/filters.service";
import { SyslogLogTypeEnum } from "@prisma/client";
import { TICKET_DELETION_LOGGER } from "../common/audit-log.constants";
import {
  assertDeptTicketPermission,
  assertGlobalTicketPermission,
  assertTicketPermission,
  loadTicketActor,
  ticketPermissionDenied,
  type TicketActor,
  type TicketPermission,
} from "./ticket-authorization";

type TicketDeleteActor = {
  staffId: number | bigint | string;
  name?: string | null;
  email?: string | null;
  role?: string | null;
  ipAddress?: string | null;
};

const bi = (v: unknown) => BigInt(String(v || 0));
const idOrZero = (v: unknown) =>
  /^\d+$/.test(String(v ?? "")) ? BigInt(String(v)) : 0n;
const parse = (s?: string | null) => {
  try {
    return JSON.parse(s || "{}");
  } catch {
    return {};
  }
};
function encodePassword(password: string) {
  const salt = randomBytes(16);
  return (
    "scrypt$" +
    salt.toString("base64url") +
    "$" +
    scryptSync(password, salt, 64).toString("base64url")
  );
}
const parseDueDate = (value: unknown) => {
  if (value === null || value === undefined || value === "") return null;
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date;
};

const TOPIC_FLAG_CUSTOM_NUMBERS = 0x0001;
const TICKET_FLAG_COMBINE_THREADS = 0x0001;
const TICKET_FLAG_SEPARATE_THREADS = 0x0002;
const TICKET_FLAG_LINKED = 0x0008;
const TICKET_FLAG_PARENT = 0x0010;
const THREAD_ENTRY_FLAG_CHILD = 0x0400n;
const THREAD_EVENT_CREATED = 1n;
const THREAD_EVENT_CLOSED = 2n;
const THREAD_EVENT_REOPENED = 3n;
const THREAD_EVENT_ASSIGNED = 4n;
const THREAD_EVENT_RELEASED = 5n;
const THREAD_EVENT_TRANSFERRED = 6n;
const THREAD_EVENT_REFERRED = 7n;
const THREAD_EVENT_OVERDUE = 8n;
const THREAD_EVENT_EDITED = 9n;
const THREAD_EVENT_MERGED = 13n;
const THREAD_EVENT_DELETED = 14n;
const THREAD_EVENT_LINKED = 15n;
const THREAD_EVENT_UNLINKED = 16n;

function sequenceDigitCount(format: string) {
  return (format.match(/(?<!\\)#/g) || []).length;
}

/**
 * Mirrors osTicket's Sequence::format(). Hash groups are replaced with digits
 * from the (left-padded) sequence value. Escaped hashes (\#) are literal.
 */
function formatSequenceNumber(format: string, value: string, padding = "0") {
  const source = format || "######";
  const groups = Array.from(source.matchAll(/(?<!\\)(#+)/g));
  const total = groups.reduce((sum, match) => sum + match[1].length, 0);
  const pad = padding || "0";
  let padded = String(value);
  while (padded.length < total) padded = pad + padded;

  let output = "";
  let start = 0;
  let offset = 0;
  for (const group of groups) {
    const index = group.index ?? 0;
    const size = group[1].length;
    output += source.slice(start, index).replace(/\\#/g, "#");
    output += padded.slice(offset, offset + size);
    start = index + size;
    offset += size;
  }
  if (padded.length > offset) output += padded.slice(offset);
  output += source.slice(start).replace(/\\#/g, "#");
  return output;
}

function randomSequenceNumber(digits: number) {
  let value = "";
  for (let index = 0; index < digits; index++) {
    value += String(
      index === 0
        ? 1 + Math.floor(Math.random() * 9)
        : Math.floor(Math.random() * 10),
    );
  }
  return BigInt(value || "0");
}

@Injectable()
export class TicketsService {
  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(ApiSecurityService) private security: ApiSecurityService,
    @Inject(MailService) private mail: MailService,
    @Inject(SlaScheduleService) private slaSchedule: SlaScheduleService,
    @Inject(NotificationsService) private notifications: NotificationsService,
    @Inject(FiltersService) private filters: FiltersService,
  ) {}

  private async relatedTicketSummary(row: any) {
    const [data, status, department, staff] = await Promise.all([
      this.prisma.ticketCdata.findUnique({
        where: { ticket_id: row.ticket_id },
        select: { subject: true, priority: true },
      }),
      this.prisma.ticketStatus.findUnique({
        where: { id: row.status_id },
        select: { name: true, state: true },
      }),
      row.dept_id
        ? this.prisma.department.findUnique({
            where: { id: row.dept_id },
            select: { name: true },
          })
        : Promise.resolve(null),
      row.staff_id
        ? this.prisma.staff.findUnique({
            where: { staff_id: Number(row.staff_id) },
            select: { firstname: true, lastname: true },
          })
        : Promise.resolve(null),
    ]);
    const rawState = String(
      status?.state || status?.name || "open",
    ).toLowerCase();
    const state = ["open", "pending", "closed"].includes(rawState)
      ? rawState
      : "open";
    return {
      id: String(row.ticket_id),
      number: row.number || String(row.ticket_id),
      subject: data?.subject || "(no subject)",
      status: state,
      statusName: status?.name || status?.state || "Open",
      priority: (data?.priority || "normal").toLowerCase(),
      department: department?.name || "",
      assignee: staff
        ? [staff.firstname, staff.lastname].filter(Boolean).join(" ")
        : "",
      createdAt: row.created.toISOString(),
    };
  }

  private async view(row: any) {
    const [data, userEmail, user, dept, topic, status, staff, team, thread, sla] =
      await Promise.all([
        this.prisma.ticketCdata.findUnique({
          where: { ticket_id: row.ticket_id },
        }),
        this.prisma.userEmail.findUnique({ where: { id: row.user_email_id } }),
        this.prisma.user.findUnique({ where: { id: row.user_id } }),
        this.prisma.department.findUnique({ where: { id: row.dept_id } }),
        this.prisma.helpTopic.findUnique({ where: { topic_id: row.topic_id } }),
        this.prisma.ticketStatus.findUnique({ where: { id: row.status_id } }),
        row.staff_id
          ? this.prisma.staff.findUnique({
              where: { staff_id: Number(row.staff_id) },
            })
          : null,
        Number(row.team_id) > 0
          ? this.prisma.team.findUnique({
              where: { team_id: BigInt(row.team_id) },
            })
          : null,
        this.prisma.thread.findUnique({
          where: {
            object_id_object_type: {
              object_id: row.ticket_id,
              object_type: "T",
            },
          },
        }),
        Number(row.sla_id) > 0
          ? this.prisma.sla.findUnique({ where: { id: Number(row.sla_id) } })
          : null,
      ]);
    const entries = thread
      ? await this.prisma.threadEntry.findMany({
          where: { thread_id: thread.id },
          orderBy: { created: "asc" },
        })
      : [];
    const entryStaffIds = Array.from(
      new Set(
        entries.map((e) => Number(e.staff_id || 0)).filter((id) => id > 0),
      ),
    );
    const entryUserIds = Array.from(
      new Set(
        entries.map((e) => Number(e.user_id || 0)).filter((id) => id > 0),
      ),
    );
    const [entryStaffRows, entryUserEmailRows, attachments] = await Promise.all(
      [
        entryStaffIds.length
          ? this.prisma.staff.findMany({
              where: { staff_id: { in: entryStaffIds } },
              select: { staff_id: true, email: true },
            })
          : Promise.resolve([]),
        entryUserIds.length
          ? this.prisma.userEmail.findMany({
              where: { user_id: { in: entryUserIds.map((id) => BigInt(id)) } },
              select: { user_id: true, address: true },
              orderBy: { id: "asc" },
            })
          : Promise.resolve([]),
        entries.length
          ? this.prisma.attachment.findMany({
              where: {
                object_id: { in: entries.map((entry) => entry.id) },
                type: "H",
              },
            })
          : Promise.resolve([]),
      ],
    );
    const entryStaffEmail = new Map<number, string>(
      entryStaffRows.map(
        (s: { staff_id: number; email: string | null }): [number, string] => [
          Number(s.staff_id),
          s.email || "",
        ],
      ),
    );
    const entryUserEmail = new Map<number, string>();
    for (const row of entryUserEmailRows as Array<{
      user_id: bigint;
      address: string;
    }>) {
      const key = Number(row.user_id);
      if (!entryUserEmail.has(key)) entryUserEmail.set(key, row.address || "");
    }
    const files = await Promise.all(
      attachments.map(async (a) => ({
        id: String(a.id),
        entryId: String(a.object_id),
        name: a.name || "",
        file: await this.prisma.file.findUnique({ where: { id: a.file_id } }),
      })),
    );
    const collaborators = thread
      ? await this.prisma.threadCollaborator.findMany({
          where: { thread_id: Number(thread.id) },
        })
      : [];
    const branch = data?.branch_id
      ? await this.prisma.branch.findUnique({ where: { id: data.branch_id } })
      : null;
    const threadExtra = parse(thread?.extra);
    const collaboratorViews = await Promise.all(
      collaborators.map(async (c) => {
        const email = await this.prisma.userEmail.findFirst({
          where: { user_id: bi(c.user_id) },
        });
        const userRow = email
          ? await this.prisma.user.findUnique({ where: { id: email.user_id } })
          : null;
        return {
          name: userRow?.name || email?.address || "",
          email: email?.address || "",
          active: Boolean(c.flags & 1),
          userId: String(c.user_id),
        };
      }),
    );
    const statusName = status?.name || status?.state || "Open";
    const rawState = String(
      status?.state || status?.name || "open",
    ).toLowerCase();
    const statusState = ["open", "pending", "closed"].includes(rawState)
      ? rawState
      : "open";
    const priorityName = (data?.priority || "normal").toLowerCase();
    const calculatedEstDue =
      Number(row.sla_id) > 0 &&
      sla &&
      Number(sla.flags) & 1 &&
      Number(sla.grace_period || 0) > 0
        ? await this.slaSchedule.estimateDueDate({
            slaId: row.sla_id,
            start: row.sla_start ?? row.created,
            departmentId: row.dept_id,
          })
        : null;
    const estDueAt = calculatedEstDue ?? row.est_duedate ?? null;
    const dueAt =
      row.duedate && estDueAt
        ? row.duedate.getTime() > estDueAt.getTime()
          ? row.duedate
          : estDueAt
        : row.duedate || estDueAt || null;
    const overdue =
      Boolean(row.isoverdue) ||
      (statusState !== "closed" &&
        Boolean(dueAt) &&
        dueAt.getTime() <= Date.now());
    const accessHash = parse(thread?.extra).accessHash;
    let lockInfo: any = null;
    if (row.lock_id && Number(row.lock_id) > 0) {
      const lock = await this.prisma.lock.findUnique({
        where: { lock_id: Number(row.lock_id) },
      });
      if (lock && (!lock.expire || lock.expire.getTime() > Date.now())) {
        const lockStaff = lock.staff_id
          ? await this.prisma.staff.findUnique({
              where: { staff_id: lock.staff_id },
            })
          : null;
        lockInfo = {
          lock_id: lock.lock_id,
          staff_id: lock.staff_id,
          staff_name: lockStaff
            ? [lockStaff.firstname, lockStaff.lastname]
                .filter(Boolean)
                .join(" ")
            : "",
          expire: lock.expire?.toISOString(),
        };
      }
    }
    const children = await this.prisma.ticket.findMany({
      where: { ticket_pid: row.ticket_id },
      orderBy: [{ sort: "asc" }, { ticket_id: "asc" }],
    });
    const linkedChildren = children.filter(
      (c) => (Number(c.flags || 0) & TICKET_FLAG_LINKED) !== 0,
    );
    const mergedChildren = children.filter(
      (c) => (Number(c.flags || 0) & TICKET_FLAG_LINKED) === 0,
    );
    const parentRow = row.ticket_pid
      ? await this.prisma.ticket.findUnique({
          where: { ticket_id: row.ticket_pid },
        })
      : null;
    const [linkedTickets, mergedTickets, parentSummary] = await Promise.all([
      Promise.all(linkedChildren.map((child) => this.relatedTicketSummary(child))),
      Promise.all(mergedChildren.map((child) => this.relatedTicketSummary(child))),
      parentRow ? this.relatedTicketSummary(parentRow) : Promise.resolve(null),
    ]);
    const parentId = row.ticket_pid ? String(row.ticket_pid) : null;
    const parentRelation = parentRow
      ? (Number(row.flags || 0) & TICKET_FLAG_LINKED) !== 0
        ? "linked"
        : "merged"
      : undefined;
    const linkedTicketIds = linkedChildren.map((c) => String(c.ticket_id));
    const mergedTicketIds = mergedChildren.map((c) => String(c.ticket_id));
    const referralEvents = thread
      ? await this.prisma.threadEvent.findMany({
          where: {
            thread_id: thread.id,
            event_id: THREAD_EVENT_REFERRED,
            annulled: 0,
          },
          orderBy: { timestamp: "desc" },
        })
      : [];
    const referrals = referralEvents
      .map((event) => {
        const payload = parse(event.data);
        return {
          id: String(event.id),
          targetType: String(payload.targetType || ""),
          targetId: String(payload.targetId || ""),
          targetName: String(payload.targetName || ""),
          by: event.username || "",
          at: event.timestamp.toISOString(),
        };
      })
      .filter((r) => r.targetType && r.targetId && r.targetName);
    const [lockConfig, allowClientReopen] = await Promise.all([
      this.getLockConfig(),
      this.security.getCoreBool("allow_client_reopen", true),
    ]);
    return {
      id: String(row.ticket_id),
      number: row.number || String(row.ticket_id),
      subject: data?.subject || "(no subject)",
      requesterName: user?.name || "",
      requesterEmail: userEmail?.address || "",
      requesterUserId: String(row.user_id || ""),
      status: statusState,
      statusId: status ? String(status.id) : "",
      statusName,
      priority: priorityName,
      department: dept?.name || "",
      departmentId: String(row.dept_id),
      topic: topic?.topic || "",
      topicId: String(row.topic_id),
      branchId: String(data?.branch_id || ""),
      branchName: branch?.name || "",
      assignee: staff
        ? [staff.firstname, staff.lastname].filter(Boolean).join(" ")
        : "",
      assigneeEmail: staff?.email || "",
      assigneeStaffId: String(row.staff_id || ""),
      teamId: Number(row.team_id) > 0 ? String(row.team_id) : "",
      teamName: team?.name || "",
      overdue,
      overdueAt: row.overdue_at ? row.overdue_at.toISOString() : undefined,
      createdAt: row.created.toISOString(),
      updatedAt: row.updated.toISOString(),
      collaborators: collaboratorViews,
      accessHash,
      fromEmail: threadExtra.fromEmail || "",
      collaboratorNotice: threadExtra.collaboratorNotice || "all",
      source: row.source || "WEB",
      employeeId: data?.employee_id || "",
      answered: Boolean(Number(row.isanswered || 0)),
      parentTicketId: parentId || undefined,
      parentTicket: parentSummary
        ? { ...parentSummary, relation: parentRelation }
        : undefined,
      mergedTicketIds,
      mergedTickets,
      linkedTicketIds,
      linkedTickets,
      referrals,
      lock: lockInfo,
      lockedBy: lockInfo?.staff_id ? String(lockInfo.staff_id) : undefined,
      lockedByName: lockInfo?.staff_name || undefined,
      lockExpires: lockInfo?.expire,
      lockMode: lockConfig.lockMode,
      autolockMinutes: lockConfig.autolockMinutes,
      allowClientReopen,
      dueAt: dueAt ? dueAt.toISOString() : undefined,
      duedate: row.duedate ? row.duedate.toISOString() : undefined,
      estDueAt: estDueAt ? estDueAt.toISOString() : undefined,
      slaStartedAt: (row.sla_start ?? row.created).toISOString(),
      slaId: String(row.sla_id || 0),
      slaName: sla?.name || "",
      messages: (() => {
        const mapped = entries.map((e) => {
          const attached = files.filter((f) => f.entryId === String(e.id));
          const staffIdNum = Number(e.staff_id || 0);
          const userIdNum = Number(e.user_id || 0);
          const authorEmail =
            staffIdNum > 0
              ? entryStaffEmail.get(staffIdNum) || ""
              : userIdNum > 0
                ? entryUserEmail.get(userIdNum) || ""
                : "";
          const editorId = e.editor ? String(e.editor) : "";
          const editorType = e.editor_type || "";
          const updatedAt = e.updated?.toISOString?.() || e.created.toISOString();
          const edited = Boolean(
            editorId &&
            e.updated &&
            e.created &&
            e.updated.getTime() > e.created.getTime(),
          );
          const entryExtra = parse(e.extra);
          const mergeInfo = entryExtra?.merge && typeof entryExtra.merge === "object" ? entryExtra.merge : null;
          const isMergedChildEntry = (BigInt(e.flags || 0) & THREAD_ENTRY_FLAG_CHILD) !== 0n;
          const inferredMerged =
            !mergeInfo &&
            !isMergedChildEntry &&
            mergedChildren.length > 0 &&
            thread?.created &&
            e.created &&
            e.created.getTime() < thread.created.getTime();
            const isCollabMsg =
              e.type === "M" &&
              userIdNum > 0 &&
              userIdNum !== Number(row.user_id) &&
              collaborators.some((c) => Number(c.user_id) === userIdNum);
            const parsedRecipients = parse(e.recipients);
          return {
            id: String(e.id),
            author: e.poster,
            authorEmail,
            kind:
              e.type === "R"
                ? "agent"
                : e.type === "N"
                  ? "note"
                  : isCollabMsg
                    ? "collaborator"
                    : "client",
            type: e.type,
            internal: e.type === "N",
            body: e.body,
            attachments: attached.map((f) => f.name),
            attachmentFiles: attached.map((f) => ({ id: f.id, name: f.name })),
            recipients: Array.isArray(parsedRecipients)
              ? parsedRecipients
              : parsedRecipients?.list || [],
            createdAt: e.created.toISOString(),
            updatedAt,
            editorId,
            editorType,
            edited,
            mergedTicketNumber: mergeInfo?.ticketNumber ? String(mergeInfo.ticketNumber) : undefined,
            mergedTicketId: mergeInfo?.ticketId ? String(mergeInfo.ticketId) : undefined,
            mergedFromChild: isMergedChildEntry || Boolean(mergeInfo) || inferredMerged,
          };
        });
        const knownMergedNumbers = new Set(mapped.map((m) => m.mergedTicketNumber).filter(Boolean));
        const fallbackNumbers = mergedChildren
          .map((c) => String((c).number || (c).ticket_id || ""))
          .filter((n) => n && !knownMergedNumbers.has(n));
        const fallback = fallbackNumbers.length === 1 ? fallbackNumbers[0] : undefined;
        return mapped.map((m) => {
          if (m.mergedTicketNumber || !m.mergedFromChild) return m;
          return { ...m, mergedTicketNumber: fallback || m.mergedTicketNumber };
        });
      })(),
    };
  }

  async listApi(staffId?: number) {
    let rows = await this.prisma.ticket.findMany({
      orderBy: { updated: "desc" },
      take: 1000,
    });
    let notificationTicketIds = new Set<string>();
    if (typeof staffId === "number") {
      const notifications = await this.prisma.notification.findMany({
        where: {
          recipient_type: "staff",
          recipient_id: BigInt(staffId),
          OR: [
            { ticket_id: { not: null } },
            { ticket_number: { not: null } },
          ],
        },
        select: { ticket_id: true, ticket_number: true },
      });
      notificationTicketIds = new Set(
        notifications
          .flatMap((notification) => [
            notification.ticket_id ? `id:${notification.ticket_id}` : '',
            notification.ticket_number ? `number:${notification.ticket_number}` : '',
          ])
          .filter(Boolean),
      );
      const presentIds = new Set(rows.map((row) => `id:${row.ticket_id}`));
      const missingNotificationIds = [...notificationTicketIds]
        .filter((key) => key.startsWith('id:') && !presentIds.has(key))
        .map((key) => BigInt(key.slice(3)));
      if (missingNotificationIds.length) {
        const notifiedTickets = await this.prisma.ticket.findMany({
          where: { ticket_id: { in: missingNotificationIds } },
        });
        rows.push(...notifiedTickets);
      }
      const scope = await this.ticketScope(staffId);
      if (!scope.isSuperadmin) {
        rows = rows.filter((row) => {
          if (
            notificationTicketIds.has(`id:${row.ticket_id}`) ||
            notificationTicketIds.has(`number:${row.number || ''}`)
          ) return true;
          if (scope.isAdmin) {
            return (
              scope.deptIds.has(Number(row.dept_id)) ||
              (Number(row.team_id) !== 0 && scope.teamIds.has(Number(row.team_id)))
            );
          }
          const mine =
            Number(row.staff_id) === scope.staffId ||
            (Number(row.team_id) !== 0 &&
              scope.teamIds.has(Number(row.team_id)));
          if (scope.assignedOnly) return mine;
          // Agents see tickets related to them, plus unassigned tickets in their
          // department that they can claim. Tickets outside their jurisdiction
          // (including other departments / unrelated help topics) are hidden.
          return (
            mine ||
            (Number(row.staff_id) === 0 &&
              scope.deptIds.has(Number(row.dept_id)))
          );
        });
      }
    }
    return Promise.all(
      rows.map(async (t) => {
        const v = await this.view(t);
        const { accessHash, ...safe } = v;
        return safe;
      }),
    );
  }

  private async ticketScope(staffId: number) {
    const staff = await this.prisma.staff.findUnique({
      where: { staff_id: staffId },
    });
    if (!staff || !Number(staff.isactive))
      throw new UnauthorizedException("Active staff session required.");
    const isSuperadmin = Boolean(Number(staff.issuperadmin));
    const isAdmin = isSuperadmin || Boolean(Number(staff.isadmin));
    const deptAccess = await this.prisma.staffDeptAccess.findMany({
      where: { staff_id: staffId },
    });
    const teamMembers = await this.prisma.teamMember.findMany({
      where: { staff_id: BigInt(staffId) },
    });
    // Administrators are fixed to the department assigned by the superadmin.
    const deptIds = isAdmin
      ? new Set<number>([Number(staff.dept_id)].filter(Boolean))
      : new Set<number>(
          [
            Number(staff.dept_id),
            ...deptAccess.map((access) => Number(access.dept_id)),
          ].filter(Boolean),
        );
    const teamIds = new Set<number>(
      teamMembers.map((member) => Number(member.team_id)),
    );
    // Administrators see every ticket in their department, even when the
    // account has the agent-only assigned-tickets preference set.
    return {
      isSuperadmin,
      isAdmin,
      deptIds,
      teamIds,
      assignedOnly: !isAdmin && Boolean(Number(staff.assigned_only)),
      staffId,
    };
  }

  async assertStaffTicketAccess(number: string, staffId: number) {
    const { row } = await this.get(number);
    // Merged child tickets follow the parent ticket's department/permissions.
    const accessRow = await this.effectivePermissionTicket(row);
    const scope = await this.ticketScope(staffId);
    if (scope.isSuperadmin) return row;

    const inDept = scope.deptIds.has(Number(accessRow.dept_id));
    const throwTransferredOrDenied = async () => {
      if (!inDept) {
        const dept = Number(accessRow.dept_id) > 0
          ? await this.prisma.department.findUnique({
              where: { id: accessRow.dept_id },
              select: { name: true },
            })
          : null;
        throw new ForbiddenException(
          dept?.name
            ? `This ticket has been transferred to the ${dept.name} department. You no longer have authorization to access it.`
            : "This ticket has been transferred to another department. You no longer have authorization to access it.",
        );
      }
      throw new ForbiddenException(
        "This ticket is assigned to another agent. You do not have authorization to access it.",
      );
    };

    if (scope.isAdmin) {
      const inTeam = Number(accessRow.team_id) !== 0 && scope.teamIds.has(Number(accessRow.team_id));
      if (!inDept && !inTeam) {
        await throwTransferredOrDenied();
      }
      return row;
    }
    const mine =
      Number(accessRow.staff_id) === scope.staffId ||
      (Number(accessRow.team_id) !== 0 && scope.teamIds.has(Number(accessRow.team_id)));
    const allowed = scope.assignedOnly
      ? mine
      : mine || (Number(accessRow.staff_id) === 0 && inDept);
    if (!allowed) {
      await throwTransferredOrDenied();
    }
    return row;
  }

  private async ticketActor(staffId: number): Promise<TicketActor> {
    return loadTicketActor(this.prisma, staffId);
  }

  private async assertStaffTicketPermission(
    number: string,
    staffId: number,
    permission: TicketPermission,
    action: string,
  ) {
    // Role/permission is checked before the action is carried out.
    const actor = await this.ticketActor(staffId);
    const row = await this.assertStaffTicketAccess(number, staffId);
    const effective = await this.effectivePermissionTicket(row);
    assertTicketPermission(actor, effective, permission, action);
    return { row, actor, effective };
  }

  private async effectivePermissionTicket(row: any) {
    // Merged child tickets inherit permissions from their parent ticket.
    if (row?.ticket_pid && (Number(row.flags || 0) & TICKET_FLAG_LINKED) === 0) {
      const parent = await this.prisma.ticket.findUnique({
        where: { ticket_id: row.ticket_pid },
      });
      if (parent) return parent;
    }
    return row;
  }

  async queueDefinitions() {
    const [queues, columns, sorts, links, sortLinks, saved, bucketCountCfg] = await Promise.all(
      [
        this.prisma.queue.findMany({
          orderBy: [{ sort: "asc" }, { title: "asc" }],
        }),
        this.prisma.queueColumn.findMany({
          orderBy: [{ sort: "asc" }, { id: "asc" }],
        }),
        this.prisma.queueSort.findMany({
          orderBy: [{ sort: "asc" }, { id: "asc" }],
        }),
        this.prisma.queueColumns.findMany({
          orderBy: [{ queue_id: "asc" }, { sort: "asc" }],
        }),
        this.prisma.queueSorts.findMany({
          orderBy: [{ queue_id: "asc" }, { sort: "asc" }],
        }),
        this.prisma.config.findMany({
          where: { namespace: "react_app_state", key: "queues" },
        }),
        this.prisma.config.findUnique({
          where: { namespace_key: { namespace: "core", key: "queue_bucket_counts" } },
        }),
      ],
    );
    const queueBucketCounts = bucketCountCfg
      ? !["0", "false", "off", "no"].includes(String(bucketCountCfg.value ?? "").trim().toLowerCase())
      : true;
    let custom: any[] = [];
    try {
      custom = JSON.parse(saved[0]?.value || "[]");
    } catch {
      /* Ignore malformed optional app queue settings. */
    }
    const builtinQueues = BUILTIN_TICKET_QUEUES.map((queue) => ({
      id: queue.id,
      title: queue.title,
      parentId: queue.parentId,
      filter: queue.filter,
      root: queue.root,
      sort: queue.sort,
      flags: queue.flags,
      staffId: "0",
      builtin: true,
      columns: queue.columns.map((column, index) => ({
        id: `${queue.id}-${column.path}`,
        heading: column.label,
        field: column.path,
        width: String(column.width || ""),
        sort: index + 1,
      })),
      sorting: [
        {
          id: `${queue.id}-sort`,
          name: queue.sortBy.field,
          field: queue.sortBy.field,
          sort: 0,
          direction: queue.sortBy.direction,
        },
      ],
    }));
    return {
      queues: [
        ...builtinQueues,
        ...queues.map((queue) => ({
          id: String(queue.id),
          title: queue.title || "Untitled queue",
          parentId: String(queue.parent_id || ""),
          filter: queue.filter || "",
          root: queue.root || "",
          sort: Number(queue.sort),
          flags: Number(queue.flags || 0),
          staffId: String(queue.staff_id || 0),
          columns: links
            .filter((link) => link.queue_id === queue.id)
            .map((link) => {
              const column = columns.find((item) => item.id === link.column_id);
              return (
                column && {
                  id: String(column.id),
                  heading: column.heading || column.name || "",
                  field: column.name || "",
                  width: column.width || "",
                  sort: Number(link.sort),
                }
              );
            })
            .filter(Boolean),
          sorting: sortLinks
            .filter((link) => link.queue_id === queue.id)
            .map((link) => {
              const sort = sorts.find((item) => item.id === link.sort_id);
              return (
                sort && {
                  id: String(sort.id),
                  name: sort.name || "",
                  field: sort.field || "",
                  sort: Number(link.sort),
                }
              );
            })
            .filter(Boolean),
        })),
      ],
      customQueues: Array.isArray(custom) ? custom : [],
      queueBucketCounts,
    };
  }

  async advancedSearch(input: any) {
    const q = String(input.q || "").trim();
    const filters =
      input.filters && typeof input.filters === "object" ? input.filters : {};
    const rows = await this.prisma.ticket.findMany({
      orderBy: { updated: "desc" },
    });
    const matched: any[] = [];
    const keyword = q.toLocaleLowerCase();
    const entriesCache = new Map<string, string>();
    for (const row of rows) {
      const v = await this.view(row);
      const values: Record<string, string> = {
        number: v.number,
        subject: v.subject,
        status: v.status,
        priority: v.priority,
        department: v.department,
        topic: v.topic,
        requester: v.requesterName,
        email: v.requesterEmail,
        assignee: v.assignee || "",
        source: String((row as any).source || ""),
        created: v.createdAt.slice(0, 10),
        updated: v.updatedAt.slice(0, 10),
      };
      let ok =
        !keyword ||
        Object.values(values).some((x) =>
          x.toLocaleLowerCase().includes(keyword),
        );
      if (keyword && !ok) {
        const thread = await this.prisma.thread.findUnique({
          where: {
            object_id_object_type: {
              object_id: row.ticket_id,
              object_type: "T",
            },
          },
        });
        if (thread) {
          let content = entriesCache.get(String(row.ticket_id));
          if (content === undefined) {
            content = (
              await this.prisma.threadEntry.findMany({
                where: { thread_id: thread.id },
                select: { body: true, title: true },
              })
            )
              .map((e) => `${e.title || ""} ${e.body}`)
              .join(" ")
              .toLocaleLowerCase();
            entriesCache.set(String(row.ticket_id), content);
          }
          ok = content.includes(keyword);
        }
      }
      for (const [field, expected] of Object.entries(filters)) {
        if (expected === "" || expected == null) continue;
        const actual = values[field];
        if (
          ["createdFrom", "createdTo", "updatedFrom", "updatedTo"].includes(
            field,
          )
        ) {
          const dateField = field.startsWith("created") ? "created" : "updated";
          if (
            field.endsWith("From")
              ? values[dateField] < String(expected)
              : values[dateField] > String(expected)
          ) {
            ok = false;
            break;
          }
        } else if (
          actual == null ||
          !actual
            .toLocaleLowerCase()
            .includes(String(expected).toLocaleLowerCase())
        ) {
          ok = false;
          break;
        }
      }
      if (ok) matched.push(v);
    }
    return matched;
  }

  async listForClient(email: string, userId?: string) {
    const addresses = await this.prisma.userEmail.findMany({
      where: { user_id: userId ? bi(userId) : undefined },
    });
    const threadIds = await this.prisma.threadCollaborator.findMany({
      where: {
        user_id: { in: addresses.map((a) => Number(a.user_id)) },
        flags: { not: 0 },
      },
    });
    const thread = await this.prisma.thread.findMany({
      where: {
        id: { in: threadIds.map((c) => bi(c.thread_id)) },
        object_type: "T",
      },
    });
    const rows = await this.prisma.ticket.findMany({
      where: {
        OR: [
          { user_id: userId ? bi(userId) : undefined },
          { user_email_id: { in: addresses.map((a) => a.id) } },
          { ticket_id: { in: thread.map((t) => t.object_id) } },
        ],
      },
      orderBy: { updated: "desc" },
      take: 500,
    });
    return Promise.all(
      rows.map(async (t) => {
        const v = await this.view(t);
        const { accessHash, requesterEmail, ...safe } = v;
        return safe;
      }),
    );
  }

  async getForClient(ticketNumber: string, userId: string) {
    const { row, view } = await this.get(ticketNumber);
    // Verify the authenticated client owns or collaborates on this ticket
    const userEmails = await this.prisma.userEmail.findMany({
      where: { user_id: bi(userId) },
    });
    const emailAddresses = userEmails.map((e) => e.address.toLowerCase());
    const isRequester = emailAddresses.includes(
      view.requesterEmail.toLowerCase(),
    );
    let isCollaborator = false;
    if (!isRequester) {
      const thread = await this.prisma.thread.findUnique({
        where: {
          object_id_object_type: { object_id: row.ticket_id, object_type: "T" },
        },
      });
      if (thread) {
        const collaborators = await this.prisma.threadCollaborator.findMany({
          where: {
            thread_id: Number(thread.id),
            user_id: Number(userId),
            flags: { not: 0 },
          },
        });
        isCollaborator = collaborators.length > 0;
      }
    }
    if (!isRequester && !isCollaborator) {
      throw new UnauthorizedException("You do not have access to this ticket.");
    }
    const { accessHash, requesterEmail, ...safe } = view;
    return {
      ticket: safe,
      messages: safe.messages
        .filter((m) => !m.internal)
        .map((m) => ({ ...m, ticketNumber: safe.number })),
    };
  }

  async getAttachment(
    number: string,
    attachmentId: string,
    includeInternal = false,
  ) {
    const { row } = await this.get(number);
    const thread = await this.threadFor(row.ticket_id);
    const entries = await this.prisma.threadEntry.findMany({
      where: {
        thread_id: thread.id,
        ...(includeInternal ? {} : { type: { not: "N" } }),
      },
      select: { id: true },
    });
    const scope = {
      object_id: { in: entries.map((e) => e.id) },
      type: "H" as const,
    };
    const attachment = attachmentId.startsWith("name:")
      ? await this.prisma.attachment.findFirst({
          where: { ...scope, name: attachmentId.slice(5) },
        })
      : await this.prisma.attachment.findFirst({
          where: { ...scope, id: bi(attachmentId) },
        });
    if (!attachment) throw new NotFoundException("Attachment not found.");
    const file = await this.prisma.file.findUnique({
      where: { id: attachment.file_id },
    });
    if (!file) throw new NotFoundException("Attachment not found.");
    const chunks = await this.prisma.fileChunk.findMany({
      where: { file_id: file.id },
      orderBy: { chunk_id: "asc" },
    });
    return {
      name: attachment.name || file.name,
      type: file.type || "application/octet-stream",
      data: Buffer.concat(chunks.map((chunk) => Buffer.from(chunk.filedata))),
    };
  }

  async get(number: string) {
    const row = await this.prisma.ticket.findFirst({
      where: {
        OR: [
          { number },
          ...(/^\d+$/.test(number) ? [{ ticket_id: bi(number) }] : []),
        ],
      },
    });
    if (!row) throw new NotFoundException("Ticket not found.");
    return { row, view: await this.view(row) };
  }

  private async threadFor(ticketId: bigint) {
    return this.prisma.thread.upsert({
      where: {
        object_id_object_type: { object_id: ticketId, object_type: "T" },
      },
      create: { object_id: ticketId, object_type: "T", created: new Date() },
      update: {},
    });
  }

  private async ensureReopenedStatus() {
    const existing = await this.prisma.ticketStatus.findFirst({
      where: { name: { equals: "Reopened", mode: "insensitive" } },
    });
    if (existing) return existing;
    const last = await this.prisma.ticketStatus.findFirst({
      orderBy: [{ sort: "desc" }, { id: "desc" }],
      select: { sort: true },
    });
    const now = new Date();
    try {
      return await this.prisma.ticketStatus.create({
        data: {
          name: "Reopened",
          state: "open",
          mode: 3,
          flags: 0,
          sort: BigInt(Number(last?.sort || 0) + 1),
          properties: JSON.stringify({
            reopenable: true,
            description: "Reopened tickets.",
          }),
          created: now,
          updated: now,
        },
      });
    } catch {
      return this.prisma.ticketStatus.findFirst({
        where: { name: { equals: "Reopened", mode: "insensitive" } },
      });
    }
  }

  private async ensurePendingStatus() {
    const existing = await this.prisma.ticketStatus.findFirst({
      where: {
        OR: [
          { name: { equals: "Pending", mode: "insensitive" } },
          { state: { equals: "pending", mode: "insensitive" } },
        ],
      },
    });
    if (existing) return existing;
    const last = await this.prisma.ticketStatus.findFirst({
      orderBy: [{ sort: "desc" }, { id: "desc" }],
      select: { sort: true },
    });
    const now = new Date();
    try {
      return await this.prisma.ticketStatus.create({
        data: {
          name: "Pending",
          state: "pending",
          mode: 3,
          flags: 0,
          sort: BigInt(Number(last?.sort || 0) + 1),
          properties: JSON.stringify({ description: "Pending tickets." }),
          created: now,
          updated: now,
        },
      });
    } catch {
      return this.prisma.ticketStatus.findFirst({
        where: {
          OR: [
            { name: { equals: "Pending", mode: "insensitive" } },
            { state: { equals: "pending", mode: "insensitive" } },
          ],
        },
      });
    }
  }

  private async ensureResolvedStatus() {
    const existing = await this.prisma.ticketStatus.findFirst({
      where: {
        OR: [
          { name: { equals: "Resolved", mode: "insensitive" } },
          { state: { equals: "closed", mode: "insensitive" } },
        ],
      },
      orderBy: [{ sort: "asc" }, { id: "asc" }],
    });
    if (existing) return existing;
    const last = await this.prisma.ticketStatus.findFirst({
      orderBy: [{ sort: "desc" }, { id: "desc" }],
      select: { sort: true },
    });
    const now = new Date();
    try {
      return await this.prisma.ticketStatus.create({
        data: {
          name: "Resolved",
          state: "closed",
          mode: 3,
          flags: 0,
          sort: BigInt(Number(last?.sort || 0) + 1),
          properties: JSON.stringify({
            reopenable: true,
            description: "Resolved tickets.",
          }),
          created: now,
          updated: now,
        },
      });
    } catch {
      return this.prisma.ticketStatus.findFirst({
        where: {
          OR: [
            { name: { equals: "Resolved", mode: "insensitive" } },
            { state: { equals: "closed", mode: "insensitive" } },
          ],
        },
        orderBy: [{ sort: "asc" }, { id: "asc" }],
      });
    }
  }

  private async resolveStatus(statusId: unknown, statusValue: unknown) {
    const rawId =
      statusId !== undefined && statusId !== null ? String(statusId) : "";
    const value = String(statusValue ?? "").trim();
    if (rawId && /^\d+$/.test(rawId)) {
      const status = await this.prisma.ticketStatus.findUnique({
        where: { id: BigInt(rawId) },
      });
      if (!status)
        throw new BadRequestException("Choose a valid ticket status.");
      return status;
    }
    if (!value) throw new BadRequestException("Choose a valid ticket status.");
    const byName = await this.prisma.ticketStatus.findFirst({
      where: { name: { equals: value, mode: "insensitive" } },
    });
    if (byName) return byName;
    if (
      value.toLowerCase() === "reopened" ||
      value.toLowerCase() === "reopen"
    ) {
      const reopened = await this.ensureReopenedStatus();
      if (reopened) return reopened;
    }
    if (value.toLowerCase() === "pending") {
      const pending = await this.ensurePendingStatus();
      if (pending) return pending;
    }
    if (
      value.toLowerCase() === "resolved" ||
      value.toLowerCase() === "resolve"
    ) {
      const resolved = await this.ensureResolvedStatus();
      if (resolved) return resolved;
    }
    const byState = await this.prisma.ticketStatus.findFirst({
      where: { state: { equals: value, mode: "insensitive" } },
      orderBy: [{ sort: "asc" }, { id: "asc" }],
    });
    if (!byState)
      throw new BadRequestException("Choose a valid ticket status.");
    return byState;
  }

  async getForStaff(number: string, staffId?: number) {
    if (typeof staffId === "number")
      await this.assertStaffTicketAccess(number, staffId);
    const { view } = await this.get(number);
    const { accessHash: _accessHash, ...ticket } = view;
    return {
      ticket,
      messages: ticket.messages.map((message) => ({
        ...message,
        ticketNumber: ticket.number,
      })),
    };
  }

  async merge(
    primaryNumber: string,
    secondaryInput: string | string[],
    staffId: number,
    staffName: string,
    options: {
      participants?: "all" | "user";
      mergeType?: "combine" | "separate" | "0" | "1";
      deleteChild?: boolean;
      moveTasks?: boolean;
      childStatusId?: string;
      parentStatusId?: string;
    } = {},
  ) {
    // Role/permission is checked first for every action.
    const actor = await this.ticketActor(staffId);
    const { row: primary } = await this.get(primaryNumber);
    const primaryEffective = await this.effectivePermissionTicket(primary);
    assertTicketPermission(actor, primaryEffective, "ticket.merge", "merge tickets");

    const secondaryNumbers = (Array.isArray(secondaryInput) ? secondaryInput : [secondaryInput])
      .flatMap((value) => String(value || "").split(/[,\s]+/))
      .map((value) => value.trim())
      .filter(Boolean);
    if (!secondaryNumbers.length) {
      throw new BadRequestException("Select a ticket number to merge.");
    }

    const participants = options.participants === "user" ? "user" : "all";
    const mergeTypeRaw = String(options.mergeType ?? "combine").toLowerCase();
    const mergeType = mergeTypeRaw === "1" || mergeTypeRaw === "separate" ? "separate" : "combine";
    const deleteChild = Boolean(options.deleteChild);
    const moveTasks = Boolean(options.moveTasks || deleteChild);

    if ((Number(primary.flags || 0) & TICKET_FLAG_LINKED) === 0 && primary.ticket_pid) {
      throw new ConflictException(
        "Ticket #" + primary.number + " is a merged child and cannot receive another merge.",
      );
    }
    if ((Number(primary.flags || 0) & TICKET_FLAG_LINKED) !== 0 && primary.ticket_pid) {
      throw new ConflictException("A linked ticket cannot be the merge parent. Unlink it first.");
    }

    const children: any[] = [];
    const seen = new Set<string>([String(primary.ticket_id)]);
    for (const secondaryNumber of secondaryNumbers) {
      const { row: secondary } = await this.get(secondaryNumber);
      const secondaryEffective = await this.effectivePermissionTicket(secondary);
      assertTicketPermission(actor, secondaryEffective, "ticket.merge", "merge tickets");
      if (deleteChild) {
        assertTicketPermission(actor, secondaryEffective, "ticket.delete", "delete merged child tickets");
      }
      if (seen.has(String(secondary.ticket_id))) {
        throw new BadRequestException("Select a different ticket number to merge.");
      }
      seen.add(String(secondary.ticket_id));
      if (secondary.ticket_pid) {
        throw new ConflictException(
          "Ticket #" + secondary.number + " is already linked or merged into another ticket.",
        );
      }
      if ((Number(secondary.flags || 0) & TICKET_FLAG_PARENT) !== 0) {
        const childCount = await this.prisma.ticket.count({ where: { ticket_pid: secondary.ticket_id } });
        if (childCount) {
          throw new ConflictException(
            "Unmerge or unlink the child tickets of #" + secondary.number + " first.",
          );
        }
      }
      children.push(secondary);
    }

    const now = new Date();
    const closed = await this.prisma.ticketStatus.findFirst({
      where: { state: { equals: "closed", mode: "insensitive" } },
      orderBy: [{ sort: "asc" }, { id: "asc" }],
    });
    const primaryThread = await this.threadFor(primary.ticket_id);
    const primaryUserEmail = primary.user_email_id
      ? await this.prisma.userEmail.findUnique({ where: { id: primary.user_email_id } })
      : null;
    const primaryUserId = Number(primary.user_id || 0);

    const mergedChildren: any[] = [];
    for (const secondary of children) {
      const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
        const secondaryThread = await tx.thread.findUnique({
          where: {
            object_id_object_type: {
              object_id: secondary.ticket_id,
              object_type: "T",
            },
          },
        });

        const movedTaskIds = moveTasks
          ? (await tx.task.findMany({ where: { object_id: secondary.ticket_id, object_type: "T" }, select: { id: true } })).map((t) => String(t.id))
          : [];

        if (secondaryThread) {
          const entries = await tx.threadEntry.findMany({
            where: { thread_id: secondaryThread.id },
            select: { id: true, extra: true, flags: true },
          });
          const movedEntryIds = entries.map((e) => String(e.id));
          const movedEventIds = (await tx.threadEvent.findMany({ where: { thread_id: secondaryThread.id }, select: { id: true } })).map((e) => String(e.id));

          // Snapshot for unmerge/undo.
          const threadExtra = parse(secondaryThread.extra);
          threadExtra.mergeSnapshot = {
            parentTicketId: String(primary.ticket_id),
            parentTicketNumber: String(primary.number || primary.ticket_id),
            childTicketId: String(secondary.ticket_id),
            childTicketNumber: String(secondary.number || secondary.ticket_id),
            mergeType,
            participants,
            moveTasks,
            deleteChild,
            movedTaskIds,
            movedEntryIds,
            movedEventIds,
            childThreadId: String(secondaryThread.id),
            parentThreadId: String(primaryThread.id),
            previous: {
              status_id: String(secondary.status_id || 0),
              closed: secondary.closed ? secondary.closed.toISOString() : null,
              isoverdue: Number(secondary.isoverdue || 0),
              overdue_at: secondary.overdue_at ? secondary.overdue_at.toISOString() : null,
              flags: String(secondary.flags || 0),
              duedate: secondary.duedate ? secondary.duedate.toISOString() : null,
              est_duedate: secondary.est_duedate ? secondary.est_duedate.toISOString() : null,
            },
            mergedAt: now.toISOString(),
          };
          threadExtra.mergedInto = {
            ticketId: String(primary.ticket_id),
            ticketNumber: String(primary.number || primary.ticket_id),
            type: mergeType,
          };
          await tx.thread.update({ where: { id: secondaryThread.id }, data: { extra: JSON.stringify(threadExtra) } });

          for (const entry of entries) {
            const extra = parse(entry.extra);
            extra.merge = {
              ticketId: String(secondary.ticket_id),
              ticketNumber: String(secondary.number || secondary.ticket_id),
              parentTicketId: String(primary.ticket_id),
              parentTicketNumber: String(primary.number || primary.ticket_id),
              type: mergeType,
            };
            await tx.threadEntry.update({
              where: { id: entry.id },
              data: {
                thread_id: primaryThread.id,
                flags: BigInt(entry.flags || 0) | THREAD_ENTRY_FLAG_CHILD,
                extra: JSON.stringify(extra),
              },
            });
          }
          await tx.threadEvent.updateMany({
            where: { thread_id: secondaryThread.id },
            data: { thread_id: primaryThread.id },
          });

          // Copy collaborators to parent (osTicket: user + optionally collaborators).
          const secondaryCollaborators = await tx.threadCollaborator.findMany({
            where: { thread_id: Number(secondaryThread.id) },
          });
          const toCopy = [...secondaryCollaborators];
          if (Number(secondary.user_id || 0) > 0) {
            toCopy.push({
              id: 0,
              flags: 1,
              thread_id: Number(secondaryThread.id),
              user_id: Number(secondary.user_id),
              role: "M",
              created: now,
              updated: now,
            } as any);
          }
          for (const collaborator of toCopy) {
            if (participants !== "all" && Number(collaborator.user_id) !== Number(secondary.user_id || 0)) {
              // "User only" keeps only ticket owner.
              if (Number(collaborator.user_id) !== Number(secondary.user_id || 0)) continue;
            }
            if (!collaborator.user_id) continue;
            if (Number(collaborator.user_id) === primaryUserId) continue;
            const collabEmail = await tx.userEmail.findFirst({ where: { user_id: BigInt(collaborator.user_id) } });
            if (primaryUserEmail?.address && collabEmail?.address && primaryUserEmail.address.toLowerCase() === collabEmail.address.toLowerCase()) {
              continue;
            }
            const existing = await tx.threadCollaborator.findFirst({
              where: {
                thread_id: Number(primaryThread.id),
                user_id: collaborator.user_id,
              },
            });
            if (!existing) {
              await tx.threadCollaborator.create({
                data: {
                  thread_id: Number(primaryThread.id),
                  user_id: collaborator.user_id,
                  flags: Number(collaborator.flags || 1) || 1,
                  role: collaborator.role || "M",
                  created: collaborator.created || now,
                  updated: now,
                },
              });
            }
          }
        }

        // Move child tasks to parent when requested.
        if (moveTasks && movedTaskIds.length) {
          await tx.task.updateMany({
            where: { id: { in: movedTaskIds.map((id) => BigInt(id)) } },
            data: { object_id: primary.ticket_id, updated: now },
          });
        }

        const mergeFlag = mergeType === "separate" ? TICKET_FLAG_SEPARATE_THREADS : TICKET_FLAG_COMBINE_THREADS;
        const childFlags =
          (BigInt(Number(secondary.flags || 0)) & ~BigInt(TICKET_FLAG_LINKED | TICKET_FLAG_PARENT | TICKET_FLAG_COMBINE_THREADS | TICKET_FLAG_SEPARATE_THREADS)) |
          BigInt(mergeFlag);
        const parentFlags =
          (BigInt(Number(primary.flags || 0)) & ~BigInt(TICKET_FLAG_LINKED)) |
          BigInt(TICKET_FLAG_PARENT | mergeFlag);

        await tx.ticket.update({
          where: { ticket_id: secondary.ticket_id },
          data: {
            ticket_pid: primary.ticket_id,
            flags: childFlags,
            ...(closed ? { status_id: closed.id } : {}),
            closed: now,
            isoverdue: 0,
            overdue_at: null,
            updated: now,
          },
        });
        await tx.ticket.update({
          where: { ticket_id: primary.ticket_id },
          data: { flags: parentFlags, updated: now },
        });

        const dataForParent = JSON.stringify({
          ticket: "Ticket #" + (secondary.number || secondary.ticket_id),
          id: String(secondary.ticket_id),
          type: mergeType,
        });
        const dataForChild = JSON.stringify({
          ticket: "Ticket #" + (primary.number || primary.ticket_id),
          id: String(primary.ticket_id),
          type: mergeType,
        });

        await tx.threadEvent.create({
          data: {
            thread_id: primaryThread.id,
            thread_type: "T",
            event_id: THREAD_EVENT_MERGED,
            staff_id: BigInt(staffId || 0),
            team_id: primary.team_id,
            dept_id: primary.dept_id,
            topic_id: primary.topic_id,
            username: staffName || actor.name || "SYSTEM",
            uid: BigInt(staffId || 0),
            uid_type: "S",
            data: dataForParent.slice(0, 1024),
            timestamp: now,
          },
        });
        if (secondaryThread) {
          await tx.threadEvent.create({
            data: {
              thread_id: secondaryThread.id,
              thread_type: "T",
              event_id: THREAD_EVENT_MERGED,
              staff_id: BigInt(staffId || 0),
              team_id: secondary.team_id,
              dept_id: secondary.dept_id,
              topic_id: secondary.topic_id,
              username: staffName || actor.name || "SYSTEM",
              uid: BigInt(staffId || 0),
              uid_type: "S",
              data: dataForChild.slice(0, 1024),
              timestamp: now,
            },
          });
        }

        // Cross-department merge: refer parent to child department (no ticket.refer permission required).
        if (Number(primary.dept_id || 0) !== Number(secondary.dept_id || 0) && Number(secondary.dept_id || 0) > 0) {
          const dept = await tx.department.findUnique({ where: { id: secondary.dept_id } });
          const deptName = dept?.name || `Department #${String(secondary.dept_id)}`;
          const referralData = JSON.stringify({
            targetType: "department",
            targetId: String(secondary.dept_id),
            targetName: deptName,
            source: "merge",
            fromTicketId: String(secondary.ticket_id),
            fromTicketNumber: String(secondary.number || secondary.ticket_id),
          });
          await tx.threadEvent.create({
            data: {
              thread_id: primaryThread.id,
              thread_type: "T",
              event_id: THREAD_EVENT_REFERRED,
              staff_id: BigInt(staffId || 0),
              team_id: primary.team_id,
              dept_id: primary.dept_id,
              topic_id: primary.topic_id,
              data: referralData.slice(0, 1024),
              username: staffName || actor.name || "SYSTEM",
              uid: BigInt(staffId || 0),
              uid_type: "S",
              timestamp: now,
            },
          });
        }

        if (deleteChild) {
          // Entries/events were moved to parent; delete remaining child shell safely.
          if (secondaryThread) {
            await tx.threadCollaborator.deleteMany({ where: { thread_id: Number(secondaryThread.id) } });
            // Any leftover entries/attachments would be unexpected after move; keep cleanup defensive.
            const leftoverEntries = await tx.threadEntry.findMany({ where: { thread_id: secondaryThread.id }, select: { id: true } });
            const leftoverIds = leftoverEntries.map((e) => e.id);
            if (leftoverIds.length) {
              const atts = await tx.attachment.findMany({ where: { object_id: { in: leftoverIds } }, select: { file_id: true } });
              await tx.attachment.deleteMany({ where: { object_id: { in: leftoverIds } } });
              await tx.threadEntry.deleteMany({ where: { id: { in: leftoverIds } } });
              for (const fileId of [...new Set(atts.map((a) => a.file_id.toString()))].map((v) => BigInt(v))) {
                if (!(await tx.attachment.count({ where: { file_id: fileId } }))) {
                  await tx.fileChunk.deleteMany({ where: { file_id: fileId } });
                  await tx.file.deleteMany({ where: { id: fileId } });
                }
              }
            }
            await tx.threadEvent.deleteMany({ where: { thread_id: secondaryThread.id } });
            await tx.thread.deleteMany({ where: { id: secondaryThread.id } });
          }
          await tx.notification.deleteMany({
            where: {
              OR: [
                { ticket_id: secondary.ticket_id },
                ...(secondary.number ? [{ ticket_id: null, ticket_number: secondary.number }] : []),
              ],
            },
          });
          await tx.task.deleteMany({ where: { object_id: secondary.ticket_id, object_type: "T" } });
          await tx.ticketCdata.deleteMany({ where: { ticket_id: secondary.ticket_id } });
          await tx.ticket.delete({ where: { ticket_id: secondary.ticket_id } });
        }
      });

      const childRow = deleteChild
        ? null
        : await this.prisma.ticket.findUnique({ where: { ticket_id: secondary.ticket_id } });
      if (childRow) mergedChildren.push(childRow);
    }

    const parent = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: primary.ticket_id },
    });
    const mergedViews = await Promise.all(mergedChildren.map((child) => this.view(child)));
    return {
      ticket: await this.view(parent),
      merged: mergedViews[0] || null,
      mergedTickets: mergedViews,
      deletedChild: deleteChild,
      mergeType,
      participants,
    };
  }

  async unmerge(
    primaryNumber: string,
    secondaryNumber: string,
    staffId: number,
    staffName: string,
  ) {
    // Role/permission check first for every action.
    const actor = await this.ticketActor(staffId);
    const { row: primary } = await this.get(primaryNumber);
    const { row: secondary } = await this.get(secondaryNumber);
    const primaryEffective = await this.effectivePermissionTicket(primary);
    const secondaryEffective = await this.effectivePermissionTicket(secondary);
    assertTicketPermission(actor, primaryEffective, "ticket.merge", "unmerge tickets");
    assertTicketPermission(actor, secondaryEffective, "ticket.merge", "unmerge tickets");

    const isMergedChild = secondary.ticket_pid && String(secondary.ticket_pid) === String(primary.ticket_id) && (Number(secondary.flags || 0) & TICKET_FLAG_LINKED) === 0;
    if (!isMergedChild) {
      throw new ConflictException("That ticket is not a merged child of this ticket.");
    }

    const primaryThread = await this.threadFor(primary.ticket_id);
    const secondaryThread = await this.prisma.thread.findUnique({
      where: { object_id_object_type: { object_id: secondary.ticket_id, object_type: "T" } },
    });
    if (!secondaryThread) {
      throw new ConflictException("Cannot unmerge because the child thread record is missing.");
    }
    const threadExtra = parse(secondaryThread.extra);
    const snapshot = threadExtra.mergeSnapshot || {};
    const movedTaskIds: string[] = Array.isArray(snapshot.movedTaskIds) ? snapshot.movedTaskIds.map((v: any) => String(v)) : [];
    const movedEntryIds: string[] = Array.isArray(snapshot.movedEntryIds) ? snapshot.movedEntryIds.map((v: any) => String(v)) : [];
    const movedEventIds: string[] = Array.isArray(snapshot.movedEventIds) ? snapshot.movedEventIds.map((v: any) => String(v)) : [];
    const now = new Date();

    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      // Move merged entries back to child thread.
      const mergedEntries = await tx.threadEntry.findMany({ where: { thread_id: primaryThread.id } });
      for (const entry of mergedEntries) {
        const extra = parse(entry.extra);
        const merge = extra?.merge;
        const belongs = (merge && String(merge.ticketId || "") === String(secondary.ticket_id)) || movedEntryIds.includes(String(entry.id));
        if (!belongs) continue;
        if (extra && extra.merge) delete extra.merge;
        await tx.threadEntry.update({
          where: { id: entry.id },
          data: {
            thread_id: secondaryThread.id,
            flags: BigInt(entry.flags || 0) & ~THREAD_ENTRY_FLAG_CHILD,
            extra: Object.keys(extra || {}).length ? JSON.stringify(extra) : null,
          },
        });
      }

      // Move events back when we know IDs (best effort).
      if (movedEventIds.length) {
        await tx.threadEvent.updateMany({
          where: { id: { in: movedEventIds.map((id) => BigInt(id)) } },
          data: { thread_id: secondaryThread.id },
        });
      }

      // Undo task moves.
      if (movedTaskIds.length) {
        await tx.task.updateMany({
          where: { id: { in: movedTaskIds.map((id) => BigInt(id)) } },
          data: { object_id: secondary.ticket_id, updated: now },
        });
      } else if (snapshot.moveTasks) {
        // Fallback for incomplete snapshots: move tasks currently on parent that were not original? skip unsafe.
      }

      const previous = snapshot.previous || {};
      const prevFlags = previous.flags !== undefined ? BigInt(String(previous.flags)) : (BigInt(Number(secondary.flags || 0)) & ~BigInt(TICKET_FLAG_COMBINE_THREADS | TICKET_FLAG_SEPARATE_THREADS));
      await tx.ticket.update({
        where: { ticket_id: secondary.ticket_id },
        data: {
          ticket_pid: null,
          flags: prevFlags & ~BigInt(TICKET_FLAG_LINKED),
          status_id: previous.status_id ? BigInt(String(previous.status_id)) : secondary.status_id,
          closed: previous.closed ? new Date(previous.closed) : null,
          isoverdue: previous.isoverdue ? 1 : 0,
          overdue_at: previous.overdue_at ? new Date(previous.overdue_at) : null,
          updated: now,
        },
      });

      const remaining = await tx.ticket.count({ where: { ticket_pid: primary.ticket_id } });
      if (!remaining) {
        await tx.ticket.update({
          where: { ticket_id: primary.ticket_id },
          data: {
            flags: BigInt(Number(primary.flags || 0)) & ~BigInt(TICKET_FLAG_PARENT | TICKET_FLAG_COMBINE_THREADS | TICKET_FLAG_SEPARATE_THREADS),
            updated: now,
          },
        });
      } else {
        await tx.ticket.update({ where: { ticket_id: primary.ticket_id }, data: { updated: now } });
      }

      // Clear snapshot.
      delete threadExtra.mergeSnapshot;
      delete threadExtra.mergedInto;
      await tx.thread.update({ where: { id: secondaryThread.id }, data: { extra: JSON.stringify(threadExtra) } });

      const dataForParent = JSON.stringify({ ticket: "Ticket #" + (secondary.number || secondary.ticket_id), id: String(secondary.ticket_id), action: "unmerged" });
      const dataForChild = JSON.stringify({ ticket: "Ticket #" + (primary.number || primary.ticket_id), id: String(primary.ticket_id), action: "unmerged" });
      await tx.threadEvent.create({ data: { thread_id: primaryThread.id, thread_type: "T", event_id: THREAD_EVENT_UNLINKED, staff_id: BigInt(staffId || 0), team_id: primary.team_id, dept_id: primary.dept_id, topic_id: primary.topic_id, username: staffName || actor.name || "SYSTEM", uid: BigInt(staffId || 0), uid_type: "S", data: dataForParent.slice(0, 1024), timestamp: now } });
      await tx.threadEvent.create({ data: { thread_id: secondaryThread.id, thread_type: "T", event_id: THREAD_EVENT_UNLINKED, staff_id: BigInt(staffId || 0), team_id: secondary.team_id, dept_id: secondary.dept_id, topic_id: secondary.topic_id, username: staffName || actor.name || "SYSTEM", uid: BigInt(staffId || 0), uid_type: "S", data: dataForChild.slice(0, 1024), timestamp: now } });
    });

    const parent = await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: primary.ticket_id } });
    const child = await this.prisma.ticket.findUniqueOrThrow({ where: { ticket_id: secondary.ticket_id } });
    return { ticket: await this.view(parent), unmerged: await this.view(child) };
  }

  async link(
    primaryNumber: string,
    secondaryNumber: string,
    staffId: number,
    staffName: string,
  ) {
    const { row: primary, actor } = await this.assertStaffTicketPermission(
      primaryNumber,
      staffId,
      "ticket.link",
      "link tickets",
    );
    const { row: secondary } = await this.assertStaffTicketPermission(
      secondaryNumber,
      staffId,
      "ticket.link",
      "link tickets",
    );
    if (primary.ticket_id === secondary.ticket_id)
      throw new BadRequestException("Select a different ticket to link.");
    if (secondary.ticket_pid)
      throw new ConflictException(
        "Ticket #" +
          secondary.number +
          " is already linked or merged into another ticket.",
      );
    if (primary.ticket_pid)
      throw new ConflictException(
        "A linked or merged ticket cannot receive another link.",
      );
    const now = new Date();
    const primaryThread = await this.threadFor(primary.ticket_id);
    const secondaryThread = await this.threadFor(secondary.ticket_id);
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.ticket.update({
        where: { ticket_id: secondary.ticket_id },
        data: {
          ticket_pid: primary.ticket_id,
          flags:
            (BigInt(Number(secondary.flags || 0)) &
              ~BigInt(0x0001 | 0x0002 | 0x0010)) |
            BigInt(TICKET_FLAG_LINKED),
          updated: now,
        },
      });
      await tx.ticket.update({
        where: { ticket_id: primary.ticket_id },
        data: {
          flags:
            BigInt(Number(primary.flags || 0)) |
            BigInt(TICKET_FLAG_LINKED | TICKET_FLAG_PARENT),
          updated: now,
        },
      });
      const dataForParent = JSON.stringify({
        ticket: "Ticket #" + secondary.number,
        id: String(secondary.ticket_id),
      });
      const dataForChild = JSON.stringify({
        ticket: "Ticket #" + primary.number,
        id: String(primary.ticket_id),
      });
      await tx.threadEvent.create({
        data: {
          thread_id: primaryThread.id,
          thread_type: "T",
          event_id: THREAD_EVENT_LINKED,
          staff_id: BigInt(staffId || 0),
          team_id: primary.team_id,
          dept_id: primary.dept_id,
          topic_id: primary.topic_id,
          username: staffName || actor.name || "SYSTEM",
          uid: BigInt(staffId || 0),
          uid_type: "S",
          data: dataForParent.slice(0, 1024),
          timestamp: now,
        },
      });
      await tx.threadEvent.create({
        data: {
          thread_id: secondaryThread.id,
          thread_type: "T",
          event_id: THREAD_EVENT_LINKED,
          staff_id: BigInt(staffId || 0),
          team_id: secondary.team_id,
          dept_id: secondary.dept_id,
          topic_id: secondary.topic_id,
          username: staffName || actor.name || "SYSTEM",
          uid: BigInt(staffId || 0),
          uid_type: "S",
          data: dataForChild.slice(0, 1024),
          timestamp: now,
        },
      });
    });
    const parent = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: primary.ticket_id },
    });
    const child = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: secondary.ticket_id },
    });
    return { ticket: await this.view(parent), linked: await this.view(child) };
  }

  async unlink(
    primaryNumber: string,
    staffId: number,
    staffName: string,
    secondaryNumber?: string,
  ) {
    const { row: primary, actor } = await this.assertStaffTicketPermission(
      primaryNumber,
      staffId,
      "ticket.link",
      "unlink tickets",
    );
    const now = new Date();
    const primaryThread = await this.threadFor(primary.ticket_id);

    // If this ticket is a child, unlink it from its parent.
    const parentForChild = primary.ticket_pid
      ? await this.prisma.ticket.findUnique({
          where: { ticket_id: primary.ticket_pid },
        })
      : null;
    const unlinkParent =
      primary.ticket_pid &&
      (!secondaryNumber ||
        String(primary.ticket_pid) === String(secondaryNumber) ||
        (parentForChild &&
          String(parentForChild.number || "") === String(secondaryNumber)));
    if (unlinkParent) {
      const isMergedChild = (Number(primary.flags || 0) & TICKET_FLAG_LINKED) === 0;
      if (isMergedChild) {
        throw new ConflictException("Merged tickets cannot be unmerged. Delete the child ticket instead.");
      }
      const parent = parentForChild;
      if (!parent) throw new NotFoundException("Parent ticket not found.");
      await this.assertStaffTicketPermission(
        String(parent.number || parent.ticket_id),
        staffId,
        "ticket.link",
        "unlink tickets",
      );
      const parentThread = await this.threadFor(parent.ticket_id);
      const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
        await tx.ticket.update({
          where: { ticket_id: primary.ticket_id },
          data: {
            ticket_pid: null,
            sort: 1n,
            flags:
              BigInt(Number(primary.flags || 0)) & ~BigInt(TICKET_FLAG_LINKED),
            updated: now,
          },
        });
        const remaining = await tx.ticket.count({
          where: { ticket_pid: parent.ticket_id },
        });
        if (!remaining) {
          await tx.ticket.update({
            where: { ticket_id: parent.ticket_id },
            data: {
              flags:
                BigInt(Number(parent.flags || 0)) &
                ~BigInt(TICKET_FLAG_LINKED | TICKET_FLAG_PARENT),
              updated: now,
            },
          });
        } else {
          await tx.ticket.update({
            where: { ticket_id: parent.ticket_id },
            data: { updated: now },
          });
        }
        const dataForParent = JSON.stringify({
          ticket: "Ticket #" + primary.number,
          id: String(primary.ticket_id),
        });
        const dataForChild = JSON.stringify({
          ticket: "Ticket #" + parent.number,
          id: String(parent.ticket_id),
        });
        await tx.threadEvent.create({
          data: {
            thread_id: parentThread.id,
            thread_type: "T",
            event_id: THREAD_EVENT_UNLINKED,
            staff_id: BigInt(staffId || 0),
            team_id: parent.team_id,
            dept_id: parent.dept_id,
            topic_id: parent.topic_id,
            username: staffName || actor.name || "SYSTEM",
            uid: BigInt(staffId || 0),
            uid_type: "S",
            data: dataForParent.slice(0, 1024),
            timestamp: now,
          },
        });
        await tx.threadEvent.create({
          data: {
            thread_id: primaryThread.id,
            thread_type: "T",
            event_id: THREAD_EVENT_UNLINKED,
            staff_id: BigInt(staffId || 0),
            team_id: primary.team_id,
            dept_id: primary.dept_id,
            topic_id: primary.topic_id,
            username: staffName || actor.name || "SYSTEM",
            uid: BigInt(staffId || 0),
            uid_type: "S",
            data: dataForChild.slice(0, 1024),
            timestamp: now,
          },
        });
      });
      const refreshed = await this.prisma.ticket.findUniqueOrThrow({
        where: { ticket_id: primary.ticket_id },
      });
      return { ticket: await this.view(refreshed) };
    }

    // Otherwise unlink children from this parent.
    const children = await this.prisma.ticket.findMany({
      where: {
        ticket_pid: primary.ticket_id,
        ...(secondaryNumber
          ? {
              OR: [
                { number: secondaryNumber },
                ...(/^\d+$/.test(secondaryNumber)
                  ? [{ ticket_id: BigInt(secondaryNumber) }]
                  : []),
              ],
            }
          : {}),
      },
    });
    if (!children.length)
      throw new NotFoundException("No linked ticket found to unlink.");
    if (children.some((child) => (Number(child.flags || 0) & TICKET_FLAG_LINKED) === 0)) {
      throw new ConflictException("Merged tickets cannot be unmerged. Delete the child ticket instead.");
    }
    for (const child of children) {
      await this.assertStaffTicketPermission(
        String(child.number || child.ticket_id),
        staffId,
        "ticket.link",
        "unlink tickets",
      );
    }
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      for (const child of children) {
        const childThread = await this.threadFor(child.ticket_id);
        await tx.ticket.update({
          where: { ticket_id: child.ticket_id },
          data: {
            ticket_pid: null,
            sort: 1n,
            flags:
              BigInt(Number(child.flags || 0)) & ~BigInt(TICKET_FLAG_LINKED),
            updated: now,
          },
        });
        const dataForParent = JSON.stringify({
          ticket: "Ticket #" + child.number,
          id: String(child.ticket_id),
        });
        const dataForChild = JSON.stringify({
          ticket: "Ticket #" + primary.number,
          id: String(primary.ticket_id),
        });
        await tx.threadEvent.create({
          data: {
            thread_id: primaryThread.id,
            thread_type: "T",
            event_id: THREAD_EVENT_UNLINKED,
            staff_id: BigInt(staffId || 0),
            team_id: primary.team_id,
            dept_id: primary.dept_id,
            topic_id: primary.topic_id,
            username: staffName || actor.name || "SYSTEM",
            uid: BigInt(staffId || 0),
            uid_type: "S",
            data: dataForParent.slice(0, 1024),
            timestamp: now,
          },
        });
        await tx.threadEvent.create({
          data: {
            thread_id: childThread.id,
            thread_type: "T",
            event_id: THREAD_EVENT_UNLINKED,
            staff_id: BigInt(staffId || 0),
            team_id: child.team_id,
            dept_id: child.dept_id,
            topic_id: child.topic_id,
            username: staffName || actor.name || "SYSTEM",
            uid: BigInt(staffId || 0),
            uid_type: "S",
            data: dataForChild.slice(0, 1024),
            timestamp: now,
          },
        });
      }
      const remaining = await tx.ticket.count({
        where: { ticket_pid: primary.ticket_id },
      });
      await tx.ticket.update({
        where: { ticket_id: primary.ticket_id },
        data: {
          flags: remaining
            ? BigInt(Number(primary.flags || 0))
            : BigInt(Number(primary.flags || 0)) &
              ~BigInt(TICKET_FLAG_LINKED | TICKET_FLAG_PARENT),
          updated: now,
        },
      });
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: primary.ticket_id },
    });
    return { ticket: await this.view(refreshed) };
  }

  async refer(number: string, staffId: number, body: any) {
    const { row, actor } = await this.assertStaffTicketPermission(
      number,
      staffId,
      "ticket.refer",
      "refer this ticket",
    );
    const targetTypeRaw = String(body?.targetType || "").toLowerCase();
    const targetType = targetTypeRaw === "dept" ? "department" : targetTypeRaw;
    const targetId = String(body?.targetId || "").trim();
    if (
      !["staff", "team", "department"].includes(targetType) ||
      !targetId ||
      !/^\d+$/.test(targetId)
    ) {
      throw new BadRequestException("Choose a valid referral target.");
    }
    let targetName = "";
    if (targetType === "staff") {
      const staff = await this.prisma.staff.findUnique({
        where: { staff_id: Number(targetId) },
      });
      if (!staff || !Number(staff.isactive))
        throw new BadRequestException(
          "Choose an active staff member to refer.",
        );
      if (BigInt(String(staff.staff_id)) === row.staff_id)
        throw new BadRequestException(
          "This staff member is already assigned to the ticket.",
        );
      targetName =
        [staff.firstname, staff.lastname].filter(Boolean).join(" ") ||
        staff.username ||
        `Staff #${staff.staff_id}`;
    } else if (targetType === "team") {
      const team = await this.prisma.team.findUnique({
        where: { team_id: BigInt(targetId) },
      });
      if (!team) throw new BadRequestException("Choose a valid team to refer.");
      if (BigInt(String(team.team_id)) === row.team_id)
        throw new BadRequestException(
          "This team is already assigned to the ticket.",
        );
      targetName = team.name || `Team #${targetId}`;
    } else {
      const dept = await this.prisma.department.findUnique({
        where: { id: BigInt(targetId) },
      });
      if (!dept)
        throw new BadRequestException("Choose a valid department to refer.");
      if (BigInt(String(dept.id)) === row.dept_id)
        throw new BadRequestException(
          "The ticket is already in this department.",
        );
      targetName = dept.name || `Department #${targetId}`;
    }
    const thread = await this.threadFor(row.ticket_id);
    const now = new Date();
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: "T",
          event_id: THREAD_EVENT_REFERRED,
          staff_id: BigInt(staffId),
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username: actor.name || "SYSTEM",
          uid: BigInt(staffId),
          uid_type: "S",
          data: JSON.stringify({ targetType, targetId, targetName }).slice(
            0,
            1024,
          ),
          timestamp: now,
        },
      });
      await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: { updated: now },
      });
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: row.ticket_id },
    });
    const refreshedView = await this.view(refreshed);
    if (targetType === "team") {
      await this.notifications.notifyTicketAssignedToTeam(refreshedView, {
        teamId: targetId,
        teamName: targetName,
        excludeStaffIds: [staffId],
        actorName: actor.name || "Support",
        dedupeKey: `ticket-refer-team:${row.ticket_id}:${targetId}:${now.getTime()}`,
      });
    }
    return { ticket: refreshedView };
  }

  async updateThreadEntry(
    number: string,
    messageId: string,
    staffId: number,
    body: string,
  ) {
    const { row, actor } = await this.assertStaffTicketPermission(
      number,
      staffId,
      "thread.edit",
      "edit this thread entry",
    );
    const cleanBody = this.security.clean(body, 20000);
    if (!cleanBody) throw new BadRequestException("Message body is required.");
    if (!/^\d+$/.test(String(messageId)))
      throw new BadRequestException("Choose a valid message.");
    const thread = await this.threadFor(row.ticket_id);
    const entry = await this.prisma.threadEntry.findUnique({
      where: { id: BigInt(messageId) },
    });
    if (!entry || entry.thread_id !== thread.id)
      throw new NotFoundException("Thread entry not found.");
    // Only the staff member who wrote an entry may edit it. Client,
    // collaborator, and other agents' entries remain read-only.
    if (Number(entry.staff_id || 0) !== staffId) {
      throw new ForbiddenException(
        "You can only edit messages you wrote yourself.",
      );
    }
    const now = new Date();
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.threadEntry.update({
        where: { id: entry.id },
        data: {
          body: cleanBody,
          editor: BigInt(staffId),
          editor_type: "S",
          updated: now,
        },
      });
      await tx.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: "T",
          event_id: THREAD_EVENT_EDITED,
          staff_id: BigInt(staffId),
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username: actor.name || "SYSTEM",
          uid: BigInt(staffId),
          uid_type: "S",
          data: JSON.stringify({ entryId: String(entry.id) }).slice(0, 1024),
          timestamp: now,
        },
      });
      await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: { updated: now },
      });
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: row.ticket_id },
    });
    const refreshedView = await this.view(refreshed);
    return { ticket: refreshedView };
  }

  private async getLockConfig() {
    const [autolockMinutes, rawMode] = await Promise.all([
      this.security.getCoreInt("autolock_minutes", 3, true),
      this.security.getCoreInt("ticket_lock", 2, true),
    ]);
    const lockMode = autolockMinutes <= 0
      ? 0
      : rawMode === 0 || rawMode === 1 || rawMode === 2
        ? rawMode
        : 2;
    return { autolockMinutes: Math.max(0, autolockMinutes), lockMode };
  }

  async reopenByClient(
    number: string,
    client: { id?: string; email: string; name?: string },
  ) {
    const { row, view } = await this.get(number);
    if (view.requesterEmail.toLowerCase() !== client.email.toLowerCase()) {
      throw new ForbiddenException("Only the ticket requester can reopen this ticket.");
    }
    const allowClientReopen = await this.security.getCoreBool(
      "allow_client_reopen",
      true,
    );
    if (!allowClientReopen) {
      throw new ForbiddenException("Clients are not allowed to reopen closed tickets.");
    }
    if (view.status !== "closed") {
      return { ticket: view };
    }
    const open =
      (await this.prisma.ticketStatus.findFirst({
        where: { name: { equals: "Reopened", mode: "insensitive" } },
      })) ||
      (await this.prisma.ticketStatus.findFirst({
        where: { state: { equals: "open", mode: "insensitive" } },
        orderBy: [{ sort: "asc" }, { id: "asc" }],
      }));
    if (!open) {
      throw new BadRequestException("No open ticket status is configured.");
    }
    const timestamp = new Date();
    const thread = await this.threadFor(row.ticket_id);
    const refreshed = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: {
          status_id: open.id,
          reopened: timestamp,
          closed: null,
          isanswered: 0,
          updated: timestamp,
        },
      });
      await tx.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: "T",
          event_id: 3n, // reopened
          staff_id: row.staff_id || 0n,
          team_id: row.team_id || 0n,
          dept_id: row.dept_id || 0n,
          topic_id: row.topic_id || 0n,
          username: client.name || view.requesterName || client.email,
          uid: client.id && /^\d+$/.test(client.id) ? BigInt(client.id) : row.user_id || 0n,
          uid_type: "U",
          timestamp,
        },
      });
      return updated;
    });
    return { ticket: await this.view(refreshed) };
  }

  async acquireLock(number: string, staffId: number) {
    await this.assertStaffTicketAccess(number, staffId);
    const { row } = await this.get(number);
    const staff = await this.prisma.staff.findUnique({
      where: { staff_id: staffId },
    });
    if (!staff) throw new ForbiddenException("Active staff account required.");
    const { autolockMinutes, lockMode } = await this.getLockConfig();
    if (autolockMinutes <= 0 || lockMode === 0) {
      return {
        acquired: false,
        disabled: true,
        lockMode: 0,
        autolockMinutes: 0,
        ticket: await this.view(row),
      };
    }
    const now = new Date();
    const existing = row.lock_id
      ? await this.prisma.lock.findUnique({
          where: { lock_id: Number(row.lock_id) },
        })
      : null;
    if (
      existing?.expire &&
      existing.expire.getTime() > now.getTime() &&
      existing.staff_id !== staffId
    ) {
      const owner = existing.staff_id
        ? await this.prisma.staff.findUnique({
            where: { staff_id: existing.staff_id },
          })
        : null;
      throw new ConflictException(
        "This ticket is locked by " +
          ([owner?.firstname, owner?.lastname].filter(Boolean).join(" ") ||
            "another agent") +
          ".",
      );
    }
    const expire = new Date(now.getTime() + autolockMinutes * 60 * 1000);
    const code = randomBytes(8).toString("hex");
    const lock = await this.prisma.$transaction(async (tx) => {
      const saved = existing
        ? await tx.lock.update({
            where: { lock_id: existing.lock_id },
            data: { staff_id: staffId, expire, code },
          })
        : await tx.lock.create({
            data: { staff_id: staffId, expire, code, created: now },
          });
      await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: { lock_id: BigInt(saved.lock_id), updated: now },
      });
      return saved;
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: row.ticket_id },
    });
    return {
      acquired: true,
      lockMode,
      autolockMinutes,
      ticket: await this.view(refreshed),
      lock: { id: String(lock.lock_id), code, expiresAt: expire.toISOString() },
    };
  }

  async releaseLock(number: string, staffId: number, isAdmin = false) {
    await this.assertStaffTicketAccess(number, staffId);
    const { row } = await this.get(number);
    if (!row.lock_id) return { released: false, ticket: await this.view(row) };
    const lock = await this.prisma.lock.findUnique({
      where: { lock_id: Number(row.lock_id) },
    });
    if (lock && lock.staff_id !== staffId && !isAdmin)
      throw new ForbiddenException("This ticket is locked by another agent.");
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: { lock_id: 0n },
      });
      if (lock) await tx.lock.delete({ where: { lock_id: lock.lock_id } });
    });
    const refreshed = await this.prisma.ticket.findUniqueOrThrow({
      where: { ticket_id: row.ticket_id },
    });
    return { released: true, ticket: await this.view(refreshed) };
  }

  private async topicTicketNumber(topic: any) {
    if (!topic || !(Number(topic.flags || 0) & TOPIC_FLAG_CUSTOM_NUMBERS))
      return null;
    const format = String(topic.number_format || "######");
    const digits = Math.max(6, sequenceDigitCount(format));
    let sequence: any = null;
    if (Number(topic.sequence_id || 0) > 0) {
      sequence = await this.prisma.sequence.findUnique({
        where: { id: BigInt(String(topic.sequence_id)) },
      });
    }
    for (let attempt = 0; attempt < 50; attempt++) {
      let value: bigint;
      let padding = "0";
      if (sequence) {
        value = sequence.next;
        const increment = BigInt(sequence.increment || 1);
        await this.prisma.sequence.update({
          where: { id: sequence.id },
          data: { next: value + increment, updated: new Date() },
        });
        padding = sequence.padding || "0";
        sequence = { ...sequence, next: value + increment };
      } else {
        value = randomSequenceNumber(digits);
      }
      const candidate = formatSequenceNumber(format, value.toString(), padding);
      if (candidate.length > 20)
        throw new BadRequestException(
          "The generated ticket number is longer than the 20 character limit.",
        );
      const duplicate = await this.prisma.ticket.findUnique({
        where: { number: candidate },
        select: { ticket_id: true },
      });
      if (!duplicate) return candidate;
    }
    return this.generateSixDigitTicketNumber();
  }

  private async generateSixDigitTicketNumber(): Promise<string> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const candidate = String(Math.floor(100000 + Math.random() * 900000));
      const duplicate = await this.prisma.ticket.findUnique({
        where: { number: candidate },
        select: { ticket_id: true },
      });
      if (!duplicate) return candidate;
    }
    throw new BadRequestException(
      "Failed to generate a unique 6-digit ticket number.",
    );
  }

  async create(
    input: any,
    ip = "",
    uploads: Array<{
      originalname: string;
      mimetype: string;
      buffer: Buffer;
      size: number;
    }> = [],
    opts: { staffCreated?: boolean; staffId?: number } = {},
  ) {
    const data =
      typeof input.ticket === "string" ? JSON.parse(input.ticket) : input;
    const email = this.security.email(data.email || data.requesterEmail),
      name = this.security.clean(data.name || data.requesterName, 128);
    const subject = this.security.clean(data.subject, 255),
      message = this.security.clean(data.message || data.body, 20000);
    if (!name || !this.security.validEmail(email) || !subject || !message)
      throw new BadRequestException(
        "Name, valid email, subject, and message are required.",
      );
    const creator =
      opts.staffCreated && opts.staffId
        ? await this.prisma.staff.findUnique({
            where: { staff_id: opts.staffId },
          })
        : null;
    if (creator) {
      const otherStaff = await this.prisma.staff.findFirst({
        where: {
          email: { equals: email, mode: "insensitive" },
          NOT: { staff_id: creator.staff_id },
        },
        select: { staff_id: true },
      });
      if (otherStaff)
        throw new ForbiddenException(
          "Tickets can only be created on behalf of clients or yourself.",
        );
    }

    // Verify that the creator is either a staff member in ost_staff OR a registered client in ost_user_account
    const isStaff = await this.prisma.staff.findFirst({
      where: {
        email: { equals: email, mode: "insensitive" },
        isactive: 1,
      },
    });

    let isRegisteredClient = false;
    if (!isStaff) {
      const emailRow = await this.prisma.userEmail.findFirst({
        where: { address: { equals: email, mode: "insensitive" } },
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
          "Only registered clients in ost_user_account or active staff in ost_staff can open tickets. Please sign in.",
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
    if (await this.isEmailBanned(email))
      throw new ForbiddenException("This email address is on the ban list.");
    const userId = await this.ensureUser(name, email);
    if (!isStaff && !opts.staffCreated) {
      const maxOpenTickets = await this.security.getCoreInt(
        "max_open_tickets",
        0,
        true,
      );
      if (maxOpenTickets > 0) {
        const statuses = await this.prisma.ticketStatus.findMany({
          select: { id: true, state: true },
        });
        const openStatusIds = statuses
          .filter((s) => {
            const st = String(s.state || "open").trim().toLowerCase();
            return st !== "closed" && st !== "deleted" && st !== "archived";
          })
          .map((s) => s.id);
        const openCount = openStatusIds.length
          ? await this.prisma.ticket.count({
              where: {
                user_id: BigInt(userId),
                status_id: { in: openStatusIds },
              },
            })
          : 0;
        if (openCount >= maxOpenTickets) {
          const overlimitNoticeActive = await this.security.getCoreBool(
            "overlimit_notice_active",
            true,
          );
          if (overlimitNoticeActive) {
            await this.notifications.notifyOverlimit(
              userId,
              maxOpenTickets,
              openCount,
            );
            void this.mail.sendNotice(
              email,
              "Maximum Open Tickets Limit Reached",
              `Hello ${name || "User"},\n\nYou have reached the maximum allowed number of open support tickets (${maxOpenTickets}). You currently have ${openCount} open ticket${openCount === 1 ? "" : "s"}.\n\nPlease wait until an existing ticket is resolved or closed before opening a new one, or reply to an existing ticket thread.\n\nThank you.`,
            ).catch(() => {});
          }
          throw new BadRequestException(
            `You have reached the maximum limit of ${maxOpenTickets} open ticket${maxOpenTickets === 1 ? "" : "s"} (currently ${openCount} open). Please wait for an existing ticket to be resolved or closed before opening a new one.`,
          );
        }
      }
    }
    const address = await this.prisma.userEmail.findUnique({
      where: { address: email },
    });
    const defaultStatus =
      (await this.prisma.ticketStatus.findFirst({
        where: { state: { equals: "open", mode: "insensitive" } },
        orderBy: [{ sort: "asc" }, { id: "asc" }],
      })) ||
      (await this.prisma.ticketStatus.findFirst({
        orderBy: [{ sort: "asc" }, { id: "asc" }],
      }));
    if (!address || !defaultStatus)
      throw new BadRequestException(
        "Ticket system is missing the requester email or an initial status.",
      );

    const rawTopicId =
      data.topicId === undefined || data.topicId === null
        ? ""
        : String(data.topicId).trim();
    if (rawTopicId && !/^\d+$/.test(rawTopicId))
      throw new BadRequestException("Choose a valid help topic.");
    let helpTopic = rawTopicId
      ? await this.prisma.helpTopic.findUnique({
          where: { topic_id: BigInt(rawTopicId) },
        })
      : data.topic
        ? await this.prisma.helpTopic.findFirst({
            where: {
              topic: { equals: String(data.topic), mode: "insensitive" },
            },
          })
        : null;
    if ((rawTopicId || data.topic) && !helpTopic)
      throw new BadRequestException("Choose a valid help topic.");
    if (!helpTopic) {
      const defaultTopicCfg = await this.prisma.config.findUnique({
        where: { namespace_key: { namespace: "core", key: "default_help_topic" } },
      });
      const defaultTopicVal = String(defaultTopicCfg?.value ?? "").trim();
      if (defaultTopicVal && defaultTopicVal !== "0" && /^\d+$/.test(defaultTopicVal)) {
        helpTopic = await this.prisma.helpTopic.findUnique({
          where: { topic_id: BigInt(defaultTopicVal) },
        });
      }
    }
    const topicStatus =
      helpTopic && Number(helpTopic.status_id) > 0
        ? await this.prisma.ticketStatus.findUnique({
            where: { id: helpTopic.status_id },
          })
        : null;
    let status = topicStatus || defaultStatus;

    const rawDeptId =
      data.departmentId === undefined || data.departmentId === null
        ? ""
        : String(data.departmentId).trim();
    if (rawDeptId && !/^\d+$/.test(rawDeptId))
      throw new BadRequestException("Choose a valid department.");
    const dept =
      rawDeptId && rawDeptId !== "0"
        ? await this.prisma.department.findUnique({
            where: { id: BigInt(rawDeptId) },
          })
        : data.department
          ? await this.prisma.department.findFirst({
              where: {
                name: { equals: String(data.department), mode: "insensitive" },
              },
            })
          : null;
    const topicDept =
      helpTopic && Number(helpTopic.dept_id) > 0
        ? await this.prisma.department.findUnique({
            where: { id: helpTopic.dept_id },
          })
        : null;
    let effectiveDept = dept || topicDept;
    if (!effectiveDept) {
      const defaultDeptId = (await this.security.getCoreString("default_dept_id", "")).trim();
      if (/^\d+$/.test(defaultDeptId) && defaultDeptId !== "0") {
        effectiveDept = await this.prisma.department.findUnique({
          where: { id: BigInt(defaultDeptId) },
        });
      }
    }
    const topicPriority =
      helpTopic && Number(helpTopic.priority_id) > 0
        ? await this.prisma.ticketPriority.findUnique({
            where: { priority_id: Number(helpTopic.priority_id) },
          })
        : null;
    let priority =
      this.security.clean(data.priority, 32) ||
      topicPriority?.priority ||
      "normal";
    const rawBranchId =
      data.branchId === undefined || data.branchId === null
        ? ""
        : String(data.branchId).trim();
    if (rawBranchId && !/^\d+$/.test(rawBranchId))
      throw new BadRequestException("Selected branch is unavailable.");
    const branch =
      rawBranchId && rawBranchId !== "0"
        ? await this.prisma.branch.findFirst({
            where: { id: BigInt(rawBranchId), active: 1 },
          })
        : null;
    if (rawBranchId && rawBranchId !== "0" && !branch)
      throw new BadRequestException("Selected branch is unavailable.");
    const actor = creator
      ? await this.ticketActor(Number(creator.staff_id))
      : null;
    if (actor) {
      // If a destination department is known now, enforce create permission for it.
      // (If unknown, we'll enforce after topic/default resolution below.)
      if (effectiveDept?.id) {
        assertDeptTicketPermission(
          actor,
          Number(effectiveDept.id),
          "ticket.create",
          "create a ticket in this department",
        );
      } else {
        assertGlobalTicketPermission(actor, "ticket.create", "create a ticket");
      }
    }
    const assigneeEmail = this.security.email(data.assigneeEmail);
    const assignee = assigneeEmail
      ? await this.prisma.staff.findFirst({
          where: {
            email: { equals: assigneeEmail, mode: "insensitive" },
            isactive: 1,
          },
        })
      : null;
    if (assigneeEmail && !assignee)
      throw new BadRequestException("Choose an active agent or administrator.");
    if (assigneeEmail && actor) {
      // Creating a ticket assigned to yourself is allowed with ticket.create.
      // ticket.assign is required when assigning it to another staff member.
      const assigningToSomeoneElse = Number(assignee?.staff_id) !== actor.staffId;
      // Assignment on a newly created ticket is governed by the role for its
      // destination department, just like assignment on an existing ticket.
      if (assigningToSomeoneElse) {
        if (effectiveDept?.id) {
          assertDeptTicketPermission(
            actor,
            Number(effectiveDept.id),
            "ticket.assign",
            "assign a ticket",
          );
        } else {
          assertGlobalTicketPermission(actor, "ticket.assign", "assign a ticket");
        }
      }
      if (
        assignee &&
        Number(assignee.isadmin) &&
        !actor.isSuperAdmin &&
        Number(assignee.staff_id) !== actor.staffId
      ) {
        throw new ForbiddenException(
          "Only an agent in your department can be assigned this ticket.",
        );
      }
    }
    const topicStaff =
      helpTopic && Number(helpTopic.staff_id) > 0
        ? await this.prisma.staff.findFirst({
            where: { staff_id: Number(helpTopic.staff_id), isactive: 1 },
          })
        : null;
    const topicTeam =
      helpTopic && Number(helpTopic.team_id) > 0
        ? await this.prisma.team.findUnique({
            where: { team_id: helpTopic.team_id },
          })
        : null;
    let staffId = assignee?.staff_id
      ? BigInt(assignee.staff_id)
      : topicStaff?.staff_id
        ? BigInt(topicStaff.staff_id)
        : 0n;
    let teamId = !staffId && topicTeam ? topicTeam.team_id : 0n;
    let effectiveTopic = helpTopic;
    const rawSlaId = String(data.slaId ?? "");
    const explicitSlaId =
      /^\d+$/.test(rawSlaId) && rawSlaId !== "0" ? Number(rawSlaId) : 0;
    if (explicitSlaId) {
      const chosen = await this.slaSchedule.getSla(explicitSlaId);
      if (!chosen || !(Number(chosen.flags) & 1))
        throw new BadRequestException("Choose an active SLA plan.");
    }
    let slaIdNumber = await this.slaSchedule.resolveSlaId({
      explicitSlaId,
      source: data.source,
      topicSlaId: effectiveTopic?.sla_id,
      departmentSlaId: effectiveDept?.sla_id,
    });
    const customFields: Record<string, string> = {};
    if (data.formValues && typeof data.formValues === "object") {
      for (const formMap of Object.values(
        data.formValues as Record<string, Record<string, unknown>>,
      )) {
        if (!formMap || typeof formMap !== "object") continue;
        for (const [fieldId, val] of Object.entries(formMap)) {
          if (val !== undefined && val !== null)
            customFields[`field.${fieldId}`] = String(val);
        }
      }
    }
    const filterSource =
      data.source === "email"
        ? "Email"
        : data.source === "api"
          ? "API"
          : data.source === "phone"
            ? "Phone"
            : "Web";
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
      throw new ForbiddenException(
        `This ticket was rejected by ticket filter "${filterResult.rejectedBy || "Filter"}".`,
      );
    }
    if (filterResult.topicId) {
      const filteredTopic = await this.prisma.helpTopic.findUnique({
        where: { topic_id: filterResult.topicId },
      });
      if (filteredTopic) effectiveTopic = filteredTopic;
    }
    if (filterResult.deptId) {
      const filteredDept = await this.prisma.department.findUnique({
        where: { id: filterResult.deptId },
      });
      if (filteredDept) effectiveDept = filteredDept;
    }
    if (filterResult.statusId) {
      const filteredStatus = await this.prisma.ticketStatus.findUnique({
        where: { id: filterResult.statusId },
      });
      if (filteredStatus) status = filteredStatus;
    }
    if (filterResult.priority) {
      priority = filterResult.priority;
    }
    if (filterResult.staffId) {
      const filteredStaff = await this.prisma.staff.findFirst({
        where: { staff_id: Number(filterResult.staffId), isactive: 1 },
      });
      if (filteredStaff) staffId = BigInt(filteredStaff.staff_id);
    }
    if (filterResult.teamId) {
      const filteredTeam = await this.prisma.team.findUnique({
        where: { team_id: filterResult.teamId },
      });
      if (filteredTeam) teamId = filteredTeam.team_id;
    }
    if (filterResult.slaId) {
      slaIdNumber = filterResult.slaId;
    }
    const slaId = BigInt(slaIdNumber || 0);
    const explicitDue = parseDueDate(data.dueAt ?? data.duedate);
    if (actor) {
      const finalDeptId = Number(effectiveDept?.id || 0);
      if (finalDeptId) {
        assertDeptTicketPermission(
          actor,
          finalDeptId,
          "ticket.create",
          "create a ticket in this department",
        );
      }
      // Keep admin-assignee restriction for final assignee.
      if (staffId > 0n && !actor.isSuperAdmin) {
        const finalAssignee = await this.prisma.staff.findUnique({
          where: { staff_id: Number(staffId) },
        });
        if (
          finalAssignee &&
          Number(finalAssignee.isadmin) &&
          Number(finalAssignee.staff_id) !== actor.staffId
        ) {
          throw new ForbiddenException(
            "Only an agent in your department can be assigned this ticket.",
          );
        }
      }
    }

    const timestamp = new Date();
    const creatorStaff = opts.staffId
      ? await this.prisma.staff.findUnique({
          where: { staff_id: Number(opts.staffId) },
          select: {
            staff_id: true,
            firstname: true,
            lastname: true,
            username: true,
          },
        })
      : null;
    const creatorStaffName = creatorStaff
      ? [creatorStaff.firstname, creatorStaff.lastname]
          .filter(Boolean)
          .join(" ") ||
        creatorStaff.username ||
        ""
      : "";
    const assignedStaffOnCreate =
      staffId > 0n
        ? await this.prisma.staff.findUnique({
            where: { staff_id: Number(staffId) },
            select: {
              staff_id: true,
              firstname: true,
              lastname: true,
              username: true,
            },
          })
        : null;
    const assignedStaffOnCreateName = assignedStaffOnCreate
      ? [assignedStaffOnCreate.firstname, assignedStaffOnCreate.lastname]
          .filter(Boolean)
          .join(" ") ||
        assignedStaffOnCreate.username ||
        ""
      : "";
    const estimatedDue = slaIdNumber
      ? await this.slaSchedule.estimateDueDate({
          slaId: slaIdNumber,
          start: timestamp,
          departmentId: effectiveDept?.id,
        })
      : null;
    const requestedNumber = this.security.clean(data.number, 20);
    let number = "";
    if (/^\d{6}$/.test(requestedNumber)) {
      const existing = await this.prisma.ticket.findUnique({
        where: { number: requestedNumber },
      });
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
    const duplicate = await this.prisma.ticket.findUnique({
      where: { number },
    });
    if (duplicate) {
      const owner = await this.prisma.userEmail.findUnique({
        where: { id: duplicate.user_email_id },
      });
      if (owner?.address.toLowerCase() !== email)
        throw new BadRequestException("Ticket number is already in use.");
      return { duplicate: true };
    }
    const accessToken = randomBytes(32).toString("base64url");
    const ticket = await this.prisma.$transaction(async (tx) => {
      const t = await tx.ticket.create({
        data: {
          number,
          user_id: userId,
          user_email_id: address.id,
          status_id: status.id,
          dept_id: effectiveDept?.id || 0n,
          topic_id: effectiveTopic?.topic_id || 0n,
          staff_id: staffId,
          team_id: teamId,
          created_by: opts.staffId ? BigInt(opts.staffId) : 0n,
          sla_id: slaId,
          duedate: explicitDue,
          est_duedate: estimatedDue,
          sla_start: timestamp,
          source:
            data.source === "email"
              ? "EMAIL"
              : data.source === "phone"
                ? "PHONE"
                : data.source === "api"
                  ? "API"
                  : "WEB",
          ip_address: ip,
          created: timestamp,
          updated: timestamp,
        },
      });
      await tx.ticketCdata.create({
        data: {
          ticket_id: t.ticket_id,
          subject,
          priority,
          employee_id: String(data.employeeId || ""),
          branch_id: branch ? branch.id : 0n,
        },
      });
      if (data.phone) {
        const cleanPhone = this.security.clean(String(data.phone), 64);
        if (cleanPhone) {
          await tx.userCdata
            .upsert({
              where: { user_id: userId },
              create: { user_id: userId, name, email, phone: cleanPhone },
              update: { phone: cleanPhone },
            })
            .catch(() => {});
        }
      }
      const th = await tx.thread.create({
        data: {
          object_id: t.ticket_id,
          object_type: "T",
          extra: JSON.stringify({
            accessHash: createHash("sha256").update(accessToken).digest("hex"),
            fromEmail: this.security.clean(data.fromEmail, 254),
            collaboratorNotice: ["all", "user", "none"].includes(
              data.collaboratorNotice,
            )
              ? data.collaboratorNotice
              : "all",
          }),
          created: timestamp,
        },
      });
      const entry = await tx.threadEntry.create({
        data: {
          thread_id: th.id,
          user_id: userId,
          type: "M",
          poster: name,
          title: subject,
          body: message,
          ip_address: ip,
          created: timestamp,
          updated: timestamp,
        },
      });
      await tx.threadEvent.create({
        data: {
          thread_id: th.id,
          thread_type: "T",
          event_id: 1n,
          staff_id: staffId,
          team_id: teamId,
          dept_id: effectiveDept?.id || 0n,
          topic_id: effectiveTopic?.topic_id || 0n,
          username: name || "SYSTEM",
          uid: userId,
          uid_type: "U",
          timestamp,
        },
      });
      if (staffId || teamId > 0n) {
        const isClaimedOnCreate = Boolean(
          staffId && opts.staffId && BigInt(opts.staffId) === staffId,
        );
        const assignActorName = opts.staffId
          ? creatorStaffName || `Staff #${opts.staffId}`
          : "SYSTEM";
        const assignAction = isClaimedOnCreate
          ? "claimed"
          : opts.staffId
            ? "assigned"
            : "auto_assigned";
        let assignedToLabel = assignedStaffOnCreateName || `Staff #${String(staffId)}`;
        if (!staffId && teamId > 0n) {
          const teamRow = await tx.team.findUnique({ where: { team_id: teamId }, select: { name: true } });
          assignedToLabel = teamRow?.name || `Team #${String(teamId)}`;
        }
        await tx.threadEvent.create({
          data: {
            thread_id: th.id,
            thread_type: "T",
            event_id: 4n,
            staff_id: staffId,
            team_id: teamId,
            dept_id: effectiveDept?.id || 0n,
            topic_id: effectiveTopic?.topic_id || 0n,
            username: assignActorName.slice(0, 128),
            uid: opts.staffId ? BigInt(opts.staffId) : 0n,
            uid_type: "S",
            data: JSON.stringify({
              action: assignAction,
              assignedTo: assignedToLabel,
              assignedBy: assignActorName,
            }).slice(0, 1024),
            timestamp,
          },
        });
      }
      await this.saveAttachments(tx, entry.id, uploads, timestamp);
      const collaborators = Array.isArray(data.collaborators)
        ? data.collaborators
        : [];
      for (const person of collaborators) {
        const collaboratorEmail = this.security.email(person?.email);
        if (
          !this.security.validEmail(collaboratorEmail) ||
          collaboratorEmail === email
        )
          continue;
        const collaboratorId = await this.ensureUser(
          this.security.clean(person?.name, 128) || collaboratorEmail,
          collaboratorEmail,
        );
        await tx.threadCollaborator.create({
          data: {
            thread_id: Number(th.id),
            user_id: Number(collaboratorId),
            flags: person?.active === false ? 0 : 1,
            created: timestamp,
            updated: timestamp,
          },
        });
      }
      // Save custom form field values to ost_form_entry + ost_form_entry_values
      const formValues: Record<
        string,
        Record<string, string>
      > = data.formValues && typeof data.formValues === "object"
        ? data.formValues
        : {};
      if (helpTopic && Object.keys(formValues).length > 0) {
        const topicFormLinks = await tx.helpTopicForm.findMany({
          where: { topic_id: helpTopic.topic_id },
          orderBy: [{ sort: "asc" }, { id: "asc" }],
        });
        for (const link of topicFormLinks) {
          const formIdStr = String(link.form_id);
          const values = formValues[formIdStr];
          if (!values || typeof values !== "object") continue;
          const formFields = await tx.formField.findMany({
            where: { form_id: link.form_id },
            orderBy: [{ sort: "asc" }, { id: "asc" }],
          });
          const hasValues = formFields.some(
            (field) =>
              values[String(field.id)] !== undefined &&
              String(values[String(field.id)]).trim() !== "",
          );
          if (!hasValues) continue;
          const formEntry = await tx.formEntry.create({
            data: {
              form_id: link.form_id,
              object_id: t.ticket_id,
              object_type: "T",
              sort: link.sort || 1n,
              created: timestamp,
              updated: timestamp,
            },
          });
          for (const field of formFields) {
            const fieldId = String(field.id);
            const val = values[fieldId];
            if (val === undefined || val === null) continue;
            const cleaned = this.security.clean(String(val), 2000);
            if (!cleaned) continue;
            await tx.formEntryValues.upsert({
              where: {
                entry_id_field_id: {
                  entry_id: formEntry.id,
                  field_id: field.id,
                },
              },
              create: {
                entry_id: formEntry.id,
                field_id: field.id,
                value: cleaned,
              },
              update: { value: cleaned },
            });
          }
        }
      }
      if (filterResult.cannedResponseId) {
        const canned = await tx.cannedResponse.findUnique({
          where: { canned_id: filterResult.cannedResponseId },
        });
        if (canned && canned.isenabled === 1 && canned.response.trim()) {
          await tx.threadEntry.create({
            data: {
              thread_id: th.id,
              user_id: 0n,
              staff_id: 0n,
              type: "R",
              poster: "SYSTEM",
              title: canned.title,
              body: canned.response,
              ip_address: "",
              created: timestamp,
              updated: timestamp,
            },
          });
        }
      }
      return t;
    });
    const view = await this.view(ticket);
    const noticeMode = view.collaboratorNotice || "all";
    await this.notifications.notifyTicketCreated(view, {
      collaboratorNotice: noticeMode,
    });
    if (
      noticeMode !== "none" &&
      !effectiveTopic?.noautoresp &&
      !filterResult.disableAutoResponse
    ) {
      const emailTargets = [email];
      if (noticeMode === "all") {
        for (const person of view.collaborators || []) {
          if (person.active && person.email && !emailTargets.includes(person.email)) {
            emailTargets.push(person.email);
          }
        }
      }
      void this.mail.sendNotice(
        emailTargets,
        "Ticket #" + number + " received",
        "Your ticket has been created: " + subject + "\n\n" + message,
        number,
        [],
        undefined,
        view.collaborators,
      );
    }
    for (const outgoing of filterResult.emailsToSend) {
      const recipients = outgoing.recipients
        .split(",")
        .map((r) => r.trim().replace(/%\{user\}/g, email))
        .filter((r) => this.security.validEmail(r));
      const renderedSubject = outgoing.subject
        .replace(/%\{ticket\.number\}/g, number)
        .replace(/%\{subject\}/g, subject);
      const renderedBody = outgoing.message
        .replace(/%\{ticket\.number\}/g, number)
        .replace(/%\{subject\}/g, subject)
        .replace(/%\{user\}/g, name);
      for (const to of recipients) {
        void this.mail.sendNotice(to, renderedSubject, renderedBody, number);
      }
    }
    const thankYouPage =
      effectiveTopic && Number(effectiveTopic.page_id) > 0
        ? await this.prisma.content.findUnique({
            where: { id: effectiveTopic.page_id },
          })
        : null;
    const { accessHash, requesterEmail, ...safeTicket } = view;
    return {
      ticket: safeTicket,
      accessToken,
      thankYouPage: thankYouPage
        ? {
            id: String(thankYouPage.id),
            name: thankYouPage.name,
            body: thankYouPage.body,
          }
        : null,
    };
  }

  private async ensureUser(name: string, email: string) {
    const old = await this.prisma.userEmail.findUnique({
      where: { address: email },
    });
    if (old) return old.user_id;
    return this.prisma.$transaction(async (tx) => {
      const u = await tx.user.create({
        data: { name, created: new Date(), updated: new Date() },
      });
      const e = await tx.userEmail.create({
        data: { user_id: u.id, address: email },
      });
      await tx.user.update({
        where: { id: u.id },
        data: { default_email_id: e.id },
      });
      await tx.userCdata.create({ data: { user_id: u.id, name, email } });
      return u.id;
    });
  }

  private async ensurePendingClientAccount(input: {
    name: string;
    email: string;
    phone?: string;
    employeeId?: string;
    branchId?: string;
  }) {
    const email = input.email.toLowerCase();
    const userId = await this.ensureUser(input.name || email, email);
    const existing = await this.prisma.userAccount.findUnique({
      where: { user_id: userId },
    });
    if (existing) return userId;

    const rawBranchId = String(input.branchId || "").trim();
    const branch =
      rawBranchId && /^\d+$/.test(rawBranchId)
        ? await this.prisma.branch.findFirst({
            where: { id: BigInt(rawBranchId), active: 1 },
          })
        : null;
    const employeeId = String(input.employeeId || "").trim();
    if (employeeId) {
      const normalized = employeeId.toLowerCase();
      const candidates = await this.prisma.userAccount.findMany({
        where: {
          extra: { contains: employeeId, mode: "insensitive" },
          user_id: { not: userId },
        },
        select: { user_id: true, extra: true },
      });
      const duplicate = candidates.find((row) => {
        try {
          const parsed = row.extra ? JSON.parse(row.extra) : {};
          return (
            String(parsed?.employeeId || "")
              .trim()
              .toLowerCase() === normalized
          );
        } catch {
          return false;
        }
      });
      if (duplicate) {
        throw new BadRequestException(
          "An account already exists with this employee ID.",
        );
      }
    }

    const extra = JSON.stringify({
      verificationStatus: "pending",
      role: "client",
      employeeId,
      branchId: branch ? String(branch.id) : "",
      phone: input.phone || "",
      createdByStaffTicket: true,
    });

    await this.prisma.$transaction([
      this.prisma.userAccount.create({
        data: {
          user_id: userId,
          status: 0n,
          username: email,
          passwd: encodePassword("12345678@A"),
          backend: "react",
          extra,
          registered: new Date(),
        },
      }),
      this.prisma.config.upsert({
        where: {
          namespace_key: { namespace: "react_user_verification", key: email },
        },
        create: {
          namespace: "react_user_verification",
          key: email,
          value: "pending",
        },
        update: { value: "pending", updated: new Date() },
      }),
      this.prisma.userCdata.upsert({
        where: { user_id: userId },
        create: {
          user_id: userId,
          email,
          name: input.name || email,
          phone: input.phone || undefined,
        },
        update: {
          name: input.name || email,
          email,
          phone: input.phone || undefined,
        },
      }),
    ]);
    return userId;
  }

  async getTicketAttachmentSettings() {
    const fallbackMaxSize = await this.security.getCoreInt("max_file_size", 2097152);
    const cfgFallbackRow = await this.prisma.config
      .findUnique({ where: { namespace_key: { namespace: "core", key: "ticket_attachment_settings" } } })
      .catch(() => null);
    let cfgFallback: Record<string, any> = {};
    if (cfgFallbackRow?.value) {
      try {
        const parsed = JSON.parse(cfgFallbackRow.value);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) cfgFallback = parsed;
      } catch {
        cfgFallback = {};
      }
    }

    const ticketForm = await this.prisma.form
      .findFirst({
        where: {
          OR: [
            { type: "T" },
            { title: { equals: "Ticket Details", mode: "insensitive" } },
          ],
        },
        orderBy: { id: "asc" },
        select: { id: true },
      })
      .catch(() => null);
    const msgField = ticketForm
      ? await this.prisma.formField
          .findFirst({
            where: {
              form_id: ticketForm.id,
              OR: [
                { name: { in: ["message", "issue_details", "details"] } },
                { type: "thread" },
              ],
            },
            orderBy: { sort: "asc" },
            select: { configuration: true },
          })
          .catch(() => null)
      : null;

    let cfg: Record<string, any> = { ...cfgFallback };
    if (msgField?.configuration) {
      try {
        const parsed = JSON.parse(msgField.configuration);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          cfg = { ...cfgFallback, ...parsed };
        }
      } catch {
        cfg = { ...cfgFallback };
      }
    }
    const rawEnabled = cfg.attachments ?? cfg.enable_attachments;
    const attachmentsEnabled =
      rawEnabled === undefined || rawEnabled === null || rawEnabled === ""
        ? true
        : ["1", "on", "true", "yes", "enabled"].includes(String(rawEnabled).trim().toLowerCase());
    const parsedSize = Number(cfg.size ?? cfg.max_file_size);
    const maxFileSize = Number.isFinite(parsedSize) && parsedSize > 0 ? parsedSize : fallbackMaxSize;
    const parsedMax = Number(cfg.max ?? cfg.max_uploads);
    const maxUploads = Number.isInteger(parsedMax) && parsedMax >= 1 && parsedMax <= 20 ? parsedMax : 5;
    const extensions = String(cfg.ext ?? cfg.extensions ?? "").trim();
    const mimeTypes = String(cfg.mime ?? cfg.mime_types ?? "").trim();
    return {
      attachmentsEnabled,
      maxFileSize,
      maxUploads,
      extensions,
      mimeTypes,
    };
  }

  private async saveAttachments(
    tx: any,
    entryId: bigint,
    uploads: Array<{
      originalname: string;
      mimetype: string;
      buffer: Buffer;
      size: number;
    }>,
    timestamp: Date,
  ) {
    if (!uploads.length) return;
    const settings = await this.getTicketAttachmentSettings();
    if (!settings.attachmentsEnabled) {
      throw new BadRequestException("File attachments on tickets are currently disabled.");
    }
    const { maxFileSize, maxUploads } = settings;
    const sizeLabel = maxFileSize >= 1024 * 1024
      ? `${Math.round((maxFileSize / (1024 * 1024)) * 10) / 10} MB`
      : `${Math.round(maxFileSize / 1024)} KB`;
    if (uploads.length > maxUploads) {
      throw new BadRequestException(
        `You can attach up to ${maxUploads} file${maxUploads === 1 ? "" : "s"} of ${sizeLabel} each.`,
      );
    }
    if (uploads.some((file) => file.size > maxFileSize)) {
      throw new BadRequestException(
        `Each attachment must be ${sizeLabel} or smaller.`,
      );
    }
    const defaultExts = [
      "pdf",
      "png",
      "jpg",
      "jpeg",
      "gif",
      "webp",
      "txt",
      "csv",
      "doc",
      "docx",
      "xls",
      "xlsx",
      "zip",
    ];
    const configuredExts = settings.extensions
      ? settings.extensions
          .split(/[\s,;]+/)
          .map((e) => e.trim().toLowerCase().replace(/^\./, ""))
          .filter(Boolean)
      : [];
    const allowedExts = configuredExts.length ? configuredExts : defaultExts;
    const allowedMimes = settings.mimeTypes
      ? settings.mimeTypes
          .split(/[\s,;]+/)
          .map((m) => m.trim().toLowerCase())
          .filter(Boolean)
      : [];
    const mimeAllowed = (mime: string) => {
      if (!allowedMimes.length) return true;
      const lower = String(mime || "").trim().toLowerCase();
      return allowedMimes.some((pattern) => {
        if (pattern === lower) return true;
        if (pattern.endsWith("/*")) {
          return lower.startsWith(pattern.slice(0, -1));
        }
        return false;
      });
    };

    let total = 0;
    for (const upload of uploads) {
      const filename = String(upload.originalname || "attachment")
        .replace(/[\\/\x00-\x1f\x7f]/g, "_")
        .slice(0, 255);
      const ext = filename.split(".").pop()?.toLowerCase() || "";
      if (!allowedExts.includes(ext)) {
        throw new BadRequestException(
          `Unsupported attachment type ".${ext || "unknown"}". Allowed: ${allowedExts.join(", ")}.`,
        );
      }
      if (!mimeAllowed(upload.mimetype)) {
        throw new BadRequestException(
          `Unsupported file MIME type "${upload.mimetype || "unknown"}".`,
        );
      }
      total += upload.size;
      const file = await tx.file.create({
        data: {
          name: filename,
          type: /^[\w.+-]+\/[\w.+-]+$/.test(upload.mimetype)
            ? upload.mimetype
            : "application/octet-stream",
          size: BigInt(upload.size),
          key: randomBytes(32).toString("hex"),
          signature: createHash("sha256").update(upload.buffer).digest("hex"),
          created: timestamp,
        },
      });
      await tx.fileChunk.create({
        data: {
          file_id: file.id,
          chunk_id: 0,
          filedata: Uint8Array.from(upload.buffer),
        },
      });
      await tx.attachment.create({
        data: {
          object_id: entryId,
          type: "H",
          file_id: file.id,
          name: filename,
        },
      });
    }
    if (total > Math.max(15 * 1024 * 1024, maxFileSize * maxUploads))
      throw new BadRequestException("Combined attachments are too large.");
  }

  async reply(
    number: string,
    body: any,
    sessionToken: string,
    accessToken: string,
    uploads: Array<{
      originalname: string;
      mimetype: string;
      buffer: Buffer;
      size: number;
    }> = [],
  ) {
    const loaded = await this.get(number);
    let row = loaded.row;
    let view = loaded.view;
    // Merged child replies route to the parent ticket.
    if (row.ticket_pid && (Number(row.flags || 0) & TICKET_FLAG_LINKED) === 0) {
      const parent = await this.prisma.ticket.findUnique({ where: { ticket_id: row.ticket_pid } });
      if (parent) {
        row = parent;
        view = await this.view(parent);
      }
    }
    const session = await this.security.readSession(sessionToken);
    const actor = session
      ? await this.prisma.userEmail.findFirst({
          where: { address: { equals: session.email, mode: "insensitive" } },
        })
      : null;
    const staffRow = session
      ? await this.prisma.staff.findFirst({
          where: {
            email: { equals: session.email, mode: "insensitive" },
            isactive: 1,
          },
        })
      : null;
    const staffExtra = parse(staffRow?.extra),
      staff = Boolean(
        staffRow &&
        Number(staffExtra.authVersion || 0) === session?.sessionVersion,
      );
    if (!staff && !(await this.security.isHelpdeskOnline())) {
      throw new ServiceUnavailableException(
        "The helpdesk is currently offline for maintenance.",
      );
    }
    let staffActor: TicketActor | null = null;
    if (staff && staffRow) {
      const access = await this.assertStaffTicketPermission(
        number,
        staffRow.staff_id,
        "ticket.reply",
        "reply to this ticket",
      );
      staffActor = access.actor;
    }
    const actorAccount = actor
      ? await this.prisma.userAccount.findUnique({
          where: { user_id: actor.user_id },
        })
      : null;
    const clientExtra = parse(actorAccount?.extra);
    const verification = actor
      ? await this.prisma.config.findUnique({
          where: {
            namespace_key: {
              namespace: "react_user_verification",
              key: session?.email.toLowerCase() || "",
            },
          },
        })
      : null;
    const client = Boolean(
      actorAccount?.backend === "react" &&
      actorAccount.status !== 0n &&
      (clientExtra.role || "client") === "client" &&
      (verification?.value || clientExtra.verificationStatus) === "approved" &&
      Number(clientExtra.authVersion || 0) === session?.sessionVersion,
    );
    const email = this.security.email(
      body.requesterEmail || body.authorEmail || session?.email,
    );
    const collaborator = view.collaborators.find(
      (person: any) => person.active && person.email.toLowerCase() === email,
    );
    const authenticatedRequester = Boolean(
      client &&
      session?.email.toLowerCase() === email &&
      (email === view.requesterEmail.toLowerCase() || collaborator),
    );
    const hash = parse((await this.threadFor(row.ticket_id)).extra).accessHash;
    const given = createHash("sha256")
        .update(accessToken || "")
        .digest(),
      expected = Buffer.from(hash || "", "hex");
    const validAccess =
      expected.length > 0 &&
      expected.length === given.length &&
      timingSafeEqual(expected, given) &&
      (email === view.requesterEmail.toLowerCase() || Boolean(collaborator));
    if (!staff && !authenticatedRequester && !validAccess)
      throw new ForbiddenException(
        "A valid ticket access token or signed-in requester account is required to reply.",
      );
    const message = this.security.clean(body.message, 20000);
    if (!message) throw new BadRequestException("Reply message is required.");
    const timestamp = new Date(),
      thread = await this.threadFor(row.ticket_id);
    const internal = staff && body.internal === true;
    if (!internal && (await this.isEmailBanned(view.requesterEmail))) {
      throw new BadRequestException(
        "This requester's email address is in the ban list and must be removed before posting a reply.",
      );
    }
    const staffRecipients = staff
      ? Array.isArray(body.recipients)
        ? body.recipients
            .map((r: unknown) => this.security.email(r))
            .filter((r: string) => this.security.validEmail(r))
        : view.requesterEmail
          ? [view.requesterEmail]
          : []
      : [];
    const participantEmails = !staff
      ? Array.from(
          new Set(
            [
              view.requesterEmail,
              ...(view.collaborators || [])
                .filter((person: any) => person.active && person.email)
                .map((person: any) => person.email),
            ]
              .map((addr) => this.security.email(addr))
              .filter(
                (addr) =>
                  this.security.validEmail(addr) &&
                  addr !== email.toLowerCase(),
              ),
          ),
        )
      : [];
    const recipients = internal
      ? []
      : staff
        ? staffRecipients
        : participantEmails;
    const entry = await this.prisma.$transaction(async (tx) => {
      const created = await tx.threadEntry.create({
        data: {
          thread_id: thread.id,
          user_id: actor?.user_id || 0n,
          staff_id: BigInt(staffRow?.staff_id || 0),
          type: staff ? (internal ? "N" : "R") : "M",
          poster: staff
            ? [staffRow?.firstname, staffRow?.lastname]
                .filter(Boolean)
                .join(" ")
            : collaborator?.name || view.requesterName,
          title: null,
          body: message,
          recipients: JSON.stringify(recipients),
          ip_address: "",
          created: timestamp,
          updated: timestamp,
        },
      });
      await this.saveAttachments(tx, created.id, uploads, timestamp);
      return created;
    });
    const update: any = { updated: timestamp };
    if (staff && !internal) update.isanswered = 1;
    if (!staff) update.isanswered = 0;
    let autoClaimed = false;
    if (
      staff &&
      !internal &&
      staffRow &&
      Number(row.staff_id || 0) <= 0 &&
      Number(row.team_id || 0) <= 0
    ) {
      const autoClaimEnabled = await this.security.getCoreBool(
        "auto_claim_tickets",
        true,
      );
      if (autoClaimEnabled) {
        update.staff_id = BigInt(staffRow.staff_id);
        autoClaimed = true;
      }
    }
    let transitionEventId: bigint | null = null;
    let statusTransition: { from: string; to: string } | null = null;
    if (!staff && view.status === "closed") {
      const allowClientReopen = await this.security.getCoreBool(
        "allow_client_reopen",
        true,
      );
      if (allowClientReopen) {
        const open = await this.prisma.ticketStatus.findFirst({
          where: { state: { equals: "open", mode: "insensitive" } },
          orderBy: [{ sort: "asc" }, { id: "asc" }],
        });
        if (open) {
          update.status_id = open.id;
          update.reopened = timestamp;
          update.closed = null;
          transitionEventId = 3n; // reopened
          statusTransition = {
            from: view.statusName,
            to: open.name || open.state || "Open",
          };
        }
      }
    }
    if (staff && ["open", "pending", "closed"].includes(String(body.status))) {
      const next = await this.prisma.ticketStatus.findFirst({
        where: { state: { equals: String(body.status), mode: "insensitive" } },
        orderBy: [{ sort: "asc" }, { id: "asc" }],
      });
      if (next) {
        const currentState = String(view.status || "open").toLowerCase();
        const nextState = String(body.status).toLowerCase();
        const isCloseTransition =
          nextState === "closed" && currentState !== "closed";
        const isReopenTransition =
          nextState !== "closed" && currentState === "closed";
        if ((isCloseTransition || isReopenTransition) && staffActor) {
          assertTicketPermission(
            staffActor,
            row,
            "ticket.close",
            isCloseTransition ? "close this ticket" : "reopen this ticket",
          );
        }
        if (
          isCloseTransition &&
          !autoClaimed &&
          Number(row.staff_id || 0) <= 0 &&
          Number(row.team_id || 0) <= 0
        ) {
          throw new BadRequestException("Assign this ticket before resolving or closing it.");
        }
        update.status_id = next.id;
        if (next.id !== row.status_id) {
          const currentStatus = await this.prisma.ticketStatus.findUnique({
            where: { id: row.status_id },
          });
          statusTransition = {
            from: currentStatus?.name || currentStatus?.state || "Previous",
            to: next.name || next.state || String(body.status),
          };
        }
        if (String(body.status) === "closed" && view.status !== "closed") {
          update.closed = timestamp;
          update.isoverdue = 0;
          transitionEventId = 2n; // closed
        } else if (
          String(body.status) !== "closed" &&
          view.status === "closed"
        ) {
          update.reopened = timestamp;
          update.closed = null;
          transitionEventId = 3n; // reopened
        }
      }
    }
    await this.prisma.ticket.update({
      where: { ticket_id: row.ticket_id },
      data: update,
    });
    if (autoClaimed && staffRow) {
      await this.prisma.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: "T",
          event_id: THREAD_EVENT_ASSIGNED,
          staff_id: BigInt(staffRow.staff_id),
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username:
            [staffRow.firstname, staffRow.lastname].filter(Boolean).join(" ") ||
            "SYSTEM",
          uid: BigInt(staffRow.staff_id),
          uid_type: "S",
          data: JSON.stringify({ claim: true }),
          timestamp,
        },
      });
    }
    if (transitionEventId) {
      await this.prisma.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: "T",
          event_id: transitionEventId,
          staff_id: BigInt(staffRow?.staff_id || row.staff_id || 0),
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username: staff
            ? [staffRow?.firstname, staffRow?.lastname]
                .filter(Boolean)
                .join(" ")
            : collaborator?.name || view.requesterName || "SYSTEM",
          uid: staff ? BigInt(staffRow?.staff_id || 0) : actor?.user_id || 0n,
          uid_type: staff ? "S" : "U",
          timestamp,
        },
      });
    }
    if (!internal && recipients.length > 0)
      void this.mail.sendNotice(
        recipients,
        (staff ? "Reply to" : collaborator ? "Collaborator reply on" : "Customer reply on") + " ticket #" + number,
        message,
        number,
        [],
        staff ? body.fromEmail : undefined,
        view.collaborators,
      );
    const refreshedView = await this.view(
      await this.prisma.ticket.findUniqueOrThrow({
        where: { ticket_id: row.ticket_id },
      }),
    );
    await this.notifications.notifyTicketReply(refreshedView, {
      entryId: entry.id,
      from: staff ? "staff" : "client",
      actorName: entry.poster,
      actorUserId: actor?.user_id || null,
      isCollaborator: Boolean(collaborator),
      recipients: staff && Array.isArray(body.recipients) ? recipients : undefined,
      message,
      internal,
    });
    if (statusTransition) {
      await this.notifications.notifyTicketStatusChanged(refreshedView, {
        from: statusTransition.from,
        to: statusTransition.to,
        excludeStaffIds: staff && staffRow ? [staffRow.staff_id] : [],
        excludeClientIds: !staff && actor ? [actor.user_id] : [],
        dedupeKey: `status-reply:${row.ticket_id}:${timestamp.getTime()}`,
      });
    }
    const attached = await this.prisma.attachment.findMany({
      where: { object_id: entry.id, type: "H" },
      orderBy: { id: "asc" },
    });
    return {
      message: {
        id: String(entry.id),
        ticketNumber: number,
        author: entry.poster,
        authorEmail: staff ? session!.email : email,
        kind: staff ? "agent" : collaborator ? "collaborator" : "client",
        internal,
        body: message,
        attachments: attached.map((item) => item.name || ""),
        attachmentFiles: attached.map((item) => ({
          id: String(item.id),
          name: item.name || "",
        })),
        recipients,
        createdAt: timestamp.toISOString(),
      },
      ticket: refreshedView,
    };
  }

  async update(number: string, input: any, actorStaffId?: number) {
    const row =
      typeof actorStaffId === "number"
        ? await this.assertStaffTicketAccess(number, actorStaffId)
        : (await this.get(number)).row;
    const actor =
      typeof actorStaffId === "number"
        ? await this.ticketActor(actorStaffId)
        : null;
    const before = await this.view(row);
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
    let assignedTeam: { teamId: bigint; name: string } | null = null;
    let departmentChanged: { from: string; to: string; toDeptId: bigint } | null = null;
    let priorityChanged: string | null = null;

    if (actor) {
      // Field-level permission checks (before applying changes).
      const wantsStatus =
        input.statusId !== undefined || input.status !== undefined;
      const wantsAssignee =
        input.assigneeEmail !== undefined || input.assignee !== undefined;
      const wantsTeam = input.teamId !== undefined;
      const wantsDepartment = input.department !== undefined;
      const wantsTopic = input.topic !== undefined;
      const wantsPriority = input.priority !== undefined;
      const wantsSubject = input.subject !== undefined;
      const wantsSla = input.slaId !== undefined;
      const wantsDue = input.dueAt !== undefined || input.duedate !== undefined;
      const wantsOverdue = input.overdue !== undefined;

      if (
        wantsPriority ||
        wantsSubject ||
        wantsTopic ||
        wantsSla ||
        wantsDue
      ) {
        assertTicketPermission(actor, row, "ticket.edit", "edit this ticket");
      }
      if (wantsOverdue) {
        assertTicketPermission(
          actor,
          row,
          "ticket.overdue",
          input.overdue ? "mark this ticket overdue" : "clear overdue on this ticket",
        );
      }
      if (wantsDepartment) {
        assertTicketPermission(
          actor,
          row,
          "ticket.transfer",
          "transfer this ticket",
        );
      }
      if (wantsAssignee) {
        const requestedAssignee = String(
          input.assigneeEmail ?? input.assignee ?? "",
        ).trim();
        const clearing = !requestedAssignee;
        const clearingTeamInSameRequest =
          wantsTeam && (!String(input.teamId ?? "").trim() || String(input.teamId ?? "").trim() === "0");
        if (Number(row.team_id || 0) > 0 && !clearingTeamInSameRequest && !clearing) {
          throw new ForbiddenException(
            "This ticket is assigned to a team. An administrator must unassign the team before assigning an individual agent.",
          );
        }
        // Transfer clearing assigneeEmail alongside department should not require ticket.release.
        if (clearing && !wantsDepartment) {
          assertTicketPermission(
            actor,
            row,
            "ticket.release",
            "release this ticket",
          );
        } else if (!clearing) {
          const actorEmail = String(actor.staff?.email || "")
            .trim()
            .toLowerCase();
          const assigningSelf = Boolean(
            actorEmail && requestedAssignee.toLowerCase() === actorEmail,
          );
          // Claiming or assigning a ticket to yourself is always allowed.
          // ticket.assign is only required when assigning another agent.
          if (!assigningSelf) {
            assertTicketPermission(
              actor,
              row,
              "ticket.assign",
              "assign this ticket",
            );
          }
        }
      }
      if (wantsTeam) {
        if (!actor.isAdmin && !actor.isSuperAdmin) {
          throw new ForbiddenException(
            "Only an administrator can assign or unassign a team.",
          );
        }
        const requestedTeamId = String(input.teamId ?? "").trim();
        const clearingTeam = !requestedTeamId || requestedTeamId === "0";
        if (clearingTeam && !wantsDepartment) {
          assertTicketPermission(
            actor,
            row,
            "ticket.release",
            "release this ticket from the team",
          );
        } else if (!clearingTeam) {
          assertTicketPermission(
            actor,
            row,
            "ticket.assign",
            "assign this ticket to a team",
          );
        }
      }
      if (wantsStatus) {
        // Determine transition type against current status.
        const currentStatusRow = await this.prisma.ticketStatus.findUnique({
          where: { id: row.status_id },
        });
        const currentState = String(
          currentStatusRow?.state || currentStatusRow?.name || "open",
        ).toLowerCase();
        const next = await this.resolveStatus(input.statusId, input.status);
        const nextState = String(next.state || next.name || "").toLowerCase();
        const closes = nextState === "closed" && currentState !== "closed";
        const reopens = nextState !== "closed" && currentState === "closed";
        if (closes || reopens) {
          assertTicketPermission(
            actor,
            row,
            "ticket.close",
            closes ? "close this ticket" : "reopen this ticket",
          );
        } else if (next.id !== row.status_id) {
          assertTicketPermission(
            actor,
            row,
            "ticket.edit",
            "change this ticket status",
          );
        }
        if (closes) {
          const assigneeEmail = input.assigneeEmail;
          const willHaveStaff =
            assigneeEmail !== undefined
              ? String(assigneeEmail || "").trim().length > 0
              : Number(row.staff_id || 0) > 0;
          const willHaveTeam =
            input.teamId !== undefined
              ? Boolean(String(input.teamId || "").trim() && String(input.teamId || "").trim() !== "0")
              : Number(row.team_id || 0) > 0;
          const willBeAssigned = willHaveStaff || willHaveTeam;
          if (!willBeAssigned) {
            throw new BadRequestException("Assign this ticket before resolving or closing it.");
          }
        }
        // Stash resolved status for use below by attaching to input (non-enumerable-ish not needed; just reuse via local var pattern below)
        (input as any).__resolvedStatus = next;
        (input as any).__currentStatusRow = currentStatusRow;
      }
    }

    if (input.statusId !== undefined || input.status !== undefined) {
      const status = await this.resolveStatus(input.statusId, input.status);
      ticketUpdate.status_id = status.id;
      const nextState = String(status.state || status.name || "").toLowerCase();
      const isReopenedStatus =
        String(status.name || "")
          .trim()
          .toLowerCase() === "reopened";
      const currentStatusRow = await this.prisma.ticketStatus.findUnique({
        where: { id: row.status_id },
      });
      const currentState = String(
        currentStatusRow?.state || currentStatusRow?.name || "open",
      ).toLowerCase();
      if (status.id !== row.status_id) {
        statusTransition = {
          from: currentStatusRow?.name || currentStatusRow?.state || "Previous",
          to: status.name || status.state || "Updated",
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
      } else if (nextState === "closed" && currentState !== "closed") {
        ticketUpdate.closed = now;
        ticketUpdate.isoverdue = 0;
        eventsToCreate.push({ event_id: 2n });
      } else if (nextState !== "closed" && currentState === "closed") {
        ticketUpdate.reopened = now;
        ticketUpdate.closed = null;
        eventsToCreate.push({ event_id: 3n });
      }
    }
    if (input.overdue !== undefined) {
      ticketUpdate.isoverdue = input.overdue ? 1 : 0;
      if (input.overdue) {
        ticketUpdate.overdue_at = now;
        if (!row.isoverdue) {
          eventsToCreate.push({ event_id: 8n });
        }
      } else {
        ticketUpdate.overdue_at = null;
      }
    }
    if (input.assigneeEmail !== undefined) {
      const staff = input.assigneeEmail
        ? await this.prisma.staff.findFirst({
            where: {
              email: {
                equals: String(input.assigneeEmail),
                mode: "insensitive",
              },
              isactive: 1,
            },
          })
        : null;
      if (input.assigneeEmail && !staff)
        throw new BadRequestException(
          "Choose an active agent or administrator.",
        );
      if (
        staff &&
        Number(staff.isadmin) &&
        !actor?.isSuperAdmin &&
        Number(staff.staff_id) !== actor?.staffId
      ) {
        throw new ForbiddenException(
          "Only an agent in your department can be assigned this ticket.",
        );
      }
      ticketUpdate.staff_id = BigInt(staff?.staff_id || 0);
      if (staff && BigInt(staff.staff_id) !== row.staff_id) {
        eventsToCreate.push({
          event_id: THREAD_EVENT_ASSIGNED,
          staff_id: BigInt(staff.staff_id),
        });
        assignedStaff = {
          staffId: staff.staff_id,
          name:
            [staff.firstname, staff.lastname].filter(Boolean).join(" ") ||
            staff.username ||
            "",
        };
      } else if (!staff && row.staff_id > 0n) {
        eventsToCreate.push({ event_id: THREAD_EVENT_RELEASED, staff_id: 0n });
      }
    } else if (input.assignee !== undefined)
      throw new BadRequestException(
        "Select an active agent from the staff directory.",
      );
    if (input.teamId !== undefined) {
      const rawTeamId = String(input.teamId ?? "").trim();
      const clearingTeam = !rawTeamId || rawTeamId === "0";
      if (clearingTeam) {
        ticketUpdate.team_id = 0n;
        if (row.team_id > 0n && !eventsToCreate.some((e) => e.event_id === THREAD_EVENT_RELEASED)) {
          eventsToCreate.push({ event_id: THREAD_EVENT_RELEASED, team_id: 0n });
        }
      } else {
        if (!/^\d+$/.test(rawTeamId)) {
          throw new BadRequestException("Choose an active team.");
        }
        const team = await this.prisma.team.findUnique({
          where: { team_id: BigInt(rawTeamId) },
        });
        if (!team || (Number(team.flags || 0) & 1) === 0) {
          throw new BadRequestException("Choose an active team.");
        }
        ticketUpdate.team_id = team.team_id;
        if (input.assigneeEmail === undefined && row.staff_id > 0n) {
          ticketUpdate.staff_id = 0n;
        }
        if (team.team_id !== row.team_id) {
          eventsToCreate.push({
            event_id: THREAD_EVENT_ASSIGNED,
            team_id: team.team_id,
            data: JSON.stringify({
              action: "assigned",
              assignedTo: team.name,
              assignedBy: actor ? (actor.staff ? [actor.staff.firstname, actor.staff.lastname].filter(Boolean).join(" ") || actor.staff.username : "Staff") : "SYSTEM",
            }).slice(0, 1024),
          });
          assignedTeam = { teamId: team.team_id, name: team.name };
        }
      }
    }
    const cdata: any = {};
    if (input.priority) {
      const priority = await this.prisma.ticketPriority.findFirst({
        where: {
          priority: { equals: String(input.priority), mode: "insensitive" },
        },
      });
      if (!priority)
        throw new BadRequestException("Choose a valid ticket priority.");
      cdata.priority = priority.priority;
      if (
        priority.priority.toLowerCase() !==
        String(before.priority || "").toLowerCase()
      ) {
        priorityChanged = priority.priority;
      }
    }
    if (input.subject !== undefined)
      cdata.subject = this.security.clean(input.subject, 255);
    if (input.department !== undefined) {
      const d = await this.prisma.department.findFirst({
        where: {
          name: { equals: String(input.department), mode: "insensitive" },
        },
      });
      if (!d) throw new BadRequestException("Choose a valid department.");
      // Transfer permission is already checked above; allow transfer to any active department.
      ticketUpdate.dept_id = d.id;
      if (d.id !== row.dept_id) {
        eventsToCreate.push({
          event_id: THREAD_EVENT_TRANSFERRED,
          dept_id: d.id,
        });
        departmentChanged = {
          from: before.department || String(row.dept_id),
          to: d.name,
          toDeptId: d.id,
        };
        if (input.assigneeEmail === undefined && row.staff_id > 0n) {
          ticketUpdate.staff_id = 0n;
          eventsToCreate.push({
            event_id: THREAD_EVENT_RELEASED,
            staff_id: 0n,
          });
        }
        if (
          (input.assigneeEmail === undefined || !input.assigneeEmail) &&
          row.team_id > 0n
        ) {
          ticketUpdate.team_id = 0n;
        }
      }
    }
    if (input.topic !== undefined) {
      const topic = await this.prisma.helpTopic.findFirst({
        where: { topic: { equals: String(input.topic), mode: "insensitive" } },
      });
      if (!topic) throw new BadRequestException("Choose a valid help topic.");
      ticketUpdate.topic_id = topic.topic_id;
    }
    let slaIdChanged = false;
    if (input.slaId !== undefined) {
      const requested = String(input.slaId ?? "");
      const nextId =
        /^\d+$/.test(requested) && requested !== "0" ? Number(requested) : 0;
      if (nextId) {
        const nextSla = await this.slaSchedule.getSla(nextId);
        if (!nextSla || !(Number(nextSla.flags) & 1))
          throw new BadRequestException("Choose an active SLA plan.");
      }
      ticketUpdate.sla_id = BigInt(nextId);
      slaIdChanged = true;
    }
    let dueChanged = false;
    let explicitDueChanged = false;
    if (input.dueAt !== undefined || input.duedate !== undefined) {
      const rawDue = input.dueAt !== undefined ? input.dueAt : input.duedate;
      const parsedDue = parseDueDate(rawDue);
      if (
        rawDue !== null &&
        rawDue !== undefined &&
        rawDue !== "" &&
        !parsedDue
      ) {
        throw new BadRequestException("Choose a valid due date.");
      }
      ticketUpdate.duedate = parsedDue;
      dueChanged = true;
      explicitDueChanged = true;
    }

    // osTicket transient SLA rules: on transfer or help topic change, a
    // transient SLA may be replaced by the new department/topic's
    // non-transient SLA. A permanent SLA stays attached to the ticket.
    if (
      !slaIdChanged &&
      (ticketUpdate.dept_id !== undefined ||
        ticketUpdate.topic_id !== undefined)
    ) {
      const [changedDepartment, changedTopic] = await Promise.all([
        this.prisma.department.findUnique({
          where: {
            id:
              ticketUpdate.dept_id !== undefined
                ? ticketUpdate.dept_id
                : row.dept_id,
          },
        }),
        this.prisma.helpTopic.findUnique({
          where: {
            topic_id:
              ticketUpdate.topic_id !== undefined
                ? ticketUpdate.topic_id
                : row.topic_id,
          },
        }),
      ]);
      const currentSla =
        Number(row.sla_id) > 0
          ? await this.slaSchedule.getSla(row.sla_id)
          : null;
      const currentTransient = currentSla
        ? Boolean(Number(currentSla.flags) & 2)
        : false;
      const currentMissing = !(Number(row.sla_id) > 0);
      const candidateId = await this.slaSchedule.resolveSlaId({
        explicitSlaId: 0,
        // Prefer the department's SLA when the ticket is transferred and the
        // help topic's SLA when the topic changes.
        source: ticketUpdate.dept_id !== undefined ? "email" : "web",
        topicSlaId: changedTopic?.sla_id,
        departmentSlaId: changedDepartment?.sla_id,
      });
      if (candidateId && candidateId !== Number(row.sla_id)) {
        const candidate = await this.slaSchedule.getSla(candidateId);
        const candidateActive = candidate
          ? Boolean(Number(candidate.flags) & 1)
          : false;
        const candidateTransient = candidate
          ? Boolean(Number(candidate.flags) & 2)
          : false;
        if (
          candidateActive &&
          (currentMissing || (currentTransient && !candidateTransient))
        ) {
          ticketUpdate.sla_id = BigInt(candidateId);
          slaIdChanged = true;
        }
      }
    }

    const nextSlaId =
      ticketUpdate.sla_id !== undefined
        ? Number(ticketUpdate.sla_id)
        : Number(row.sla_id);
    const nextDepartmentId =
      ticketUpdate.dept_id !== undefined
        ? Number(ticketUpdate.dept_id)
        : Number(row.dept_id);
    const clearingOverdue = input.overdue !== undefined && !input.overdue;
    if (clearingOverdue) {
      // Clearing overdue restarts the SLA countdown from now while keeping
      // the same SLA plan and leaving the ticket creation date untouched.
      ticketUpdate.sla_start = now;
      ticketUpdate.overdue_at = null;
      if (
        input.dueAt === undefined &&
        input.duedate === undefined &&
        row.duedate &&
        row.duedate.getTime() <= now.getTime()
      ) {
        ticketUpdate.duedate = null;
        dueChanged = true;
      }
    }
    if (
      clearingOverdue ||
      slaIdChanged ||
      ticketUpdate.dept_id !== undefined ||
      (nextSlaId > 0 && !row.est_duedate)
    ) {
      const estimated = nextSlaId
        ? await this.slaSchedule.estimateDueDate({
            slaId: nextSlaId,
            start: ticketUpdate.sla_start ?? row.sla_start ?? row.created,
            departmentId: nextDepartmentId,
          })
        : null;
      ticketUpdate.est_duedate = estimated;
      dueChanged = true;
    }

    const explicitDue =
      ticketUpdate.duedate !== undefined ? ticketUpdate.duedate : row.duedate;
    const estimatedDue =
      ticketUpdate.est_duedate !== undefined
        ? ticketUpdate.est_duedate
        : row.est_duedate;
    const effectiveDue =
      explicitDue && estimatedDue
        ? explicitDue.getTime() > estimatedDue.getTime()
          ? explicitDue
          : estimatedDue
        : explicitDue || estimatedDue;
    if (
      input.overdue === undefined &&
      (slaIdChanged || dueChanged || ticketUpdate.status_id !== undefined)
    ) {
      const resultingStatus =
        ticketUpdate.status_id !== undefined
          ? await this.prisma.ticketStatus.findUnique({
              where: { id: ticketUpdate.status_id },
            })
          : await this.prisma.ticketStatus.findUnique({
              where: { id: row.status_id },
            });
      const resultingClosed =
        String(
          resultingStatus?.state || resultingStatus?.name || "open",
        ).toLowerCase() === "closed";
      ticketUpdate.isoverdue =
        !resultingClosed &&
        effectiveDue &&
        effectiveDue.getTime() <= now.getTime()
          ? 1
          : 0;
    }
    const actorStaff =
      eventsToCreate.length && typeof actorStaffId === "number"
        ? await this.prisma.staff.findUnique({
            where: { staff_id: actorStaffId },
            select: {
              staff_id: true,
              firstname: true,
              lastname: true,
              username: true,
            },
          })
        : null;
    const actorStaffName = actorStaff
      ? [actorStaff.firstname, actorStaff.lastname].filter(Boolean).join(" ") ||
        actorStaff.username ||
        `Staff #${actorStaffId}`
      : "SYSTEM";
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: ticketUpdate,
      });
      if (Object.keys(cdata).length)
        await tx.ticketCdata.upsert({
          where: { ticket_id: row.ticket_id },
          create: { ticket_id: row.ticket_id, ...cdata },
          update: cdata,
        });
      if (eventsToCreate.length) {
        const thread = await this.threadFor(row.ticket_id);
        for (const ev of eventsToCreate) {
          let eventData = ev.data ?? null;
          if (!eventData && ev.event_id === 4n && assignedStaff) {
            const isClaimed =
              typeof actorStaffId === "number" &&
              actorStaffId === assignedStaff.staffId;
            eventData = JSON.stringify({
              action: isClaimed ? "claimed" : "assigned",
              assignedTo: assignedStaff.name,
              assignedBy: actorStaffName,
            }).slice(0, 1024);
          } else if (!eventData && ev.event_id === 5n) {
            eventData = JSON.stringify({
              action: "released",
              releasedBy: actorStaffName,
            }).slice(0, 1024);
          }
          await tx.threadEvent.create({
            data: {
              thread_id: thread.id,
              thread_type: "T",
              event_id: ev.event_id,
              staff_id: ev.staff_id ?? ticketUpdate.staff_id ?? row.staff_id,
              team_id: ev.team_id ?? row.team_id,
              dept_id: ev.dept_id ?? ticketUpdate.dept_id ?? row.dept_id,
              topic_id: ev.topic_id ?? ticketUpdate.topic_id ?? row.topic_id,
              username: actorStaffName.slice(0, 128),
              uid:
                typeof actorStaffId === "number" ? BigInt(actorStaffId) : null,
              uid_type: "S",
              data: eventData,
              timestamp: now,
            },
          });
        }
        if (departmentChanged) {
          await tx.threadEntry.create({
            data: {
              thread_id: thread.id,
              staff_id: 0n,
              user_id: 0n,
              type: "N",
              flags: 0n,
              poster: "System",
              source: "WEB",
              title: "Department Transferred",
              body: `Transferred from ${departmentChanged.from} to ${departmentChanged.to} by ${actorStaffName}.`,
              format: "text",
              ip_address: "",
              created: now,
              updated: now,
            },
          });
        }
      }
      if (departmentChanged) {
        const linkedTasks = await tx.task.findMany({
          where: {
            object_type: "T",
            object_id: row.ticket_id,
            dept_id: { not: departmentChanged.toDeptId },
          },
        });
        if (linkedTasks.length) {
          const cdataRows = await tx.taskCdata.findMany({
            where: { task_id: { in: linkedTasks.map((t) => t.id) } },
          });
          const titleMap = new Map(cdataRows.map((c) => [String(c.task_id), c.title || ""]));
          for (const linked of linkedTasks) {
            await tx.task.update({
              where: { id: linked.id },
              data: { dept_id: departmentChanged.toDeptId, updated: now },
            });
            const taskThread = await tx.thread.findFirst({
              where: { object_id: linked.id, object_type: "A" },
              select: { id: true },
            });
            if (taskThread) {
              await tx.threadEvent.create({
                data: {
                  thread_id: taskThread.id,
                  thread_type: "A",
                  event_id: 6,
                  staff_id: linked.staff_id,
                  team_id: linked.team_id,
                  dept_id: departmentChanged.toDeptId,
                  topic_id: 0n,
                  username: actorStaffName.slice(0, 128),
                  uid: typeof actorStaffId === "number" ? BigInt(actorStaffId) : null,
                  uid_type: "S",
                  data: JSON.stringify({
                    fromDeptId: String(linked.dept_id),
                    toDeptId: String(departmentChanged.toDeptId),
                    viaTicketId: String(row.ticket_id),
                  }),
                  timestamp: now,
                },
              });
            }
            transferredTasks.push({
              id: linked.id,
              number: linked.number,
              title: titleMap.get(String(linked.id)) || "(untitled task)",
              fromDeptId: linked.dept_id,
              toDeptId: departmentChanged.toDeptId,
              staff_id: linked.staff_id,
              team_id: linked.team_id,
            });
          }
        }
      }
    });
    const updatedView = await this.view(
      await this.prisma.ticket.findUniqueOrThrow({
        where: { ticket_id: row.ticket_id },
      }),
    );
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
    if (assignedTeam) {
      await this.notifications.notifyTicketAssignedToTeam(updatedView, {
        teamId: assignedTeam.teamId,
        teamName: assignedTeam.name,
        excludeStaffIds,
        actorName: actorStaffName,
        dedupeKey: `team-assign:${row.ticket_id}:${stampKey}`,
      });
    }
    if (priorityChanged) {
      await this.notifications.notifyTicketChange(updatedView, {
        type: "ticket_priority",
        title: `Priority changed on ticket #${updatedView.number}`,
        body: `Priority changed from ${before.priority} to ${updatedView.priority} for "${before.subject}".`,
        dedupeKey: `priority:${row.ticket_id}:${stampKey}`,
        excludeStaffIds,
      });
    }
    if (departmentChanged) {
      await this.notifications.notifyTicketTransferred(updatedView, {
        fromDepartment: departmentChanged.from,
        toDepartment: departmentChanged.to,
        toDeptId: departmentChanged.toDeptId,
        actorName: actorStaffName,
        dedupeKey: `department:${row.ticket_id}:${stampKey}`,
        excludeStaffIds,
      });
      for (const transferred of transferredTasks) {
        await this.notifications.notifyTaskTransferred(
          {
            id: transferred.id,
            number: transferred.number,
            title: transferred.title,
            deptId: transferred.toDeptId,
            departmentName: departmentChanged.to,
            assigneeId: transferred.staff_id,
            teamId: transferred.team_id,
          },
          {
            fromDepartment: departmentChanged.from,
            toDepartment: departmentChanged.to,
            toDeptId: departmentChanged.toDeptId,
            actorStaffId,
          },
        );
      }
    }
    if (
      (slaIdChanged || dueChanged) &&
      (updatedView.dueAt !== before.dueAt ||
        updatedView.duedate !== before.duedate ||
        String(updatedView.slaId) !== String(before.slaId))
    ) {
      const explicitDueSet = Boolean(explicitDueChanged && updatedView.duedate);
      await this.notifications.notifyDeadlineChanged(updatedView, {
        dueAt: updatedView.dueAt || null,
        slaName: updatedView.slaName,
        explicitDue: explicitDueSet,
        audience: "staff",
        excludeStaffIds,
        dedupeKey: `deadline:${row.ticket_id}:${stampKey}`,
      });
    }
    if (input.overdue !== undefined && input.overdue && !row.isoverdue) {
      await this.notifications.notifyTicketOverdue(row.ticket_id);
    }
    return { ticket: updatedView };
  }

  private async isEmailBanned(email: string): Promise<boolean> {
    const normalized = String(email || "").trim().toLowerCase();
    if (!normalized) return false;
    const banConfig = await this.prisma.config.findUnique({
      where: {
        namespace_key: { namespace: "react_app_state", key: "banlist" },
      },
    });
    const banlist = parse(banConfig?.value);
    return (
      Array.isArray(banlist) &&
      banlist.some(
        (item: any) =>
          String(item?.email || "").trim().toLowerCase() === normalized,
      )
    );
  }

  async banEmail(number: string, staffId?: number) {
    if (typeof staffId === "number")
      await this.assertStaffTicketPermission(
        number,
        staffId,
        "ticket.ban",
        "ban this ticket requester",
      );
    const { view } = await this.get(number);
    const email = view.requesterEmail.toLowerCase();
    if (!email)
      throw new NotFoundException("Ticket requester email was not found.");
    const key = "banlist";
    const current = await this.prisma.config.findUnique({
      where: { namespace_key: { namespace: "react_app_state", key } },
    });
    const banlist = parse(current?.value);
    const records: Array<{ id: string; email: string; reason: string }> =
      Array.isArray(banlist) ? banlist : [];
    const existing = records.find(
      (item) => String(item.email || "").toLowerCase() === email,
    );
    const entry = existing || {
      id: `ban-${randomUUID()}`,
      email,
      reason: `Banned from ticket #${view.number}`,
    };
    if (!existing) records.push(entry);
    const value = JSON.stringify(records);
    await this.prisma.config.upsert({
      where: { namespace_key: { namespace: "react_app_state", key } },
      create: { namespace: "react_app_state", key, value },
      update: { value, updated: new Date() },
    });
    return { banned: true, email, reason: entry.reason };
  }

  async delete(number: string, actor: TicketDeleteActor) {
    if (
      !actor ||
      !/^\d+$/.test(String(actor.staffId ?? "")) ||
      Number(actor.staffId) <= 0
    ) {
      throw new BadRequestException(
        "Deleting a ticket requires an authenticated staff actor.",
      );
    }
    await this.assertStaffTicketPermission(
      number,
      Number(actor.staffId),
      "ticket.delete",
      "delete this ticket",
    );
    const row = await this.prisma.ticket.findFirst({
      where: {
        OR: [
          { number },
          ...(/^\d+$/.test(number) ? [{ ticket_id: bi(number) }] : []),
        ],
      },
    });
    if (!row) throw new NotFoundException("Ticket not found.");
    const [cdata, requesterEmailRow, requester, department, status] =
      await Promise.all([
        this.prisma.ticketCdata.findUnique({
          where: { ticket_id: row.ticket_id },
        }),
        this.prisma.userEmail.findUnique({ where: { id: row.user_email_id } }),
        row.user_id > 0n
          ? this.prisma.user.findUnique({ where: { id: row.user_id } })
          : null,
        row.dept_id > 0n
          ? this.prisma.department.findUnique({ where: { id: row.dept_id } })
          : null,
        row.status_id > 0n
          ? this.prisma.ticketStatus.findUnique({
              where: { id: row.status_id },
            })
          : null,
      ]);
    const deletedAt = new Date();
    const actorName =
      String(actor.name || "")
        .replace(/\s+/g, " ")
        .trim() || `Staff #${String(actor.staffId)}`;
    const actorEmail = String(actor.email || "").trim() || "unknown";
    const actorRole = String(actor.role || "staff");
    const actorIp = String(actor.ipAddress || "").trim() || "127.0.0.1";
    const ticketNumber = String(row.number || row.ticket_id);
    const subject =
      String(cdata?.subject || "")
        .replace(/\s+/g, " ")
        .trim() || "(no subject)";
    const requesterName =
      String(requester?.name || "")
        .replace(/\s+/g, " ")
        .trim() || "Unknown requester";
    const requesterEmail =
      String(requesterEmailRow?.address || "").trim() || "unknown";
    const departmentName =
      String(department?.name || "").trim() ||
      `Department #${String(row.dept_id)}`;
    const statusName =
      String(status?.name || status?.state || "").trim() ||
      `Status #${String(row.status_id)}`;
    const priority = String(cdata?.priority || "").trim() || "normal";
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      const thread = await tx.thread.findUnique({
        where: {
          object_id_object_type: { object_id: row.ticket_id, object_type: "T" },
        },
      });
      await tx.threadEvent.create({
        data: {
          thread_id: thread?.id || 0n,
          thread_type: "T",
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
        const entries = await tx.threadEntry.findMany({
          where: { thread_id: thread.id },
          select: { id: true },
        });
        const entryIds = entries.map((entry) => entry.id);
        const attachments = entryIds.length
          ? await tx.attachment.findMany({
              where: { object_id: { in: entryIds } },
              select: { file_id: true },
            })
          : [];
        await tx.threadCollaborator.deleteMany({
          where: { thread_id: Number(thread.id) },
        });
        if (entryIds.length) {
          await tx.attachment.deleteMany({
            where: { object_id: { in: entryIds } },
          });
          await tx.threadEntry.deleteMany({ where: { thread_id: thread.id } });
        }
        await tx.thread.delete({ where: { id: thread.id } });
        for (const fileId of [
          ...new Set(
            attachments.map((attachment) => attachment.file_id.toString()),
          ),
        ].map((value) => BigInt(value))) {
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
            ...(row.number
              ? [{ ticket_id: null, ticket_number: row.number }]
              : []),
          ],
        },
      });
      await tx.task.deleteMany({
        where: { object_id: row.ticket_id, object_type: "T" },
      });
      await tx.ticket.updateMany({
        where: { ticket_pid: row.ticket_id },
        data: { ticket_pid: null },
      });
      await tx.ticketCdata.deleteMany({ where: { ticket_id: row.ticket_id } });
      await tx.ticket.delete({ where: { ticket_id: row.ticket_id } });
      // Immutable audit trail for ticket deletion. Written regardless of the
      // configured syslog threshold and protected from delete/purge endpoints.
      await tx.syslog.create({
        data: {
          log_type: SyslogLogTypeEnum.WARNING,
          title: `Ticket #${ticketNumber} deleted by ${actorName}`.slice(
            0,
            255,
          ),
          log: [
            "Ticket deletion audit record (immutable)",
            `Deleted by: ${actorName} <${actorEmail}>`,
            `Staff ID: ${String(actor.staffId)}`,
            `Role: ${actorRole}`,
            `IP address: ${actorIp}`,
            `Deleted at: ${deletedAt.toISOString()}`,
            "",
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
          ].join("\n"),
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
    if (typeof staffId === "number")
      await this.assertStaffTicketPermission(
        number,
        staffId,
        "ticket.edit",
        "manage ticket collaborators",
      );
    const { row } = await this.get(number);
    const requester =
      (
        await this.prisma.userEmail.findUnique({
          where: { id: row.user_email_id },
        })
      )?.address.toLowerCase() || "";
    const unique = new Map<
      string,
      { name: string; email: string; active: boolean }
    >();
    for (const person of Array.isArray(raw) ? raw : []) {
      const email = this.security.email(person?.email);
      if (!this.security.validEmail(email) || email === requester) continue;
      unique.set(email, {
        name: this.security.clean(person?.name, 128) || email,
        email,
        active: person?.active !== false,
      });
    }
    const thread = await this.threadFor(row.ticket_id);
    const existingRows = await this.prisma.threadCollaborator.findMany({
      where: { thread_id: Number(thread.id) },
    });
    const existingActive = new Set(
      existingRows
        .filter((item) => Number(item.flags || 0) & 1)
        .map((item) => String(item.user_id)),
    );
    const existingIds = existingRows.map((item) => BigInt(item.user_id));
    const [existingUsers, existingEmails] = existingIds.length
      ? await Promise.all([
          this.prisma.user.findMany({
            where: { id: { in: existingIds } },
            select: { id: true, name: true },
          }),
          this.prisma.userEmail.findMany({
            where: { user_id: { in: existingIds } },
            select: { user_id: true, address: true },
            orderBy: { id: "asc" },
          }),
        ])
      : [[], []];
    const existingNameById = new Map(
      existingUsers.map((u) => [String(u.id), u.name || ""]),
    );
    const existingEmailById = new Map<string, string>();
    for (const e of existingEmails) {
      if (!existingEmailById.has(String(e.user_id))) {
        existingEmailById.set(String(e.user_id), e.address || "");
      }
    }
    const existingByUserId = new Map(
      existingRows.map((item) => {
        const uid = String(item.user_id);
        const emailAddr = existingEmailById.get(uid) || "";
        return [
          uid,
          {
            userId: uid,
            name: existingNameById.get(uid) || emailAddr,
            email: emailAddr,
            active: Boolean(Number(item.flags || 0) & 1),
          },
        ];
      }),
    );
    const addedUserIds: bigint[] = [];
    const savedCollaborators: Array<{
      userId: string;
      name: string;
      email: string;
      active: boolean;
    }> = [];
    const staffRow =
      typeof staffId === "number"
        ? await this.prisma.staff.findUnique({
            where: { staff_id: staffId },
            select: { firstname: true, lastname: true },
          })
        : null;
    const actorName = staffRow
      ? [staffRow.firstname, staffRow.lastname].filter(Boolean).join(" ")
      : "SYSTEM";
    const transferredTasks: Array<{
      id: bigint;
      number: string | null;
      title: string;
      fromDeptId: bigint;
      toDeptId: bigint;
      staff_id: bigint;
      team_id: bigint;
    }> = [];
    await this.prisma.$transaction(async (tx) => {
      await tx.threadCollaborator.deleteMany({
        where: { thread_id: Number(thread.id) },
      });
      for (const person of unique.values()) {
        const userId = await this.ensureUser(person.name, person.email);
        if (person.active && !existingActive.has(String(userId))) {
          addedUserIds.push(userId);
        }
        await tx.threadCollaborator.create({
          data: {
            thread_id: Number(thread.id),
            user_id: Number(userId),
            flags: person.active ? 1 : 0,
            created: new Date(),
            updated: new Date(),
          },
        });
        savedCollaborators.push({
          userId: String(userId),
          name: person.name,
          email: person.email,
          active: person.active,
        });
      }
      await tx.threadEvent.create({
        data: {
          thread_id: thread.id,
          thread_type: "T",
          event_id: 12n,
          staff_id: BigInt(staffId || 0),
          team_id: row.team_id,
          dept_id: row.dept_id,
          topic_id: row.topic_id,
          username: actorName.slice(0, 128),
          uid: BigInt(staffId || 0),
          uid_type: staffId ? "S" : "U",
          data: JSON.stringify({
            count: savedCollaborators.length,
            activeCount: savedCollaborators.filter((c) => c.active).length,
          }).slice(0, 1024),
          timestamp: new Date(),
        },
      });
      await tx.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: { updated: new Date() },
      });
    });
    if (addedUserIds.length) {
      const cdata = await this.prisma.ticketCdata.findUnique({
        where: { ticket_id: row.ticket_id },
      });
      const ticketSubject = cdata?.subject || "(no subject)";
      await this.notifications.notifyCollaboratorsAdded(
        {
          id: row.ticket_id,
          number: row.number,
          subject: ticketSubject,
        },
        addedUserIds,
      );
      const addedIdSet = new Set(addedUserIds.map((id) => String(id)));
      const addedPeople = savedCollaborators.filter(
        (person) => person.active && person.email && addedIdSet.has(person.userId),
      );
      for (const person of addedPeople) {
        const displayName = person.name && person.name !== person.email ? person.name : person.email;
        void this.mail.sendNotice(
          person.email,
          `Added as collaborator on ticket #${row.number || String(row.ticket_id)}`,
          [
            `Hello ${displayName},`,
            "",
            `${actorName} added you as a collaborator on ticket #${row.number || String(row.ticket_id)} ("${ticketSubject}").`,
            "",
            `You will receive email notifications for future updates on this ticket. You can also view the ticket via Check Status using ticket #${row.number || String(row.ticket_id)} and your email address (${person.email}).`,
          ].join("\n"),
          row.number || String(row.ticket_id),
          [],
          undefined,
          savedCollaborators,
        );
      }
    }
    const savedByUserId = new Map(
      savedCollaborators.map((person) => [person.userId, person]),
    );
    const added = savedCollaborators.filter(
      (person) => !existingByUserId.has(person.userId),
    );
    const removed = Array.from(existingByUserId.values()).filter(
      (person) => !savedByUserId.has(person.userId),
    );
    const enabled = savedCollaborators.filter((person) => {
      const prev = existingByUserId.get(person.userId);
      return Boolean(prev && !prev.active && person.active);
    });
    const disabled = savedCollaborators.filter((person) => {
      const prev = existingByUserId.get(person.userId);
      return Boolean(prev && prev.active && !person.active);
    });
    return {
      collaborators: savedCollaborators,
      changes: { added, removed, enabled, disabled },
    };
  }

  async setBranch(number: string, branchId: string, staffId?: number) {
    if (typeof staffId === "number") {
      await this.assertStaffTicketPermission(
        number,
        staffId,
        "ticket.edit",
        "change the ticket branch",
      );
    }
    const { row } = await this.get(number);
    const branch = branchId
      ? await this.prisma.branch.findFirst({
          where: { id: bi(branchId), active: 1 },
        })
      : null;
    if (branchId && !branch)
      throw new BadRequestException("Selected branch is unavailable.");
    const data = await this.prisma.ticketCdata.findUnique({
      where: { ticket_id: row.ticket_id },
    });
    await this.prisma.$transaction([
      this.prisma.ticketCdata.update({
        where: { ticket_id: row.ticket_id },
        data: { branch_id: bi(branchId) },
      }),
      this.prisma.ticket.update({
        where: { ticket_id: row.ticket_id },
        data: { updated: new Date() },
      }),
    ]);
    return { ticket: await this.view(row) };
  }
}

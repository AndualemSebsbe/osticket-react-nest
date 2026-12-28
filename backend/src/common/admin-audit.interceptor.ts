import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, mergeMap } from 'rxjs';
import { SyslogLogTypeEnum } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { ApiSecurityService } from './api-security.service';
import { ADMIN_ACTION_LOGGER } from './audit-log.constants';
import { AUDIT_ACTOR_KEY, AuditActor } from './audit-actor';

const SENSITIVE_KEYS = new Set([
  'password',
  'currentpassword',
  'newpassword',
  'passwd',
  'token',
  'accesstoken',
  'refreshtoken',
  'session',
  'apikey',
  'secret',
  'authorization',
  'cookie',
]);

function clean(value: any, depth = 0): any {
  if (value === null || value === undefined || depth > 5) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return '[buffer]';
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => clean(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEYS.has(key.toLowerCase()) ? '[REDACTED]' : clean(item, depth + 1),
      ]),
    );
  }
  return String(value);
}

function json(value: any) {
  try {
    const serialized = JSON.stringify(clean(value), (_key, item) => typeof item === 'bigint' ? item.toString() : item);
    return serialized.length > 8000 ? `${serialized.slice(0, 8000)}…` : serialized;
  } catch {
    return '[unserializable]';
  }
}

function matchesPath(path: string, ...prefixes: string[]) {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

const ACTION_VERBS: Record<string, string> = {
  POST: 'created/requested',
  PUT: 'updated',
  PATCH: 'updated',
  DELETE: 'deleted',
};

const TICKET_OPEN_DEDUP_MS = 10_000;

function parseMaybeJson(value: unknown): any {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return value; }
  }
  return value;
}

function normalizeAuditBody(path: string, body: any): any {
  if (!body || typeof body !== 'object') return body;
  const p = path.toLowerCase();
  if (/^tickets\/[^/]+\/replies?$/.test(p) && typeof body.reply === 'string') {
    const parsed = parseMaybeJson(body.reply);
    if (parsed && typeof parsed === 'object') return parsed;
  }
  if (p === 'tickets' && typeof body.ticket === 'string') {
    const parsed = parseMaybeJson(body.ticket);
    if (parsed && typeof parsed === 'object') return parsed;
  }
  return body;
}

function isTicketQueueOrSearchRead(method: string, path: string) {
  if (method !== 'POST') return false;
  const p = path.toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
  return (
    /^tickets\/queues\/[^/]+\/tickets$/.test(p) ||
    p === 'tickets/search' ||
    p === 'tickets/advanced-search'
  );
}

function isAutoTicketLockAction(method: string, path: string) {
  const p = path.toLowerCase();
  return (method === 'POST' || method === 'DELETE') && /^tickets\/[^/]+\/lock$/.test(p);
}

function isStaffTicketOpen(method: string, path: string) {
  return method === 'GET' && /^tickets\/[^/]+\/staff$/.test(path.toLowerCase());
}

type AssignmentAuditInfo = {
  assignmentAction: 'claimed' | 'assigned' | 'released';
  claimed: boolean;
  assignedTo?: string;
  assignedToEmail?: string;
  assignedBy?: string;
};

function resolveAssignmentAudit(
  method: string,
  path: string,
  body: any,
  result: any,
  actor?: AuditActor,
): AssignmentAuditInfo | null {
  const m = method.toUpperCase();
  const p = path.toLowerCase();
  const ticket = result?.ticket && typeof result.ticket === 'object' ? result.ticket : null;
  const assignedTo = String(ticket?.assignee || '').trim();
  const assignedToEmail = String(ticket?.assigneeEmail || '').trim();
  const assignedStaffId = String(ticket?.assigneeStaffId || '').trim();
  const hasResolvedAssignee = Boolean(assignedTo || assignedToEmail || (assignedStaffId && assignedStaffId !== '0'));
  const actorId = String(actor?.id || '').trim();
  const actorEmail = String(actor?.email || '').trim().toLowerCase();
  const actorName = String(actor?.name || actor?.email || '').trim();
  const has = (k: string) => body && typeof body === 'object' && body[k] != null && body[k] !== '';
  const hasKey = (k: string) => Boolean(body && typeof body === 'object' && k in body);

  const isSameAsActor = (candidateEmail: string, candidateId: string) => {
    if (actorId && candidateId && candidateId !== '0' && actorId === candidateId) return true;
    if (actorEmail && candidateEmail && actorEmail === candidateEmail.toLowerCase()) return true;
    return false;
  };

  if (m === 'POST' && p === 'tickets') {
    if (!hasResolvedAssignee) return null;
    const claimed = isSameAsActor(assignedToEmail, assignedStaffId);
    return {
      assignmentAction: claimed ? 'claimed' : 'assigned',
      claimed,
      assignedTo: assignedTo || (claimed ? actorName : assignedToEmail || `Staff #${assignedStaffId}`),
      assignedToEmail: assignedToEmail || undefined,
      assignedBy: actorName || undefined,
    };
  }

  if ((m === 'PATCH' || m === 'PUT') && /^tickets\/[^/]+$/.test(p)) {
    const hasAssigneeField =
      hasKey('assigneeEmail') ||
      hasKey('assigneeId') ||
      hasKey('staffId') ||
      hasKey('teamId') ||
      hasKey('assignee');
    if (!hasAssigneeField) return null;
    const hasAssigneeValue =
      has('assigneeEmail') ||
      has('assigneeId') ||
      has('staffId') ||
      has('teamId') ||
      has('assignee');
    const hasDeptTransfer = has('department') || has('deptId');
    if (hasAssigneeValue || hasResolvedAssignee) {
      const requestedEmail = String(body?.assigneeEmail || '').trim();
      const targetEmail = assignedToEmail || requestedEmail;
      const targetId = assignedStaffId || String(body?.staffId || body?.assigneeId || '').trim();
      const claimed = isSameAsActor(targetEmail, targetId);
      return {
        assignmentAction: claimed ? 'claimed' : 'assigned',
        claimed,
        assignedTo:
          assignedTo ||
          (claimed ? actorName : targetEmail || String(body?.assignee || body?.teamId || targetId || '')),
        assignedToEmail: targetEmail || undefined,
        assignedBy: actorName || undefined,
      };
    }
    if (!hasDeptTransfer) {
      return {
        assignmentAction: 'released',
        claimed: false,
        assignedBy: actorName || undefined,
      };
    }
  }
  return null;
}

function formatUpdateChanges(
  ticketRef: string,
  body: any,
  assignment?: AssignmentAuditInfo | null,
): string {
  const has = (k: string) => body && typeof body === 'object' && body[k] != null && body[k] !== '';
  const hasKey = (k: string) => Boolean(body && typeof body === 'object' && k in body);
  const actions: string[] = [];

  if (hasKey('overdue')) {
    actions.push(body.overdue ? `marked ${ticketRef} as overdue` : `cleared overdue on ${ticketRef}`);
  }
  if (has('department') || has('deptId')) {
    actions.push(`transferred ${ticketRef} to ${has('department') ? String(body.department) : 'another department'}`);
  }
  if (assignment?.assignmentAction === 'claimed') {
    actions.push(`claimed ${ticketRef}`);
  } else if (assignment?.assignmentAction === 'assigned') {
    const toLabel = assignment.assignedTo || assignment.assignedToEmail || 'an agent';
    actions.push(`assigned ${ticketRef} to ${toLabel}`);
  } else if (assignment?.assignmentAction === 'released') {
    actions.push(`released ${ticketRef}`);
  }
  if (has('status') || has('statusId')) {
    actions.push(`updated status on ${ticketRef}`);
  }
  if (has('priority')) {
    actions.push(`updated priority on ${ticketRef}`);
  }
  if (has('slaId')) {
    actions.push(`updated SLA plan on ${ticketRef}`);
  }
  if (has('dueAt') || has('duedate')) {
    actions.push(`updated due date on ${ticketRef}`);
  }
  if (has('topicId') || has('topic')) {
    actions.push(`updated help topic on ${ticketRef}`);
  }
  if (has('subject')) {
    actions.push(`updated subject on ${ticketRef}`);
  }

  if (actions.length === 1) return actions[0];
  if (actions.length > 1) return actions.join(' & ');
  return `updated ${ticketRef}`;
}

function formatActionLabel(
  method: string,
  path: string,
  params: any,
  body: any,
  result: any,
  assignment?: AssignmentAuditInfo | null,
  referralTarget?: { targetType: string; targetId: string; targetName: string; targetEmail?: string } | null,
): string {
  const m = method.toUpperCase();
  const p = path.toLowerCase();
  const ticketNum = params?.number || result?.ticket?.number || result?.number || '';
  const ticketRef = ticketNum ? `ticket #${ticketNum}` : 'a ticket';

  if (isStaffTicketOpen(m, p)) return `viewed ${ticketRef}`;
  if (m === 'POST' && p === 'tickets') {
    if (assignment?.assignmentAction === 'claimed') return `created and claimed ${ticketRef}`;
    if (assignment?.assignmentAction === 'assigned') {
      const toLabel = assignment.assignedTo || assignment.assignedToEmail || 'an agent';
      return `created ${ticketRef} and assigned it to ${toLabel}`;
    }
    return `created ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/replies?$/.test(p)) {
    const isNote = body?.internal === true || body?.kind === 'note' || body?.type === 'note' || body?.isNote === true;
    return isNote ? `added an internal note to ${ticketRef}` : `replied to ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/notes?$/.test(p)) return `added an internal note to ${ticketRef}`;
  if (m === 'POST' && /^tickets\/[^/]+\/merge$/.test(p)) {
    const secondary = body?.secondaryNumber || body?.mergeNumber || result?.merged?.number || '';
    return secondary ? `merged ticket #${secondary} into ${ticketRef}` : `merged ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/unmerge$/.test(p)) {
    const secondary = body?.secondaryNumber || body?.ticketNumber || body?.otherNumber || '';
    return secondary ? `unmerged ticket #${secondary} from ${ticketRef}` : `unmerged ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/link$/.test(p)) {
    const secondary = body?.secondaryNumber || body?.ticketNumber || body?.otherNumber || result?.linked?.number || '';
    return secondary ? `linked ticket #${secondary} to ${ticketRef}` : `linked ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/unlink$/.test(p)) {
    const secondary = body?.secondaryNumber || body?.ticketNumber || body?.otherNumber || '';
    return secondary ? `unlinked ticket #${secondary} from ${ticketRef}` : `unlinked ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/refer$/.test(p)) {
    const targetLabel = referralTarget?.targetName || referralTarget?.targetEmail || (referralTarget?.targetType ? `${referralTarget.targetType} #${referralTarget.targetId}` : '');
    return targetLabel ? `referred ${ticketRef} to ${targetLabel}` : `referred ${ticketRef}`;
  }
  if ((m === 'PATCH' || m === 'PUT') && /^tickets\/[^/]+\/messages\/[^/]+$/.test(p)) {
    return `edited a message on ${ticketRef}`;
  }
  if (m === 'POST' && /^tickets\/[^/]+\/ban-email$/.test(p)) return `banned requester email on ${ticketRef}`;
  if (m === 'PUT' && /^tickets\/[^/]+\/collaborators$/.test(p)) return `updated collaborators on ${ticketRef}`;
  if ((m === 'PATCH' || m === 'PUT') && /^tickets\/[^/]+\/branch$/.test(p)) return `updated branch on ${ticketRef}`;
  if (m === 'POST' && /^tickets\/[^/]+\/lock$/.test(p)) return `locked ${ticketRef}`;
  if (m === 'DELETE' && /^tickets\/[^/]+\/lock$/.test(p)) return `unlocked ${ticketRef}`;
  if ((m === 'PATCH' || m === 'PUT') && /^tickets\/[^/]+$/.test(p)) {
    return formatUpdateChanges(ticketRef, body, assignment);
  }
  if (m === 'DELETE' && /^tickets\/[^/]+$/.test(p)) return `deleted ${ticketRef}`;
  if (m === 'POST' && p === 'tickets/search/saved') return 'saved a ticket search';
  if (m === 'PUT' && /^tickets\/search\/saved\/[^/]+$/.test(p)) return 'updated a saved ticket search';
  if (m === 'DELETE' && /^tickets\/search\/saved\/[^/]+$/.test(p)) return 'deleted a saved ticket search';
  if (m === 'PUT' && p === 'tickets/search/settings') return 'updated ticket search settings';

  if (m === 'POST' && /^admin\/agents$/.test(p)) return `created staff/agent${body?.email ? ` (${String(body.email).slice(0, 80)})` : ''}`;
  if ((m === 'PUT' || m === 'PATCH') && /^admin\/agents\/[^/]+$/.test(p)) return `updated staff/agent${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'DELETE' && /^admin\/agents\/[^/]+$/.test(p)) return `deleted staff/agent${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'POST' && /^admin\/agents\/[^/]+\/set-password$/.test(p)) return `reset password for staff/agent${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'POST' && /^admin\/agents\/mass-action$/.test(p)) return 'ran bulk action on staff/agents';

  if (m === 'POST' && /^admin\/sla-plans$/.test(p)) return `created SLA plan${body?.name ? ` "${String(body.name).slice(0, 80)}"` : ''}`;
  if ((m === 'PUT' || m === 'PATCH') && /^admin\/sla-plans\/[^/]+$/.test(p)) return `updated SLA plan${params?.id ? ` #${params.id}` : ''}${body?.name ? ` "${String(body.name).slice(0, 80)}"` : ''}`;
  if (m === 'DELETE' && /^admin\/sla-plans\/[^/]+$/.test(p)) return `deleted SLA plan${params?.id ? ` #${params.id}` : ''}`;

  const label = path
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      if (segment.startsWith(':')) {
        const paramKey = segment.slice(1);
        return params?.[paramKey] != null ? String(params[paramKey]) : segment;
      }
      return segment;
    })
    .join(' / ');
  return `${ACTION_VERBS[m] || m} ${label}`;
}

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  private readonly recentTicketOpens = new Map<string, number>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  private shouldRecordTicketOpen(staffId: string, ticketNumber: string): boolean {
    const now = Date.now();
    for (const [key, ts] of this.recentTicketOpens) {
      if (now - ts > TICKET_OPEN_DEDUP_MS) this.recentTicketOpens.delete(key);
    }
    const dedupKey = `${staffId}:${ticketNumber}`;
    const prev = this.recentTicketOpens.get(dedupKey);
    if (prev && now - prev < TICKET_OPEN_DEDUP_MS) return false;
    this.recentTicketOpens.set(dedupKey, now);
    return true;
  }

  private async resolveReferralTarget(path: string, body: any) {
    if (!/^tickets\/[^/]+\/refer$/i.test(path) || !body || typeof body !== 'object') return null;
    const rawType = String(body.targetType || '').toLowerCase();
    const targetType = rawType === 'dept' ? 'department' : rawType;
    const targetId = String(body.targetId || '').trim();
    if (!targetType || !targetId || !/^\d+$/.test(targetId)) return null;
    try {
      if (targetType === 'staff') {
        const staff = await this.prisma.staff.findUnique({ where: { staff_id: Number(targetId) } });
        if (staff) {
          const targetName = [staff.firstname, staff.lastname].filter(Boolean).join(' ') || staff.username || `Staff #${staff.staff_id}`;
          return { targetType, targetId, targetName, targetEmail: staff.email || undefined };
        }
      } else if (targetType === 'team') {
        const team = await this.prisma.team.findUnique({ where: { team_id: BigInt(targetId) } });
        if (team) return { targetType, targetId, targetName: team.name || `Team #${targetId}` };
      } else if (targetType === 'department') {
        const dept = await this.prisma.department.findUnique({ where: { id: BigInt(targetId) } });
        if (dept) return { targetType, targetId, targetName: dept.name || `Department #${targetId}` };
      }
    } catch {
      // Fallback to raw targetType/targetId below.
    }
    return { targetType, targetId, targetName: `${targetType} #${targetId}` };
  }

  /** Ticket and task controllers are not behind AdminGuard, so resolve the actor here. */
  private async staffActor(req: any): Promise<AuditActor | undefined> {
    try {
      const meta = this.security.requestMeta(req);
      const session = await this.security.readSession(req.headers?.['x-user-session'], meta);
      const account = session ? await this.auth.validateStaff(session.email) : null;
      if (!account || !this.auth.sessionAccount(account, session, 'staff')) return undefined;
      return {
        id: String(account.staffId),
        email: account.user.email,
        name: account.user.name,
        role: account.role,
        ip: meta.ip || '',
        userAgent: meta.userAgent,
      };
    } catch {
      return undefined;
    }
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const method = String(req.method || 'GET').toUpperCase();
    const path = String(req.route?.path || req.path || '')
      .replace(/^\/?api\/v\d+(?=\/|$)/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');
    const rawPath = String(req.path || '')
      .replace(/^\/?api\/v\d+(?=\/|$)/, '')
      .replace(/^\/+/, '')
      .replace(/\/+$/, '');

    const isTicketOpen = isStaffTicketOpen(method, path);
    const isRefresh = req.headers?.['x-ticket-refresh'] === '1' || String(req.query?.refresh || '') === '1';
    if (isTicketOpen && isRefresh) return next.handle();

    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const isAdminRoute = path.startsWith('admin/') || path.startsWith('app-state');
    const isStaffActionRoute = matchesPath(path, 'tickets', 'tasks');
    const actor = req[AUDIT_ACTOR_KEY] as AuditActor | undefined;

    if (
      isTicketQueueOrSearchRead(method, path) ||
      isTicketQueueOrSearchRead(method, rawPath) ||
      isAutoTicketLockAction(method, path) ||
      isAutoTicketLockAction(method, rawPath)
    ) {
      return next.handle();
    }
    if ((!isMutation && !isTicketOpen) || (!isAdminRoute && !isStaffActionRoute) || path.startsWith('admin/logs')) {
      return next.handle();
    }

    return next.handle().pipe(
      mergeMap(async (body) => {
        const auditActor = actor || (isStaffActionRoute ? await this.staffActor(req) : undefined);
        if (!auditActor) return body;
        try {
          const parsedBody = isTicketOpen ? undefined : normalizeAuditBody(path, req.body);
          const ticketNumber = String(body?.ticket?.number || req.params?.number || body?.number || '').trim();
          const ticketSubject = typeof body?.ticket?.subject === 'string' ? body.ticket.subject.trim() : '';

          if (isTicketOpen) {
            const dedupId = ticketNumber || String(req.params?.number || '');
            if (!dedupId || !this.shouldRecordTicketOpen(auditActor.id || auditActor.email, dedupId)) {
              return body;
            }
          }

          const resolvedParams = {
            ...(req.params && typeof req.params === 'object' ? req.params : {}),
            ...(ticketNumber && /^tickets(\/|$)/i.test(path) && !isTicketQueueOrSearchRead(method, path) ? { number: ticketNumber } : {}),
          };

          const assignment = isTicketOpen ? null : resolveAssignmentAudit(method, path, parsedBody, body, auditActor);
          const referralTarget = isTicketOpen ? null : await this.resolveReferralTarget(path, parsedBody);

          const details = isTicketOpen
            ? json({
                method,
                path,
                params: resolvedParams,
                ticketNumber: ticketNumber || undefined,
                ticketSubject: ticketSubject || undefined,
              })
            : json({
                method,
                path,
                params: resolvedParams,
                query: req.query,
                body: parsedBody,
                ...(ticketNumber && /^tickets(\/|$)/i.test(path) ? { ticketNumber } : {}),
                ...(ticketSubject && /^tickets(\/|$)/i.test(path) ? { ticketSubject } : {}),
                ...(assignment ? assignment : {}),
                ...(referralTarget ? { referralTarget } : {}),
              });

          const kind = isStaffActionRoute && !actor ? 'Staff action' : 'Admin action';
          const actionText = formatActionLabel(method, path, resolvedParams, parsedBody, body, assignment, referralTarget);
          const title = `${kind}: ${auditActor.name || auditActor.email || 'Unknown staff'} ${actionText}`;
          await this.prisma.syslog.create({
            data: {
              log_type: SyslogLogTypeEnum.DEBUG,
              title: title.slice(0, 255),
              log: `Staff: ${auditActor.name || '(unknown)'} (${auditActor.email || 'no email'})\nStaff ID: ${auditActor.id || '0'}\nRole: ${auditActor.role}\nIP: ${auditActor.ip || 'unknown'}\n\n${details}`,
              logger: ADMIN_ACTION_LOGGER,
              ip_address: auditActor.ip || 'unknown',
              created: new Date(),
              updated: new Date(),
            },
          });
        } catch (error) {
          console.warn('[admin-audit] failed to record staff action', error instanceof Error ? error.message : error);
        }
        return body;
      }),
    );
  }
}

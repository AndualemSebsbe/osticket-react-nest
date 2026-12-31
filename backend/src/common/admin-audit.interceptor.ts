import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, from, mergeMap, switchMap } from 'rxjs';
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
  if ((p === 'tasks' || /^tasks\/[^/]+$/.test(p)) && typeof body.task === 'string') {
    const parsed = parseMaybeJson(body.task);
    if (parsed && typeof parsed === 'object') return parsed;
  }
  if (/^tasks\/[^/]+\/messages$/.test(p) && typeof body.message === 'string') {
    const parsed = parseMaybeJson(body.message);
    if (parsed && typeof parsed === 'object') return parsed;
  }
  if (/^tasks\/[^/]+\/collaborators$/.test(p) && typeof body.collaborators === 'string') {
    const parsed = parseMaybeJson(body.collaborators);
    if (parsed && typeof parsed === 'object') return { collaborators: parsed };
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

function isStaffTaskOpen(method: string, path: string) {
  const p = path.toLowerCase();
  return method === 'GET' && /^tasks\/[^/]+$/.test(p) && p !== 'tasks/options';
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
  const assignedTo = String(ticket?.assignee || ticket?.teamName || '').trim();
  const assignedToEmail = String(ticket?.assigneeEmail || '').trim();
  const assignedStaffId = String(ticket?.assigneeStaffId || '').trim();
  const assignedTeamId = String(ticket?.teamId || '').trim();
  const hasResolvedAssignee = Boolean(
    assignedTo ||
      assignedToEmail ||
      (assignedStaffId && assignedStaffId !== '0') ||
      (assignedTeamId && assignedTeamId !== '0'),
  );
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
  if (m === 'POST' && p === 'tasks') {
    const task = result?.task && typeof result.task === 'object' ? result.task : null;
    const assignedTo = String(task?.assigneeName || task?.teamName || '').trim();
    const assignedStaffId = String(task?.assigneeId || '').trim();
    const assignedTeamId = String(task?.teamId || '').trim();
    if (!assignedTo && (!assignedStaffId || assignedStaffId === '0') && (!assignedTeamId || assignedTeamId === '0')) {
      return null;
    }
    const claimed = isSameAsActor('', assignedStaffId);
    return {
      assignmentAction: claimed ? 'claimed' : 'assigned',
      claimed,
      assignedTo: assignedTo || (claimed ? actorName : assignedTeamId ? `Team #${assignedTeamId}` : `Staff #${assignedStaffId}`),
      assignedBy: actorName || undefined,
    };
  }

  if ((m === 'PATCH' || m === 'PUT') && /^tasks\/[^/]+$/.test(p)) {
    const hasAssigneeField = hasKey('assigneeId') || hasKey('staffId') || hasKey('teamId');
    if (!hasAssigneeField) return null;
    const task = result?.task && typeof result.task === 'object' ? result.task : null;
    const assignedTo = String(task?.assigneeName || task?.teamName || '').trim();
    const assignedStaffId = String(task?.assigneeId || '').trim();
    const assignedTeamId = String(task?.teamId || '').trim();
    const isNonZero = (v: unknown) => v !== undefined && v !== null && v !== '' && String(v) !== '0';
    const hasAssigneeValue = isNonZero(body?.assigneeId) || isNonZero(body?.staffId) || isNonZero(body?.teamId);
    const hasDeptTransfer = has('deptId') || has('departmentId');
    if (hasAssigneeValue || assignedTo || isNonZero(assignedStaffId) || isNonZero(assignedTeamId)) {
      const targetId = assignedStaffId || String(body?.staffId || body?.assigneeId || '').trim();
      const claimed = isSameAsActor('', targetId);
      return {
        assignmentAction: claimed ? 'claimed' : 'assigned',
        claimed,
        assignedTo: assignedTo || (claimed ? actorName : String(body?.teamId ? `Team #${body.teamId}` : `Staff #${targetId}`)),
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

function formatTaskUpdateChanges(
  taskRef: string,
  body: any,
  assignment?: AssignmentAuditInfo | null,
): string {
  const has = (k: string) => body && typeof body === 'object' && body[k] != null && body[k] !== '';
  const actions: string[] = [];

  if (has('deptId') || has('departmentId')) {
    actions.push(`transferred ${taskRef} to another department`);
  }
  if (assignment?.assignmentAction === 'claimed') {
    actions.push(`claimed ${taskRef}`);
  } else if (assignment?.assignmentAction === 'assigned') {
    const toLabel = assignment.assignedTo || assignment.assignedToEmail || 'an agent';
    actions.push(`assigned ${taskRef} to ${toLabel}`);
  } else if (assignment?.assignmentAction === 'released') {
    actions.push(`released ${taskRef}`);
  }
  if (has('status')) {
    const st = String(body.status).toLowerCase();
    actions.push(st === 'closed' ? `closed ${taskRef}` : st === 'open' ? `reopened ${taskRef}` : `updated status on ${taskRef}`);
  }
  if (has('dueAt') || has('duedate')) {
    actions.push(`updated due date on ${taskRef}`);
  }
  if (has('title')) {
    actions.push(`updated title on ${taskRef}`);
  }
  if (has('description')) {
    actions.push(`updated description on ${taskRef}`);
  }
  if (has('ticketId')) {
    actions.push(`updated linked ticket on ${taskRef}`);
  }

  if (actions.length === 1) return actions[0];
  if (actions.length > 1) return actions.join(' & ');
  return `updated ${taskRef}`;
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
  const taskTitle = String(result?.task?.title || body?.title || '').trim();
  const taskNum = result?.task?.number || result?.number || params?.id || '';
  const taskRef = taskTitle ? `task "${taskTitle}"` : taskNum ? `task #${taskNum}` : 'a task';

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
  if (m === 'PUT' && /^tickets\/[^/]+\/collaborators$/.test(p)) {
    const changes = result?.changes;
    const fmt = (list: any[]) =>
      list
        .map((c: any) =>
          c?.name && c?.email && c.name !== c.email
            ? `${c.name} (${c.email})`
            : c?.email || c?.name || '',
        )
        .filter(Boolean)
        .join(', ');
    if (changes && typeof changes === 'object') {
      const parts: string[] = [];
      if (Array.isArray(changes.added) && changes.added.length) {
        parts.push(`added collaborator${changes.added.length === 1 ? '' : 's'} ${fmt(changes.added)} to ${ticketRef}`);
      }
      if (Array.isArray(changes.removed) && changes.removed.length) {
        parts.push(`removed collaborator${changes.removed.length === 1 ? '' : 's'} ${fmt(changes.removed)} from ${ticketRef}`);
      }
      if (Array.isArray(changes.enabled) && changes.enabled.length) {
        parts.push(`enabled collaborator${changes.enabled.length === 1 ? '' : 's'} ${fmt(changes.enabled)} on ${ticketRef}`);
      }
      if (Array.isArray(changes.disabled) && changes.disabled.length) {
        parts.push(`disabled collaborator${changes.disabled.length === 1 ? '' : 's'} ${fmt(changes.disabled)} on ${ticketRef}`);
      }
      if (parts.length) return parts.join('; ');
    }
    return `updated collaborators on ${ticketRef}`;
  }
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

  if (m === 'POST' && /^admin\/teams$/.test(p)) return `created team${body?.name ? ` "${String(body.name).slice(0, 80)}"` : ''}`;
  if ((m === 'PUT' || m === 'PATCH') && /^admin\/teams\/[^/]+$/.test(p)) return `updated team${params?.id ? ` #${params.id}` : ''}${body?.name ? ` "${String(body.name).slice(0, 80)}"` : ''}`;
  if (m === 'DELETE' && /^admin\/teams\/[^/]+$/.test(p)) return `deleted team${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'POST' && /^admin\/teams\/mass-action$/.test(p)) return `ran bulk action${body?.action ? ` (${String(body.action).slice(0, 32)})` : ''} on teams`;

  if (m === 'POST' && /^admin\/agents$/.test(p)) return `created staff/agent${body?.email ? ` (${String(body.email).slice(0, 80)})` : ''}`;
  if ((m === 'PUT' || m === 'PATCH') && /^admin\/agents\/[^/]+$/.test(p)) return `updated staff/agent${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'DELETE' && /^admin\/agents\/[^/]+$/.test(p)) return `deleted staff/agent${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'POST' && /^admin\/agents\/[^/]+\/set-password$/.test(p)) return `reset password for staff/agent${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'POST' && /^admin\/agents\/mass-action$/.test(p)) return 'ran bulk action on staff/agents';

  if (m === 'POST' && /^admin\/sla-plans$/.test(p)) return `created SLA plan${body?.name ? ` "${String(body.name).slice(0, 80)}"` : ''}`;
  if ((m === 'PUT' || m === 'PATCH') && /^admin\/sla-plans\/[^/]+$/.test(p)) return `updated SLA plan${params?.id ? ` #${params.id}` : ''}${body?.name ? ` "${String(body.name).slice(0, 80)}"` : ''}`;
  if (m === 'DELETE' && /^admin\/sla-plans\/[^/]+$/.test(p)) return `deleted SLA plan${params?.id ? ` #${params.id}` : ''}`;

  if (isStaffTaskOpen(m, p)) return `viewed ${taskRef}`;
  if (m === 'POST' && p === 'tasks') {
    if (assignment?.assignmentAction === 'claimed') return `created and claimed ${taskRef}`;
    if (assignment?.assignmentAction === 'assigned') {
      const toLabel = assignment.assignedTo || assignment.assignedToEmail || 'an agent';
      return `created ${taskRef} and assigned it to ${toLabel}`;
    }
    return `created ${taskRef}`;
  }
  if (m === 'POST' && /^tasks\/[^/]+\/close$/.test(p)) return `closed ${taskRef}`;
  if (m === 'POST' && /^tasks\/[^/]+\/reopen$/.test(p)) return `reopened ${taskRef}`;
  if (m === 'POST' && /^tasks\/[^/]+\/messages$/.test(p)) {
    const isNote = body?.internal === true || body?.kind === 'note' || body?.type === 'note' || body?.isNote === true;
    return isNote ? `added an internal note to ${taskRef}` : `posted an update on ${taskRef}`;
  }
  if (m === 'PUT' && /^tasks\/[^/]+\/collaborators$/.test(p)) return `updated collaborators on ${taskRef}`;
  if ((m === 'PATCH' || m === 'PUT') && /^tasks\/[^/]+$/.test(p)) {
    return formatTaskUpdateChanges(taskRef, body, assignment);
  }
  if (m === 'DELETE' && /^tasks\/[^/]+$/.test(p)) return `deleted ${taskRef}`;

  if (m === 'POST' && p === 'canned-responses') {
    return `created canned response${body?.title ? ` "${String(body.title).slice(0, 80)}"` : ''}`;
  }
  if ((m === 'PUT' || m === 'PATCH') && /^canned-responses\/[^/]+$/.test(p)) {
    return `updated canned response${params?.id ? ` #${params.id}` : ''}${body?.title ? ` "${String(body.title).slice(0, 80)}"` : ''}`;
  }
  if (m === 'DELETE' && /^canned-responses\/[^/]+$/.test(p)) {
    return `deleted canned response${params?.id ? ` #${params.id}` : ''}`;
  }

  if (m === 'DELETE' && /^auth\/sessions\/[^/]+$/.test(p)) return `revoked session${params?.id ? ` #${params.id}` : ''}`;
  if (m === 'PATCH' && p === 'staff/profile') return 'updated their profile';
  if (m === 'PATCH' && p === 'staff/password') return 'changed their password';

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

type BeforeSnapshot =
  | { kind: 'role'; id?: string; name?: string; notes?: string; enabled?: string; permissions: string[] }
  | { kind: 'config'; entries: Record<string, string> }
  | { kind: 'entity'; fields: Record<string, string> };

function parseRolePermissions(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean).sort();
    if (parsed && typeof parsed === 'object') {
      return Object.entries(parsed)
        .filter(([, enabled]) => Boolean(enabled))
        .map(([key]) => key)
        .sort();
    }
  } catch {
    // ignore malformed permissions JSON
  }
  return [];
}

function normalizeDiffValue(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) return val.toISOString();
  if (typeof val === 'boolean') return val ? 'Enabled' : 'Disabled';
  return String(val).trim();
}

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  private readonly recentTicketOpens = new Map<string, number>();

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  private shouldRecordEntityOpen(kind: 'ticket' | 'task', staffId: string, entityId: string): boolean {
    const now = Date.now();
    for (const [key, ts] of this.recentTicketOpens) {
      if (now - ts > TICKET_OPEN_DEDUP_MS) this.recentTicketOpens.delete(key);
    }
    const dedupKey = `${kind}:${staffId}:${entityId}`;
    const prev = this.recentTicketOpens.get(dedupKey);
    if (prev && now - prev < TICKET_OPEN_DEDUP_MS) return false;
    this.recentTicketOpens.set(dedupKey, now);
    return true;
  }

  private async captureBeforeSnapshot(
    method: string,
    path: string,
    params: any,
    rawBody: any,
  ): Promise<BeforeSnapshot | null> {
    const m = method.toUpperCase();
    if (!['POST', 'PUT', 'PATCH'].includes(m)) return null;
    const p = path.toLowerCase();
    const body = normalizeAuditBody(path, rawBody) || {};

    try {
      if (p === 'admin/roles' || /^admin\/roles\/[^/]+$/.test(p)) {
        const roleId = params?.id || body?.id;
        let role: any = null;
        if (roleId && /^\d+$/.test(String(roleId))) {
          role = await this.prisma.role.findUnique({ where: { id: Number(roleId) } });
        } else if (body?.name) {
          role = await this.prisma.role.findFirst({ where: { name: String(body.name).trim() } });
        }
        if (!role) return null;
        return {
          kind: 'role',
          id: String(role.id),
          name: String(role.name || ''),
          notes: String(role.notes || ''),
          enabled: Number(role.flags) & 1 ? 'Enabled' : 'Disabled',
          permissions: parseRolePermissions(role.permissions),
        };
      }

      if (
        p.includes('admin/system-settings') ||
        p.includes('admin/ticket-settings') ||
        p.includes('admin/company') ||
        p === 'app-state'
      ) {
        const rows = await this.prisma.config.findMany();
        const entries: Record<string, string> = {};
        for (const row of rows) {
          entries[`${row.namespace}:${row.key}`] = String(row.value ?? '');
        }
        return { kind: 'config', entries };
      }

      if ((m === 'PUT' || m === 'PATCH') && params?.id && /^\d+$/.test(String(params.id))) {
        const idNum = Number(params.id);
        const idBig = BigInt(String(params.id));
        if (/^admin\/departments\/[^/]+$/.test(p)) {
          const row = await this.prisma.department.findUnique({ where: { id: idBig } });
          if (row) {
            return {
              kind: 'entity',
              fields: {
                name: normalizeDiffValue(row.name),
                ispublic: Number(row.ispublic) ? 'Public' : 'Private',
                slaId: normalizeDiffValue(row.sla_id),
                scheduleId: normalizeDiffValue(row.schedule_id),
                managerId: normalizeDiffValue(row.manager_id),
                signature: normalizeDiffValue(row.signature),
              },
            };
          }
        } else if (/^admin\/teams\/[^/]+$/.test(p)) {
          const [row, members] = await Promise.all([
            this.prisma.team.findUnique({ where: { team_id: idBig } }),
            this.prisma.teamMember.findMany({ where: { team_id: idBig }, select: { staff_id: true, flags: true }, orderBy: { staff_id: 'asc' } }),
          ]);
          if (row) {
            return {
              kind: 'entity',
              fields: {
                name: normalizeDiffValue(row.name),
                leadId: normalizeDiffValue(row.lead_id),
                isenabled: Number(row.flags) & 1 ? 'Enabled' : 'Disabled',
                disableAlerts: Number(row.flags) & 2 ? 'Disabled' : 'Enabled',
                members: members.map((m) => `${String(m.staff_id)}${Number(m.flags) & 1 ? ':alerts' : ''}`).join(','),
                notes: normalizeDiffValue(row.notes),
              },
            };
          }
        } else if (/^admin\/sla-plans\/[^/]+$/.test(p)) {
          const row = await this.prisma.sla.findUnique({ where: { id: idNum } });
          if (row) {
            return {
              kind: 'entity',
              fields: {
                name: normalizeDiffValue(row.name),
                gracePeriod: normalizeDiffValue(row.grace_period),
                scheduleId: normalizeDiffValue(row.schedule_id),
                notes: normalizeDiffValue(row.notes),
              },
            };
          }
        } else if (/^admin\/ticket-statuses\/[^/]+$/.test(p)) {
          const row = await this.prisma.ticketStatus.findUnique({ where: { id: idNum } });
          if (row) {
            return {
              kind: 'entity',
              fields: {
                name: normalizeDiffValue(row.name),
                state: normalizeDiffValue(row.state),
              },
            };
          }
        } else if (/^admin\/agents\/[^/]+$/.test(p)) {
          const row = await this.prisma.staff.findUnique({ where: { staff_id: idNum } });
          if (row) {
            return {
              kind: 'entity',
              fields: {
                firstname: normalizeDiffValue(row.firstname),
                lastname: normalizeDiffValue(row.lastname),
                email: normalizeDiffValue(row.email),
                username: normalizeDiffValue(row.username),
                deptId: normalizeDiffValue(row.dept_id),
                roleId: normalizeDiffValue(row.role_id),
                isactive: Number(row.isactive) ? 'Active' : 'Inactive',
                isadmin: Number(row.isadmin) ? 'Yes' : 'No',
              },
            };
          }
        } else if (/^canned-responses\/[^/]+$/.test(p)) {
          const row = await this.prisma.cannedResponse.findUnique({ where: { canned_id: idBig } });
          if (row) {
            return {
              kind: 'entity',
              fields: {
                title: normalizeDiffValue(row.title),
                response: normalizeDiffValue(row.response),
                deptId: normalizeDiffValue(row.dept_id),
                isenabled: Number(row.isenabled) ? 'Enabled' : 'Disabled',
                notes: normalizeDiffValue(row.notes),
              },
            };
          }
        } else if (/^tasks\/[^/]+$/.test(p)) {
          const [row, cdata] = await Promise.all([
            this.prisma.task.findUnique({ where: { id: idBig } }),
            this.prisma.taskCdata.findUnique({ where: { task_id: idBig } }),
          ]);
          if (row) {
            return {
              kind: 'entity',
              fields: {
                title: normalizeDiffValue(cdata?.title),
                deptId: normalizeDiffValue(row.dept_id),
                staffId: normalizeDiffValue(row.staff_id),
                teamId: normalizeDiffValue(row.team_id),
                dueAt: row.duedate ? row.duedate.toISOString() : '',
                status: Number(row.flags) & 1 ? 'open' : 'closed',
              },
            };
          }
        }
      }
    } catch {
      // Ignore snapshot failures; audit logging continues without diff
    }
    return null;
  }

  private async computeAuditDiff(
    before: BeforeSnapshot | null,
    path: string,
    params: any,
    parsedBody: any,
    result: any,
  ): Promise<Record<string, any> | null> {
    if (!before) return null;
    const p = path.toLowerCase();
    try {
      if (before.kind === 'role') {
        const roleId = before.id || params?.id || result?.role?.id || parsedBody?.id;
        let after: any = null;
        if (roleId && /^\d+$/.test(String(roleId))) {
          after = await this.prisma.role.findUnique({ where: { id: Number(roleId) } });
        } else if (before.name) {
          after = await this.prisma.role.findFirst({ where: { name: before.name } });
        }
        if (!after) return null;
        const afterPerms = parseRolePermissions(after.permissions);
        const beforeSet = new Set(before.permissions);
        const afterSet = new Set(afterPerms);
        const permissionsAdded = afterPerms.filter((perm) => !beforeSet.has(perm));
        const permissionsRemoved = before.permissions.filter((perm) => !afterSet.has(perm));
        const fieldsChanged: Record<string, { from: string; to: string }> = {};
        const afterName = String(after.name || '');
        const afterNotes = String(after.notes || '');
        const afterEnabled = Number(after.flags) & 1 ? 'Enabled' : 'Disabled';
        if (before.name !== afterName) fieldsChanged.name = { from: before.name || '', to: afterName };
        if ((before.notes || '') !== afterNotes) fieldsChanged.notes = { from: before.notes || '', to: afterNotes };
        if ((before.enabled || '') !== afterEnabled) fieldsChanged.enabled = { from: before.enabled || '', to: afterEnabled };
        return { permissionsAdded, permissionsRemoved, fieldsChanged };
      }

      if (before.kind === 'config') {
        const rows = await this.prisma.config.findMany();
        const fieldsChanged: Record<string, { from: string; to: string }> = {};
        const afterEntries: Record<string, string> = {};
        for (const row of rows) {
          afterEntries[`${row.namespace}:${row.key}`] = String(row.value ?? '');
        }
        const allKeys = new Set([...Object.keys(before.entries), ...Object.keys(afterEntries)]);
        for (const fullKey of allKeys) {
          const prev = before.entries[fullKey] ?? '';
          const next = afterEntries[fullKey] ?? '';
          if (prev !== next) {
            const shortKey = fullKey.includes(':') ? fullKey.split(':').slice(1).join(':') : fullKey;
            const displayKey = fieldsChanged[shortKey] ? fullKey : shortKey;
            fieldsChanged[displayKey] = { from: prev, to: next };
          }
        }
        return { fieldsChanged };
      }

      if (before.kind === 'entity' && params?.id && /^\d+$/.test(String(params.id))) {
        const idNum = Number(params.id);
        const idBig = BigInt(String(params.id));
        let afterFields: Record<string, string> | null = null;
        if (/^admin\/departments\/[^/]+$/.test(p)) {
          const row = await this.prisma.department.findUnique({ where: { id: idBig } });
          if (row) {
            afterFields = {
              name: normalizeDiffValue(row.name),
              ispublic: Number(row.ispublic) ? 'Public' : 'Private',
              slaId: normalizeDiffValue(row.sla_id),
              scheduleId: normalizeDiffValue(row.schedule_id),
              managerId: normalizeDiffValue(row.manager_id),
              signature: normalizeDiffValue(row.signature),
            };
          }
        } else if (/^admin\/teams\/[^/]+$/.test(p)) {
          const [row, members] = await Promise.all([
            this.prisma.team.findUnique({ where: { team_id: idBig } }),
            this.prisma.teamMember.findMany({ where: { team_id: idBig }, select: { staff_id: true, flags: true }, orderBy: { staff_id: 'asc' } }),
          ]);
          if (row) {
            afterFields = {
              name: normalizeDiffValue(row.name),
              leadId: normalizeDiffValue(row.lead_id),
              isenabled: Number(row.flags) & 1 ? 'Enabled' : 'Disabled',
              disableAlerts: Number(row.flags) & 2 ? 'Disabled' : 'Enabled',
              members: members.map((m) => `${String(m.staff_id)}${Number(m.flags) & 1 ? ':alerts' : ''}`).join(','),
              notes: normalizeDiffValue(row.notes),
            };
          }
        } else if (/^admin\/sla-plans\/[^/]+$/.test(p)) {
          const row = await this.prisma.sla.findUnique({ where: { id: idNum } });
          if (row) {
            afterFields = {
              name: normalizeDiffValue(row.name),
              gracePeriod: normalizeDiffValue(row.grace_period),
              scheduleId: normalizeDiffValue(row.schedule_id),
              notes: normalizeDiffValue(row.notes),
            };
          }
        } else if (/^admin\/ticket-statuses\/[^/]+$/.test(p)) {
          const row = await this.prisma.ticketStatus.findUnique({ where: { id: idNum } });
          if (row) {
            afterFields = {
              name: normalizeDiffValue(row.name),
              state: normalizeDiffValue(row.state),
            };
          }
        } else if (/^admin\/agents\/[^/]+$/.test(p)) {
          const row = await this.prisma.staff.findUnique({ where: { staff_id: idNum } });
          if (row) {
            afterFields = {
              firstname: normalizeDiffValue(row.firstname),
              lastname: normalizeDiffValue(row.lastname),
              email: normalizeDiffValue(row.email),
              username: normalizeDiffValue(row.username),
              deptId: normalizeDiffValue(row.dept_id),
              roleId: normalizeDiffValue(row.role_id),
              isactive: Number(row.isactive) ? 'Active' : 'Inactive',
              isadmin: Number(row.isadmin) ? 'Yes' : 'No',
            };
          }
        } else if (/^canned-responses\/[^/]+$/.test(p)) {
          const row = await this.prisma.cannedResponse.findUnique({ where: { canned_id: idBig } });
          if (row) {
            afterFields = {
              title: normalizeDiffValue(row.title),
              response: normalizeDiffValue(row.response),
              deptId: normalizeDiffValue(row.dept_id),
              isenabled: Number(row.isenabled) ? 'Enabled' : 'Disabled',
              notes: normalizeDiffValue(row.notes),
            };
          }
        } else if (/^tasks\/[^/]+$/.test(p)) {
          const [row, cdata] = await Promise.all([
            this.prisma.task.findUnique({ where: { id: idBig } }),
            this.prisma.taskCdata.findUnique({ where: { task_id: idBig } }),
          ]);
          if (row) {
            afterFields = {
              title: normalizeDiffValue(cdata?.title),
              deptId: normalizeDiffValue(row.dept_id),
              staffId: normalizeDiffValue(row.staff_id),
              teamId: normalizeDiffValue(row.team_id),
              dueAt: row.duedate ? row.duedate.toISOString() : '',
              status: Number(row.flags) & 1 ? 'open' : 'closed',
            };
          }
        }
        if (!afterFields) return null;
        const fieldsChanged: Record<string, { from: string; to: string }> = {};
        for (const [k, afterVal] of Object.entries(afterFields)) {
          const prevVal = before.fields[k] ?? '';
          if (prevVal !== afterVal) {
            fieldsChanged[k] = { from: prevVal, to: afterVal };
          }
        }
        return { fieldsChanged };
      }
    } catch {
      // Ignore diff errors
    }
    return null;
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
    const isTaskOpen = isStaffTaskOpen(method, path);
    const isEntityOpen = isTicketOpen || isTaskOpen;
    const isRefresh =
      req.headers?.['x-ticket-refresh'] === '1' ||
      req.headers?.['x-task-refresh'] === '1' ||
      String(req.query?.refresh || '') === '1';
    if (isEntityOpen && isRefresh) return next.handle();

    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const isAdminRoute = path.startsWith('admin/') || path.startsWith('app-state');
    const isStaffActionRoute = matchesPath(path, 'tickets', 'tasks', 'canned-responses', 'staff', 'auth');
    const actor = req[AUDIT_ACTOR_KEY] as AuditActor | undefined;

    const isLoginOrLogoutRoute =
      method === 'POST' &&
      (path === 'staff/login' || path === 'staff/logout' || path === 'auth/logout' || path === 'auth/logout-all');
    if (
      isLoginOrLogoutRoute ||
      isTicketQueueOrSearchRead(method, path) ||
      isTicketQueueOrSearchRead(method, rawPath) ||
      isAutoTicketLockAction(method, path) ||
      isAutoTicketLockAction(method, rawPath)
    ) {
      return next.handle();
    }
    if ((!isMutation && !isEntityOpen) || (!isAdminRoute && !isStaffActionRoute) || path.startsWith('admin/logs')) {
      return next.handle();
    }

    const beforeSnapshotPromise = isEntityOpen
      ? Promise.resolve(null)
      : this.captureBeforeSnapshot(method, path, req.params, req.body);

    return from(beforeSnapshotPromise).pipe(
      switchMap((beforeSnapshot) =>
        next.handle().pipe(
          mergeMap(async (body) => {
            const auditActor = actor || (isStaffActionRoute ? await this.staffActor(req) : undefined);
            if (!auditActor) return body;
        try {
          const parsedBody = isEntityOpen ? undefined : normalizeAuditBody(path, req.body);
          const ticketNumber = String(body?.ticket?.number || req.params?.number || body?.number || '').trim();
          const ticketSubject = typeof body?.ticket?.subject === 'string' ? body.ticket.subject.trim() : '';
          const isTaskRoute = /^tasks(\/|$)/i.test(path);
          const taskId = isTaskRoute ? String(body?.task?.id || body?.id || req.params?.id || '').trim() : '';
          const taskNumber = isTaskRoute ? String(body?.task?.number || body?.number || '').trim() : '';
          const taskTitle = isTaskRoute && typeof (body?.task?.title ?? body?.title) === 'string'
            ? String(body?.task?.title ?? body?.title).trim()
            : '';

          if (isTicketOpen) {
            const dedupId = ticketNumber || String(req.params?.number || '');
            if (!dedupId || !this.shouldRecordEntityOpen('ticket', auditActor.id || auditActor.email, dedupId)) {
              return body;
            }
          }
          if (isTaskOpen) {
            const dedupId = taskId || taskNumber || String(req.params?.id || '');
            if (!dedupId || !this.shouldRecordEntityOpen('task', auditActor.id || auditActor.email, dedupId)) {
              return body;
            }
          }

          const resolvedParams = {
            ...(req.params && typeof req.params === 'object' ? req.params : {}),
            ...(ticketNumber && /^tickets(\/|$)/i.test(path) && !isTicketQueueOrSearchRead(method, path) ? { number: ticketNumber } : {}),
            ...(taskId && isTaskRoute ? { id: taskId } : {}),
          };

          const assignment = isEntityOpen ? null : resolveAssignmentAudit(method, path, parsedBody, body, auditActor);
          const referralTarget = isEntityOpen ? null : await this.resolveReferralTarget(path, parsedBody);
          const collaboratorChanges =
            !isEntityOpen && method === 'PUT' && /^tickets\/[^/]+\/collaborators$/i.test(path) && body?.changes
              ? body.changes
              : null;
          const diff = isEntityOpen ? null : await this.computeAuditDiff(beforeSnapshot, path, resolvedParams, parsedBody, body);

          let details = isEntityOpen
            ? json({
                method,
                path,
                params: resolvedParams,
                ...(isTicketOpen ? { ticketNumber: ticketNumber || undefined, ticketSubject: ticketSubject || undefined } : {}),
                ...(isTaskOpen ? { taskId: taskId || undefined, taskNumber: taskNumber || undefined, taskTitle: taskTitle || undefined } : {}),
              })
            : json({
                method,
                path,
                params: resolvedParams,
                ...(diff ? { diff } : {}),
                ...(ticketNumber && /^tickets(\/|$)/i.test(path) ? { ticketNumber } : {}),
                ...(ticketSubject && /^tickets(\/|$)/i.test(path) ? { ticketSubject } : {}),
                ...(isTaskRoute && taskId ? { taskId } : {}),
                ...(isTaskRoute && taskNumber ? { taskNumber } : {}),
                ...(isTaskRoute && taskTitle ? { taskTitle } : {}),
                ...(assignment ? assignment : {}),
                ...(referralTarget ? { referralTarget } : {}),
                ...(collaboratorChanges ? { collaboratorChanges } : {}),
                query: req.query,
                body: parsedBody,
              });
          if (!isEntityOpen && diff && details.endsWith('…')) {
            // Keep valid JSON with intact diff if body made the payload exceed 8000 chars.
            details = json({
              method,
              path,
              params: resolvedParams,
              diff,
              ...(ticketNumber && /^tickets(\/|$)/i.test(path) ? { ticketNumber } : {}),
              ...(ticketSubject && /^tickets(\/|$)/i.test(path) ? { ticketSubject } : {}),
              ...(isTaskRoute && taskId ? { taskId } : {}),
              ...(isTaskRoute && taskNumber ? { taskNumber } : {}),
              ...(isTaskRoute && taskTitle ? { taskTitle } : {}),
              ...(assignment ? assignment : {}),
              ...(referralTarget ? { referralTarget } : {}),
            });
          }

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
        ),
      ),
    );
  }
}

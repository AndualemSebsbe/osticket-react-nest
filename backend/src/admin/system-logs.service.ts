import { ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SyslogLogTypeEnum } from '@prisma/client';
import { AuthService } from '../auth/auth.service';
import { ApiSecurityService } from '../common/api-security.service';
import { isImmutableSystemLog } from '../common/audit-log.constants';

function isHiddenQueueViewLog(row: { logger?: string | null; title?: string | null; log?: string | null }) {
  if (String(row.logger || '') !== 'audit.admin.action') return false;
  const title = String(row.title || '');
  const log = String(row.log || '');
  if (/tickets\s*\/\s*queues\s*\/[^/]+\s*\/\s*tickets/i.test(title)) return true;
  if (/"method"\s*:\s*"POST"/i.test(log) && /"path"\s*:\s*"\/?tickets\/queues\/[^"]+\/tickets\/?"/i.test(log)) return true;
  // Ticket search queries are read-only noise and should not appear in System Logs.
  if (/tickets\s*\/\s*(advanced-)?search(\s|$)/i.test(title) && !/saved|settings/i.test(title)) return true;
  if (/"method"\s*:\s*"POST"/i.test(log) && /"path"\s*:\s*"\/?tickets\/(advanced-)?search\/?"/i.test(log)) return true;
  // Auto-unlock on leaving a ticket page is neither a view nor an edit.
  if (/"method"\s*:\s*"DELETE"/i.test(log) && /"path"\s*:\s*"\/?tickets\/[^"]+\/lock\/?"/i.test(log)) return true;
  // Successful sign-ins and sign-outs are not logged; only failed login attempts are kept.
  if (/"method"\s*:\s*"POST"/i.test(log) && /"path"\s*:\s*"\/?(staff\/login|staff\/logout|auth\/logout(-all)?)\/?"/i.test(log)) return true;
  return false;
}

const CORE = 'core';

export interface SystemLogsFilterParams {
  type?: string;
  activity?: string;
  actor?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  sort?: string;
  order?: 'asc' | 'desc';
  page?: number | string;
  limit?: number | string;
}

function parseSyslogDetails(raw?: string | null): Record<string, any> | null {
  if (!raw) return null;
  const text = raw.trim();
  if (!text) return null;
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // not pure JSON
  }
  const jsonStart = text.indexOf('\n{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(text.slice(jsonStart + 1).trim());
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch {
      // ignore invalid JSON
    }
  }
  return null;
}

function matchesActivityFilter(row: any, activity?: string): boolean {
  const filter = String(activity || 'all').trim().toLowerCase();
  if (!filter || filter === 'all') return true;

  const details = parseSyslogDetails(row.log) || {};
  const m = String(details.method || '').toUpperCase();
  const p = String(details.path || '').toLowerCase().replace(/^\/+/, '').replace(/\/+$/, '');
  const body = details.body && typeof details.body === 'object' ? details.body : {};
  const has = (k: string) => body[k] != null && body[k] !== '';
  const hasKey = (k: string) => k in body;
  const title = String(row.title || '');
  const logger = String(row.logger || '');

  const isViewed =
    (m === 'GET' && /^tickets\/[^/]+(\/staff)?$/.test(p)) ||
    (m === 'GET' && /^tasks\/[^/]+$/.test(p) && p !== 'tasks/options') ||
    (m === 'POST' && /^tickets\/[^/]+\/lock$/.test(p)) ||
    (m === 'GET' && logger === 'audit.admin.action');

  if (filter === 'recently_viewed') {
    const sevenDaysAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const createdMs = row.created instanceof Date ? row.created.getTime() : new Date(row.created).getTime();
    return isViewed && !isNaN(createdMs) && createdMs >= sevenDaysAgo;
  }
  if (filter === 'viewed') return isViewed;
  if (filter === 'edited') {
    return (
      ((m === 'PATCH' || m === 'PUT') && /^tickets\/[^/]+(\/(branch|collaborators|assign|messages\/[^/]+))?$/.test(p)) ||
      (m === 'POST' && /^tickets\/[^/]+\/(replies?|notes?|merge|unmerge|link|unlink|refer|ban-email)$/.test(p)) ||
      (m === 'DELETE' && /^tickets\/[^/]+$/.test(p)) ||
      (m === 'POST' && /^tasks\/[^/]+\/(close|reopen|messages)$/.test(p)) ||
      (m === 'DELETE' && /^tasks\/[^/]+$/.test(p)) ||
      m === 'PUT' ||
      m === 'PATCH'
    );
  }
  if (filter === 'transfer') {
    return (
      (m === 'PATCH' || m === 'PUT') &&
      ((/^tickets\/[^/]+$/.test(p) && (has('department') || has('deptId'))) ||
        (/^tasks\/[^/]+$/.test(p) && (has('department') || has('deptId') || has('departmentId'))))
    );
  }
  if (filter === 'refer') {
    return m === 'POST' && /^tickets\/[^/]+\/refer$/.test(p);
  }
  if (filter === 'link') {
    return m === 'POST' && /^tickets\/[^/]+\/(link|unlink)$/.test(p);
  }
  if (filter === 'merge') {
    return m === 'POST' && /^tickets\/[^/]+\/(merge|unmerge)$/.test(p);
  }
  if (filter === 'overdue') {
    return (
      ((m === 'PATCH' || m === 'PUT') &&
        ((/^tickets\/[^/]+$/.test(p) && (hasKey('overdue') || has('dueAt') || has('duedate') || has('slaId'))) ||
          (/^tasks\/[^/]+$/.test(p) && (hasKey('overdue') || has('dueAt') || has('duedate'))))) ||
      /overdue/i.test(title)
    );
  }
  if (filter === 'staff') {
    return (
      Boolean(details.assignmentAction) ||
      ((m === 'PATCH' || m === 'PUT') &&
        ((/^tickets\/[^/]+$/.test(p) &&
          (hasKey('assigneeEmail') || hasKey('assignee') || hasKey('assigneeId') || hasKey('staffId') || hasKey('teamId'))) ||
          (/^tasks\/[^/]+$/.test(p) && (hasKey('assigneeId') || hasKey('staffId') || hasKey('teamId'))))) ||
      /^tickets\/[^/]+\/assign$/.test(p) ||
      p.startsWith('admin/agents') ||
      p.startsWith('admin/teams')
    );
  }
  if (filter === 'reply') {
    return (
      (m === 'POST' && /^tickets\/[^/]+\/(replies?|notes?)$/.test(p)) ||
      ((m === 'PATCH' || m === 'PUT') && /^tickets\/[^/]+\/messages\/[^/]+$/.test(p)) ||
      (m === 'POST' && /^tasks\/[^/]+\/messages$/.test(p))
    );
  }
  if (filter === 'status') {
    return (
      ((m === 'PATCH' || m === 'PUT') &&
        ((/^tickets\/[^/]+$/.test(p) && (has('status') || has('statusId'))) ||
          (/^tasks\/[^/]+$/.test(p) && has('status')))) ||
      (m === 'POST' && /^tasks\/[^/]+\/(close|reopen)$/.test(p))
    );
  }
  if (filter === 'created') {
    return (
      m === 'POST' &&
      (p === 'tickets' ||
        p === 'tasks' ||
        p === 'canned-responses' ||
        (p.startsWith('admin/') && !p.includes('mass-action') && !p.includes('mail-test')))
    );
  }
  if (filter === 'deleted') {
    return logger === 'audit.ticket.delete' || logger === 'audit.task.delete' || m === 'DELETE';
  }
  if (filter === 'auth') {
    return (
      logger === 'api.auth.login' ||
      logger === 'api.security.rate_limit' ||
      p.includes('/login') ||
      p.includes('/logout') ||
      p.includes('/password') ||
      p.startsWith('auth/')
    );
  }
  if (filter === 'admin') {
    return p.startsWith('admin/') || p.startsWith('app-state') || p.startsWith('canned-responses');
  }
  return true;
}

export interface SerializedSyslog {
  id: string;
  type: 'Error' | 'Warning' | 'Debug';
  title: string;
  log: string;
  logger: string;
  ipAddress: string;
  immutable: boolean;
  createdAt: string;
  updatedAt: string;
}

function normalizeType(type?: string): SyslogLogTypeEnum | null {
  if (!type || type.toLowerCase() === 'all') return null;
  const lower = type.toLowerCase();
  if (lower === 'error') return SyslogLogTypeEnum.ERROR;
  if (lower === 'warning' || lower === 'warn') return SyslogLogTypeEnum.WARNING;
  if (lower === 'debug') return SyslogLogTypeEnum.DEBUG;
  return null;
}

function formatType(type: SyslogLogTypeEnum): 'Error' | 'Warning' | 'Debug' {
  if (type === SyslogLogTypeEnum.ERROR) return 'Error';
  if (type === SyslogLogTypeEnum.WARNING) return 'Warning';
  return 'Debug';
}

type LogScope =
  | { mode: 'all'; role?: string }
  | { mode: 'staff'; staffId: number; role?: string }
  | { mode: 'dept'; deptIds: Set<number>; staffId: number; role?: string };

@Injectable()
export class SystemLogsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  /**
   * Validate that the current caller session belongs to an active staff administrator.
   * osTicket restricts System Logs exclusively to Administrators.
   */
  async checkAdminAuthorization(token?: string, throwOnUnauthorized = true) {
    if (!token) {
      if (throwOnUnauthorized) throw new ForbiddenException('Access denied: Authentication session required.');
      return {
        authorized: false,
        role: 'guest',
        isAdmin: false,
        username: '',
        email: '',
        deptId: '',
        canView: false,
        canDelete: false,
        canPurge: false,
        canConfigure: false,
        reason: 'Authentication session required.',
      };
    }
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!account || !this.auth.sessionAccount(account, session, 'staff')) {
      if (throwOnUnauthorized) throw new ForbiddenException('Access denied: Valid staff session required.');
      return {
        authorized: false,
        role: 'guest',
        isAdmin: false,
        username: '',
        email: '',
        deptId: '',
        canView: false,
        canDelete: false,
        canPurge: false,
        canConfigure: false,
        reason: 'Active staff session required.',
      };
    }
    // Every staff tier can view the transparent System Logs; none can change them.
    const isAdmin = account.role === 'admin' || account.role === 'superadmin';

    return {
      authorized: true,
      role: account.role,
      isAdmin,
      username: account.user.name,
      email: account.user.email,
      deptId: account.user.deptId,
      canView: true,
      canDelete: false,
      canPurge: false,
      canConfigure: false,
    };
  }

  /**
   * Retrieve list of logs with filtering, sorting, pagination, and system log configuration.
   */
  async listLogs(params: SystemLogsFilterParams, token?: string) {
    const page = Math.max(1, Number(params.page) || 1);
    const limit = Math.min(200, Math.max(1, Number(params.limit) || 25));

    const typeEnum = normalizeType(params.type);
    const where: any = {};
    if (typeEnum) {
      where.log_type = typeEnum;
    }
    if (params.startDate || params.endDate) {
      where.created = {};
      if (params.startDate) {
        const start = new Date(params.startDate);
        if (!isNaN(start.getTime())) {
          where.created.gte = start;
        }
      }
      if (params.endDate) {
        const end = new Date(params.endDate);
        if (params.endDate.length <= 10) {
          end.setHours(23, 59, 59, 999);
        }
        where.created.lte = end;
      }
    }
    if (params.search && params.search.trim()) {
      const q = params.search.trim();
      where.OR = [
        { title: { contains: q, mode: 'insensitive' } },
        { log: { contains: q, mode: 'insensitive' } },
        { ip_address: { contains: q, mode: 'insensitive' } },
        { logger: { contains: q, mode: 'insensitive' } },
      ];
    }

    const sortField = (params.sort || 'date').toLowerCase();
    const sortOrder = (params.order || 'desc').toLowerCase() === 'asc' ? 'asc' : 'desc';
    let orderBy: any = { created: sortOrder };
    if (sortField === 'title') {
      orderBy = { title: sortOrder };
    } else if (sortField === 'type') {
      orderBy = { log_type: sortOrder };
    } else if (sortField === 'ip') {
      orderBy = { ip_address: sortOrder };
    } else if (sortField === 'id') {
      orderBy = { log_id: sortOrder };
    } else if (sortField === 'logger') {
      orderBy = { logger: sortOrder };
    }

    const rows = await this.prisma.syslog.findMany({ where, orderBy });
    const scope = await this.resolveLogScope(token);
    let scopedRows = (await this.filterLogsByScope(rows, scope)).filter((row) => !isHiddenQueueViewLog(row));

    if (params.activity && params.activity.toLowerCase() !== 'all') {
      scopedRows = scopedRows.filter((row) => matchesActivityFilter(row, params.activity));
    }

    const actorFilter = String(params.actor || 'all').trim().toLowerCase();
    if (actorFilter === 'me' || actorFilter === 'admin' || actorFilter === 'agent') {
      const auth = await this.checkAdminAuthorization(token);
      const currentEmail = String(auth.email || '').trim().toLowerCase();
      const allStaff = await this.prisma.staff.findMany();
      const staffByEmailOrUsername = new Map<string, any>();
      const staffById = new Map<number, any>();
      for (const staff of allStaff) {
        staffByEmailOrUsername.set(String(staff.email || '').toLowerCase(), staff);
        staffByEmailOrUsername.set(String(staff.username || '').toLowerCase(), staff);
        staffById.set(Number(staff.staff_id), staff);
      }
      const currentStaff = staffByEmailOrUsername.get(currentEmail);
      const currentStaffId = currentStaff ? Number(currentStaff.staff_id) : null;

      scopedRows = scopedRows.filter((row) => {
        const rowStaffId = this.resolveLogStaffId(row, staffByEmailOrUsername);
        if (actorFilter === 'me') {
          return (
            (currentStaffId !== null && rowStaffId === currentStaffId) ||
            (Boolean(currentEmail) && String(row.log || '').toLowerCase().includes(currentEmail))
          );
        }
        const rowStaff = rowStaffId !== null ? staffById.get(rowStaffId) : null;
        if (!rowStaff) return false;
        const isAgent = this.isAgentStaff(rowStaff);
        return actorFilter === 'agent' ? isAgent : !isAgent;
      });
    }

    const total = scopedRows.length;
    const configRows = await this.prisma.config.findMany({
      where: {
        namespace: CORE,
        key: { in: ['log_level', 'log_graceperiod', 'max_page_size'] },
      },
    });

    const counts = {
      total: scopedRows.length,
      error: 0,
      warning: 0,
      debug: 0,
    };
    for (const row of scopedRows) {
      if (row.log_type === SyslogLogTypeEnum.ERROR) counts.error += 1;
      if (row.log_type === SyslogLogTypeEnum.WARNING) counts.warning += 1;
      if (row.log_type === SyslogLogTypeEnum.DEBUG) counts.debug += 1;
    }

    const configMap = new Map(configRows.map((c) => [c.key, c.value]));
    const rawLogLevel = configMap.get('log_level') || '2';
    const rawGrace = configMap.get('log_graceperiod') || '12';

    let logLevelText = 'warning';
    if (rawLogLevel === '0') logLevelText = 'none';
    else if (rawLogLevel === '1') logLevelText = 'error';
    else if (rawLogLevel === '3') logLevelText = 'debug';

    const start = (page - 1) * limit;
    const pageRows = scopedRows.slice(start, start + limit);

    const logs: SerializedSyslog[] = pageRows.map((row) => ({
      id: String(row.log_id),
      type: formatType(row.log_type),
      title: row.title,
      log: row.log,
      logger: row.logger,
      ipAddress: row.ip_address,
      immutable: isImmutableSystemLog(row.logger),
      createdAt: row.created.toISOString(),
      updatedAt: row.updated.toISOString(),
    }));

    return {
      logs,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit) || 1,
      counts,
      config: {
        logLevel: logLevelText,
        logLevelRaw: rawLogLevel,
        logGracePeriodMonths: Number(rawGrace) || 0,
      },
    };
  }

  private async resolveLogScope(token?: string): Promise<LogScope & { staffId?: number; role?: string }> {
    if (!token) throw new ForbiddenException('Access denied: Authentication session required.');
    const auth = await this.checkAdminAuthorization(token);
    if (!auth.authorized) throw new ForbiddenException('Access denied: Active staff session required.');
    if (auth.role === 'superadmin') return { mode: 'all' as const, role: auth.role };
    const staff = await this.prisma.staff.findFirst({ where: { email: auth.email } });
    if (!staff || !Number(staff.isactive)) throw new NotFoundException('Staff account not found.');
    if (auth.role === 'agent') return { mode: 'staff' as const, staffId: Number(staff.staff_id), role: auth.role };
    // Administrators can view their own actions and agents' actions in the same department.
    const deptIds = new Set<number>([Number(staff.dept_id)].filter(Boolean));
    return { mode: 'dept' as const, deptIds, staffId: Number(staff.staff_id), role: auth.role };
  }

  private resolveLogStaffId(row: any, staffByEmailOrUsername: Map<string, any>) {
    if (row.logger) {
      const staff = staffByEmailOrUsername.get(String(row.logger).toLowerCase());
      if (staff) return Number(staff.staff_id);
    }
    const idMatch = String(row.log || '').match(/Staff ID:\s*(\d+)/);
    if (idMatch) return Number(idMatch[1]);
    const emailMatch = String(row.log || '').match(/Staff:.*?\(([^)]+)\)/);
    if (emailMatch) {
      const staff = staffByEmailOrUsername.get(emailMatch[1].trim().toLowerCase());
      if (staff) return Number(staff.staff_id);
    }
    const details = parseSyslogDetails(row.log);
    if (details) {
      const candidate = String(details.email || details.username || '').trim().toLowerCase();
      if (candidate) {
        const staff = staffByEmailOrUsername.get(candidate);
        if (staff) return Number(staff.staff_id);
      }
    }
    return null;
  }

  private isAgentStaff(staff: any) {
    return !Number(staff?.isadmin) && !Number(staff?.issuperadmin);
  }

  private async filterLogsByScope(rows: any[], scope: LogScope & { staffId?: number; role?: string }) {
    if (scope.mode === 'all') return rows;
    const allStaff = await this.prisma.staff.findMany();
    const staffByEmailOrUsername = new Map<string, any>();
    const staffById = new Map<number, any>();
    for (const staff of allStaff) {
      staffByEmailOrUsername.set(String(staff.email || '').toLowerCase(), staff);
      staffByEmailOrUsername.set(String(staff.username || '').toLowerCase(), staff);
      staffById.set(Number(staff.staff_id), staff);
    }

    const allowed = new Set<number>();
    if (scope.mode === 'staff') {
      allowed.add(scope.staffId);
    } else {
      // Admins can view their own actions and agents' actions in the same department.
      if (scope.staffId) allowed.add(scope.staffId);
      for (const staff of allStaff) {
        if (scope.deptIds.has(Number(staff.dept_id)) && this.isAgentStaff(staff)) {
          allowed.add(Number(staff.staff_id));
        }
      }
    }

    return rows.filter((row) => {
      if (row.logger === 'api.auth.login' || row.logger === 'api.security.rate_limit') {
        return false;
      }
      const staffId = this.resolveLogStaffId(row, staffByEmailOrUsername);
      if (staffId === null || !allowed.has(staffId)) return false;
      return true;
    });
  }
  async getLog(id: string, token?: string) {
    const logId = BigInt(id);
    const row = await this.prisma.syslog.findUnique({
      where: { log_id: logId },
    });
    if (!row || isHiddenQueueViewLog(row)) {
      throw new NotFoundException(`System log entry #${id} not found.`);
    }
    const scope = await this.resolveLogScope(token);
    if (scope.mode !== 'all') {
      if (row.logger === 'api.auth.login' || row.logger === 'api.security.rate_limit') {
        throw new NotFoundException(`System log entry #${id} not found.`);
      }
      const allStaff = await this.prisma.staff.findMany();
      const staffByEmailOrUsername = new Map<string, any>();
      for (const staff of allStaff) {
        staffByEmailOrUsername.set(String(staff.email || '').toLowerCase(), staff);
        staffByEmailOrUsername.set(String(staff.username || '').toLowerCase(), staff);
      }
      const allowed = new Set<number>();
      if (scope.mode === 'staff') {
        if (scope.staffId) allowed.add(scope.staffId);
      } else {
        if (scope.staffId) allowed.add(scope.staffId);
        for (const staff of allStaff) {
          if (scope.deptIds.has(Number(staff.dept_id)) && this.isAgentStaff(staff)) {
            allowed.add(Number(staff.staff_id));
          }
        }
      }
      const staffId = this.resolveLogStaffId(row, staffByEmailOrUsername);
      if (staffId === null || !allowed.has(staffId)) {
        throw new NotFoundException(`System log entry #${id} not found.`);
      }

    }

    return {
      id: String(row.log_id),
      type: formatType(row.log_type),
      title: row.title,
      log: row.log,
      logger: row.logger,
      ipAddress: row.ip_address,
      immutable: isImmutableSystemLog(row.logger),
      createdAt: row.created.toISOString(),
      updatedAt: row.updated.toISOString(),
    };
  }

  /**
   * Delete a single log entry.
   */
  async deleteLog(_id: string) {
    throw new ForbiddenException('System Logs are read-only and cannot be deleted.');
  }

  /**
   * Mass delete multiple log entries by IDs.
   */
  async massDelete(_ids: string[]) {
    throw new ForbiddenException('System Logs are read-only and cannot be deleted.');
  }

  /**
   * Purge logs older than log_graceperiod months as configured in ost_config.
   */
  async purgeLogs() {
    throw new ForbiddenException('System Logs are read-only and cannot be purged.');
  }

  /**
   * Create a new system log entry (respects configured log level).
   */
  async createLog(_input: {
    type: 'Error' | 'Warning' | 'Debug';
    title: string;
    log: string;
    logger?: string;
    ipAddress?: string;
  }) {
    throw new ForbiddenException('System Logs are read-only and cannot be created manually.');
  }
}

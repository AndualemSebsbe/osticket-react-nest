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
  return false;
}

function isSlaOrDueActionLog(row: { logger?: string | null; title?: string | null; log?: string | null }) {
  const title = String(row.title || '');
  const log = String(row.log || '');
  const haystack = `${title}\n${log}`;

  // SLA plan admin actions (create/update/delete SLA plans).
  if (/(^|[\/\s"'])admin\s*\/\s*sla-plans(\b|[\/\s"'])/i.test(haystack)) return true;
  if (/\bsla\s*-?\s*plans?\b/i.test(haystack)) return true;

  // Ticket SLA plan / deadline / explicit due actions.
  if (/updated\s+sla\s+plan\s+on\s+ticket/i.test(title)) return true;
  if (/updated\s+due\s+date\s+on\s+ticket/i.test(title)) return true;
  if (/set\s+(an\s+)?explicit\s+due\s+date/i.test(haystack)) return true;
  if (/cleared\s+(the\s+)?explicit\s+due\s+date/i.test(haystack)) return true;
  if (/sla\s+deadline/i.test(haystack)) return true;
  if (/est_duedate|explicit\s+due|dueAt|duedate/i.test(log) && /"path"\s*:\s*"\/?tickets(\/|\")/i.test(log)) return true;
  if (/"slaId"\s*:/.test(log) && /"path"\s*:\s*"\/?tickets(\/|\")/i.test(log)) return true;

  return false;
}

const CORE = 'core';

export interface SystemLogsFilterParams {
  type?: string;
  startDate?: string;
  endDate?: string;
  search?: string;
  sort?: string;
  order?: 'asc' | 'desc';
  page?: number | string;
  limit?: number | string;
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
    const scopedRows = (await this.filterLogsByScope(rows, scope)).filter((row) => !isHiddenQueueViewLog(row));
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
      const staffId = this.resolveLogStaffId(row, staffByEmailOrUsername);
      if (staffId === null || !allowed.has(staffId)) return false;
      // Agents may only view their own actions made to SLA plans/deadlines/explicit due dates.
      if (scope.mode === 'staff') return isSlaOrDueActionLog(row);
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
      // Agents may only view their own actions made to SLA plans/deadlines/explicit due dates.
      if (scope.mode === 'staff' && !isSlaOrDueActionLog(row)) {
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

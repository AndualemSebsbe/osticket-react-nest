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
    const scopedRows = await this.filterLogsByScope(rows, scope);
    const total = scopedRows.length;
    const countsGroup = await this.prisma.syslog.groupBy({
      by: ['log_type'],
      where: { ...where, log_id: { in: scopedRows.map((row) => row.log_id) } },
    });
    const configRows = await this.prisma.config.findMany({
      where: {
        namespace: CORE,
        key: { in: ['log_level', 'log_graceperiod', 'max_page_size'] },
      },
    });

    const counts = {
      total: 0,
      error: 0,
      warning: 0,
      debug: 0,
    };
    for (const group of countsGroup) {
      const count = group._count._all;
      counts.total += count;
      if (group.log_type === SyslogLogTypeEnum.ERROR) counts.error = count;
      if (group.log_type === SyslogLogTypeEnum.WARNING) counts.warning = count;
      if (group.log_type === SyslogLogTypeEnum.DEBUG) counts.debug = count;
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

  private async resolveLogScope(token?: string) {
    if (!token) throw new ForbiddenException('Access denied: Authentication session required.');
    const auth = await this.checkAdminAuthorization(token);
    if (!auth.authorized) throw new ForbiddenException('Access denied: Active staff session required.');
    if (auth.role === 'superadmin') return { mode: 'all' as const };
    const staff = await this.prisma.staff.findUnique({ where: { email: auth.email } });
    if (!staff || !Number(staff.isactive)) throw new NotFoundException('Staff account not found.');
    if (auth.role === 'agent') return { mode: 'staff' as const, staffId: Number(staff.staff_id) };
    const deptAccess = await this.prisma.staffDeptAccess.findMany({ where: { staff_id: Number(staff.staff_id) } });
    const deptIds = new Set<number>([Number(staff.dept_id), ...deptAccess.map((access) => Number(access.dept_id))].filter(Boolean));
    return { mode: 'dept' as const, deptIds };
  }

  private async allowedLogStaffIds(scope: ReturnType<SystemLogsService['resolveLogScope']>) {
    if (scope.mode === 'all') return null;
    if (scope.mode === 'staff') return new Set<number>([scope.staffId]);
    const staff = await this.prisma.staff.findMany();
    const allowed = new Set<number>();
    for (const row of staff) {
      if (scope.deptIds.has(Number(row.dept_id))) {
        allowed.add(Number(row.staff_id));
        continue;
      }
      const access = await this.prisma.staffDeptAccess.findFirst({ where: { staff_id: Number(row.staff_id), dept_id: { in: Array.from(scope.deptIds) } } });
      if (access) allowed.add(Number(row.staff_id));
    }
    return allowed;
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

  private async filterLogsByScope(rows: any[], scope: ReturnType<SystemLogsService['resolveLogScope']>) {
    if (scope.mode === 'all') return rows;
    const staffByEmailOrUsername = new Map<string, any>();
    for (const staff of await this.prisma.staff.findMany()) {
      staffByEmailOrUsername.set(String(staff.email || '').toLowerCase(), staff);
      staffByEmailOrUsername.set(String(staff.username || '').toLowerCase(), staff);
    }
    const allowed = await this.allowedLogStaffIds(scope);
    return rows.filter((row) => {
      const staffId = this.resolveLogStaffId(row, staffByEmailOrUsername);
      if (staffId === null || allowed === null) return true;
      return allowed.has(staffId);
    });
  }

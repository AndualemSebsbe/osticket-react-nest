import { Inject, Injectable, NotFoundException, ConflictException, ForbiddenException, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService } from '../common/api-security.service';
import { SlaScheduleService } from '../tickets/sla-schedule.service';
import { randomBytes, scryptSync } from 'node:crypto';
import { NotificationsService } from '../notifications/notifications.service';

const key = (value: unknown) => BigInt(String(value || 0));
const stamp = () => new Date();
const flag = (value: unknown) => Number(value ?? 1) ? 1 : 0;
const extraOf = (value?: string | null) => { try { return JSON.parse(value || '{}'); } catch { return {}; } };

@Injectable()
export class AdminService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
    @Inject(SlaScheduleService) private readonly slaSchedule: SlaScheduleService,
    @Inject(forwardRef(() => NotificationsService)) private readonly notifications: NotificationsService,
  ) {}

  async options() {
    const [departments, slas, priorities] = await Promise.all([
      this.prisma.department.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.sla.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.ticketPriority.findMany({ orderBy: { priority_urgency: 'asc' } }),
    ]);
    return { departments: departments.map(d => ({ id: String(d.id), name: d.name })), slas: slas.map(s => ({ id: String(s.id), name: s.name })), priorities: priorities.map(p => p.priority) };
  }

  private departmentView(d: any, lookup: any = {}) {
    const flags = Number(d.flags || 0);
    return {
      id: String(d.id), name: d.name, parentId: String(d.pid || ''),
      status: flags & 4 ? 'active' : flags & 8 ? 'archived' : 'disabled',
      type: d.ispublic ? 'public' : 'private', signature: d.signature || '',
      slaId: String(d.sla_id || 0), scheduleId: String(d.schedule_id || 0),
      managerId: String(d.manager_id || 0), emailId: String(d.email_id || 0),
      templateId: String(d.tpl_id || 0), autoresponderEmailId: String(d.autoresp_email_id || 0),
      assignment: flags & 1 ? 'members' : flags & 16 ? 'primary' : 'all',
      disableAutoClaim: Boolean(flags & 2), disableReopenAutoAssign: Boolean(flags & 32),
      alertRecipients: Number(d.group_membership ?? 1), ticketAutoResponse: Boolean(d.ticket_auto_response),
      messageAutoResponse: Boolean(d.message_auto_response),
      isDefault: Boolean(lookup.defaultDeptId && String(d.id) === String(lookup.defaultDeptId)),
      path: d.path || '',
      parentName: lookup.departments?.find((x: any) => String(x.id) === String(d.pid))?.name || '',
      managerName: lookup.staff?.find((x: any) => String(x.id) === String(d.manager_id))?.name || '',
      emailName: lookup.emails?.find((x: any) => String(x.id) === String(d.email_id))?.name || '',
      autoresponderEmailName: lookup.emails?.find((x: any) => String(x.id) === String(d.autoresp_email_id))?.name || '',
      slaName: lookup.slas?.find((x: any) => String(x.id) === String(d.sla_id))?.name || '',
      scheduleName: lookup.schedules?.find((x: any) => String(x.id) === String(d.schedule_id))?.name || '',
      templateName: lookup.templates?.find((x: any) => String(x.id) === String(d.tpl_id))?.name || '',
    };
  }

  private async defaultDepartmentId() {
    const [core, appSettings, appDefault] = await Promise.all([
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'core', key: 'default_dept_id' } } }).catch(() => null),
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } } }).catch(() => null),
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_app_state', key: 'defaultDeptId' } } }).catch(() => null),
    ]);
    const positiveId = (raw: unknown) => {
      if (raw === null || raw === undefined) return 0;
      let value: unknown = raw;
      if (typeof value === 'string') {
        const trimmed = value.trim();
        if (!trimmed) return 0;
        try { value = JSON.parse(trimmed); } catch { value = trimmed; }
      }
      const parsed = Number(value);
      return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
    };
    let settingsId = 0;
    try { settingsId = positiveId(JSON.parse(appSettings?.value || '{}').defaultDeptId); } catch { /* ignore malformed state */ }
    return positiveId(core?.value) || settingsId || positiveId(appDefault?.value);
  }

  /**
   * Cascading department access. Paths for the whole tree are
   * refreshed so moving a department also fixes its descendants.
   */
  private async refreshDepartmentPaths(tx: any) {
    const rows: Array<{ id: bigint; pid: bigint | null; path: string }> = await tx.department.findMany({ select: { id: true, pid: true, path: true } });
    const byId = new Map<string, { id: bigint; pid: bigint | null }>(rows.map(row => [String(row.id), row]));
    const paths = new Map<string, string>();
    for (const row of rows) {
      if (paths.has(String(row.id))) continue;
      const chain: Array<{ id: bigint; pid: bigint | null }> = [];
      const seen = new Set<string>();
      let cursor: { id: bigint; pid: bigint | null } | null = row;
      while (cursor && !paths.has(String(cursor.id)) && !seen.has(String(cursor.id))) {
        seen.add(String(cursor.id));
        chain.push(cursor);
        cursor = cursor.pid ? byId.get(String(cursor.pid)) || null : null;
      }
      let path = cursor ? paths.get(String(cursor.id)) || '/' : '/';
      for (let index = chain.length - 1; index >= 0; index--) {
        path = `${path}${chain[index].id}/`;
        paths.set(String(chain[index].id), path);
      }
    }
    for (const row of rows) {
      const path = paths.get(String(row.id));
      if ((row.path || '') === path) continue;
      await tx.department.update({ where: { id: row.id }, data: { path } });
    }
  }

  async departmentOptions() {
    const [departments, staff, slas, schedules, emails, templates, roles, access, defaultDeptId, ticketGroups, topicGroups, taskGroups, emailGroups, cannedGroups] = await Promise.all([
      this.prisma.department.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.staff.findMany({ orderBy: [{ firstname: 'asc' }, { lastname: 'asc' }] }),
      this.prisma.sla.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.schedule.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.email.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.emailTemplateGroup.findMany({ where: { isactive: 1 }, orderBy: { name: 'asc' } }),
      this.prisma.role.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.staffDeptAccess.findMany(),
      this.defaultDepartmentId(),
      this.prisma.ticket.groupBy({ by: ['dept_id'], where: { dept_id: { gt: 0n } }, _count: { _all: true } }),
      this.prisma.helpTopic.groupBy({ by: ['dept_id'], where: { dept_id: { gt: 0n } }, _count: { _all: true } }),
      this.prisma.task.groupBy({ by: ['dept_id'], where: { dept_id: { gt: 0n } }, _count: { _all: true } }),
      this.prisma.email.groupBy({ by: ['dept_id'], where: { dept_id: { gt: 0 } }, _count: { _all: true } }),
      this.prisma.cannedResponse.groupBy({ by: ['dept_id'], where: { dept_id: { gt: 0n } }, _count: { _all: true } }),
    ]);
    const toCountMap = (groups: Array<{ dept_id: bigint | number; _count: { _all: number } }>) =>
      new Map<string, number>(groups.map(g => [String(g.dept_id), Number(g._count._all || 0)]));
    const ticketCounts = toCountMap(ticketGroups);
    const topicCounts = toCountMap(topicGroups);
    const taskCounts = toCountMap(taskGroups);
    const emailCounts = toCountMap(emailGroups);
    const cannedCounts = toCountMap(cannedGroups);
    const staffRows = staff.map(s => ({ id: String(s.staff_id), name: [s.firstname, s.lastname].filter(Boolean).join(' ') || s.username, departmentId: String(s.dept_id) }));
    const lookups = {
      departments: departments.map(d => ({ id: String(d.id), name: d.name })), staff: staffRows,
      slas: slas.map(x => ({ id: String(x.id), name: x.name })),
      schedules: schedules.map(x => ({ id: String(x.id), name: x.name })),
      emails: emails.map(x => ({ id: String(x.email_id), name: x.name ? `${x.name} <${x.email}>` : x.email })),
      templates: templates.map(x => ({ id: String(x.tpl_id), name: x.name })),
      roles: roles.map(x => ({ id: String(x.id), name: x.name || '' })),
      defaultDeptId: defaultDeptId ? String(defaultDeptId) : '',
    };
    const rows = departments.map(d => {
      const id = String(d.id);
      const primaryMembers = staffRows
        .filter(s => s.departmentId === id)
        .map(s => ({ ...s, primary: true, roleId: String(staff.find(x => String(x.staff_id) === s.id)?.role_id || 0), alerts: true }));
      const extendedMembers = access
        .filter(a => a.dept_id === Number(d.id))
        .map(a => ({ ...staffRows.find(s => s.id === String(a.staff_id)), primary: false, roleId: String(a.role_id), alerts: Boolean(a.flags & 1) }))
        .filter(x => x.id && x.departmentId !== id);
      const ticketCount = ticketCounts.get(id) || 0;
      const topicCount = topicCounts.get(id) || 0;
      const taskCount = taskCounts.get(id) || 0;
      const emailCount = emailCounts.get(id) || 0;
      const cannedCount = cannedCounts.get(id) || 0;
      const childCount = departments.filter(other => String(other.pid || '') === id).length;
      const isDefault = Boolean(defaultDeptId && Number(d.id) === defaultDeptId);
      const inUse = ticketCount > 0 || topicCount > 0 || taskCount > 0 || emailCount > 0 || cannedCount > 0 || childCount > 0 || primaryMembers.length > 0 || extendedMembers.length > 0;
      return {
        ...this.departmentView(d, lookups),
        primaryMembers,
        extendedMembers,
        ticketCount,
        inUse,
        canDelete: !isDefault && !inUse,
      };
    });
    return { ...lookups, departments: rows };
  }

  private async saveDepartment(data: any, id?: string) {
    const name = String(data.name || '').trim();
    if (!name) throw new ConflictException('Department name is required.');
    if (name.length > 128) throw new ConflictException('Department name cannot exceed 128 characters.');
    const parentId = data.parentId ? key(data.parentId) : null;
    const currentId = id ? key(id) : null;
    const status = ['active', 'disabled', 'archived'].includes(String(data.status)) ? String(data.status) : 'disabled';
    const type = data.type === 'private' ? 'private' : 'public';
    const assignment = ['members', 'primary'].includes(String(data.assignment)) ? String(data.assignment) : 'all';
    const defaultDeptId = await this.defaultDepartmentId();
    const isDefault = Boolean(currentId && Number(currentId) === defaultDeptId);
    if (isDefault && status !== 'active') throw new ConflictException('The system default department must remain active.');
    if (isDefault && type === 'private') throw new ConflictException('The system default department cannot be private.');

    if (parentId && parentId === currentId) throw new ConflictException('A department cannot be its own parent.');
    const parent = parentId ? await this.prisma.department.findUnique({ where: { id: parentId } }) : null;
    if (parentId && !parent) throw new ConflictException('Choose a valid parent department.');
    if (parent && !(Number(parent.flags) & 4)) throw new ConflictException('The selected parent department must be active.');
    if (parent) {
      let ancestor: any = parent;
      const seen = new Set<string>();
      while (ancestor) {
        const ancestorId = String(ancestor.id);
        if (ancestorId === String(currentId || '')) throw new ConflictException('A department cannot be nested beneath one of its own child departments.');
        if (seen.has(ancestorId)) break;
        seen.add(ancestorId);
        ancestor = ancestor.pid ? await this.prisma.department.findUnique({ where: { id: ancestor.pid }, select: { id: true, pid: true } }) : null;
      }
    }

    const current = currentId ? await this.prisma.department.findUnique({ where: { id: currentId } }) : null;
    if (currentId && !current) throw new ConflictException('Department not found.');
    const duplicate = await this.prisma.department.findFirst({
      where: { name: { equals: name, mode: 'insensitive' }, pid: parentId, ...(currentId ? { id: { not: currentId } } : {}) },
      select: { id: true },
    });
    if (duplicate) throw new ConflictException('A department with that name already exists under the selected parent.');

    if (type === 'private') {
      const otherPublic = await this.prisma.department.count({ where: { ispublic: 1, ...(currentId ? { id: { not: currentId } } : {}) } });
      if (!otherPublic) throw new ConflictException('At least one department must remain public.');
    }

    const numeric = (value: unknown, label: string) => {
      const parsed = Number(value || 0);
      if (!Number.isInteger(parsed) || parsed < 0) throw new ConflictException(`Choose a valid ${label}.`);
      return parsed;
    };
    const slaId = numeric(data.slaId, 'SLA plan');
    const scheduleId = numeric(data.scheduleId, 'schedule');
    const managerId = numeric(data.managerId, 'manager');
    const emailId = numeric(data.emailId, 'outgoing email');
    const templateId = numeric(data.templateId, 'template set');
    const autoresponderEmailId = numeric(data.autoresponderEmailId, 'auto-response email');
    const alertRecipients = Number(data.alertRecipients ?? 1);
    if (![0, 1, 2, 3].includes(alertRecipients)) throw new ConflictException('Choose a valid alert recipient option.');

    const [sla, schedule, manager, email, template, autoresponderEmail] = await Promise.all([
      slaId ? this.prisma.sla.findUnique({ where: { id: slaId }, select: { id: true } }) : null,
      scheduleId ? this.prisma.schedule.findUnique({ where: { id: BigInt(scheduleId) }, select: { id: true } }) : null,
      managerId ? this.prisma.staff.findUnique({ where: { staff_id: managerId }, select: { staff_id: true } }) : null,
      emailId ? this.prisma.email.findUnique({ where: { email_id: emailId }, select: { email_id: true } }) : null,
      templateId ? this.prisma.emailTemplateGroup.findUnique({ where: { tpl_id: BigInt(templateId) }, select: { tpl_id: true } }) : null,
      autoresponderEmailId ? this.prisma.email.findUnique({ where: { email_id: autoresponderEmailId }, select: { email_id: true } }) : null,
    ]);
    if ((slaId && !sla) || (scheduleId && !schedule) || (managerId && !manager) || (emailId && !email) || (templateId && !template) || (autoresponderEmailId && !autoresponderEmail)) {
      throw new ConflictException('One or more selected SLA, schedule, manager, email, or template records no longer exist.');
    }

    const oldFlags = Number(current?.flags || 0);
    const statusFlag = status === 'archived' ? 8 : status === 'disabled' ? 0 : 4;
    let flags = (oldFlags & ~(4 | 8)) | statusFlag;
    flags = assignment === 'primary'
      ? (flags | 16) & ~1
      : assignment === 'members'
        ? (flags | 1) & ~16
        : flags & ~(1 | 16);
    flags = data.disableAutoClaim ? flags | 2 : flags & ~2;
    flags = data.disableReopenAutoAssign ? flags | 32 : flags & ~32;
    const values: any = {
      name, pid: parentId, ispublic: type === 'private' ? 0 : 1, signature: String(data.signature || ''), flags,
      sla_id: slaId, schedule_id: scheduleId, manager_id: managerId,
      email_id: emailId, tpl_id: templateId, autoresp_email_id: autoresponderEmailId,
      group_membership: alertRecipients, ticket_auto_response: data.ticketAutoResponse === false ? 0 : 1,
      message_auto_response: data.messageAutoResponse === false ? 0 : 1, updated: stamp(),
    };

    return this.prisma.$transaction(async tx => {
      const saved = currentId
        ? await tx.department.update({ where: { id: currentId }, data: values })
        : await tx.department.create({ data: { ...values, created: stamp() } });
      const deptId = Number(saved.id);

      if (Array.isArray(data.primaryMembers)) {
        const seen = new Set<number>();
        for (const member of data.primaryMembers) {
          const staffId = Number(member.staffId ?? member.id);
          const roleId = Number(member.roleId);
          if (!staffId || !roleId) continue;
          if (seen.has(staffId)) throw new ConflictException('An agent can only appear once in department access.');
          seen.add(staffId);
          const agent = await tx.staff.findUnique({ where: { staff_id: staffId }, select: { staff_id: true, dept_id: true } });
          const role = await tx.role.findUnique({ where: { id: roleId }, select: { id: true } });
          if (!agent || agent.dept_id !== deptId) throw new ConflictException('Primary department members must belong to this department.');
          if (!role) throw new ConflictException('Select a valid role for every department member.');
          await tx.staff.update({ where: { staff_id: staffId }, data: { role_id: roleId, updated: stamp() } });
        }
      }

      if (Array.isArray(data.extendedMembers)) {
        await tx.staffDeptAccess.deleteMany({ where: { dept_id: deptId } });
        const seen = new Set<number>();
        const rows: Array<{ staff_id: number; dept_id: number; role_id: number; flags: number }> = [];
        for (const member of data.extendedMembers) {
          const staffId = Number(member.staffId ?? member.id);
          const roleId = Number(member.roleId);
          if (!staffId || !roleId) throw new ConflictException('Select a valid agent and role for extended department access.');
          if (seen.has(staffId)) throw new ConflictException('An agent can only appear once in extended department access.');
          seen.add(staffId);
          const agent = await tx.staff.findUnique({ where: { staff_id: staffId }, select: { staff_id: true, dept_id: true } });
          const role = await tx.role.findUnique({ where: { id: roleId }, select: { id: true } });
          if (!agent || !role) throw new ConflictException('Select a valid agent and role for extended department access.');
          if (agent.dept_id === deptId) throw new ConflictException('Primary department members already have access to this department.');
          rows.push({ staff_id: staffId, dept_id: deptId, role_id: roleId, flags: member.alerts ? 1 : 0 });
        }
        if (rows.length) await tx.staffDeptAccess.createMany({ data: rows });
      }

      await this.refreshDepartmentPaths(tx);
      return tx.department.findUniqueOrThrow({ where: { id: saved.id } });
    });
  }

  private slaView(s: any, schedules: any[] = []) {
    const flags = Number(s.flags || 0);
    return { id: String(s.id), name: s.name, graceHours: Number(s.grace_period), active: Boolean(flags & 1), transient: Boolean(flags & 2), disableAlerts: Boolean(flags & 4), scheduleId: String(s.schedule_id || 0), scheduleName: schedules.find(x => String(x.id) === String(s.schedule_id))?.name || '', notes: s.notes || '' };
  }

  async slaOptions() {
    const [slas, schedules, defaultConfig, legacyConfig] = await Promise.all([
      this.prisma.sla.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.schedule.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'core', key: 'default_schedule' } } }).catch(() => null),
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'core', key: 'schedule_id' } } }).catch(() => null),
    ]);
    const scheduleViews = schedules.map(x => ({ id: String(x.id), name: x.name, timezone: x.timezone || 'UTC', description: x.description || '' }));
    const configured = String(defaultConfig?.value || legacyConfig?.value || '0');
    const defaultScheduleId = scheduleViews.some(x => x.id === configured) ? configured : '0';
    return { slas: slas.map(x => this.slaView(x, scheduleViews)), schedules: scheduleViews, defaultScheduleId };
  }

  private async saveSla(data: any, rawId?: string) {
    const name = String(data.name || '').trim();
    const graceHours = Number(data.graceHours);
    if (!name || name.length > 64) throw new ConflictException('Enter an SLA plan name (up to 64 characters).');
    if (!Number.isInteger(graceHours) || graceHours < 0 || graceHours > 87600) throw new ConflictException('Grace period must be a whole number from 0 to 87600 hours.');
    const scheduleId = Number(data.scheduleId || 0);
    if (!Number.isInteger(scheduleId) || scheduleId < 0) throw new ConflictException('Choose a valid schedule.');
    if (scheduleId && !await this.prisma.schedule.findUnique({ where: { id: BigInt(scheduleId) }, select: { id: true } })) throw new ConflictException('The selected schedule does not exist.');
    const old = rawId ? await this.prisma.sla.findUnique({ where: { id: Number(rawId) } }) : null;
    let flags = Number(old?.flags ?? 0);
    for (const [field, bit] of [['active', 1], ['transient', 2], ['disableAlerts', 4]] as const) flags = data[field] ? flags | bit : flags & ~bit;
    const saved = rawId
      ? await this.prisma.sla.update({ where: { id: Number(rawId) }, data: { name, grace_period: graceHours, schedule_id: scheduleId, flags, notes: String(data.notes || '') || null, updated: stamp() } })
      : await this.prisma.sla.create({ data: { name, grace_period: graceHours, schedule_id: scheduleId, flags: flags || (data.active ? 1 : 0), notes: String(data.notes || '') || null, created: stamp(), updated: stamp() } });
    const affectsDeadline = Boolean(
      old && (
        Number(old.grace_period) !== graceHours
        || Number(old.schedule_id) !== scheduleId
        || (Number(old.flags) & 1) !== (flags & 1)
      ),
    );
    if (affectsDeadline) {
      await this.slaSchedule.recalculateDueDatesForSla(saved.id);
    }
    return this.slaView(saved, await this.prisma.schedule.findMany({ select: { id: true, name: true } }));
  }

  async list(kind: string): Promise<any[]> {
    switch (kind) {
      case 'departments': return (await this.departmentOptions()).departments;
      case 'sla-plans': return (await this.slaOptions()).slas;
      case 'branches':
      case 'branches-all': return (await this.prisma.branch.findMany({ where: kind === 'branches' ? { active: 1 } : {}, orderBy: { name: 'asc' } })).map(b => ({ id: String(b.id), name: b.name, active: Boolean(b.active) }));
      case 'staff': {
        const rows = await this.prisma.staff.findMany({ orderBy: [{ firstname: 'asc' }, { lastname: 'asc' }] });
        const departments = await this.prisma.department.findMany();
        const roles = await this.prisma.role.findMany();
        const [assignedCounts, createdCounts] = await Promise.all([
          this.prisma.ticket.groupBy({
            by: ['staff_id'],
            _count: { _all: true },
            where: { staff_id: { not: 0 } },
          }),
          this.prisma.ticket.groupBy({
            by: ['created_by'],
            _count: { _all: true },
            where: { created_by: { not: 0 } },
          }),
        ]);
        const countsMap = new Map<string, number>();
        for (const row of assignedCounts) {
          const id = String(row.staff_id);
          countsMap.set(id, (countsMap.get(id) || 0) + Number(row._count._all || 0));
        }
        for (const row of createdCounts) {
          const id = String(row.created_by);
          countsMap.set(id, (countsMap.get(id) || 0) + Number(row._count._all || 0));
        }
        return rows.map(s => {
          const staffIdStr = String(s.staff_id);
          const ticketCount = countsMap.get(staffIdStr) || 0;
          return {
            staffId: staffIdStr,
            id: staffIdStr,
            name: [s.firstname, s.lastname].filter(Boolean).join(' ') || s.username,
            email: s.email || '',
            phone: s.phone,
            role: s.issuperadmin ? 'superadmin' : s.isadmin ? 'admin' : 'agent',
            active: Boolean(s.isactive),
            deptId: String(s.dept_id),
            deptName: departments.find(d => Number(d.id) === s.dept_id)?.name || '',
            roleId: String(s.role_id),
            roleName: roles.find(r => Number(r.id) === s.role_id)?.name || '',
            title: extraOf(s.extra).title || '',
            departmentAccess: [],
            ticketCount,
            inUse: ticketCount > 0,
            canDelete: ticketCount === 0,
          };
        });
      }
      case 'users':
      case 'directory-users': {
        const users = await this.prisma.user.findMany({ orderBy: { created: 'desc' }, take: 10000 });
        const staffRoles = kind === 'users'
          ? new Map<string, string>((await this.prisma.staff.findMany({ where: { OR: [{ isadmin: 1 }, { issuperadmin: 1 }] }, select: { email: true, isadmin: true, issuperadmin: true } })).map((s): [string, string] => [(s.email || '').toLowerCase(), s.issuperadmin ? 'superadmin' : 'admin']).filter(([email]) => Boolean(email)))
          : kind === 'directory-users'
            ? new Map<string, string>((await this.prisma.staff.findMany({ select: { email: true, isadmin: true, issuperadmin: true } })).map((s): [string, string] => [(s.email || '').toLowerCase(), s.issuperadmin ? 'superadmin' : s.isadmin ? 'admin' : 'agent']).filter(([email]) => Boolean(email)))
            : new Map<string, string>();
        const mapped = await Promise.all(users.map(async u => {
          const email = (await this.prisma.userEmail.findFirst({ where: { user_id: u.id }, orderBy: { id: 'asc' } }))?.address || (await this.prisma.userEmail.findFirst({ where: { user_id: u.id } }))?.address || '';
          const [cd, account, org, orgCd, verification] = await Promise.all([
            this.prisma.userCdata.findUnique({ where: { user_id: u.id } }),
            this.prisma.userAccount.findUnique({ where: { user_id: u.id } }),
            u.org_id ? this.prisma.organization.findUnique({ where: { id: u.org_id } }) : null,
            u.org_id ? this.prisma.organizationCdata.findUnique({ where: { org_id: u.org_id } }) : null,
            this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_user_verification', key: email.toLowerCase() } } }),
          ]);
          const extra = extraOf(account?.extra);
          const branchId = String(extra.branchId || '');
          const branch = /^\d+$/.test(branchId) ? await this.prisma.branch.findUnique({ where: { id: BigInt(branchId) } }) : null;
          const ticketCount = await this.prisma.ticket.count({ where: { user_id: u.id } });
          let status = 'Guest';
          if (account) {
            const s = Number(account.status || 0);
            if (s === 0) status = 'Locked';
            else if (s === 1) status = 'Active';
            else if (s === 2) status = 'Locked';
            else status = account.status ? String(account.status) : 'Registered';
          }
          return {
            id: String(u.id),
            userId: String(u.id),
            name: u.name || cd?.name || '',
            email,
            default_email: email,
            default_email__address: email,
            phone: cd?.phone || '',
            employeeId: String(extra.employeeId || ''),
            branchId,
            branchName: branch?.name || '',
            org: orgCd?.name || org?.name || '',
            organization: orgCd?.name || org?.name || '',
            orgId: String(u.org_id || ''),
            role: staffRoles.get(email.toLowerCase()) ?? 'client',
            verificationStatus: verification?.value || extra.verificationStatus || (account ? 'approved' : 'approved'),
            registeredAt: account?.registered?.toISOString() || u.created?.toISOString() || null,
            account__id: account ? String(account.id) : null,
            account__status: account ? String(account.status) : null,
            status,
            user_status: status,
            created: u.created?.toISOString(),
            updated: u.updated?.toISOString(),
            created_at: u.created?.toISOString(),
            updated_at: u.updated?.toISOString(),
            ticket_count: ticketCount,
            ticketCount,
          };
        }));
        if (kind === 'directory-users') {
          return mapped;
        }
        return mapped;
      }
      case 'organizations': {
        const rows = await this.prisma.organization.findMany({ orderBy: { name: 'asc' } });
        return Promise.all(rows.map(async o => { const c = await this.prisma.organizationCdata.findUnique({ where: { org_id: o.id } }); return { id: String(o.id), name: o.name, manager: o.manager, status: Number(o.status), domain: o.domain, address: c?.address || '', phone: c?.phone || '', website: c?.website || '', notes: c?.notes || '' }; }));
      }
      case 'help-topics': {
        const rows = await this.prisma.helpTopic.findMany({ orderBy: [{ sort: 'asc' }, { topic: 'asc' }] });
        return Promise.all(rows.map(async t => ({ id: String(t.topic_id), name: t.topic, deptId: String(t.dept_id), departmentName: (await this.prisma.department.findUnique({ where: { id: t.dept_id } }))?.name || '', priority: (await this.prisma.ticketPriority.findUnique({ where: { priority_id: Number(t.priority_id) } }))?.priority || 'normal', slaId: String(t.sla_id), active: Boolean(t.ispublic) })));
      }
      case 'faq-categories': return (await this.prisma.faqCategory.findMany({ orderBy: { name: 'asc' } })).map(c => ({ id: String(c.category_id), name: c.name || '', description: c.description, published: Boolean(c.ispublic) }));
      case 'faq-articles': return (await this.prisma.faq.findMany({ orderBy: { updated: 'desc' } })).map(f => ({ id: String(f.faq_id), categoryId: String(f.category_id), question: f.question, answer: f.answer, published: Boolean(f.ispublished) }));
      default: return [];
    }
  }

  private faqViews(faqs: Array<{ faq_id: bigint; category_id: bigint; question: string; answer: string; ispublished: number }>) {
    return faqs.map(f => ({ id: String(f.faq_id), categoryId: String(f.category_id), question: f.question, answer: f.answer, published: Boolean(f.ispublished) }));
  }

  private categoryViews(categories: Array<{ category_id: bigint; name: string | null; description: string; ispublic: number }>) {
    return categories.map(c => ({ id: String(c.category_id), name: c.name || '', description: c.description, published: Boolean(c.ispublic) }));
  }

  private pageView(page: any) {
    const active = page?.active !== undefined
      ? Boolean(page.active)
      : Boolean(Number(page?.isactive ?? page?.is_active ?? 0));
    return {
      id: String(page?.id ?? page?.page_id ?? ''),
      name: page?.name || page?.title || '',
      type: page?.type || 'landing',
      body: page?.body || page?.content || '',
      active,
    };
  }

  private pageViews(pages: any[]) {
    return pages.map(page => this.pageView(page));
  }

  private async savedState() {
    const rows = await this.prisma.config.findMany({ where: { namespace: 'react_app_state' } });
    const state: Record<string, any> = {};
    for (const row of rows) { try { state[row.key] = JSON.parse(row.value); } catch { state[row.key] = row.value; } }
    return state;
  }

  private static readonly CORE_PUBLIC_KEYS = [
    'isonline',
    'offline_page_id',
    'landing_page_id',
    'thank-you_page_id',
    'helpdesk_title',
    'helpdesk_url',
    'default_dept_id',
    'autolock_minutes',
    'max_page_size',
    'enable_avatars',
    'enable_richtext',
    'embedded_domain_whitelist',
    'default_locale',
    'default_timezone',
    'date_formats',
    'time_format',
    'date_format',
    'datetime_format',
    'daydatetime_format',
    'system_language',
    'secondary_langs',
    'max_file_size',
    'files_req_auth',
    'client_registration',
    'client_logo_id',
    'staff_logo_id',
    'staff_backdrop_id',
  ];

  private applyCoreSettings(settings: Record<string, any>, coreRows: any[]) {
    const boolVal = (raw: unknown, fallback: boolean) => {
      if (raw === undefined || raw === null || raw === '') return fallback;
      return ['1', 'on', 'true', 'yes', 'enabled'].includes(String(raw).trim().toLowerCase());
    };
    const byKey = new Map<string, string>((coreRows as any[]).map((row) => [String(row.key), String(row.value ?? '')]));
    if (byKey.has('isonline')) settings.helpdeskOffline = !boolVal(byKey.get('isonline'), true);
    if (byKey.has('offline_page_id')) settings.offlinePageId = byKey.get('offline_page_id') || '0';
    if (byKey.has('landing_page_id')) settings.landingPageId = byKey.get('landing_page_id') || '0';
    if (byKey.has('thank-you_page_id')) settings.thankYouPageId = byKey.get('thank-you_page_id') || '0';
    if (byKey.get('helpdesk_title')) settings.helpdeskName = byKey.get('helpdesk_title');
    if (byKey.get('helpdesk_url')) settings.helpdeskUrl = byKey.get('helpdesk_url');
    if (byKey.get('default_dept_id')) settings.defaultDeptId = byKey.get('default_dept_id');
    if (byKey.has('autolock_minutes')) settings.autolock = Number(byKey.get('autolock_minutes') || 0) > 0;
    if (byKey.has('max_page_size')) settings.maxPageSize = Number(byKey.get('max_page_size')) || 25;
    if (byKey.has('enable_avatars')) settings.showAvatars = boolVal(byKey.get('enable_avatars'), true);
    if (byKey.has('enable_richtext')) settings.enableRichText = boolVal(byKey.get('enable_richtext'), true);
    if (byKey.has('embedded_domain_whitelist')) settings.embeddedDomainWhitelist = byKey.get('embedded_domain_whitelist') || '';
    if (byKey.has('default_locale')) settings.defaultLocale = byKey.get('default_locale') || '';
    if (byKey.get('default_timezone')) settings.timezone = byKey.get('default_timezone');
    if (byKey.has('date_formats')) settings.dateFormats = byKey.get('date_formats') || '';
    if (byKey.get('time_format')) settings.timeFormat = byKey.get('time_format');
    if (byKey.get('date_format')) settings.dateFormat = byKey.get('date_format');
    if (byKey.get('datetime_format')) settings.datetimeFormat = byKey.get('datetime_format');
    if (byKey.get('daydatetime_format')) settings.daydatetimeFormat = byKey.get('daydatetime_format');
    if (byKey.get('system_language')) settings.language = byKey.get('system_language');
    if (byKey.has('secondary_langs')) {
      settings.secondaryLanguages = String(byKey.get('secondary_langs') || '').split(',').map((s) => s.trim()).filter(Boolean);
    }
    if (byKey.has('max_file_size')) settings.maxFileSize = Number(byKey.get('max_file_size')) || 1048576;
    if (byKey.has('files_req_auth')) settings.filesRequireAuth = boolVal(byKey.get('files_req_auth'), true);
    if (byKey.get('client_registration')) settings.registrationMode = byKey.get('client_registration');
    if (byKey.has('client_logo_id')) settings.clientLogoId = byKey.get('client_logo_id') || '0';
    if (byKey.has('staff_logo_id')) settings.staffLogoId = byKey.get('staff_logo_id') || '0';
    if (byKey.has('staff_backdrop_id')) settings.staffBackdropId = byKey.get('staff_backdrop_id') || '0';
  }

  private mergePages(statePages: any, contentPages: any[]) {
    const dbViews = this.pageViews(contentPages);
    if (!Array.isArray(statePages) || !statePages.length) return dbViews;
    const stateViews = this.pageViews(statePages);
    const seenIds = new Set(stateViews.map((p: any) => String(p.id)));
    const merged = [...stateViews];
    for (const p of dbViews) {
      if (!seenIds.has(String(p.id))) merged.push(p);
    }
    return merged;
  }

  async publicState() {
    const [faqs, categories, pages, state, coreRows] = await Promise.all([
      this.prisma.faq.findMany({ where: { ispublished: 1 }, orderBy: { question: 'asc' } }),
      this.prisma.faqCategory.findMany({ where: { ispublic: 1 }, orderBy: { name: 'asc' } }),
      this.prisma.content.findMany({ where: { isactive: 1 }, orderBy: { name: 'asc' } }),
      this.savedState(),
      this.prisma.config.findMany({ where: { namespace: 'core', key: { in: AdminService.CORE_PUBLIC_KEYS } } }).catch(() => []),
    ]);
    if (!state.settings) state.settings = {};
    this.applyCoreSettings(state.settings, coreRows);
    const { canned: _ignoredCanned, ...publicSafeState } = state;
    return {
      ...publicSafeState,
      faqs: this.faqViews(faqs),
      categories: this.categoryViews(categories),
      pages: this.mergePages(state.pages, pages).filter((page: any) => page.active),
    };
  }

  async appState() {
    const [faqs, categories, pages, state, coreRows] = await Promise.all([
      this.prisma.faq.findMany({ orderBy: { updated: 'desc' } }),
      this.prisma.faqCategory.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.content.findMany({ orderBy: [{ type: 'asc' }, { name: 'asc' }] }),
      this.savedState(),
      this.prisma.config.findMany({ where: { namespace: 'core', key: { in: AdminService.CORE_PUBLIC_KEYS } } }).catch(() => []),
    ]);
    if (!state.settings) state.settings = {};
    this.applyCoreSettings(state.settings, coreRows);
    const { canned: _ignoredCanned, ...appSafeState } = state;
    return {
      ...appSafeState,
      faqs: state.faqs ?? this.faqViews(faqs),
      categories: this.categoryViews(categories),
      pages: this.mergePages(state.pages, pages),
    };
  }

  async create(kind: string, data: any): Promise<any> {
    const created = stamp();
    switch (kind) {
      case 'departments': { const d = await this.saveDepartment(data); return { ...this.departmentView(d), active: true }; }
      case 'sla-plans': return this.saveSla(data);
      case 'staff': {
        const role = String(data.role || 'agent');
        if (role === 'superadmin') throw new ForbiddenException('Super administrator accounts are provisioned directly in PostgreSQL.');
        if (role !== 'admin' && role !== 'agent') throw new ConflictException('Choose a valid staff role.');
        const name = String(data.name || [data.firstname, data.lastname].filter(Boolean).join(' ')).trim();
        const email = String(data.email || '').trim().toLowerCase();
        const username = String(data.username || email.split('@')[0] || '').trim();
        if (!name || !email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ConflictException('Enter a name and a valid email address.');
        if (!username) throw new ConflictException('A username is required.');
        if (String(data.password || '').length < 8) throw new ConflictException('A password of at least 8 characters is required for new staff accounts.');
        const deptId = Number(data.deptId || 0);
        const roleId = Number(data.roleId || 0);
        if (!Number.isSafeInteger(deptId) || deptId < 1 || !Number.isSafeInteger(roleId) || roleId < 1) throw new ConflictException('A primary department and role are required.');
        const existing = await this.prisma.staff.findFirst({
          where: {
            OR: [
              { email: { equals: email, mode: 'insensitive' } },
              { username: { equals: username, mode: 'insensitive' } },
            ],
          },
          select: { email: true, username: true },
        });
        if (existing) throw new ConflictException(existing.email?.toLowerCase() === email ? 'Email already in use by another staff account.' : 'Username already in use.');
        const salt = randomBytes(16);
        const passwd = 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(String(data.password), salt, 64).toString('base64url');
        const [first, ...last] = name.split(/\s+/);
        const row = await this.prisma.staff.create({ data: { username, email, firstname: first || '', lastname: last.join(' '), passwd, phone: String(data.phone || ''), dept_id: deptId, role_id: roleId, isactive: flag(data.active), isadmin: role === 'admin' ? 1 : 0, issuperadmin: 0, backend: 'local', extra: JSON.stringify({ title: data.title || '', authVersion: 0 }), created, updated: created } });
        return { saved: true, id: String(row.staff_id) };
      }
      case 'organizations': {
        const row = await this.prisma.organization.create({ data: { name: String(data.name || ''), manager: String(data.manager || ''), domain: String(data.domain || ''), status: key(data.status), created, updated: created } });
        await this.prisma.organizationCdata.upsert({ where: { org_id: row.id }, create: { org_id: row.id, name: row.name, domain: row.domain, phone: data.phone || null, address: data.address || null, website: data.website || null, notes: data.notes || null }, update: {} });
        return { id: String(row.id), name: row.name, manager: row.manager, status: Number(row.status), domain: row.domain, address: data.address || '', phone: data.phone || '', website: data.website || '', notes: data.notes || '' };
      }
      case 'branches': { const b = await this.prisma.branch.create({ data: { name: String(data.name || ''), active: flag(data.active), created, updated: created } }); return { id: String(b.id), name: b.name, active: Boolean(b.active) }; }
      case 'help-topics': { const t = await this.prisma.helpTopic.create({ data: { topic: String(data.name || data.topic || ''), topic_pid: key(data.topicPid || data.topic_pid), dept_id: key(data.deptId || data.dept_id), priority_id: key(data.priorityId || data.priority_id), sla_id: key(data.slaId || data.sla_id), ispublic: flag(data.active ?? data.ispublic), notes: data.hint || null, created, updated: created } }); return { id: String(t.topic_id), name: t.topic, deptId: String(t.dept_id), priority: String(data.priority || 'normal'), slaId: String(t.sla_id), hint: data.hint || '', active: Boolean(t.ispublic) }; }
      case 'faq-categories': { const c = await this.prisma.faqCategory.create({ data: { name: String(data.name || ''), description: String(data.description || ''), ispublic: flag(data.published ?? data.ispublic), created, updated: created } }); return { id: String(c.category_id), name: c.name || '', description: c.description, published: Boolean(c.ispublic) }; }
      case 'faq-articles': {
        const rawCategoryId = data.categoryId ?? data.category_id;
        const categoryId = typeof rawCategoryId === 'string' && !/^\d+$/.test(rawCategoryId)
          ? (await this.prisma.faqCategory.findFirst({ where: { name: rawCategoryId } }))?.category_id
          : rawCategoryId;
        if (categoryId === undefined || categoryId === null || categoryId === '') {
          throw new ConflictException('Select a valid knowledgebase category.');
        }
        const f = await this.prisma.faq.create({ data: { question: String(data.question || ''), answer: String(data.answer || ''), category_id: key(categoryId), ispublished: flag(data.published ?? data.ispublished), keywords: data.keywords || null, created, updated: created } });
        return { id: String(f.faq_id), categoryId: String(f.category_id), question: f.question, answer: f.answer, published: Boolean(f.ispublished) };
      }
      case 'directory-users': {
        const email = String(data.email || '').trim().toLowerCase();
        if (!email || !String(data.name || '').trim()) throw new ConflictException('Name and email are required.');
        const existing = await this.prisma.userEmail.findUnique({ where: { address: email } });
        if (existing) throw new ConflictException('A directory record already exists for this email.');
        return this.prisma.$transaction(async tx => {
          let orgId = key(data.orgId);
          const orgName = String(data.org || '').trim();
          if (!orgId && orgName) { let org = await tx.organization.findFirst({ where: { name: { equals: orgName, mode: 'insensitive' } } }); if (!org) org = await tx.organization.create({ data: { name: orgName, created, updated: created } }); orgId = org.id; }
          const user = await tx.user.create({ data: { name: String(data.name), org_id: orgId, created, updated: created } });
          await tx.userEmail.create({ data: { user_id: user.id, address: email } });
          await tx.userCdata.create({ data: { user_id: user.id, name: user.name, email, phone: data.phone || null } });
          return { id: String(user.id), name: user.name, email, phone: data.phone || '', org: orgName, orgId: String(orgId), role: 'client' };
        });
      }
      default: throw new NotFoundException('Unknown admin resource.');
    }
  }

  async update(kind: string, rawId: string, data: any): Promise<any> {
    const updated = stamp();
    switch (kind) {
      case 'departments': { const d = await this.saveDepartment(data, rawId); return { ...this.departmentView(d), active: true }; }
      case 'sla-plans': return this.saveSla(data, rawId);
      case 'staff': {
        const role = String(data.role || '');
        if (role === 'superadmin') throw new ForbiddenException('Super administrator accounts are provisioned directly in PostgreSQL.');
        if (role && role !== 'admin' && role !== 'agent') throw new ConflictException('Choose a valid staff role.');
        const email = data.email === undefined ? undefined : String(data.email || '').trim().toLowerCase();
        if (email !== undefined && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ConflictException('Enter a valid email address.');
        const old = await this.prisma.staff.findUniqueOrThrow({ where: { staff_id: Number(rawId) } });
        if (email && email !== String(old.email || '').toLowerCase()) {
          const duplicate = await this.prisma.staff.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, NOT: { staff_id: old.staff_id } }, select: { staff_id: true } });
          if (duplicate) throw new ConflictException('Email already in use by another staff account.');
        }
        const oldExtra = extraOf(old.extra);
        const shouldRevoke =
          Boolean(data.password) ||
          (data.active !== undefined && !flag(data.active)) ||
          (role && (role === 'admin' ? 1 : 0) !== old.isadmin) ||
          (email !== undefined && email !== String(old.email || '').toLowerCase());
        const extra = {
          ...oldExtra,
          title: data.title ?? oldExtra.title,
          ...(shouldRevoke ? { authVersion: Number(oldExtra.authVersion || 0) + 1 } : {}),
        };
        const name = String(data.name || [data.firstname, data.lastname].filter(Boolean).join(' '));
        const [firstname, ...last] = name.split(' ');
        const passwd = data.password ? (() => { const salt = randomBytes(16); return 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(String(data.password), salt, 64).toString('base64url'); })() : undefined;
        const s = await this.prisma.staff.update({ where: { staff_id: Number(rawId) }, data: { ...(name ? { firstname, lastname: last.join(' ') } : {}), email, phone: data.phone, dept_id: data.deptId ? Number(data.deptId) : undefined, role_id: data.roleId ? Number(data.roleId) : undefined, isactive: data.active === undefined ? undefined : flag(data.active), isadmin: role ? (role === 'admin' ? 1 : 0) : undefined, passwd, extra: JSON.stringify(extra), updated } });
        if (data.deptId) {
          await this.prisma.staffDeptAccess.deleteMany({ where: { staff_id: s.staff_id, dept_id: Number(data.deptId) } });
        }
        if (shouldRevoke) await this.security.revokeAllForAccount('staff', s.staff_id, old.email || undefined);
        return { saved: true, id: String(s.staff_id) };
      }
      case 'directory-users': {
        const email = String(data.email || '').trim().toLowerCase();
        const userId = rawId && rawId !== 'undefined' ? key(rawId) : undefined;
        if (!email || !String(data.name || '').trim()) throw new ConflictException('Name and email are required.');
        return this.prisma.$transaction(async tx => {
          const emailRow = await tx.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } }, select: { user_id: true } });
          const targetId = userId ?? emailRow?.user_id;
          if (!targetId) throw new NotFoundException('Directory user not found.');
          const user = await tx.user.findUnique({ where: { id: targetId } });
          if (!user) throw new NotFoundException('Directory user not found.');
          const emailOwner = await tx.userEmail.findUnique({ where: { address: email } });
          if (emailOwner && emailOwner.user_id !== user.id) throw new ConflictException('A directory record already exists for this email.');
          let orgId = key(data.orgId);
          const orgName = String(data.org || '').trim();
          if (orgId) {
            if (!await tx.organization.findUnique({ where: { id: orgId }, select: { id: true } })) throw new NotFoundException('Selected organization was not found.');
          } else if (orgName) {
            let org = await tx.organization.findFirst({ where: { name: { equals: orgName, mode: 'insensitive' } } });
            if (!org) org = await tx.organization.create({ data: { name: orgName, created: updated, updated } });
            orgId = org.id;
          }
          const changed = await tx.user.update({ where: { id: user.id }, data: { name: String(data.name).trim(), org_id: orgId, updated } });
          let address = await tx.userEmail.findFirst({ where: { user_id: user.id }, orderBy: { id: 'asc' } });
          if (address) address = await tx.userEmail.update({ where: { id: address.id }, data: { address: email } });
          else address = await tx.userEmail.create({ data: { user_id: user.id, address: email } });
          await tx.user.update({ where: { id: user.id }, data: { default_email_id: address.id } });
          await tx.userCdata.upsert({ where: { user_id: user.id }, create: { user_id: user.id, name: changed.name, email, phone: data.phone || null }, update: { name: changed.name, email, phone: data.phone || null } });
          return { id: String(user.id), name: changed.name, email, phone: data.phone || '', org: orgName, orgId: String(orgId), role: 'client' };
        });
      }
      case 'organizations': {
        const orgId = key(rawId);
        const o = await this.prisma.organization.update({ where: { id: orgId }, data: { name: data.name, manager: data.manager, domain: data.domain, status: data.status === undefined ? undefined : key(data.status), updated } });
        const cd = { name: o.name, domain: o.domain, phone: data.phone, address: data.address, website: data.website, notes: data.notes };
        await this.prisma.organizationCdata.upsert({ where: { org_id: orgId }, create: { org_id: orgId, ...cd }, update: cd });
        return { id: String(o.id), name: o.name, manager: o.manager, status: Number(o.status), domain: o.domain, ...data };
      }
      case 'branches': { const b = await this.prisma.branch.update({ where: { id: key(rawId) }, data: { name: data.name, active: data.active === undefined ? undefined : flag(data.active), updated } }); return { id: String(b.id), name: b.name, active: Boolean(b.active) }; }
      case 'help-topics': { const t = await this.prisma.helpTopic.update({ where: { topic_id: key(rawId) }, data: { topic: data.name ?? data.topic, dept_id: data.deptId || data.dept_id ? key(data.deptId || data.dept_id) : undefined, priority_id: data.priorityId || data.priority_id ? key(data.priorityId || data.priority_id) : undefined, sla_id: data.slaId ? key(data.slaId) : undefined, ispublic: data.active === undefined && data.ispublic === undefined ? undefined : flag(data.active ?? data.ispublic), notes: data.hint, updated } }); return { id: String(t.topic_id), name: t.topic, deptId: String(t.dept_id), priority: String(data.priority || 'normal'), slaId: String(t.sla_id), hint: data.hint || '', active: Boolean(t.ispublic) }; }
      case 'faq-categories': { const c = await this.prisma.faqCategory.update({ where: { category_id: key(rawId) }, data: { name: data.name, description: data.description, ispublic: data.published === undefined ? undefined : flag(data.published), updated } }); return { id: String(c.category_id), name: c.name || '', description: c.description, published: Boolean(c.ispublic) }; }
      case 'faq-articles': { const f = await this.prisma.faq.update({ where: { faq_id: key(rawId) }, data: { question: data.question, answer: data.answer, category_id: data.categoryId ? key(data.categoryId) : undefined, ispublished: data.published === undefined ? undefined : flag(data.published), updated } }); return { id: String(f.faq_id), categoryId: String(f.category_id), question: f.question, answer: f.answer, published: Boolean(f.ispublished) }; }
      default: throw new NotFoundException('Unknown admin resource.');
    }
  }

  async remove(kind: string, rawId: string) {
    switch (kind) {
      case 'sla-plans': {
        const id = Number(rawId);
        const [tickets, departments, topics, filterActions, configSettings] = await Promise.all([
          this.prisma.ticket.count({ where: { sla_id: BigInt(id) } }),
          this.prisma.department.count({ where: { sla_id: id } }),
          this.prisma.helpTopic.count({ where: { sla_id: BigInt(id) } }),
          this.prisma.$queryRawUnsafe<Array<{ count: bigint }>>(`SELECT count(*)::bigint AS count FROM "osticket"."ost_filter_action" a WHERE (to_jsonb(a) - 'id' - 'filter_id')::text LIKE $1`, '%"sla_id"%' + '%' + String(id) + '%'),
          this.prisma.config.count({ where: { key: { contains: 'sla', mode: 'insensitive' }, value: String(id) } }),
        ]);
        if (tickets || departments || topics || Number(filterActions[0]?.count || 0) || configSettings) throw new ConflictException('This SLA plan is still referenced by tickets, departments, help topics, ticket filter actions, or system configuration. Reassign those records before deleting it.');
        await this.prisma.sla.delete({ where: { id } });
        break;
      }
      case 'departments': {
        const id = key(rawId);
        const existing = await this.prisma.department.findUnique({ where: { id } });
        if (!existing) throw new NotFoundException('Department not found.');
        const defaultDeptId = await this.defaultDepartmentId();
        if (defaultDeptId && Number(id) === defaultDeptId) {
          throw new ConflictException('The system default department cannot be deleted.');
        }
        const [totalDepts, otherPublicDepts, tickets, children, primaryStaff, extendedAccess, topics, tasks, emails, canned] = await Promise.all([
          this.prisma.department.count(),
          existing.ispublic ? this.prisma.department.count({ where: { id: { not: id }, ispublic: 1 } }) : Promise.resolve(1),
          this.prisma.ticket.count({ where: { dept_id: id } }),
          this.prisma.department.count({ where: { pid: id } }),
          this.prisma.staff.count({ where: { dept_id: Number(id) } }),
          this.prisma.staffDeptAccess.count({ where: { dept_id: Number(id) } }),
          this.prisma.helpTopic.count({ where: { dept_id: id } }),
          this.prisma.task.count({ where: { dept_id: id } }),
          this.prisma.email.count({ where: { dept_id: Number(id) } }),
          this.prisma.cannedResponse.count({ where: { dept_id: id } }),
        ]);
        if (totalDepts <= 1) throw new ConflictException('At least one department must remain.');
        if (existing.ispublic && otherPublicDepts === 0) throw new ConflictException('At least one public department must remain.');
        if (tickets > 0) throw new ConflictException(`Cannot delete "${existing.name}": it is currently in use by ${tickets} ticket(s).`);
        if (children > 0 || primaryStaff > 0 || extendedAccess > 0 || topics > 0 || tasks > 0 || emails > 0 || canned > 0) {
          throw new ConflictException(`Cannot delete "${existing.name}": it is currently in use by related records.`);
        }
        await this.prisma.department.delete({ where: { id } });
        break;
      }
      case 'staff': {
        const old = await this.prisma.staff.findUnique({ where: { staff_id: Number(rawId) }, select: { staff_id: true, email: true, firstname: true, lastname: true, issuperadmin: true } });
        if (!old) throw new NotFoundException('Staff not found.');
        if (old.issuperadmin) throw new ConflictException('Super administrator accounts cannot be deleted from the admin panel.');
        const ticketCount = await this.prisma.ticket.count({
          where: { OR: [{ staff_id: Number(rawId) }, { created_by: Number(rawId) }] },
        });
        if (ticketCount > 0) {
          throw new ConflictException(`Cannot delete "${[old.firstname, old.lastname].filter(Boolean).join(' ') || old.email || old.staff_id}": it is currently in use by ${ticketCount} ticket(s).`);
        }
        await this.prisma.staff.delete({ where: { staff_id: Number(rawId) } });
        if (old) await this.security.revokeAllForAccount('staff', old.staff_id, old.email || undefined);
        break;
      }
      case 'organizations': await this.prisma.organization.delete({ where: { id: key(rawId) } }); break;
      case 'branches': await this.prisma.branch.delete({ where: { id: key(rawId) } }); break;
      case 'help-topics': await this.prisma.helpTopic.delete({ where: { topic_id: key(rawId) } }); break;
      case 'faq-categories': await this.prisma.faqCategory.delete({ where: { category_id: key(rawId) } }); break;
      case 'faq-articles': await this.prisma.faq.delete({ where: { faq_id: key(rawId) } }); break;
      case 'directory-users':
      case 'users': {
        const id = key(rawId);
        const emails = await this.prisma.userEmail.findMany({ where: { user_id: id }, select: { address: true } });
        await this.prisma.$transaction(async (tx: any) => {
          await tx.userEmail.deleteMany({ where: { user_id: id } });
          await tx.userCdata.deleteMany({ where: { user_id: id } });
          await tx.userAccount.deleteMany({ where: { user_id: id } });
          await tx.threadCollaborator.deleteMany({ where: { user_id: Number(id) } });
          await tx.ticket.updateMany({ where: { user_id: id }, data: { user_id: BigInt(0) } });
          await tx.user.delete({ where: { id } });
        });
        await this.security.revokeAllForAccount('client', String(id), emails[0]?.address);
        break;
      }
      default: throw new NotFoundException('Unknown admin resource.');
    }
    return { deleted: true };
  }

  async saveState(input: any) {
    const entries = Object.entries(input || {}).filter(([name]) => name !== 'canned');
    const ops = entries.map(([name, value]) => this.prisma.config.upsert({
      where: { namespace_key: { namespace: 'react_app_state', key: name.slice(0, 64) } },
      create: { namespace: 'react_app_state', key: name.slice(0, 64), value: JSON.stringify(value) },
      update: { value: JSON.stringify(value), updated: stamp() },
    }));
    const regMode = String((input?.settings as any)?.registrationMode || '').trim().toLowerCase();
    if (['public', 'closed', 'disabled'].includes(regMode)) {
      ops.push(this.prisma.config.upsert({
        where: { namespace_key: { namespace: 'core', key: 'client_registration' } },
        create: { namespace: 'core', key: 'client_registration', value: regMode, updated: stamp() },
        update: { value: regMode, updated: stamp() },
      }));
    }
    await this.prisma.$transaction(ops);
    return { updated: true };
  }

  async updateVerification(input: any) {
    const email = String(input.email || '').trim().toLowerCase();
    const row = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } } });
    if (!row) throw new NotFoundException('User not found.');
    const account = await this.prisma.userAccount.findUnique({ where: { user_id: row.user_id } });
    const status = String(input.status || '');
    if (!['approved', 'rejected'].includes(status)) throw new ConflictException('Invalid account verification status.');
    if (status === 'rejected') {
      const adminStaff = await this.prisma.staff.findFirst({ where: { email: { equals: email, mode: 'insensitive' }, isadmin: 1 }, select: { staff_id: true } });
      if (adminStaff || extraOf(account?.extra).role === 'admin') throw new ConflictException('Administrator accounts cannot be rejected.');
    }
    const extra = { ...extraOf(account?.extra), role: 'client', verificationStatus: status, authVersion: Number(extraOf(account?.extra).authVersion || 0) + 1 };
    await this.prisma.$transaction([
      this.prisma.config.upsert({ where: { namespace_key: { namespace: 'react_user_verification', key: email } }, create: { namespace: 'react_user_verification', key: email, value: status }, update: { value: status, updated: stamp() } }),
      ...(account ? [this.prisma.userAccount.update({ where: { user_id: row.user_id }, data: { status: status === 'approved' ? 1n : 0n, extra: JSON.stringify(extra) } })] : []),
    ]);
    if (status === 'rejected') {
      await this.security.revokeAllForAccount('client', String(row.user_id), email);
    }
    await this.notifications.notifyAccountVerification(row.user_id, status);
    return { updated: true, verificationStatus: status };
  }

  async getDirectoryUser(rawId: string) {
    const id = key(rawId);
    const u = await this.prisma.user.findUnique({ where: { id } });
    if (!u) throw new NotFoundException('User not found.');
    const emails = await this.prisma.userEmail.findMany({ where: { user_id: u.id } });
    const email = emails[0]?.address || '';
    const [cd, account, org, orgCd] = await Promise.all([
      this.prisma.userCdata.findUnique({ where: { user_id: u.id } }),
      this.prisma.userAccount.findUnique({ where: { user_id: u.id } }),
      u.org_id ? this.prisma.organization.findUnique({ where: { id: u.org_id } }) : null,
      u.org_id ? this.prisma.organizationCdata.findUnique({ where: { org_id: u.org_id } }) : null,
    ]);
    const tickets = await this.prisma.ticket.findMany({ where: { user_id: u.id }, orderBy: { created: 'desc' }, take: 100 });
    const ticketIds = tickets.map(t => t.ticket_id);
    const cdatas = ticketIds.length ? await this.prisma.ticketCdata.findMany({ where: { ticket_id: { in: ticketIds } } }) : [];
    const statuses = await this.prisma.ticketStatus.findMany();
    const cdataById = new Map<string, (typeof cdatas)[number]>(cdatas.map(c => [String(c.ticket_id), c]));
    const statusById = new Map<string, (typeof statuses)[number]>(statuses.map(s => [String(s.id), s]));
    const notes = await this.prisma.quickNote.findMany({ where: { ext_id: `U${u.id}` }, orderBy: [{ sort: 'asc' }, { created: 'desc' }] });
    let status = 'Guest';
    if (account) {
      const s = Number(account.status || 0);
      if (s === 0) status = 'Locked';
      else if (s === 1) status = 'Active';
      else status = 'Registered';
    }
    return {
      user: {
        id: String(u.id),
        name: u.name || cd?.name || '',
        email,
        emails: emails.map(e => e.address),
        phone: cd?.phone || '',
        org: orgCd?.name || org?.name || '',
        orgId: String(u.org_id || ''),
        organization: org ? { id: String(org.id), name: org.name } : null,
        status,
        account: account ? { id: String(account.id), status: String(account.status), username: account.username } : null,
        created: u.created?.toISOString(),
        updated: u.updated?.toISOString(),
      },
      tickets: tickets.map(t => {
        const c = cdataById.get(String(t.ticket_id));
        const st = statusById.get(String(t.status_id));
        return { id: String(t.ticket_id), number: t.number, subject: c?.subject || '', status: st?.name || st?.state || String(t.status_id), created: t.created?.toISOString(), updated: t.updated?.toISOString() };
      }),
      notes: notes.map(n => ({ id: n.id, body: n.body, created: n.created?.toISOString(), updated: n.updated?.toISOString(), staff_id: n.staff_id ? String(n.staff_id) : null })),
    };
  }

  async massDirectoryUsers(action: string, ids: any[], body: any = {}) {
    const userIds = (ids || []).map((i: any) => key(i)).filter((n: bigint) => n > 0n);
    if (!userIds.length) throw new ConflictException('No users selected.');
    const act = action.toLowerCase();
    if (act === 'delete') {
      for (const id of userIds) {
        await this.remove('directory-users', String(id));
      }
      return { deleted: userIds.length };
    }
    if (act === 'lock') {
      await this.prisma.userAccount.updateMany({ where: { user_id: { in: userIds } }, data: { status: 0n } });
      const emails = await this.prisma.userEmail.findMany({ where: { user_id: { in: userIds } }, select: { user_id: true, address: true } });
      const emailByUser = new Map(emails.map((e) => [String(e.user_id), e.address]));
      for (const uid of userIds) {
        await this.security.revokeAllForAccount('client', String(uid), emailByUser.get(String(uid)));
      }
      return { updated: userIds.length };
    }
    if (act === 'unlock') {
      await this.prisma.userAccount.updateMany({ where: { user_id: { in: userIds } }, data: { status: 1n } });
      return { updated: userIds.length };
    }
    if (act === 'register') {
      const created = stamp();
      for (const uid of userIds) {
        const existing = await this.prisma.userAccount.findUnique({ where: { user_id: uid } });
        if (!existing) {
          await this.prisma.userAccount.create({ data: { user_id: uid, status: 1n, registered: created, extra: JSON.stringify({ verificationStatus: 'approved' }) } });
        } else {
          await this.prisma.userAccount.update({ where: { user_id: uid }, data: { status: 1n } });
        }
      }
      return { updated: userIds.length };
    }
    if (act === 'add-to-org' || act === 'setorg') {
      const orgId = body.org_id ? key(body.org_id) : (body.orgId ? key(body.orgId) : 0n);
      if (!orgId) throw new ConflictException('Organization required.');
      await this.prisma.user.updateMany({ where: { id: { in: userIds } }, data: { org_id: orgId, updated: stamp() } });
      return { updated: userIds.length };
    }
    if (act === 'reset' || act === 'sendpwreset') {
      return { sent: userIds.length };
    }
    throw new ConflictException('Unsupported action.');
  }
}

import { Inject, Injectable, NotFoundException, ConflictException, ForbiddenException, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService } from '../common/api-security.service';
import { NotificationsService } from '../notifications/notifications.service';
import { AuditActor } from '../common/audit-actor';
import { assertStaffInScope, scopedDeptId } from '../common/staff-scope';
import { randomBytes, scryptSync } from 'node:crypto';

const toStr = (v: unknown) => String(v ?? '');
const toNum = (v: unknown) => Number(v ?? 0);
const toKey = (v: unknown) => BigInt(String(v || 0));
const now = () => new Date();
export const DEFAULT_AGENT_PASSWORD = '12345678*P';
const parseExtra = (v?: string | null) => { try { return JSON.parse(v || '{}'); } catch { return {}; } };
function hashPassword(password: string) {
  const salt = randomBytes(16);
  return 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(String(password), salt, 64).toString('base64url');
}

function isElevatedStaff(staff?: { isadmin?: number | boolean | null; issuperadmin?: number | boolean | null } | null) {
  return Boolean(staff && (Number(staff.isadmin) || Number(staff.issuperadmin)));
}

function assertCanManageElevated(actor: AuditActor | undefined, elevated: boolean, action: string) {
  if (elevated && actor?.role !== 'superadmin') {
    throw new ForbiddenException(`Only a super administrator can ${action} administrator accounts.`);
  }
}

export interface DeptAccessInput { deptId: string; roleId: string; alerts: boolean }
export interface TeamInput { teamId: string; alerts: boolean }

export interface AgentInput {
  firstname?: string;
  lastname?: string;
  email?: string;
  phone?: string;
  phoneExt?: string;
  mobile?: string;
  username?: string;
  password?: string;
  isadmin?: boolean;
  isactive?: boolean;
  isvisible?: boolean;
  onvacation?: boolean;
  assignedOnly?: boolean;
  changePasswd?: boolean;
  notes?: string;
  deptId?: string;
  roleId?: string;
  deptAccess?: DeptAccessInput[];
  teams?: TeamInput[];
  usePrimaryRoleOnAssignment?: boolean;
  sendWelcomeEmail?: boolean;
}

@Injectable()
export class AgentsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
    @Inject(forwardRef(() => NotificationsService)) private readonly notifications: NotificationsService,
  ) {}

  private async validateAssignments(deptId: string | number, roleId: string | number, deptAccess: DeptAccessInput[] = [], teams: TeamInput[] = []) {
    const primaryDept = Number(deptId);
    const primaryRole = Number(roleId);
    if (!Number.isSafeInteger(primaryDept) || primaryDept < 1 || !Number.isSafeInteger(primaryRole) || primaryRole < 1) {
      throw new ConflictException('A primary department and role are required.');
    }
    const extraDeptIds = deptAccess.map(access => Number(access.deptId));
    const extraRoleIds = deptAccess.map(access => Number(access.roleId));
    const teamIds = teams.map(team => String(team.teamId));
    if (new Set(extraDeptIds).size !== extraDeptIds.length || extraDeptIds.includes(primaryDept)) {
      throw new ConflictException('Extended department access must be unique and cannot repeat the primary department.');
    }
    if (new Set(teamIds).size !== teamIds.length) throw new ConflictException('Team memberships must be unique.');
    if (extraDeptIds.some(id => !Number.isSafeInteger(id) || id < 1) || extraRoleIds.some(id => !Number.isSafeInteger(id) || id < 1)) {
      throw new ConflictException('Department access requires valid departments and roles.');
    }
    if (teamIds.some(id => !/^\d+$/.test(id) || BigInt(id) < 1n)) throw new ConflictException('Team memberships require valid team IDs.');

    const [departments, roles, teamRows] = await Promise.all([
      this.prisma.department.findMany({ where: { id: { in: [primaryDept, ...extraDeptIds].map(id => BigInt(id)) } }, select: { id: true } }),
      this.prisma.role.findMany({ where: { id: { in: [primaryRole, ...extraRoleIds] } }, select: { id: true } }),
      teamIds.length ? this.prisma.team.findMany({ where: { team_id: { in: teamIds.map(id => BigInt(id)) } }, select: { team_id: true } }) : Promise.resolve([]),
    ]);
    if (departments.length !== new Set([primaryDept, ...extraDeptIds]).size || roles.length !== new Set([primaryRole, ...extraRoleIds]).size || teamRows.length !== teamIds.length) {
      throw new ConflictException('One or more selected departments, roles, or teams no longer exist. Refresh the page and try again.');
    }
  }

  private mapAgent(s: any, departments: any[], roles: any[], deptAccess: any[], teamMembers: any[], teams: any[], ticketCounts?: Map<string, number>) {
    const dept = departments.find(d => Number(d.id) === s.dept_id);
    const role = roles.find(r => Number(r.id) === s.role_id);
    const extra = parseExtra(s.extra);
    const agentDeptAccess = deptAccess
      .filter(da => da.staff_id === s.staff_id)
      .map(da => ({
        deptId: toStr(da.dept_id),
        deptName: departments.find(d => Number(d.id) === da.dept_id)?.name || '',
        roleId: toStr(da.role_id),
        roleName: roles.find(r => Number(r.id) === da.role_id)?.name || '',
        alerts: Boolean(da.flags & 1),
      }));
    const agentTeams = teamMembers
      .filter(tm => Number(tm.staff_id) === s.staff_id)
      .map(tm => ({
        teamId: toStr(tm.team_id),
        teamName: teams.find(t => Number(t.team_id) === Number(tm.team_id))?.name || '',
        alerts: Boolean(Number(tm.flags) & 1),
      }));
    return {
      id: toStr(s.staff_id),
      staffId: toStr(s.staff_id),
      username: s.username,
      firstname: s.firstname || '',
      lastname: s.lastname || '',
      name: [s.firstname, s.lastname].filter(Boolean).join(' ') || s.username,
      email: s.email || '',
      phone: s.phone || '',
      phoneExt: s.phone_ext || '',
      mobile: s.mobile || '',
      isadmin: Boolean(s.isadmin),
      isactive: Boolean(s.isactive),
      isvisible: Boolean(s.isvisible),
      onvacation: Boolean(s.onvacation),
      assignedOnly: Boolean(s.assigned_only),
      changePasswd: Boolean(s.change_passwd),
      notes: s.notes || '',
      deptId: toStr(s.dept_id),
      deptName: dept?.name || '',
      roleId: toStr(s.role_id),
      roleName: role?.name || '',
      title: extra.title || '',
      usePrimaryRoleOnAssignment: Boolean(extra.def_assn_role),
      created: s.created?.toISOString() || '',
      lastlogin: s.lastlogin?.toISOString() || null,
      updated: s.updated?.toISOString() || '',
      deptAccess: agentDeptAccess,
      teams: agentTeams,
      ticketCount: ticketCounts?.get(toStr(s.staff_id)) || 0,
      inUse: Boolean((ticketCounts?.get(toStr(s.staff_id)) || 0) > 0),
      canDelete: (ticketCounts?.get(toStr(s.staff_id)) || 0) === 0,
      // Compatibility fields
      role: s.issuperadmin ? 'superadmin' : s.isadmin ? 'admin' : 'agent',
      active: Boolean(s.isactive),
      departmentAccess: agentDeptAccess.map(da => da.deptName),
    };
  }

  async listAgents(actor?: AuditActor) {
    const deptId = await scopedDeptId(this.prisma, actor);
    const [staffRows, departments, roles, deptAccess, teamMembers, teams, assignedCounts, createdCounts] = await Promise.all([
      this.prisma.staff.findMany({
        where: {
          isadmin: 0,
          issuperadmin: 0,
          ...(deptId === null ? {} : { dept_id: deptId }),
        },
        orderBy: [{ firstname: 'asc' }, { lastname: 'asc' }],
      }),
      this.prisma.department.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.role.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.staffDeptAccess.findMany(),
      this.prisma.teamMember.findMany(),
      this.prisma.team.findMany({ orderBy: { name: 'asc' } }),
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
    const ticketCounts = new Map<string, number>();
    for (const row of assignedCounts) {
      const id = toStr(row.staff_id);
      ticketCounts.set(id, (ticketCounts.get(id) || 0) + Number(row._count._all || 0));
    }
    for (const row of createdCounts) {
      const id = toStr(row.created_by);
      ticketCounts.set(id, (ticketCounts.get(id) || 0) + Number(row._count._all || 0));
    }
    return staffRows.map(s => this.mapAgent(s, departments, roles, deptAccess, teamMembers, teams, ticketCounts));
  }

  async getAgentOptions(actor?: AuditActor) {
    const deptId = await scopedDeptId(this.prisma, actor);
    const [departments, roles, teams] = await Promise.all([
      this.prisma.department.findMany({
        where: deptId === null ? undefined : { id: deptId },
        orderBy: { name: 'asc' },
      }),
      this.prisma.role.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.team.findMany({ orderBy: { name: 'asc' } }),
    ]);
    return {
      departments: departments.map(d => ({ id: toStr(d.id), name: d.name })),
      roles: roles.map(r => ({ id: toStr(r.id), name: r.name || '' })),
      teams: teams.map(t => ({ id: toStr(t.team_id), name: t.name, active: Boolean(Number(t.flags) & 1) })),
    };
  }

  async getAgent(staffId: number, actor?: AuditActor) {
    await assertStaffInScope(this.prisma, actor, staffId);
    const [s, departments, roles, deptAccess, teamMembers, teams, ticketCount] = await Promise.all([
      this.prisma.staff.findUnique({ where: { staff_id: staffId } }),
      this.prisma.department.findMany(),
      this.prisma.role.findMany(),
      this.prisma.staffDeptAccess.findMany({ where: { staff_id: staffId } }),
      this.prisma.teamMember.findMany({ where: { staff_id: BigInt(staffId) } }),
      this.prisma.team.findMany(),
      this.prisma.ticket.count({
        where: { OR: [{ staff_id: staffId }, { created_by: staffId }] },
      }),
    ]);
    if (!s) throw new NotFoundException('Agent not found.');
    const ticketCounts = new Map<string, number>([ [String(staffId), ticketCount] ]);
    return this.mapAgent(s, departments, roles, deptAccess, teamMembers, teams, ticketCounts);
  }

  async createAgent(data: AgentInput, actor?: AuditActor) {
    const email = String(data.email || '').trim().toLowerCase();
    if (!email) throw new ConflictException('Email is required.');
    if (!data.username && !email) throw new ConflictException('Username is required.');
    if (data.password && String(data.password).length < 8) {
      throw new ConflictException('A custom password must be at least 8 characters.');
    }

    const deptId = await scopedDeptId(this.prisma, actor);
    // A regular administrator can only create agents inside the department
    // assigned to that administrator by the super administrator.
    const input: AgentInput = deptId === null
      ? data
      : { ...data, deptId: String(deptId), deptAccess: [] };
    const username = String(input.username || email.split('@')[0] || email);
    await this.validateAssignments(input.deptId || '', input.roleId || '', input.deptAccess || [], input.teams || []);
    const existing = await this.prisma.staff.findFirst({
      where: {
        OR: [
          { email: { equals: email, mode: 'insensitive' } },
          { username: { equals: username, mode: 'insensitive' } },
        ],
      },
    });
    if (existing) throw new ConflictException(existing.email?.toLowerCase() === email ? 'Email already in use by another agent.' : 'Username already in use.');

    // New agents always get a usable password; admins don't have to invent one.
    const passwd = hashPassword(String(input.password || DEFAULT_AGENT_PASSWORD));
    const created = now();
    const extra = JSON.stringify({ title: '', authVersion: 0, def_assn_role: Boolean(input.usePrimaryRoleOnAssignment) });

    const s = await this.prisma.$transaction(async (tx) => {
        const s = await tx.staff.create({
        data: {
          username,
          firstname: input.firstname || '',
          lastname: input.lastname || '',
          email,
          phone: input.phone || '',
          phone_ext: input.phoneExt || null,
          mobile: input.mobile || '',
          notes: input.notes || null,
          passwd,
          backend: 'local',
          isactive: input.isactive !== false ? 1 : 0,
          // Only /admin/staff (superadmin-only) can create administrator accounts.
          isadmin: 0,
          issuperadmin: 0,
          isvisible: input.isvisible !== false ? 1 : 0,
          onvacation: input.onvacation ? 1 : 0,
          assigned_only: input.assignedOnly ? 1 : 0,
          change_passwd: input.changePasswd !== false ? 1 : 0,
          dept_id: toNum(input.deptId),
          role_id: toNum(input.roleId),
          extra,
          created,
          updated: created,
        },
      });
  
      // Insert dept access
      if (input.deptAccess?.length) {
        await tx.staffDeptAccess.createMany({
          data: input.deptAccess.map(da => ({
            staff_id: s.staff_id,
            dept_id: toNum(da.deptId),
            role_id: toNum(da.roleId),
            flags: da.alerts ? 1 : 0,
          })),
          skipDuplicates: true,
        });
      }
  
      // Insert team memberships
      if (input.teams?.length) {
        await tx.teamMember.createMany({
          data: input.teams.map(t => ({
            team_id: toKey(t.teamId),
            staff_id: BigInt(s.staff_id),
            flags: t.alerts ? 1n : 0n,
          })),
          skipDuplicates: true,
        });
      }
  
  
      return s;
    });

    if (input.teams?.length) {
      const teamRows = await this.prisma.team.findMany({
        where: { team_id: { in: input.teams.map(t => toKey(t.teamId)) } },
        select: { team_id: true, name: true },
      });
      for (const team of teamRows) {
        await this.notifications.notifyTeamLifecycle({
          action: 'updated',
          teamId: team.team_id,
          teamName: team.name,
          addedMemberIds: [s.staff_id],
        });
      }
    }

    return { saved: true, id: toStr(s.staff_id) };
  }

  async updateAgent(staffId: number, data: AgentInput, actor?: AuditActor) {
    const existing = await this.prisma.staff.findUnique({ where: { staff_id: staffId } });
    if (!existing) throw new NotFoundException('Agent not found.');
    await assertStaffInScope(this.prisma, actor, staffId);
    assertCanManageElevated(actor, isElevatedStaff(existing), 'update');

    const deptId = await scopedDeptId(this.prisma, actor);
    const input: AgentInput = deptId === null
      ? data
      : { ...data, deptId: String(deptId), deptAccess: [] };
    if (input.password && String(input.password).length < 8) {
      throw new ConflictException('A custom password must be at least 8 characters.');
    }

    const email = input.email ? String(input.email).trim().toLowerCase() : existing.email;
    if (input.deptId !== undefined || input.roleId !== undefined || input.deptAccess !== undefined || input.teams !== undefined) {
      await this.validateAssignments(input.deptId ?? existing.dept_id, input.roleId ?? existing.role_id, input.deptAccess ?? [], input.teams ?? []);
    }
    const username = input.username ? String(input.username).trim() : existing.username;

    // Check uniqueness if changed
    if (email !== existing.email) {
      const dup = await this.prisma.staff.findFirst({
        where: { email: { equals: email || '', mode: 'insensitive' }, NOT: { staff_id: staffId } },
      });
      if (dup) throw new ConflictException('Email already in use by another agent.');
    }
    if (username !== existing.username) {
      const dup = await this.prisma.staff.findFirst({
        where: { username: { equals: username, mode: 'insensitive' }, NOT: { staff_id: staffId } },
      });
      if (dup) throw new ConflictException('Username already in use.');
    }

    const oldExtra = parseExtra(existing.extra);
    const shouldRevokeSessions =
      Boolean(input.password) ||
      input.isactive === false ||
      (email !== existing.email);
    const extra = JSON.stringify({
      ...oldExtra,
      ...(shouldRevokeSessions ? { authVersion: Number(oldExtra.authVersion || 0) + 1 } : {}),
      def_assn_role: input.usePrimaryRoleOnAssignment !== undefined ? Boolean(input.usePrimaryRoleOnAssignment) : Boolean(oldExtra.def_assn_role),
    });
    const passwd = input.password ? hashPassword(input.password) : undefined;

    const previousTeams = input.teams !== undefined
      ? await this.prisma.teamMember.findMany({ where: { staff_id: BigInt(staffId) }, select: { team_id: true } })
      : [];

    await this.prisma.$transaction(async (tx) => {
      await tx.staff.update({
        where: { staff_id: staffId },
        data: {
          ...(input.firstname !== undefined ? { firstname: input.firstname } : {}),
          ...(input.lastname !== undefined ? { lastname: input.lastname } : {}),
          ...(email !== undefined ? { email } : {}),
          ...(username !== undefined ? { username } : {}),
          ...(input.phone !== undefined ? { phone: input.phone } : {}),
          ...(input.phoneExt !== undefined ? { phone_ext: input.phoneExt } : {}),
          ...(input.mobile !== undefined ? { mobile: input.mobile } : {}),
          ...(input.notes !== undefined ? { notes: input.notes } : {}),
          ...(passwd ? { passwd } : {}),
          ...(input.isactive !== undefined ? { isactive: input.isactive ? 1 : 0 } : {}),
          ...(input.isvisible !== undefined ? { isvisible: input.isvisible ? 1 : 0 } : {}),
          ...(input.onvacation !== undefined ? { onvacation: input.onvacation ? 1 : 0 } : {}),
          ...(input.assignedOnly !== undefined ? { assigned_only: input.assignedOnly ? 1 : 0 } : {}),
          ...(input.changePasswd !== undefined ? { change_passwd: input.changePasswd ? 1 : 0 } : {}),
          ...(input.deptId !== undefined ? { dept_id: toNum(input.deptId) } : {}),
          ...(input.roleId !== undefined ? { role_id: toNum(input.roleId) } : {}),
          extra,
          updated: now(),
        },
      });
  
      // Replace dept access if provided, or prune stale extended access to the new primary department
      if (input.deptAccess !== undefined) {
        await tx.staffDeptAccess.deleteMany({ where: { staff_id: staffId } });
        if (input.deptAccess.length) {
          await tx.staffDeptAccess.createMany({
            data: input.deptAccess.map(da => ({
              staff_id: staffId,
              dept_id: toNum(da.deptId),
              role_id: toNum(da.roleId),
              flags: da.alerts ? 1 : 0,
            })),
            skipDuplicates: true,
          });
        }
      } else if (input.deptId !== undefined) {
        await tx.staffDeptAccess.deleteMany({
          where: { staff_id: staffId, dept_id: toNum(input.deptId) },
        });
      }
  
      // Replace team memberships if provided
      if (input.teams !== undefined) {
        await tx.teamMember.deleteMany({ where: { staff_id: BigInt(staffId) } });
        if (input.teams.length) {
          await tx.teamMember.createMany({
            data: input.teams.map(t => ({
              team_id: toKey(t.teamId),
              staff_id: BigInt(staffId),
              flags: t.alerts ? 1n : 0n,
            })),
            skipDuplicates: true,
          });
        }
      }
  
  
    });
    if (shouldRevokeSessions) {
      await this.security.revokeAllForAccount('staff', staffId, existing.email || undefined);
    }

    if (input.teams !== undefined) {
      const prevTeamIds = new Set(previousTeams.map(t => toStr(t.team_id)));
      const nextTeamIds = new Set(input.teams.map(t => toStr(t.teamId)));
      const addedTeamIds = [...nextTeamIds].filter(id => !prevTeamIds.has(id));
      const removedTeamIds = [...prevTeamIds].filter(id => !nextTeamIds.has(id));
      const changedIds = [...addedTeamIds, ...removedTeamIds].map(id => toKey(id));
      if (changedIds.length) {
        const teamRows = await this.prisma.team.findMany({
          where: { team_id: { in: changedIds } },
          select: { team_id: true, name: true },
        });
        const nameById = new Map(teamRows.map(t => [toStr(t.team_id), t.name]));
        for (const id of addedTeamIds) {
          await this.notifications.notifyTeamLifecycle({
            action: 'updated',
            teamId: id,
            teamName: nameById.get(id) || `Team #${id}`,
            actorStaffId: actor?.id,
            actorName: actor?.name || actor?.email,
            addedMemberIds: [staffId],
          });
        }
        for (const id of removedTeamIds) {
          await this.notifications.notifyTeamLifecycle({
            action: 'updated',
            teamId: id,
            teamName: nameById.get(id) || `Team #${id}`,
            actorStaffId: actor?.id,
            actorName: actor?.name || actor?.email,
            removedMemberIds: [staffId],
          });
        }
      }
    }

    return { saved: true, id: toStr(staffId) };
  }

  async deleteAgent(staffId: number, actor?: AuditActor) {
    const existing = await this.prisma.staff.findUnique({ where: { staff_id: staffId } });
    if (!existing) throw new NotFoundException('Agent not found.');
    await assertStaffInScope(this.prisma, actor, staffId);
    assertCanManageElevated(actor, isElevatedStaff(existing), 'delete');
    const ticketCount = await this.prisma.ticket.count({
      where: { OR: [{ staff_id: staffId }, { created_by: staffId }] },
    });
    if (ticketCount > 0) throw new ConflictException(`Cannot delete "${[existing.firstname, existing.lastname].filter(Boolean).join(' ') || existing.email || existing.username}": it is currently in use by ${ticketCount} ticket(s).`);
    await this.prisma.$transaction(async (tx) => {
      await tx.staffDeptAccess.deleteMany({ where: { staff_id: staffId } });
      await tx.teamMember.deleteMany({ where: { staff_id: BigInt(staffId) } });
      await tx.staff.delete({ where: { staff_id: staffId } });
  
    });
    await this.security.revokeAllForAccount('staff', staffId, existing.email || undefined);
    return { deleted: true };
  }

  async massAction(action: string, ids: number[], options?: { deptId?: string; roleId?: string }, actor?: AuditActor) {
    if (!ids.length) throw new ConflictException('No agents selected.');
    const deptId = await scopedDeptId(this.prisma, actor);
    const scopedWhere: any = { staff_id: { in: ids } };
    if (deptId !== null) scopedWhere.dept_id = deptId;
    const targets = await this.prisma.staff.findMany({
      where: scopedWhere,
      select: { staff_id: true, isadmin: true, issuperadmin: true, dept_id: true },
    });
    if (!targets.length) throw new ForbiddenException('Those agents are outside your department jurisdiction.');
    const scopedIds = targets.map(row => Number(row.staff_id));
    assertCanManageElevated(actor, targets.some(isElevatedStaff), `apply the ${action} mass action to`);
    const updated = now();
    switch (action) {
      case 'enable':
        await this.prisma.staff.updateMany({ where: { staff_id: { in: scopedIds } }, data: { isactive: 1, updated } });
        return { updated: scopedIds.length };
      case 'disable': {
        const staffRows = await this.prisma.staff.findMany({ where: { staff_id: { in: scopedIds } }, select: { staff_id: true, email: true } });
        await this.prisma.staff.updateMany({ where: { staff_id: { in: scopedIds } }, data: { isactive: 0, updated } });
        for (const row of staffRows) await this.security.revokeAllForAccount('staff', row.staff_id, row.email || undefined);
        return { updated: scopedIds.length };
      }
      case 'delete': {
        const staffRows = await this.prisma.staff.findMany({ where: { staff_id: { in: scopedIds } }, select: { staff_id: true, email: true, firstname: true, lastname: true } });
        const scopedIdNums = scopedIds.map(id => Number(id));
        const [assignedInUse, createdInUse] = await Promise.all([
          this.prisma.ticket.groupBy({
            by: ['staff_id'],
            _count: { _all: true },
            where: { staff_id: { in: scopedIdNums } },
          }),
          this.prisma.ticket.groupBy({
            by: ['created_by'],
            _count: { _all: true },
            where: { created_by: { in: scopedIdNums } },
          }),
        ]);
        const inUseIds = new Set<string>();
        for (const row of assignedInUse) {
          if (Number(row._count._all || 0) > 0) inUseIds.add(toStr(row.staff_id));
        }
        for (const row of createdInUse) {
          if (Number(row._count._all || 0) > 0) inUseIds.add(toStr(row.created_by));
        }
        const blocked = staffRows.filter(row => inUseIds.has(String(row.staff_id)));
        if (blocked.length) {
          const names = blocked.map(row => `"${[row.firstname, row.lastname].filter(Boolean).join(' ') || row.email || row.staff_id}"`).join(', ');
          throw new ConflictException(`Cannot delete ${names}: currently in use by ticket(s).`);
        }
        await this.prisma.$transaction(async (tx) => {
          await tx.staffDeptAccess.deleteMany({ where: { staff_id: { in: scopedIds } } });
          await tx.teamMember.deleteMany({ where: { staff_id: { in: scopedIds.map(id => BigInt(id)) } } });
          await tx.staff.deleteMany({ where: { staff_id: { in: scopedIds } } });
   
        });
        for (const row of staffRows) await this.security.revokeAllForAccount('staff', row.staff_id, row.email || undefined);
        return { deleted: scopedIds.length };
      }
      case 'change-department': {
        if (deptId !== null) {
          const updateData: any = { dept_id: deptId, updated };
          if (options?.roleId) updateData.role_id = toNum(options.roleId);
          await this.prisma.staff.updateMany({ where: { staff_id: { in: scopedIds } }, data: updateData });
          return { updated: scopedIds.length };
        }
        if (!options?.deptId) throw new ConflictException('Department is required.');
        const updateData: any = { dept_id: toNum(options.deptId), updated };
        if (options.roleId) updateData.role_id = toNum(options.roleId);
        await this.prisma.staff.updateMany({ where: { staff_id: { in: scopedIds } }, data: updateData });
        return { updated: scopedIds.length };
      }
      default:
        throw new ConflictException('Unknown action: ' + action);
    }
  }

  async setAgentPassword(staffId: number, password: string, forceChange = false, actor?: AuditActor) {
    const existing = await this.prisma.staff.findUnique({ where: { staff_id: staffId } });
    if (!existing) throw new NotFoundException('Agent not found.');
    await assertStaffInScope(this.prisma, actor, staffId);
    assertCanManageElevated(actor, isElevatedStaff(existing), 'reset the password for');
    if (password && password.length < 8) throw new ConflictException('A custom password must be at least 8 characters.');
    const passwd = hashPassword(password);
    const oldExtra = parseExtra(existing.extra);
    const extra = JSON.stringify({ ...oldExtra, authVersion: Number(oldExtra.authVersion || 0) + 1 });
    await this.prisma.staff.update({
      where: { staff_id: staffId },
      data: { passwd, change_passwd: forceChange ? 1 : 0, extra, updated: now() },
    });
    await this.security.revokeAllForAccount('staff', staffId, existing.email || undefined);
    return { updated: true };
  }
}

import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

const ALL_TICKET_PERMISSION_KEYS = [
  'ticket.create',
  'ticket.edit',
  'ticket.assign',
  'ticket.release',
  'ticket.transfer',
  'ticket.refer',
  'ticket.merge',
  'ticket.link',
  'ticket.reply',
  'ticket.overdue',
  'ticket.ban',
  'ticket.close',
  'ticket.delete',
  'thread.edit',
] as const;

export type TicketPermission = (typeof ALL_TICKET_PERMISSION_KEYS)[number];
export const ALL_TICKET_PERMISSIONS = new Set<string>(ALL_TICKET_PERMISSION_KEYS);

export type TicketActor = {
  staffId: number;
  staff: any;
  name: string;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  assignedOnly: boolean;
  usePrimaryRoleOnAssignment: boolean;
  primaryDeptId: number;
  primaryRoleId: number;
  deptIds: Set<number>;
  teamIds: Set<number>;
  deptRoles: Map<number, number>;
  roles: Map<number, Set<string>>;
  globalPermissions: Set<string>;
};

type TicketLike = {
  dept_id?: bigint | number | null;
  staff_id?: bigint | number | null;
  team_id?: bigint | number | null;
};

function toInt(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function staffName(row: any): string {
  return [row?.firstname, row?.lastname].filter(Boolean).join(' ') || row?.username || `Staff #${toInt(row?.staff_id)}`;
}

function parseExtra(value: string | null | undefined): Record<string, any> {
  try {
    return JSON.parse(value || '{}');
  } catch {
    return {};
  }
}

export function parseTicketPermissions(value: string | null | undefined): Set<string> {
  if (!value) return new Set();
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      return new Set(parsed.map(String).filter((key) => ALL_TICKET_PERMISSIONS.has(key)));
    }
    if (parsed && typeof parsed === 'object') {
      return new Set(
        Object.entries(parsed)
          .filter(([, enabled]) => Boolean(enabled))
          .map(([key]) => key)
          .filter((key) => ALL_TICKET_PERMISSIONS.has(key)),
      );
    }
  } catch {
    /* ignore malformed permission payloads */
  }
  return new Set();
}

export function ticketPermissionDenied(action: string): string {
  return `You have no authorization to ${action}. You need authorization from a superadmin.`;
}

export async function loadTicketActor(prisma: PrismaService, staffId: number): Promise<TicketActor> {
  const staff = await prisma.staff.findUnique({ where: { staff_id: staffId } });
  if (!staff || !Number(staff.isactive)) {
    throw new UnauthorizedException('Active staff session required.');
  }

  const [deptAccess, teamMembers, roles] = await Promise.all([
    prisma.staffDeptAccess.findMany({ where: { staff_id: staffId } }),
    prisma.teamMember.findMany({ where: { staff_id: BigInt(staffId) } }),
    prisma.role.findMany(),
  ]);

  const isSuperAdmin = Boolean(Number(staff.issuperadmin));
  const isAdmin = isSuperAdmin || Boolean(Number(staff.isadmin));
  const extra = parseExtra(staff.extra);
  // osTicket default is true when the setting is absent.
  const usePrimaryRoleOnAssignment = extra.def_assn_role === undefined ? true : Boolean(extra.def_assn_role);

  const deptRoles = new Map<number, number>();
  const primaryDeptId = toInt(staff.dept_id);
  const primaryRoleId = toInt(staff.role_id);
  if (primaryDeptId) deptRoles.set(primaryDeptId, primaryRoleId);
  for (const access of deptAccess) {
    const deptId = toInt(access.dept_id);
    // Primary department role takes precedence; extended access applies to other departments.
    if (deptId && !deptRoles.has(deptId)) deptRoles.set(deptId, toInt(access.role_id));
  }

  const roleMap = new Map<number, Set<string>>();
  for (const role of roles) roleMap.set(toInt(role.id), parseTicketPermissions(role.permissions));

  const globalPermissions = new Set<string>();
  if (isSuperAdmin) {
    for (const key of ALL_TICKET_PERMISSION_KEYS) globalPermissions.add(key);
  } else {
    for (const roleId of deptRoles.values()) {
      const perms = roleMap.get(roleId);
      if (perms) for (const p of perms) globalPermissions.add(p);
    }
  }

  const deptIds = isAdmin
    ? new Set<number>([primaryDeptId].filter(Boolean))
    : new Set<number>([primaryDeptId, ...deptAccess.map((a) => toInt(a.dept_id))].filter(Boolean));

  return {
    staffId,
    staff,
    name: staffName(staff),
    isAdmin,
    isSuperAdmin,
    assignedOnly: !isAdmin && Boolean(Number(staff.assigned_only)),
    usePrimaryRoleOnAssignment,
    primaryDeptId,
    primaryRoleId,
    deptIds,
    teamIds: new Set(teamMembers.map((member) => toInt(member.team_id))),
    deptRoles,
    roles: roleMap,
    globalPermissions,
  };
}

export function isTicketAssignedToActor(actor: TicketActor, ticket: TicketLike): boolean {
  const ticketStaffId = toInt(ticket.staff_id);
  if (ticketStaffId && ticketStaffId === actor.staffId) return true;
  const ticketTeamId = toInt(ticket.team_id);
  if (ticketTeamId && actor.teamIds.has(ticketTeamId)) return true;
  return false;
}

function createOnlyPermissions(): Set<string> {
  return new Set<string>(['ticket.create']);
}

export function permissionsForDept(actor: TicketActor, deptId: number): Set<string> {
  if (actor.isSuperAdmin) return new Set<string>(ALL_TICKET_PERMISSION_KEYS);
  const roleId = actor.deptRoles.get(deptId);
  if (roleId !== undefined) return actor.roles.get(roleId) || new Set();
  return new Set();
}

export function permissionsForTicket(actor: TicketActor, ticket: TicketLike): Set<string> {
  if (actor.isSuperAdmin) return new Set<string>(ALL_TICKET_PERMISSION_KEYS);

  const deptId = toInt(ticket.dept_id);
  const roleId = actor.deptRoles.get(deptId);
  if (roleId !== undefined) {
    return actor.roles.get(roleId) || new Set();
  }

  // Cross-department team/staff assignment fallback: allow acting according to primary role.
  if (isTicketAssignedToActor(actor, ticket) && (actor.usePrimaryRoleOnAssignment || (toInt(ticket.team_id) > 0 && actor.teamIds.has(toInt(ticket.team_id))))) {
    return actor.roles.get(actor.primaryRoleId) || new Set();
  }

  // No matching dept role and no assignment fallback: create-only.
  return createOnlyPermissions();
}

export function hasTicketPermission(actor: TicketActor, ticket: TicketLike, permission: TicketPermission): boolean {
  return permissionsForTicket(actor, ticket).has(permission);
}

export function hasGlobalTicketPermission(actor: TicketActor, permission: TicketPermission): boolean {
  if (actor.isSuperAdmin) return true;
  return actor.globalPermissions.has(permission);
}

export function hasDeptTicketPermission(actor: TicketActor, deptId: number, permission: TicketPermission): boolean {
  return permissionsForDept(actor, deptId).has(permission);
}

export function assertTicketPermission(actor: TicketActor, ticket: TicketLike, permission: TicketPermission, action: string): void {
  if (!hasTicketPermission(actor, ticket, permission)) {
    const deptId = toInt(ticket.dept_id);
    if (!actor.isSuperAdmin && deptId > 0 && !actor.deptIds.has(deptId) && !isTicketAssignedToActor(actor, ticket)) {
      throw new ForbiddenException(
        `This ticket has been transferred to another department. You no longer have authorization to ${action}.`,
      );
    }
    throw new ForbiddenException(ticketPermissionDenied(action));
  }
}

export function assertGlobalTicketPermission(actor: TicketActor, permission: TicketPermission, action: string): void {
  if (!hasGlobalTicketPermission(actor, permission)) {
    throw new ForbiddenException(ticketPermissionDenied(action));
  }
}

export function assertDeptTicketPermission(actor: TicketActor, deptId: number, permission: TicketPermission, action: string): void {
  if (!hasDeptTicketPermission(actor, deptId, permission)) {
    throw new ForbiddenException(ticketPermissionDenied(action));
  }
}

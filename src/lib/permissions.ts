export type TicketPermission =
  | 'ticket.create'
  | 'ticket.edit'
  | 'ticket.assign'
  | 'ticket.release'
  | 'ticket.transfer'
  | 'ticket.refer'
  | 'ticket.merge'
  | 'ticket.link'
  | 'ticket.reply'
  | 'ticket.overdue'
  | 'ticket.ban'
  | 'ticket.close'
  | 'ticket.delete'
  | 'thread.edit'

export interface StaffAuthorization {
  isAdmin: boolean
  isSuperAdmin: boolean
  primaryDeptId: string
  primaryRoleId: string
  usePrimaryRoleOnAssignment: boolean
  departments: Array<{
    id: string
    name: string
    roleId: string
    roleName: string
    permissions: string[]
    primary: boolean
  }>
  teamIds?: string[]
  permissions: string[]
}

export type TaskPermission =
  | 'task.create'
  | 'task.edit'
  | 'task.assign'
  | 'task.transfer'
  | 'task.reply'
  | 'task.close'
  | 'task.delete'

export type StaffPermission = TicketPermission | TaskPermission
export type TicketPermissionContext = {
  departmentId?: string
  /** Ticket records in the local store use `deptId`; API authorization uses departmentId. */
  deptId?: string
  assigneeStaffId?: string
  assigneeId?: string
  teamId?: string
}

const ALL_TASK_PERMS: TaskPermission[] = [
  'task.create',
  'task.edit',
  'task.assign',
  'task.transfer',
  'task.reply',
  'task.close',
  'task.delete',
]

const ALL_TICKET_PERMS: TicketPermission[] = [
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
]

export function canTicketPermission(
  auth: StaffAuthorization | null | undefined,
  permission: StaffPermission,
  ticket?: TicketPermissionContext | null,
  currentStaffId?: string,
): boolean {
  if (!auth) return false
  if (auth.isSuperAdmin) return true

  if (!ticket) {
    return auth.permissions.includes(permission)
  }

  const deptId = String(ticket.departmentId || ticket.deptId || '')
  const dept = deptId ? auth.departments.find((d) => String(d.id) === deptId) : undefined
  if (dept) return dept.permissions.includes(permission)

  const assigneeId = String(ticket.assigneeStaffId || ticket.assigneeId || '')
  const assignedToMe = Boolean(currentStaffId && assigneeId && assigneeId === String(currentStaffId))
  const teamId = String(ticket.teamId || '')
  const assignedToMyTeam = Boolean(teamId && Array.isArray(auth.teamIds) && auth.teamIds.includes(teamId))
  if ((assignedToMe && auth.usePrimaryRoleOnAssignment) || assignedToMyTeam) {
    const primary = auth.departments.find((d) => d.primary) || auth.departments.find((d) => String(d.id) === String(auth.primaryDeptId))
    return Boolean(primary?.permissions.includes(permission))
  }

  // A specific department was requested but the actor has no role/access for it:
  // creating a ticket there requires ticket.create for that department.
  if (deptId) return false

  // No department specified: create-only fallback (default department).
  return permission === 'ticket.create'
}

export function ticketPermissionLabel(permission: StaffPermission): string {
  const labels: Record<StaffPermission, string> = {
    'ticket.create': 'create tickets',
    'ticket.edit': 'edit this ticket',
    'ticket.assign': 'assign this ticket',
    'ticket.release': 'release this ticket',
    'ticket.transfer': 'transfer this ticket',
    'ticket.refer': 'refer this ticket',
    'ticket.merge': 'merge tickets',
    'ticket.link': 'link tickets',
    'ticket.reply': 'reply to this ticket',
    'ticket.overdue': 'mark or clear overdue on this ticket',
    'ticket.ban': 'ban this ticket requester',
    'ticket.close': 'change this ticket status',
    'ticket.delete': 'delete this ticket',
    'thread.edit': 'edit thread entries',
    'task.create': 'create tasks',
    'task.edit': 'edit this task',
    'task.assign': 'assign this task',
    'task.transfer': 'transfer this task',
    'task.reply': 'post updates to this task',
    'task.close': 'change this task status',
    'task.delete': 'delete this task',
  }
  return labels[permission] || permission
}

export function hasAnyTicketPermission(auth: StaffAuthorization | null | undefined, permissions: StaffPermission[], ticket?: TicketPermissionContext | null, currentStaffId?: string) {
  return permissions.some((p) => canTicketPermission(auth, p, ticket, currentStaffId))
}

export { ALL_TICKET_PERMS, ALL_TASK_PERMS }

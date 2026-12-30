import type { UserRole } from '../types'

export type StaffRole = Extract<UserRole, 'agent' | 'admin' | 'superadmin'>

export const STAFF_ROLES: readonly StaffRole[] = ['agent', 'admin', 'superadmin']

/** The only admin-panel areas an administrator (non-superadmin) may use. */
export const ADMIN_ALLOWED_ADMIN_PATHS = [
  '/scp/admin',
  '/scp/admin/logs',
  '/scp/admin/staff',
  '/scp/admin/teams',
] as const

/**
 * Every admin-panel route is superadmin-only except the small admin scope
 * (dashboard, system logs, and agent management).
 */
export function isSuperAdminOnlyPath(to: string): boolean {
  const base = to.split('?')[0]
  if (!base.startsWith('/scp/admin')) return false
  return !(ADMIN_ALLOWED_ADMIN_PATHS as readonly string[]).includes(base)
}

export function isStaffRole(role?: UserRole | null): role is StaffRole {
  return Boolean(role && (STAFF_ROLES as readonly string[]).includes(role))
}

export function isAdminRole(role?: UserRole | null): boolean {
  return role === 'admin' || role === 'superadmin'
}

export function isSuperAdminRole(role?: UserRole | null): boolean {
  return role === 'superadmin'
}

/** Ticket/task/search/canned-response workspaces are shared by admins with the staff shell. */
export function isAdminWorkspacePath(to: string): boolean {
  const base = to.split('?')[0]
  return (
    base === '/scp/tickets' ||
    base.startsWith('/scp/tickets/') ||
    base === '/scp/tasks' ||
    base.startsWith('/scp/tasks/') ||
    base === '/scp/canned' ||
    base.startsWith('/scp/canned/') ||
    base === '/scp/search' ||
    base.startsWith('/scp/search/')
  )
}

/** Shared staff pages (profile) are usable by agents and admins alike. */
export function isSharedStaffPath(to: string): boolean {
  const base = to.split('?')[0]
  return base === '/scp/profile' || base.startsWith('/scp/profile/')
}

export function roleLabel(role?: UserRole | null): string {
  if (role === 'superadmin') return 'Super administrator'
  if (role === 'admin') return 'Administrator'
  if (role === 'agent') return 'Agent'
  return 'Client'
}

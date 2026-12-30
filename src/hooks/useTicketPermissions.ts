import { useCallback } from 'react'
import { useAuth } from '../context/AuthContext'
import { useDialogs } from '../context/DialogContext'
import { ApiRequestError } from '../lib/api'
import { canTicketPermission, ticketPermissionLabel, type StaffPermission, type TicketPermissionContext } from '../lib/permissions'

export function useTicketPermissions() {
  const { authorization, user, refreshAuthorization } = useAuth() as any
  const dialogs = useDialogs()

  const showDenied = useCallback(async (action: string, ticket?: (TicketPermissionContext & { department?: string; deptName?: string }) | null) => {
    const ticketDeptId = String(ticket?.departmentId || ticket?.deptId || '')
    const isSuperAdmin = user?.role === 'superadmin' || Boolean(authorization?.isSuperAdmin)
    const isTeamMember = Boolean(
      ticket?.teamId &&
      Array.isArray(authorization?.teamIds) &&
      authorization.teamIds.includes(String(ticket.teamId)),
    )
    const hasDeptAccess =
      !ticketDeptId ||
      isSuperAdmin ||
      isTeamMember ||
      !Array.isArray(authorization?.departments) ||
      authorization.departments.some((d: { id: string }) => String(d.id) === ticketDeptId)

    if (!hasDeptAccess) {
      const deptLabel = ticket?.department || ticket?.deptName
      await dialogs.alert({
        title: 'Access Restricted',
        description: deptLabel
          ? `This ticket has been transferred to the ${deptLabel} department. You no longer have authorization to ${action}.`
          : `This ticket has been transferred to another department. You no longer have authorization to ${action}.`,
      })
      return
    }

    await dialogs.alert({
      title: 'Authorization required',
      description: `You have no authorization to ${action}. You need authorization from a superadmin.`,
    })
  }, [authorization, dialogs, user?.role])

  const can = useCallback((permission: StaffPermission, ticket?: TicketPermissionContext | null, authOverride?: any) => {
    const effectiveAuth = authOverride ?? authorization
    // Fallback: superadmin role should never be blocked by missing/stale auth payload.
    if (!effectiveAuth && user?.role === 'superadmin') return true
    return canTicketPermission(effectiveAuth, permission, ticket, user?.id)
  }, [authorization, user?.id, user?.role])

  const requirePermission = useCallback(async (permission: StaffPermission, ticket?: (TicketPermissionContext & { department?: string; deptName?: string }) | null, action?: string) => {
    if (can(permission, ticket)) return true
    // Role/permission may have been updated recently; refresh once before denying.
    const refreshed = typeof refreshAuthorization === 'function' ? await refreshAuthorization() : null
    if (refreshed && can(permission, ticket, refreshed)) return true
    await showDenied(action || ticketPermissionLabel(permission), ticket)
    return false
  }, [can, refreshAuthorization, showDenied])

  const handleError = useCallback(async (error: unknown, fallbackAction: string) => {
    if (error instanceof ApiRequestError && (error as ApiRequestError).status === 403) {
      const message = (error as ApiRequestError).message || `You have no authorization to ${fallbackAction}. You need authorization from a superadmin.`
      const isTransferred = /transferred to (the .+ department|another department)/i.test(message)
      await dialogs.alert({
        title: isTransferred ? 'Access Restricted' : 'Authorization required',
        description: message,
      })
      return true
    }
    return false
  }, [dialogs])

  return { authorization, can, requirePermission, showDenied, handleError }
}

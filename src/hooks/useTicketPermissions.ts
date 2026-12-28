import { useCallback } from 'react'
import { useAuth } from '../context/AuthContext'
import { useDialogs } from '../context/DialogContext'
import { ApiRequestError } from '../lib/api'
import { canTicketPermission, ticketPermissionLabel, type TicketPermission, type TicketPermissionContext } from '../lib/permissions'

export function useTicketPermissions() {
  const { authorization, user, refreshAuthorization } = useAuth() as any
  const dialogs = useDialogs()

  const showDenied = useCallback(async (action: string) => {
    await dialogs.alert({
      title: 'Authorization required',
      description: `You have no authorization to ${action}. You need authorization from a superadmin.`,
    })
  }, [dialogs])

  const can = useCallback((permission: TicketPermission, ticket?: TicketPermissionContext | null, authOverride?: any) => {
    const effectiveAuth = authOverride ?? authorization
    // Fallback: superadmin role should never be blocked by missing/stale auth payload.
    if (!effectiveAuth && user?.role === 'superadmin') return true
    return canTicketPermission(effectiveAuth, permission, ticket, user?.id)
  }, [authorization, user?.id, user?.role])

  const requirePermission = useCallback(async (permission: TicketPermission, ticket?: TicketPermissionContext | null, action?: string) => {
    if (can(permission, ticket)) return true
    // Role/permission may have been updated recently; refresh once before denying.
    const refreshed = typeof refreshAuthorization === 'function' ? await refreshAuthorization() : null
    if (refreshed && can(permission, ticket, refreshed)) return true
    await showDenied(action || ticketPermissionLabel(permission))
    return false
  }, [can, refreshAuthorization, showDenied])

  const handleError = useCallback(async (error: unknown, fallbackAction: string) => {
    if (error instanceof ApiRequestError && (error as ApiRequestError).status === 403) {
      const message = (error as ApiRequestError).message || `You have no authorization to ${fallbackAction}. You need authorization from a superadmin.`
      await dialogs.alert({ title: 'Authorization required', description: message })
      return true
    }
    return false
  }, [dialogs])

  return { authorization, can, requirePermission, showDenied, handleError }
}

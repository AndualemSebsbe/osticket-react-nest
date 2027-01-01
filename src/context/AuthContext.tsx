import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiRequestError, apiClientLogin, apiCurrentSession, apiLogout, apiStaffLogin, type ApiStaffAuthorization } from '../lib/api'
import { accountSessionToken, currentUser, establishApiSession, hydrateAssignableStaffFromApi, hydratePublicAppStateFromApi, hydratePublicSettingsFromApi, hydrateStaffWorkspaceFromApi, hydrateTasksFromApi, hydrateTicketsFromApi, logout as doLogout, register as doRegister, subscribe } from '../lib/store'
import { canTicketPermission, type TicketPermission, type TicketPermissionContext } from '../lib/permissions'
import { isStaffRole } from '../lib/roles'
import type { User } from '../types'

interface AuthValue {
  user: User | null
  ready: boolean
  authorization: ApiStaffAuthorization | null
  can: (permission: TicketPermission, ticket?: TicketPermissionContext | null) => boolean
  refreshAuthorization: () => Promise<ApiStaffAuthorization | null>
  login: (email: string, password: string) => Promise<{ user?: User; error?: string }>
  loginClient: (email: string, password: string) => Promise<{ user?: User; error?: string; banned?: boolean }>
  register: (input: { name: string; email: string; password: string; phone?: string; employeeId?: string; branchId?: string }) => Promise<User>
  logout: () => void
  updateUser: (patch: Partial<User>) => void
}

const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [authorization, setAuthorization] = useState<ApiStaffAuthorization | null>(null)
  const [ready, setReady] = useState(false)
  const authRevision = useRef(0)

  useEffect(() => {
    let alive = true
    let lastCheckedAt = 0
    const validate = async () => {
      lastCheckedAt = Date.now()
      const revision = authRevision.current
      const saved = currentUser()
      try {
        // The HTTP-only cookie is the source of truth. This also restores a
        // signed-in browser after a reload even if localStorage was cleared.
        const result = await apiCurrentSession()
        if (revision !== authRevision.current) return
        // The role lives next to the user in the API response. Passing only the
        // user object would fall back to the client branch and briefly demote a
        // signed-in agent/admin to a client record on every revalidation.
        const next = establishApiSession({ ...result.user, role: result.role })
        setAuthorization((result as any).authorization ?? null)
        const token = accountSessionToken() || ''
        if (isStaffRole(result.role)) {
          // Load the system default page size (public endpoint, all roles) in
          // parallel with the role-specific workspace hydration.
          const publicSettingsReady = hydratePublicSettingsFromApi()
          try {
            await hydrateStaffWorkspaceFromApi(token, result.role)
          } catch (error) {
            console.warn('[helpdesk workspace refresh]', error instanceof Error ? error.message : error)
          }
          try {
            await hydrateAssignableStaffFromApi(token, { id: result.user.id, email: result.user.email, role: result.role })
          } catch (error) {
            console.warn('[helpdesk staff refresh]', error instanceof Error ? error.message : error)
          }
          try {
            await hydrateTicketsFromApi(token)
          } catch (error) {
            console.warn('[helpdesk ticket refresh]', error instanceof Error ? error.message : error)
          }
          try {
            await hydrateTasksFromApi(token)
          } catch (error) {
            console.warn('[helpdesk task refresh]', error instanceof Error ? error.message : error)
          }
          try {
            await publicSettingsReady
          } catch {
            // The default page size is non-critical; pages fall back to 25.
          }
        } else {
          try {
            await hydratePublicAppStateFromApi()
          } catch (error) {
            console.warn('[helpdesk public data refresh]', error instanceof Error ? error.message : error)
          }
          try {
            await hydrateTicketsFromApi(token)
          } catch (error) {
            console.warn('[helpdesk ticket refresh]', error instanceof Error ? error.message : error)
          }
        }
        if (alive && revision === authRevision.current) setUser(currentUser() || next)
      } catch (error) {
        // Only clear credentials when the API explicitly rejects the session.
        // Network errors and server errors should not sign the user out.
        if (revision !== authRevision.current) return
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          if (saved) {
            console.warn('[auth-session] API rejected the session; clearing it', { status: error.status, message: error.message })
          }
          doLogout()
          if (alive) {
            setUser(null)
            setAuthorization(null)
          }
        } else {
          console.error('[auth-session] validation request failed without an auth rejection; keeping session', error)
          if (alive) setUser(saved)
        }
      } finally {
        if (alive && revision === authRevision.current) setReady(true)
      }
    }
    void validate()
    const unsubscribe = subscribe(() => {
      const current = currentUser()
      setUser(current ? { ...current } : null)
    })
    const timer = window.setInterval(() => {
      if (currentUser()) void validate()
    }, 60_000)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible' && currentUser() && Date.now() - lastCheckedAt > 15_000) {
        void validate()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      alive = false
      unsubscribe()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])

  const updateUser = (patch: Partial<User>) => {
    setUser((prev) => (prev ? { ...prev, ...patch } : null))
  }

  const can = useMemo(() => {
    return (permission: TicketPermission, ticket?: TicketPermissionContext | null) =>
      canTicketPermission(authorization, permission, ticket, user?.id)
  }, [authorization, user?.id])

  const refreshAuthorization = useCallback(async () => {
    try {
      const result = await apiCurrentSession()
      const nextAuth = (result as any).authorization ?? null
      setAuthorization(nextAuth)
      return nextAuth as ApiStaffAuthorization | null
    } catch {
      return null
    }
  }, [])

  const value = useMemo<AuthValue>(
    () => ({
      user,
      updateUser,
      ready,
      authorization,
      can,
      refreshAuthorization,
      login: async (email, password) => {
        console.info('[staff-login] starting API sign-in', { identifierProvided: Boolean(email.trim()), passwordProvided: Boolean(password) })
        // Invalidate any in-flight mount validation so a stale 401 cannot clear
        // the session cookie/local session that this login is about to establish.
        authRevision.current += 1
        try {
          const result = await apiStaffLogin(email, password)
          console.info('[staff-login] API accepted credentials', { userId: result.user.id, role: result.user.role })
          const next = establishApiSession(result.user)
          setReady(true)
          console.info('[staff-login] browser session stored', { userId: next.id, role: next.role })
          setAuthorization(result.authorization ?? null)
          setUser(next)
          void (async () => {
            const token = accountSessionToken() || ''
            try {
              await hydrateStaffWorkspaceFromApi(token, next.role)
              console.info('[staff-login] workspace data loaded from PostgreSQL')
            } catch (error) {
              console.error('[staff-login] workspace data loading failed; keeping the session', error)
            }
            try {
              await hydrateAssignableStaffFromApi(token, { id: next.id, email: next.email, role: next.role })
              console.info('[staff-login] staff directory loaded')
            } catch (error) {
              console.error('[staff-login] staff directory loading failed; keeping the session', error)
            }
            try {
              await hydrateTicketsFromApi(token)
              console.info('[staff-login] ticket data loaded')
            } catch (error) {
              console.error('[staff-login] ticket loading failed; keeping the session', error)
            }
            try {
              await hydrateTasksFromApi(token)
              console.info('[staff-login] task data loaded')
            } catch (error) {
              console.error('[staff-login] task loading failed; keeping the session', error)
            }
          })()
          return { user: next }
        } catch (error) {
          console.error('[staff-login] sign-in failed', error)
          return { error: error instanceof Error ? error.message : 'Staff sign-in failed.' }
        }
      },
      loginClient: async (email, password) => {
        // Invalidate any in-flight mount validation so a stale 401 cannot clear
        // the session cookie/local session that this login is about to establish.
        authRevision.current += 1
        try {
          const result = await apiClientLogin(email, password)
          if (result.found) {
            if (result.status === 'pending') return { error: 'Your account is waiting for administrator verification.' }
            if (result.status === 'rejected') return { error: 'Your account was not approved. Contact the help desk administrator.' }
            if (result.status === 'disabled') return { error: 'This client account is disabled. Contact the help desk administrator.' }
            if (result.status === 'banned') return { banned: true, error: 'Your email address has been banned from this platform.' }
            if (result.status !== 'approved' || !result.user) return { error: 'The account service could not verify this account.' }
            const next = establishApiSession({ ...result.user, role: 'client' })
            setReady(true)
            setAuthorization(null)
            setUser(next)
            try {
              const token = accountSessionToken() || ''
              await hydratePublicAppStateFromApi()
              await hydrateTicketsFromApi(token)
            } catch (error) {
              console.warn('[helpdesk initial ticket refresh]', error instanceof Error ? error.message : error)
            }
            return { user: next }
          }
          return { error: 'Sign-in failed. Check your email and password.' }
        } catch (error) {
          if (error instanceof Error && error.message === 'Invalid email or password.') return { error: error.message }
          return { error: error instanceof Error ? error.message : 'The account service is unavailable; sign-in is blocked.' }
        }
      },
      register: async (input) => {
        const next = await doRegister(input)
        setUser(currentUser())
        return next
      },
      logout: () => {
        authRevision.current += 1
        void apiLogout().catch((error) => console.warn('[auth-session] logout request failed', error))
        doLogout()
        setUser(null)
        setAuthorization(null)
      },
    }),
    [user, ready, authorization, can, refreshAuthorization],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

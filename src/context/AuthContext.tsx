import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ApiRequestError, apiClientLogin, apiCurrentSession, apiLogout, apiStaffLogin } from '../lib/api'
import { accountSessionToken, currentUser, establishApiSession, hydrateAppStateFromApi, hydrateAssignableStaffFromApi, hydratePublicAppStateFromApi, hydrateTasksFromApi, hydrateTicketsFromApi, logout as doLogout, register as doRegister, subscribe } from '../lib/store'
import type { User } from '../types'

interface AuthValue {
  user: User | null
  ready: boolean
  login: (email: string, password: string) => Promise<{ user?: User; error?: string }>
  loginClient: (email: string, password: string) => Promise<{ user?: User; error?: string }>
  register: (input: { name: string; email: string; password: string; phone?: string; employeeId?: string; branchId?: string }) => Promise<User>
  logout: () => void
  updateUser: (patch: Partial<User>) => void
}

const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [ready, setReady] = useState(false)
  const authRevision = useRef(0)

  useEffect(() => {
    let alive = true
    let inFlight = false
    const validate = async () => {
      if (inFlight) return
      inFlight = true
      const revision = authRevision.current
      const saved = currentUser()
      try {
        // The HTTP-only cookie is the source of truth. This also restores a
        // signed-in browser after a reload even if localStorage was cleared.
        const result = await apiCurrentSession()
        if (revision !== authRevision.current) return
        // The /auth/session payload carries the role at the top level, not in
        // `user`. Pass it through explicitly: otherwise establishApiSession()
        // treats a staff account as a client for one render, which makes
        // StaffShell redirect to the login route and then bounce to the
        // dashboard on the next tick.
        const next = establishApiSession({ ...result.user, role: result.role })
        try {
          const token = accountSessionToken() || ''
          if (result.role === 'agent' || result.role === 'admin') await hydrateAssignableStaffFromApi(token, { id: result.user.id, email: result.user.email, role: result.role })
          await hydrateTicketsFromApi(token)
          if (result.role === 'client') await hydratePublicAppStateFromApi()
          else await hydrateAppStateFromApi(token, result.role)
          if (result.role === 'agent' || result.role === 'admin') await hydrateTasksFromApi(token)
        } catch (error) {
          // A failed data refresh does not mean the signed-in account is invalid.
          console.warn('[helpdesk session refresh]', error instanceof Error ? error.message : error)
        }
        if (alive && revision === authRevision.current) setUser(currentUser() || next)
      } catch (error) {
        // Only clear credentials when the API explicitly rejects the session.
        // Network errors and server errors should not sign the user out.
        if (revision !== authRevision.current) return
        if (error instanceof ApiRequestError && (error.status === 401 || error.status === 403)) {
          console.warn('[auth-session] API rejected the session; clearing it', { status: error.status, message: error.message })
          doLogout()
          if (alive) setUser(null)
        } else {
          console.error('[auth-session] validation request failed without an auth rejection; keeping session', error)
          if (alive) setUser(saved)
        }
      } finally {
        inFlight = false
        if (alive && revision === authRevision.current) setReady(true)
      }
    }
    void validate()
    const unsubscribe = subscribe(() => {
      const current = currentUser()
      setUser(current ? { ...current } : null)
    })
    const timer = window.setInterval(() => { void validate() }, 60_000)
    // Browsers freeze/throttle background tabs, so re-check as soon as the tab
    // becomes visible again instead of waiting for the next interval.
    const revalidate = () => { if (document.visibilityState === 'visible') void validate() }
    document.addEventListener('visibilitychange', revalidate)
    window.addEventListener('focus', revalidate)
    window.addEventListener('online', revalidate)
    return () => {
      alive = false
      unsubscribe()
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', revalidate)
      window.removeEventListener('focus', revalidate)
      window.removeEventListener('online', revalidate)
    }
  }, [])

  const updateUser = (patch: Partial<User>) => {
    setUser((prev) => (prev ? { ...prev, ...patch } : null))
  }

  const value = useMemo<AuthValue>(
    () => ({
      user,
      updateUser,
      ready,
      login: async (email, password) => {
        console.info('[staff-login] starting API sign-in', { identifierProvided: Boolean(email.trim()), passwordProvided: Boolean(password) })
        try {
          const result = await apiStaffLogin(email, password)
          console.info('[staff-login] API accepted credentials', { userId: result.user.id, role: result.user.role })
          authRevision.current += 1
          const next = establishApiSession(result.user)
          setReady(true)
          console.info('[staff-login] browser session stored', { userId: next.id, role: next.role })
          setUser(next)
          void (async () => {
            try {
              const token = accountSessionToken() || ''
              await hydrateAssignableStaffFromApi(token, { id: result.user.id, email: result.user.email, role: result.user.role })
              console.info('[staff-login] staff directory loaded')
              await hydrateTicketsFromApi(token)
              console.info('[staff-login] ticket data loaded')
              await hydrateAppStateFromApi(token, result.user.role)
              console.info('[staff-login] shared application data loaded from PostgreSQL')
              await hydrateTasksFromApi(token)
              console.info('[staff-login] task data loaded')
            } catch (error) {
              console.error('[staff-login] post-login data loading failed; keeping the session', error)
            }
          })()
          return { user: next }
        } catch (error) {
          console.error('[staff-login] sign-in failed', error)
          return { error: error instanceof Error ? error.message : 'Staff sign-in failed.' }
        }
      },
      loginClient: async (email, password) => {
        try {
          const result = await apiClientLogin(email, password)
          if (result.found) {
            if (result.status === 'pending') return { error: 'Your account is waiting for administrator verification.' }
            if (result.status === 'rejected') return { error: 'Your account was not approved. Contact the help desk administrator.' }
            if (result.status === 'disabled') return { error: 'This client account is disabled. Contact the help desk administrator.' }
            if (result.status !== 'approved' || !result.user) return { error: 'The account service could not verify this account.' }
            const next = establishApiSession({ ...result.user, role: 'client' })
            setUser(next)
            try {
              const token = accountSessionToken() || ''
              await hydrateTicketsFromApi(token)
              await hydratePublicAppStateFromApi()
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
        void apiLogout().catch((error) => console.warn('[auth-session] logout request failed', error))
        doLogout()
        setUser(null)
      },
    }),
    [user, ready],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}

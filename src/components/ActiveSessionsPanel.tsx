import { useEffect, useState } from 'react'
import { Card } from './ui'
import { Button } from './ui/button'
import { useAuth } from '../context/AuthContext'
import { formatDate } from '../lib/format'
import { apiLogoutAll, listApiAuthSessions, revokeApiAuthSession, type ApiAuthSessionInfo } from '../lib/api'

function summarizeAgent(ua: string) {
  const raw = ua.trim()
  if (!raw) return 'Unknown browser'
  return raw.length > 72 ? raw.slice(0, 72) + '…' : raw
}

export function ActiveSessionsPanel() {
  const { logout } = useAuth()
  const [sessions, setSessions] = useState<ApiAuthSessionInfo[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')

  async function refresh() {
    setLoading(true)
    try {
      const result = await listApiAuthSessions()
      setSessions(result.sessions || [])
      setError('')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load active sessions.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void refresh()
  }, [])

  async function onRevoke(session: ApiAuthSessionInfo) {
    setBusyId(session.id)
    setError('')
    try {
      const result = await revokeApiAuthSession(session.id)
      if (result.isCurrent) {
        logout()
        return
      }
      setSessions((prev) => prev.filter((item) => item.id !== session.id))
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke session.')
    } finally {
      setBusyId('')
    }
  }

  async function onRevokeAll() {
    setBusyId('all')
    setError('')
    try {
      await apiLogoutAll()
      logout()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not sign out all sessions.')
      setBusyId('')
    }
  }

  return (
    <Card className="mt-6 max-w-xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink-800">Active Sessions</h3>
          <p className="mt-0.5 text-xs text-ink-500">
            Signed-in browsers tracked via HTTP-only cookies in the server session store.
          </p>
        </div>
        {sessions.length > 0 ? (
          <Button
            type="button"
            disabled={Boolean(busyId)}
            onClick={() => void onRevokeAll()}
            variant="outline"
            className="text-rose-600"
          >
            {busyId === 'all' ? 'Signing out…' : 'Sign out all sessions'}
          </Button>
        ) : null}
      </div>

      {error ? <p role="alert" className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs text-rose-800">{error}</p> : null}

      {loading ? (
        <p className="mt-4 text-xs text-ink-500">Loading active sessions…</p>
      ) : sessions.length === 0 ? (
        <p className="mt-4 text-xs text-ink-500">No active server-side sessions found.</p>
      ) : (
        <div className="mt-4 divide-y divide-line rounded-xl border border-line bg-paper">
          {sessions.map((item) => (
            <div key={item.id} className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-ink-800">{item.ip || 'Unknown IP'}</span>
                  {item.current ? (
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                      Current session
                    </span>
                  ) : null}
                </div>
                <p className="mt-0.5 truncate text-xs text-ink-600" title={item.userAgent}>
                  {summarizeAgent(item.userAgent)}
                </p>
                <p className="mt-0.5 text-[11px] text-ink-500">
                  Last active {formatDate(item.lastActivityAt)}
                  {item.expiresAt ? ` · Expires ${formatDate(item.expiresAt)}` : ''}
                </p>
              </div>
              <Button
                type="button"
                disabled={Boolean(busyId)}
                onClick={() => void onRevoke(item)}
                variant="outline"
                className="shrink-0 text-xs"
              >
                {busyId === item.id ? 'Revoking…' : item.current ? 'Sign out' : 'Revoke'}
              </Button>
            </div>
          ))}
        </div>
      )}
    </Card>
  )
}

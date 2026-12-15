import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import {
  listApiNotifications,
  markAllApiNotificationsRead,
  markApiNotificationRead,
  type ApiNotificationItem,
} from '../lib/api'
import { formatDate, relativeTime } from '../lib/format'

type NotificationBellProps = {
  variant: 'client' | 'staff'
}

function BellIcon({ className = '' }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} aria-hidden="true">
      <path
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M14.857 17.082a23.848 23.848 0 0 0 5.454-1.31A8.967 8.967 0 0 1 18 9.75V9A6 6 0 0 0 6 9v.75a8.967 8.967 0 0 1-2.312 6.022c1.733.64 3.56 1.085 5.455 1.31m5.714 0a24.255 24.255 0 0 1-5.714 0m5.714 0a3 3 0 1 1-5.714 0"
      />
    </svg>
  )
}

export function NotificationBell({ variant }: NotificationBellProps) {
  const navigate = useNavigate()
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<ApiNotificationItem[]>([])
  const [unread, setUnread] = useState(0)
  const [error, setError] = useState('')
  const alive = useRef(true)
  const userId = user?.id || ''
  const userRole = user?.role || ''

  const refresh = useCallback(async () => {
    if (!userId) return
    try {
      const result = await listApiNotifications()
      if (!alive.current) return
      setItems(result.notifications || [])
      setUnread(Number(result.unreadCount || 0))
      setError('')
    } catch {
      if (!alive.current) return
      setError('Could not load notifications.')
    }
  }, [userId])

  useEffect(() => {
    alive.current = true
    setOpen(false)
    setItems([])
    setUnread(0)
    setError('')
    if (!userId) return
    void refresh()
    const timer = window.setInterval(() => void refresh(), 30_000)
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', onVisible)
    window.addEventListener('online', onVisible)
    return () => {
      alive.current = false
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', onVisible)
      window.removeEventListener('online', onVisible)
    }
  }, [userId, userRole, refresh])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  const toggle = () => {
    setOpen((value) => {
      const next = !value
      if (next) void refresh()
      return next
    })
  }

  const openItem = async (item: ApiNotificationItem) => {
    setOpen(false)
    if (!item.read) {
      setItems((current) => current.map((entry) => (entry.id === item.id ? { ...entry, read: true } : entry)))
      setUnread((count) => Math.max(0, count - 1))
      try {
        const result = await markApiNotificationRead(item.id)
        if (alive.current) setUnread(Number(result.unreadCount || 0))
      } catch {
        void refresh()
      }
    }
    if (item.link) navigate(item.link)
  }

  const markAll = async () => {
    setItems((current) => current.map((entry) => ({ ...entry, read: true })))
    setUnread(0)
    try {
      await markAllApiNotificationsRead()
    } catch {
      void refresh()
    }
  }

  const isClient = variant === 'client'
  const buttonClass = isClient
    ? 'relative grid h-10 w-10 place-items-center rounded-full text-white/90 transition hover:bg-white/15 hover:text-white focus:outline-none focus:ring-2 focus:ring-white/60'
    : 'relative grid h-10 w-10 place-items-center rounded-full text-ink-600 transition hover:bg-paper hover:text-ink-900 focus:outline-none focus:ring-2 focus:ring-brand-500 dark:hover:text-ink-800'
  const badgeRing = isClient ? 'ring-brand-700' : 'ring-surface'

  return (
    <div className="relative">
      <button
        type="button"
        onClick={toggle}
        className={buttonClass}
        aria-label={unread > 0 ? `Notifications (${unread} unread)` : 'Notifications'}
        title="Notifications"
        aria-expanded={open}
      >
        <BellIcon className="h-5 w-5" />
        {unread > 0 ? (
          <span
            className={`absolute right-0.5 top-0.5 flex min-w-[1.15rem] items-center justify-center rounded-full bg-rose-500 px-1 text-[10px] font-bold leading-[1.15rem] text-white ring-2 ${badgeRing}`}
          >
            {unread > 99 ? '99+' : unread}
          </span>
        ) : null}
      </button>
      {open ? (
        <>
          <div className="fixed inset-0 z-10" onClick={() => setOpen(false)} />
          <div className="absolute right-0 z-20 mt-2 flex max-h-[min(28rem,calc(100dvh-5rem))] w-[22rem] max-w-[calc(100vw-1.5rem)] flex-col overflow-hidden rounded-xl border border-line bg-surface text-ink-800 shadow-xl">
            <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-ink-800">Notifications</p>
                <p className="text-xs text-ink-500">{unread > 0 ? `${unread} unread` : 'You are all caught up'}</p>
              </div>
              <button
                type="button"
                onClick={() => void markAll()}
                disabled={unread === 0}
                className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-brand-600 transition hover:bg-brand-50 disabled:cursor-default disabled:opacity-40 dark:text-brand-300"
              >
                Mark all as read
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              {error ? <p className="px-4 py-6 text-center text-sm text-ink-500">{error}</p> : null}
              {!error && items.length === 0 ? (
                <div className="px-4 py-8 text-center">
                  <BellIcon className="mx-auto mb-2 h-7 w-7 text-ink-400" />
                  <p className="text-sm font-medium text-ink-700">No notifications yet</p>
                  <p className="mt-1 text-xs text-ink-500">Ticket updates and SLA alerts will appear here.</p>
                </div>
              ) : null}
              {items.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void openItem(item)}
                  className={`flex w-full gap-3 border-b border-line px-4 py-3 text-left transition last:border-b-0 hover:bg-paper ${
                    item.read ? 'bg-surface' : 'bg-brand-50/60'
                  }`}
                >
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${item.read ? 'bg-transparent' : 'bg-brand-500'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-start justify-between gap-2">
                      <span className={`text-sm leading-snug ${item.read ? 'font-medium text-ink-700' : 'font-semibold text-ink-800'}`}>
                        {item.title}
                      </span>
                      <span className="shrink-0 text-[11px] text-ink-500" title={formatDate(item.createdAt)}>
                        {relativeTime(item.createdAt)}
                      </span>
                    </span>
                    {item.body ? (
                      <span className="mt-0.5 block text-xs leading-relaxed text-ink-600">{item.body}</span>
                    ) : null}
                    {item.ticketNumber ? (
                      <span className="mt-1 block text-[11px] font-medium text-brand-600 dark:text-brand-300">
                        Ticket #{item.ticketNumber}
                      </span>
                    ) : null}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  )
}

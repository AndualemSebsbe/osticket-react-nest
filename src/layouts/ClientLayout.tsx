import { NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { ThemeToggle } from '../components/ThemeToggle'
import { NotificationBell } from '../components/NotificationBell'
import { UserAvatar } from '../components/UserAvatar'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../components/ui/dropdown-menu'
import { Button } from '../components/ui/button'
import { stripHtml } from '../lib/format'
import { ticketsForUser } from '../lib/store'
import { useDb } from '../hooks/useDb'
import { useLogo } from '../hooks/useLogo'
import { useEffect, useMemo, useState, type ReactNode } from 'react'

const linkClass = ({ isActive }: { isActive: boolean }) =>
  `min-h-11 rounded-lg px-3 py-2 text-sm font-medium transition ${
    isActive ? 'bg-white/15 text-white' : 'text-blue-100 hover:bg-white/10 hover:text-white'
  }`

export function ClientLayout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth()
  const db = useDb()
  const location = useLocation()
  const [open, setOpen] = useState(false)
  const count = useMemo(() => (user?.role === 'client' ? ticketsForUser(user.id).length : 0), [user, db])
  const isClient = user?.role === 'client'
  const clientLogoUrl = useLogo('client')

  useEffect(() => {
    setOpen(false)
  }, [location.pathname])

  useEffect(() => {
    if (db.settings.helpdeskName) {
      document.title = db.settings.helpdeskName
    }
    const lang = (db.settings.defaultLocale || db.settings.language || '').split('_')[0]
    if (lang) {
      document.documentElement.lang = lang
    }
  }, [db.settings.helpdeskName, db.settings.defaultLocale, db.settings.language])

  const isOffline = Boolean(db.settings.helpdeskOffline)
  const offlinePage = useMemo(() => {
    if (!isOffline) return undefined
    const targetId = db.settings.offlinePageId && db.settings.offlinePageId !== '0' ? db.settings.offlinePageId : ''
    return (
      (targetId ? db.pages.find((p) => p.id === targetId && p.active) : undefined) ||
      db.pages.find((p) => p.type === 'offline' && p.active)
    )
  }, [isOffline, db.settings.offlinePageId, db.pages])

  const offlineBodyText = useMemo(() => {
    const raw = offlinePage?.body || 'Our support center is temporarily offline for maintenance. Please check back shortly.'
    return stripHtml(raw)
  }, [offlinePage])

  return (
    <div className="flex min-h-dvh flex-col bg-paper text-ink-800">
      <header className="fixed inset-x-0 top-0 z-40 bg-brand-700 pt-[env(safe-area-inset-top)] text-white">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3">
          <div className="flex items-center gap-2.5">
            <NavLink to="/" className="flex min-w-0 items-center gap-2 font-semibold tracking-tight">
            {clientLogoUrl ? (
              <img
                src={clientLogoUrl}
                alt={db.settings.helpdeskName || 'IT Ticket Management System'}
                className="h-9 w-auto max-w-[10rem] shrink-0 object-contain"
              />
            ) : (
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-white/15 text-lg">✉</span>
            )}
            <span className="truncate">
              {db.settings.helpdeskName || 'IT Ticket Management System'}
              {/* <span className="hidden text-blue-100 sm:inline"> · {db.settings.companyName}</span> */}
            </span>
            </NavLink>
          </div>
          <nav className="hidden items-center gap-1 md:flex">
            {!isOffline ? (
              <>
                <NavLink to="/" className={linkClass} end>
                  Home
                </NavLink>
                {isClient ? (
                  <>
                    <NavLink to="/open" className={linkClass}>
                      New ticket
                    </NavLink>
                    <NavLink to="/status" className={linkClass}>
                      Check status
                    </NavLink>
                  </>
                ) : null}
                {db.settings.kbEnabled ? (
                  <NavLink to="/kb" className={linkClass}>
                    Knowledge base
                  </NavLink>
                ) : null}
                {isClient ? (
                  <NavLink to="/tickets" className={linkClass}>
                    Tickets ({count})
                  </NavLink>
                ) : null}
              </>
            ) : null}
          </nav>
          <div className="flex items-center gap-1 text-sm md:gap-3">
            <div className="hidden md:block">
              <ThemeToggle variant="header" />
            </div>
            {isClient ? <NotificationBell variant="client" /> : null}
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="min-h-11 rounded-lg p-2 text-white hover:bg-white/10 hover:text-white md:hidden"
              aria-expanded={open}
              aria-label="Toggle navigation"
              onClick={() => setOpen((v) => !v)}
            >
              <span className="block h-0.5 w-5 bg-white" />
              <span className="mt-1 block h-0.5 w-5 bg-white" />
              <span className="mt-1 block h-0.5 w-5 bg-white" />
            </Button>
            <div className="hidden items-center gap-3 md:flex">
            {isClient ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="group h-auto w-auto rounded-full p-0 ring-2 ring-transparent transition hover:bg-transparent hover:ring-white/60 focus-visible:ring-white/60"
                    aria-label="Account menu"
                  >
                    <UserAvatar name={user?.name} avatar={user?.avatar} size="md" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuLabel className="font-normal">
                    <div className="flex items-center gap-3">
                      <UserAvatar name={user.name} avatar={user.avatar} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink-800">{user.name}</p>
                        <p className="truncate text-xs text-ink-500">{user.email}</p>
                      </div>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <NavLink to="/profile" className="cursor-pointer">
                      My profile
                    </NavLink>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-rose-600 focus:bg-rose-50 focus:text-rose-600 dark:focus:bg-rose-950/20"
                    onSelect={() => logout()}
                  >
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : (
              <>
                <NavLink to="/login" className="text-blue-100 hover:text-white">
                  Sign in
                </NavLink>
                <NavLink to="/scp/login" className="rounded-lg bg-white/15 px-3 py-1.5 text-white hover:bg-white/25">
                  Agent
                </NavLink>
              </>
            )}
            </div>
          </div>
        </div>
        {open ? (
          <nav className="flex flex-col gap-1 border-t border-white/10 px-4 py-3 md:hidden">
            <NavLink to="/" className={linkClass} end>
              Home
            </NavLink>
            {isClient ? (
              <>
                <NavLink to="/open" className={linkClass}>
                  New ticket
                </NavLink>
                <NavLink to="/status" className={linkClass}>
                  Check status
                </NavLink>
              </>
            ) : null}
            {db.settings.kbEnabled ? (
              <NavLink to="/kb" className={linkClass}>
                Knowledge base
              </NavLink>
            ) : null}
            <ThemeToggle variant="nav" />
            {isClient ? (
              <>
                <NavLink to="/tickets" className={linkClass}>
                  My tickets
                </NavLink>
                <NavLink to="/profile" className={linkClass}>
                  Profile
                </NavLink>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 justify-start rounded-lg px-3 py-2 text-left text-sm text-blue-100 hover:bg-white/10 hover:text-white"
                  onClick={logout}
                >
                  Sign out
                </Button>
              </>
            ) : (
              <>
                <NavLink to="/login" className={linkClass}>
                  Sign in
                </NavLink>
                <NavLink to="/scp/login" className={linkClass}>
                  Agent panel
                </NavLink>
              </>
            )}
          </nav>
        ) : null}
      </header>
      <div className="h-[calc(env(safe-area-inset-top)+4rem)] shrink-0" aria-hidden="true" />
      <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 sm:py-8">
        {isOffline ? (
          <div className="mx-auto max-w-2xl rounded-3xl border border-line bg-surface p-6 shadow-sm sm:p-10">
            <div className="flex items-center gap-3 text-amber-600 dark:text-amber-400">
              <svg className="h-8 w-8 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
              </svg>
              <h1 className="text-2xl font-bold text-ink-900">
                {db.settings.helpdeskName || 'Support Center'} is currently offline
              </h1>
            </div>
            <p className="mt-4 leading-relaxed text-ink-600">{offlineBodyText}</p>
            <div className="mt-6 border-t border-line pt-4 text-xs text-ink-500">
              Are you an agent?{' '}
              <NavLink to="/scp/login" className="font-medium text-brand-600 hover:underline">
                Sign in to the Staff Panel
              </NavLink>
            </div>
          </div>
        ) : children}
      </main>
      <footer className="border-t border-line bg-surface px-4 py-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] text-center text-sm text-ink-600">
        Powered by Ethiopian Customs Commission · Develpoed by Customs Technology Development Directorate · Ctrl/⌘ K to search 
      </footer>
    </div>
  )
}

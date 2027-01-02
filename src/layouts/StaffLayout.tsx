import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Globe,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  SearchX,
  X,
} from 'lucide-react'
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
import { ScrollArea } from '../components/ui/scroll-area'
import {
  adminGroupForPath,
  adminGroupsForRole,
  agentGroupForPath,
  agentGroupsForRole,
  type NavItem,
} from './staffNav'
import { isAdminRole, isAdminWorkspacePath, isSharedStaffPath, isSuperAdminRole, roleLabel } from '../lib/roles'
import { useLogo } from '../hooks/useLogo'
import { useDb } from '../hooks/useDb'

function matches(item: NavItem, query: string) {
  return !query || item.label.toLowerCase().includes(query)
}

function isItemActive(item: NavItem, pathname: string, search: string) {
  const [itemPath, itemSearch = ''] = item.to.split('?')
  if (itemSearch) {
    if (pathname !== itemPath) return false
    const wanted = new URLSearchParams(itemSearch)
    const current = new URLSearchParams(search)
    for (const [k, v] of wanted.entries()) {
      const cur = current.get(k)
      // Admin settings defaults to company when no tab is specified.
      if (cur == null && k === 't' && v === 'company' && itemPath === '/scp/admin/settings') return true
      if (cur !== v) return false
    }
    return true
  }
  // Avoid highlighting the default KB item when a specific KB tab is selected.
  if (itemPath === '/scp/kb' && !item.end) {
    const tab = new URLSearchParams(search).get('tab')
    if (tab && tab !== 'faqs') return false
  }
  // Advanced search is part of the ticket workspace.
  if ((pathname === '/scp/search' || pathname.startsWith('/scp/search/')) && itemPath === '/scp/tickets') return true
  if (item.end) return pathname === itemPath
  return pathname === itemPath || pathname.startsWith(`${itemPath}/`)
}

function SidebarLink({ item, nested = false }: { item: NavItem; nested?: boolean }) {
  const Icon = item.icon
  const location = useLocation()
  const active = isItemActive(item, location.pathname, location.search)
  return (
    <NavLink
      to={item.to}
      end={item.end}
      className={() =>
        `group relative flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors ${
          active
            ? 'bg-brand-600 text-white shadow-sm'
            : 'text-ink-700 hover:bg-paper hover:text-ink-950 dark:text-slate-300 dark:hover:bg-slate-800/80 dark:hover:text-white'
        } ${nested ? 'min-h-9 py-1.5 text-[13px]' : 'py-2'}`
      }
    >
      <span
        className={`absolute left-0 top-1/2 h-5 w-1 -translate-y-1/2 rounded-r-full bg-white transition-opacity ${
          active ? 'opacity-90' : 'opacity-0'
        }`}
      />
      {Icon ? (
        <Icon
          className={`shrink-0 ${nested ? 'h-4 w-4' : 'h-[18px] w-[18px]'} ${
            active
              ? 'text-white'
              : 'text-ink-500 group-hover:text-ink-800 dark:text-slate-400 dark:group-hover:text-slate-200'
          }`}
        />
      ) : (
        <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-current opacity-60" />
      )}
      <span className="min-w-0 flex-1 truncate">{item.label}</span>
      <ChevronRight
        className={`h-3.5 w-3.5 shrink-0 transition ${
          active ? 'text-white/70' : 'text-ink-300 opacity-0 group-hover:opacity-100 dark:text-slate-600'
        }`}
      />
    </NavLink>
  )
}

function SectionLabel({ children }: { children: ReactNode }) {
  return (
    <p className="mb-1 px-3 pt-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-ink-400 dark:text-slate-500">
      {children}
    </p>
  )
}

function NoMatches({ onClear }: { onClear: () => void }) {
  return (
    <div className="mx-1 mt-2 rounded-xl border border-dashed border-line px-3 py-6 text-center dark:border-slate-800">
      <SearchX className="mx-auto h-5 w-5 text-ink-400 dark:text-slate-500" />
      <p className="mt-2 text-xs text-ink-500 dark:text-slate-400">No menu items match your filter.</p>
      <Button
        type="button"
        variant="link"
        size="sm"
        onClick={onClear}
        className="mt-2 h-auto p-0 text-xs font-semibold text-brand-600 hover:text-brand-700 dark:text-brand-100 dark:hover:text-white"
      >
        Clear filter
      </Button>
    </div>
  )
}

export function StaffLayout() {
  const { user, logout } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const db = useDb()
  const [open, setOpen] = useState(false)
  const searchRef = useRef<HTMLInputElement | null>(null)
  const [sidebarVisible, setSidebarVisible] = useState(() => {
    const saved = localStorage.getItem('scp_sidebar_visible')
    return saved !== null ? saved === 'true' : true
  })
  const [navQ, setNavQ] = useState('')
  const isAdmin = isAdminRole(user?.role)
  const isSuperAdmin = isSuperAdminRole(user?.role)
  const inAdmin =
    isAdmin &&
    (location.pathname.startsWith('/scp/admin') ||
      isAdminWorkspacePath(location.pathname) ||
      isSharedStaffPath(location.pathname))
  const staffLogoUrl = useLogo('staff')
  const helpdeskName = db.settings.helpdeskName || 'IT Ticket Management System'
  const [expandedGroupId, setExpandedGroupId] = useState<string | null>(() =>
    inAdmin ? adminGroupForPath(location.pathname).id : agentGroupForPath(location.pathname, user?.role).id,
  )

  const toggleSidebar = () => {
    setSidebarVisible((prev) => {
      const next = !prev
      localStorage.setItem('scp_sidebar_visible', String(next))
      return next
    })
  }

  useEffect(() => {
    setOpen(false)
  }, [location.pathname])

  useEffect(() => {
    document.body.classList.toggle('nav-open', open)
    return () => document.body.classList.remove('nav-open')
  }, [open])

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') setOpen(false)
      const target = e.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (e.key === '/' && !typing) {
        e.preventDefault()
        searchRef.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
    }
  }, [])

  const query = navQ.trim().toLowerCase()
  const filteredAgent = useMemo(
    () =>
      agentGroupsForRole(user?.role)
        .map((g) => ({ ...g, items: g.items.filter((item) => matches(item, query)) }))
        .filter((g) => g.items.length > 0),
    [query, user?.role],
  )
  const filteredAdmin = useMemo(
    () =>
      adminGroupsForRole(user?.role)
        .map((g) => ({ ...g, items: g.items.filter((item) => matches(item, query)) }))
        .filter((g) => g.items.length > 0),
    [query, user?.role],
  )

  const activeAdminGroup = useMemo(() => adminGroupForPath(location.pathname), [location.pathname])
  const activeAgentGroup = useMemo(() => agentGroupForPath(location.pathname, user?.role), [location.pathname, user?.role])

  const groups = inAdmin ? filteredAdmin : filteredAgent
  const activeGroupId = inAdmin ? activeAdminGroup.id : activeAgentGroup.id

  // Keep only the group for the current page open when navigating.
  useEffect(() => {
    setExpandedGroupId(activeGroupId)
  }, [activeGroupId, inAdmin, location.pathname])
  const navLabel = inAdmin
    ? isSuperAdmin ? 'Superadmin navigation' : 'Admin navigation'
    : 'Agent navigation'

  const nav = (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Brand */}
      <div className="mb-3 flex shrink-0 items-center gap-1">
        <NavLink
          to={isAdmin ? '/scp/admin' : '/scp'}
          className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 transition hover:bg-paper dark:hover:bg-slate-900/60"
          end
        >
          {staffLogoUrl ? (
            <img
              src={staffLogoUrl}
              alt={helpdeskName}
              className="h-10 w-auto max-w-[8.5rem] shrink-0 rounded-lg object-contain"
            />
          ) : (
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-gradient-to-br from-brand-500 to-brand-700 text-xs font-bold tracking-wide text-white shadow-lg shadow-black/30 ring-1 ring-black/5 dark:shadow-black/50 dark:ring-white/10">
              SCP
            </span>
          )}
          <span className="min-w-0 leading-tight">
            <span className="block truncate text-sm font-semibold text-ink-900 dark:text-white">
              Staff control panel
            </span>
            <span className="flex items-center gap-1.5 text-xs font-normal text-ink-500 dark:text-slate-400">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-500 shadow-[0_0_0_2px_rgba(16,185,129,0.15)] dark:bg-emerald-400" />
              <span className="truncate">{helpdeskName}</span>
            </span>
          </span>
        </NavLink>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close navigation"
          className="h-9 w-9 shrink-0 rounded-lg text-ink-500 hover:bg-paper hover:text-ink-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white md:hidden"
          onClick={() => setOpen(false)}
        >
          <X className="h-5 w-5" />
        </Button>
      </div>

      {/* Filter */}
      <div className="relative mb-3 shrink-0">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400 dark:text-slate-500" />
        <input
          ref={searchRef}
          value={navQ}
          onChange={(e) => setNavQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && navQ) {
              e.stopPropagation()
              setNavQ('')
            }
          }}
          placeholder="Filter menu"
          aria-label="Filter navigation"
          className="w-full rounded-xl border border-line bg-paper py-2.5 pl-9 pr-10 text-sm text-ink-900 outline-none transition placeholder:text-ink-400 focus:border-brand-500 focus:bg-surface focus:ring-2 focus:ring-brand-500/20 dark:border-slate-800 dark:bg-slate-900/70 dark:text-white dark:placeholder:text-slate-500 dark:focus:border-brand-500 dark:focus:bg-slate-900 dark:focus:ring-brand-500/30"
        />
        {navQ ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Clear filter"
            onClick={() => {
              setNavQ('')
              searchRef.current?.focus()
            }}
            className="absolute right-1.5 top-1/2 h-6 w-6 -translate-y-1/2 rounded-md text-ink-400 hover:bg-paper hover:text-ink-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <kbd className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 rounded border border-line bg-surface px-1.5 py-0.5 text-[10px] font-medium text-ink-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-400">
            /
          </kbd>
        )}
      </div>

      {/* Scrollable navigation */}
      <ScrollArea className="-mr-1 min-h-0 flex-1" viewportClassName="overscroll-contain pr-1 [&>div]:!block" scrollBarClassName="w-1.5">
        <nav className="flex flex-col gap-0.5" aria-label={navLabel}>
          <SectionLabel>{navLabel}</SectionLabel>
          {groups.map((group) => {
            const isCurrentGroup = group.id === activeGroupId
            const isGroupExpanded = query ? true : expandedGroupId === group.id
            const GroupIcon = group.icon
            return (
              <div key={group.id}>
                <Button
                  type="button"
                  variant="ghost"
                  aria-expanded={isGroupExpanded}
                  className={`group flex h-auto min-h-10 w-full items-center justify-start gap-2.5 rounded-xl px-2.5 py-2 text-[11px] font-semibold uppercase tracking-wider transition ${
                    isCurrentGroup
                      ? 'text-ink-900 dark:text-white'
                      : 'text-ink-500 hover:bg-paper hover:text-ink-800 dark:text-slate-400 dark:hover:bg-slate-900/60 dark:hover:text-slate-200'
                  }`}
                  onClick={() => {
                    if (query) return
                    setExpandedGroupId((current) => (current === group.id ? null : group.id))
                  }}
                >
                  <GroupIcon
                    className={`h-4 w-4 shrink-0 ${
                      isCurrentGroup
                        ? 'text-brand-600 dark:text-brand-100'
                        : 'text-ink-400 group-hover:text-ink-700 dark:text-slate-500 dark:group-hover:text-slate-300'
                    }`}
                  />
                  <span className="flex-1 text-left">{group.label}</span>
                  <span className="rounded-full bg-paper px-1.5 py-0.5 text-[10px] font-medium normal-case tracking-normal text-ink-400 ring-1 ring-line dark:bg-slate-800/80 dark:text-slate-400 dark:ring-0">
                    {group.items.length}
                  </span>
                  <ChevronDown
                    className={`h-4 w-4 shrink-0 transition-transform duration-200 ${
                      isGroupExpanded ? 'rotate-0' : '-rotate-90'
                    }`}
                  />
                </Button>
                <div
                  className={`grid transition-all duration-200 ease-out ${
                    isGroupExpanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0'
                  }`}
                >
                  <div className="overflow-hidden">
                    <div className="ml-[1.15rem] flex flex-col gap-0.5 border-l border-line py-1 pl-2 dark:border-slate-800">
                      {group.items.map((item) => (
                        <SidebarLink key={item.to} item={item} nested />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
          {groups.length === 0 ? <NoMatches onClear={() => setNavQ('')} /> : null}
        </nav>
      </ScrollArea>

      {/* Footer */}
      <div className="mt-3 shrink-0 space-y-1 border-t border-line pt-3 dark:border-slate-800/80">
        <div className="flex items-center gap-1 rounded-xl bg-paper p-1 ring-1 ring-line/60 dark:bg-slate-900/50 dark:ring-0">
          <NavLink
            to="/scp/profile"
            className="group flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 py-1.5 transition hover:bg-surface dark:hover:bg-slate-800/70"
            title="Open profile"
          >
            <UserAvatar name={user?.name} avatar={user?.avatar} size="sm" />
            <span className="min-w-0 flex-1 leading-tight">
              <span className="block truncate text-xs font-semibold text-ink-900 dark:text-white">
                {user?.name}
              </span>
              <span className="block truncate text-[11px] text-ink-500 dark:text-slate-400">
                {roleLabel(user?.role)}
              </span>
            </span>
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-ink-300 transition group-hover:text-ink-600 dark:text-slate-600 dark:group-hover:text-slate-300" />
          </NavLink>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            title="Sign out"
            aria-label="Sign out"
            onClick={() => {
              logout()
              navigate('/scp/login')
            }}
            className="h-8 w-8 shrink-0 rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 dark:text-slate-400 dark:hover:bg-rose-500/15 dark:hover:text-rose-300"
          >
            <LogOut className="h-4 w-4" />
          </Button>
        </div>

        <NavLink
          to="/"
          className="group flex min-h-9 items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-ink-700 transition hover:bg-paper hover:text-ink-950 dark:text-slate-300 dark:hover:bg-slate-800/80 dark:hover:text-white"
        >
          <Globe className="h-4 w-4 shrink-0 text-ink-400 dark:text-slate-500" />
          <span className="flex-1 text-left">Client portal</span>
          <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-ink-300 transition group-hover:text-ink-600 dark:text-slate-600 dark:group-hover:text-slate-300" />
        </NavLink>
      </div>
    </div>
  )

  return (
    <div className="min-h-dvh bg-paper">
      {open ? (
        <Button
          type="button"
          variant="ghost"
          aria-label="Close menu"
          className="fixed inset-0 z-40 h-auto min-h-0 w-auto rounded-none bg-black/40 p-0 backdrop-blur-sm hover:bg-black/40 md:hidden"
          onClick={() => setOpen(false)}
        />
      ) : null}
      <aside
        aria-label="Staff navigation"
        className={`${
          open ? 'translate-x-0' : '-translate-x-full'
        } fixed inset-y-0 left-0 z-50 flex w-[min(20rem,88vw)] flex-col overflow-hidden border-r border-line bg-surface p-4 pb-[max(1rem,env(safe-area-inset-bottom))] text-ink-900 shadow-2xl transition-transform dark:border-slate-800 dark:bg-ink-950 dark:text-white ${
          sidebarVisible
            ? 'md:fixed md:inset-y-0 md:left-0 md:z-20 md:h-dvh md:w-[16.5rem] md:translate-x-0 md:shadow-none'
            : 'md:hidden'
        }`}
      >
        {nav}
      </aside>
      <div className={`flex min-w-0 flex-col ${sidebarVisible ? 'md:pl-[16.5rem]' : ''}`}>
        <header className={`fixed top-0 right-0 z-30 border-b border-line bg-surface/95 pt-[env(safe-area-inset-top)] backdrop-blur ${sidebarVisible ? 'left-0 md:left-[16.5rem]' : 'left-0'}`}>
          <div className="flex items-center justify-between gap-2 px-3 py-2.5 sm:px-4 sm:py-3">
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                className="inline-flex min-h-11 items-center gap-2 rounded-lg px-3 py-1.5 text-sm md:hidden"
                onClick={() => setOpen((v) => !v)}
              >
                <Menu className="h-4 w-4" />
                Menu
              </Button>
              <Button
                type="button"
                variant="outline"
                size="icon"
                title={sidebarVisible ? 'Collapse sidebar' : 'Expand sidebar'}
                aria-label={sidebarVisible ? 'Collapse sidebar' : 'Expand sidebar'}
                className="hidden h-9 w-9 rounded-lg text-ink-600 hover:bg-paper hover:text-ink-950 dark:hover:text-ink-800 md:inline-flex"
                onClick={toggleSidebar}
              >
                {sidebarVisible ? <PanelLeftClose className="h-5 w-5" /> : <PanelLeftOpen className="h-5 w-5" />}
              </Button>
            </div>
            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              <ThemeToggle variant="ghost" />
              <NotificationBell variant="staff" />
              {/* Avatar dropdown */}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="group h-auto w-auto rounded-full p-0 ring-2 ring-transparent transition hover:bg-transparent hover:ring-brand-500 focus-visible:ring-brand-500"
                    aria-label="Account menu"
                  >
                    <UserAvatar name={user?.name} avatar={user?.avatar} size="md" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  <DropdownMenuLabel className="font-normal">
                    <div className="flex items-center gap-3">
                      <UserAvatar name={user?.name} avatar={user?.avatar} size="sm" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-ink-800">{user?.name}</p>
                        <p className="truncate text-xs text-ink-500">{user?.email}</p>
                        {isAdmin && (
                          <span className="mt-1 inline-block rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold text-brand-700">
                            {roleLabel(user?.role)}
                          </span>
                        )}
                      </div>
                    </div>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <NavLink to="/scp/profile" className="cursor-pointer">
                      My profile
                    </NavLink>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-rose-600 focus:bg-rose-50 focus:text-rose-600 dark:focus:bg-rose-950/20"
                    onSelect={() => {
                      logout()
                      navigate('/scp/login')
                    }}
                  >
                    Log out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        </header>
        <div className="h-[calc(env(safe-area-inset-top)+3.75rem)] shrink-0 sm:h-[calc(env(safe-area-inset-top)+4rem)]" aria-hidden="true" />
        <main className="min-w-0 p-3 pb-[max(1rem,env(safe-area-inset-bottom))] sm:p-4 md:p-8">
          <Outlet />
        </main>
      </div>
    </div>
  )
}

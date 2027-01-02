import { NavLink, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { agentOnlyTabs, agentTabs } from './staffNav'
import { ScrollArea } from '../components/ui/scroll-area'

function tabActive(pathname: string, id: string) {
  if (id === 'dashboard') return pathname === '/scp' || pathname === '/scp/profile'
  if (id === 'system') return pathname.startsWith('/scp/admin/logs')
  if (id === 'users') return pathname.startsWith('/scp/users')
  if (id === 'tasks') return pathname.startsWith('/scp/tasks')
  if (id === 'tickets') return pathname.startsWith('/scp/tickets') || pathname.startsWith('/scp/search')
  if (id === 'canned') return pathname.startsWith('/scp/canned')
  if (id === 'kb') return pathname.startsWith('/scp/kb') || pathname.startsWith('/scp/canned')
  return false
}

export function AgentBar() {
  const { pathname } = useLocation()
  const { user } = useAuth()
  if (pathname.startsWith('/scp/admin')) return null
  const tabs = user?.role === 'agent' ? agentOnlyTabs : agentTabs

  return (
    <div className="border-t border-line bg-surface">
      <ScrollArea orientation="horizontal" viewportClassName="px-3 py-2 sm:px-4">
        <nav className="flex gap-1" aria-label="Agent tabs">
        {tabs.map((tab) => {
          const active = tabActive(pathname, tab.id)
          return (
            <NavLink
              key={tab.id}
              to={tab.to}
              end={tab.id === 'dashboard'}
              className={`shrink-0 rounded-lg px-3 py-2 text-sm font-medium ${
                active ? 'bg-brand-600 text-white' : 'text-ink-600 hover:bg-paper'
              }`}
            >
              {tab.label}
            </NavLink>
          )
        })}
        </nav>
      </ScrollArea>
    </div>
  )
}

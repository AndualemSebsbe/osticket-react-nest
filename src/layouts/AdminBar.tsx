import { NavLink, useLocation, useNavigate } from 'react-router-dom'
import { adminGroupForPath, adminGroups, adminItemForPath } from './staffNav'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { Button } from '../components/ui/button'

export function AdminBar({ showGroups = true }: { showGroups?: boolean }) {
  const location = useLocation()
  const navigate = useNavigate()
  const activeGroup = adminGroupForPath(location.pathname)
  const activeItem = adminItemForPath(location.pathname)

  return (
    <div className="border-t border-line bg-surface">
      <div className="grid gap-2 px-4 py-3 lg:hidden">
        {showGroups ? (
          <label className="block text-xs font-medium uppercase tracking-wide text-ink-400">
            Admin section
            <div className="mt-1">
              <Select
                value={activeGroup.id}
                onValueChange={(value) => {
                  const group = adminGroups.find((g) => g.id === value)
                  if (group) navigate(group.items[0].to)
                }}
              >
                <SelectTrigger aria-label="Admin section">
                  <SelectValue placeholder="Select section" />
                </SelectTrigger>
                <SelectContent>
                  {adminGroups.map((group) => (
                    <SelectItem key={group.id} value={group.id}>
                      {group.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </label>
        ) : null}
        <label className="block text-xs font-medium uppercase tracking-wide text-ink-400">
          Page
          <div className="mt-1">
            <Select value={activeItem.to} onValueChange={(value) => navigate(value)}>
              <SelectTrigger aria-label="Admin page">
                <SelectValue placeholder="Select page" />
              </SelectTrigger>
              <SelectContent>
                {activeGroup.items.map((item) => (
                  <SelectItem key={item.to} value={item.to}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </label>
      </div>

      <div className="hidden px-4 py-2 lg:block md:px-8">
        {showGroups ? (
          <nav className="flex flex-wrap gap-1 border-b border-line pb-2" aria-label="Admin tabs">
            {adminGroups.map((group) => {
              const active = group.id === activeGroup.id
              return (
                <Button
                  key={group.id}
                  type="button"
                  variant={active ? 'default' : 'ghost'}
                  size="sm"
                  onClick={() => navigate(group.items[0].to)}
                  className={`h-auto rounded-t-lg rounded-b-none px-3 py-2 text-sm font-medium ${
                    active ? '' : 'text-ink-600 hover:bg-paper'
                  }`}
                >
                  {group.label}
                </Button>
              )
            })}
          </nav>
        ) : null}
        <nav className={`flex flex-wrap gap-2 ${showGroups ? 'pt-2' : ''}`} aria-label="Admin pages">
          {activeGroup.items.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              className={({ isActive }) =>
                `rounded-lg px-2.5 py-1.5 text-sm font-medium ${isActive ? 'bg-brand-50 text-brand-700' : 'text-ink-600 hover:bg-paper'}`
              }
            >
              {item.label}
            </NavLink>
          ))}
        </nav>
      </div>
    </div>
  )
}

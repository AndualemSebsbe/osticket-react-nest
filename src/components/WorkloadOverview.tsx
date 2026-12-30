import { Link } from 'react-router-dom'
import { Card } from './ui'
import type { DashboardWorkload } from '../lib/api'

interface WorkloadOverviewProps {
  workload: DashboardWorkload
  isAgent?: boolean
}

export function WorkloadOverview({ workload, isAgent = false }: WorkloadOverviewProps) {
  return (
    <section aria-labelledby="workload-heading">
      <div className="mb-2.5 flex items-center justify-between">
        <h2 id="workload-heading" className="text-sm font-semibold text-ink-800">
          {isAgent ? 'My Current Statistics' : 'Current Workload'}
        </h2>
        <Link
          to={isAgent ? '/scp/tickets?queue=mine' : '/scp/tickets'}
          className="text-xs font-semibold text-brand-600 hover:text-brand-700"
        >
          {isAgent ? 'View my tickets →' : 'View all tickets →'}
        </Link>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <Link to={isAgent ? '/scp/tickets?queue=open' : '/scp/tickets?queue=open'} className="group">
          <Card className="h-full transition hover:-translate-y-0.5 hover:shadow-md">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-ink-600">
                {isAgent ? 'My open tickets' : 'Open tickets'}
              </span>
              <span className="rounded-lg bg-blue-50 px-2 py-0.5 text-xs font-semibold text-blue-700">Live</span>
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-ink-800">{workload.open}</p>
            <span className="mt-1 block text-xs text-ink-400 group-hover:text-brand-600">Open queue ↗</span>
          </Card>
        </Link>
        <Link to={isAgent ? '/scp/tickets?queue=mine' : '/scp/tickets?queue=assigned'} className="group">
          <Card className="h-full transition hover:-translate-y-0.5 hover:shadow-md">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-ink-600">
                {isAgent ? 'Assigned to me' : 'Assigned'}
              </span>
              <span className="rounded-lg bg-purple-50 px-2 py-0.5 text-xs font-semibold text-purple-700">Live</span>
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-ink-800">{workload.assigned ?? 0}</p>
            <span className="mt-1 inline-block rounded-lg bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">
              unassigned: {workload.unassigned ?? 0}
            </span>
          </Card>
        </Link>
        <Link to="/scp/tickets?queue=pending" className="group">
          <Card className="h-full transition hover:-translate-y-0.5 hover:shadow-md">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-ink-600">Pending</span>
              <span className="rounded-lg bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700">Live</span>
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-ink-800">{workload.pending}</p>
            <span className="mt-1 block text-xs text-ink-400 group-hover:text-brand-600">Open queue ↗</span>
          </Card>
        </Link>
        <Link to="/scp/tickets?queue=overdue" className="group">
          <Card className="h-full transition hover:-translate-y-0.5 hover:shadow-md">
            <div className="flex items-center justify-between gap-3">
              <span className="text-xs font-medium text-ink-600">Overdue</span>
              <span className="rounded-lg bg-rose-50 px-2 py-0.5 text-xs font-semibold text-rose-700">Live</span>
            </div>
            <p className="mt-3 text-3xl font-bold tracking-tight text-ink-800">{workload.overdue}</p>
            <span className="mt-1 block text-xs text-ink-400 group-hover:text-brand-600">Open queue ↗</span>
          </Card>
        </Link>
        
          <Link to="/scp/tickets?queue=closed" className="group">
            <Card className="h-full transition hover:-translate-y-0.5 hover:shadow-md">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-ink-600">
                  {isAgent ? 'My closed tickets' : 'Closed tickets'}
                </span>
                <span className="rounded-lg bg-emerald-50 px-2 py-0.5 text-xs font-semibold text-emerald-700">Total</span>
              </div>
              <div className="mt-3 flex items-baseline justify-between gap-3">
                <p className="text-3xl font-bold tracking-tight text-ink-800">{workload.closed ?? 0}</p>
              </div>
                <span className="rounded-lg bg-amber-50 px-2 py-0.5 text-xs font-semibold text-amber-700">
                  reopened: {workload.reopened ?? 0}
                </span>
            </Card>
          </Link>
        
      </div>
    </section>
  )
}

import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ActivityChart } from '../../components/ActivityChart'
import { WorkloadOverview } from '../../components/WorkloadOverview'
import { Card, PageHeader, inputClass, btnPrimary, btnGhost } from '../../components/ui'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Table, TableBody, TableCell, TableFooter, TableHeader, TableRow } from '../../components/ui/table'
import { useAuth } from '../../context/AuthContext'
import {
  getDashboardOverview,
  downloadDashboardExport,
  type DashboardOverview,
} from '../../lib/api'
import { isAdminRole } from '../../lib/roles'
import { Button } from '../../components/ui/button'
import { DatePicker } from '../../components/ui/date-picker'

type TabGroup = 'dept' | 'topic' | 'staff'

const HELP_TIPS: Record<string, { title: string; content: string }> = {
  report_timeframe: {
    title: 'Report timeframe',
    content:
      'Choose a start date for the desired data sample using the date picker. Then, choose the length of time from that date to define the end date for your data sample.',
  },
  ticket_activity: {
    title: 'Ticket Activity',
    content:
      'Select a date range to focus both the graph and the statistics table on data for those dates. You may export any data currently displayed in the Statistics table.',
  },
  statistics: {
    title: 'Statistics',
    content:
      'Review ticket volume and average handling times for the selected timeframe. The bubble size represents the relative volume of tickets.',
  },
  opened: {
    title: 'Opened',
    content:
      'Tickets originally opened under this department, help topic, or agent.',
  },
  assigned: {
    title: 'Assigned',
    content:
      'Tickets assigned manually, claimed, or routed by filters during the selected timeframe.',
  },
  overdue: {
    title: 'Overdue',
    content:
      'Tickets marked overdue after remaining open past their SLA due date.',
  },
  closed: {
    title: 'Closed',
    content: 'The number of tickets closed during the selected timeframe.',
  },
  reopened: {
    title: 'Reopened',
    content:
      'The number of times a ticket was reopened from Closed back to Open.',
  },
  deleted: {
    title: 'Deleted',
    content: 'The number of tickets deleted during the selected timeframe.',
  },
  service_time: {
    title: 'Service Time',
    content:
      'Average duration, in hours, from ticket creation until it was closed.',
  },
  response_time: {
    title: 'Response Time',
    content:
      'Average response time by an agent, in hours, to ticket correspondence.',
  },
}

function HelpIcon({ tipKey }: { tipKey: keyof typeof HELP_TIPS }) {
  const [open, setOpen] = useState(false)
  const tip = HELP_TIPS[tipKey]
  if (!tip) return null

  return (
    <span className="relative ml-1 inline-block align-middle">
      <Button variant="ghost"
        type="button"
        aria-label={`Help on ${tip.title}`}
        onClick={() => setOpen(!open)}
        onMouseEnter={() => setOpen(true)}
        onMouseLeave={() => setOpen(false)}
        className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-slate-200 text-[10px] font-bold text-slate-700 transition-colors hover:bg-brand-600 hover:text-white"
      >
        ?
      </Button>
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-50 mb-2 w-64 -translate-x-1/2 rounded-xl bg-slate-900 p-3 text-left text-xs font-normal text-white shadow-xl"
        >
          <strong className="mb-1 block font-semibold text-brand-300">{tip.title}</strong>
          <span>{tip.content}</span>
          <span className="absolute left-1/2 top-full -translate-x-1/2 border-4 border-transparent border-t-slate-900" />
        </span>
      )}
    </span>
  )
}

function formatYMD(d: Date) {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function parseLocalYMD(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return new Date()
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
}

function computeStartFromEnd(endStr: string, periodVal: string) {
  const end = parseLocalYMD(endStr)
  const start = new Date(end)
  if (periodVal === 'today') {
    return formatYMD(end)
  }
  if (periodVal === '+7 days') {
    start.setDate(start.getDate() - 6)
    return formatYMD(start)
  }
  if (periodVal === '+14 days') {
    start.setDate(start.getDate() - 13)
    return formatYMD(start)
  }
  if (periodVal === '+1 month') {
    start.setMonth(start.getMonth() - 1)
    start.setDate(start.getDate() + 1)
    return formatYMD(start)
  }
  if (periodVal === '+3 months') {
    start.setMonth(start.getMonth() - 3)
    start.setDate(start.getDate() + 1)
    return formatYMD(start)
  }
  return formatYMD(start)
}

export function StaffDashboardPage() {
  const { user } = useAuth()
  const isAdmin = isAdminRole(user?.role)
  const isAgent = !isAdmin

  const [startDate, setStartDate] = useState(() =>
    computeStartFromEnd(formatYMD(new Date()), '+7 days'),
  )
  const [endDate, setEndDate] = useState(() => formatYMD(new Date()))
  const [period, setPeriod] = useState('+7 days')
  const [activeTab, setActiveTab] = useState<TabGroup>(isAgent ? 'staff' : 'dept')
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [overview, setOverview] = useState<DashboardOverview | null>(null)
  const [visibleSeries, setVisibleSeries] = useState<Record<string, boolean>>({
    Created: true,
    Closed: true,
    Reopened: true,
    Assigned: true,
    Overdue: true,
    Transferred: true,
  })

  // Ensure agents always stay locked to the personal 'staff' tab
  useEffect(() => {
    if (isAgent && activeTab !== 'staff') {
      setActiveTab('staff')
    }
  }, [isAgent, activeTab])

  async function loadData(startVal = startDate, periodVal = period, endVal?: string) {
    try {
      setRefreshing(true)
      const data = await getDashboardOverview(startVal, periodVal, undefined, endVal)
      setOverview(data)
      if (data.timeframe.startDateInput) {
        setStartDate(data.timeframe.startDateInput)
      }
      if (data.timeframe.endDateInput) {
        setEndDate(data.timeframe.endDateInput)
      }
    } catch (err) {
      console.error('Failed to load dashboard data:', err)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    void loadData(startDate, period, period === 'now' ? undefined : endDate)
  }, [])

  function handleFilterSubmit(e: React.FormEvent) {
    e.preventDefault()
    void loadData(startDate, period, period === 'now' ? undefined : endDate)
  }

  function handlePeriodChange(newPeriod: string) {
    setPeriod(newPeriod)
    const todayStr = formatYMD(new Date())
    if (newPeriod === 'now') {
      setEndDate(todayStr)
      void loadData(startDate, 'now')
    } else if (newPeriod === 'custom') {
      void loadData(startDate, 'custom', endDate)
    } else {
      const anchorEnd = endDate || todayStr
      const nextStart = computeStartFromEnd(anchorEnd, newPeriod)
      setStartDate(nextStart)
      setEndDate(anchorEnd)
      void loadData(nextStart, newPeriod, anchorEnd)
    }
  }

  function handleStartDateChange(val: string) {
    setStartDate(val)
    const nextEnd = val > endDate ? val : endDate
    if (val > endDate) setEndDate(val)
    setPeriod('custom')
    void loadData(val, 'custom', nextEnd)
  }

  function handleEndDateChange(val: string) {
    setEndDate(val)
    const nextStart = val < startDate ? val : startDate
    if (val < startDate) setStartDate(val)
    setPeriod('custom')
    void loadData(nextStart, 'custom', val)
  }

  function toggleSeries(event: string) {
    setVisibleSeries((prev) => ({
      ...prev,
      [event]: prev[event] === false ? true : false,
    }))
  }

  async function handleExport() {
    try {
      setExporting(true)
      const targetTab = isAgent ? 'staff' : activeTab
      await downloadDashboardExport(targetTab, startDate, period, undefined, period === 'now' ? undefined : endDate)
    } catch (err) {
      console.error('Export failed:', err)
    } finally {
      setExporting(false)
    }
  }

  const effectiveTab: TabGroup = isAgent ? 'staff' : activeTab
  const currentTable = overview?.tables[effectiveTab] || { columns: [], data: [] }

  const { totals, maxCount } = useMemo(() => {
    if (!currentTable.data.length) {
      return { totals: [0, 0, 0, 0, 0, 0, '0.0', '0.0'], maxCount: 1 }
    }
    const sumOpened = currentTable.data.reduce((acc, row) => acc + Number(row[1] || 0), 0)
    const sumAssigned = currentTable.data.reduce((acc, row) => acc + Number(row[2] || 0), 0)
    const sumOverdue = currentTable.data.reduce((acc, row) => acc + Number(row[3] || 0), 0)
    const sumClosed = currentTable.data.reduce((acc, row) => acc + Number(row[4] || 0), 0)
    const sumReopened = currentTable.data.reduce((acc, row) => acc + Number(row[5] || 0), 0)
    const sumDeleted = currentTable.data.reduce((acc, row) => acc + Number(row[6] || 0), 0)

    const serviceVals = currentTable.data.map((row) => Number(row[7] || 0)).filter((v) => v > 0)
    const avgService = serviceVals.length
      ? (serviceVals.reduce((a, b) => a + b, 0) / serviceVals.length).toFixed(1)
      : '0.0'

    const responseVals = currentTable.data.map((row) => Number(row[8] || 0)).filter((v) => v > 0)
    const avgResponse = responseVals.length
      ? (responseVals.reduce((a, b) => a + b, 0) / responseVals.length).toFixed(1)
      : '0.0'

    let maxNum = 1
    for (const row of currentTable.data) {
      for (let j = 1; j <= 6; j++) {
        const val = Number(row[j] || 0)
        if (val > maxNum) maxNum = val
      }
    }

    return {
      totals: [sumOpened, sumAssigned, sumOverdue, sumClosed, sumReopened, sumDeleted, avgService, avgResponse],
      maxCount: maxNum,
    }
  }, [currentTable])

  const workload = overview?.workload || { open: 0, pending: 0, overdue: 0, assigned: 0, unassigned: 0, closed: 0, reopened: 0 }

  return (
    <div className="space-y-6">
      <PageHeader
        title={isAgent ? 'My Dashboard' : 'Dashboard'}
        subtitle={
          isAgent
            ? 'Your current live ticket workload and personal activity statistics.'
            : 'A historical analytical overview of ticket metadata across departments, help topics, and agents.'
        }
        actions={
          <div className="flex gap-2">
            {isAdmin ? (
              <Link
                to="/scp/admin"
                className="inline-flex min-h-10 items-center rounded-xl bg-brand-600 px-4 text-sm font-semibold text-white shadow-sm hover:bg-brand-700"
              >
                Admin panel
              </Link>
            ) : null}
            <Link
              to="/scp/tickets/new"
              className="inline-flex min-h-10 items-center rounded-xl border border-line bg-surface px-4 text-sm font-semibold text-ink-800 hover:bg-paper"
            >
              Open ticket
            </Link>
          </div>
        }
      />

      {/* Current Workload overview */}
      <WorkloadOverview workload={workload} isAgent={isAgent} />

      {/* Timeframe Form */}
      <Card className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <form onSubmit={handleFilterSubmit} className="flex flex-wrap items-end gap-3 sm:gap-4" id="basic_search">
            <label className="text-xs font-semibold uppercase tracking-wide text-ink-600">
              <span className="flex items-center gap-1">
                From date:
                <HelpIcon tipKey="report_timeframe" />
              </span>
              <DatePicker
                name="start"
                className={inputClass + ' mt-1.5 w-44 text-xs font-normal tracking-normal sm:text-sm'}
                value={startDate}
                max={endDate || undefined}
                allowClear={false}
                onChange={handleStartDateChange}
              />
            </label>

            <label className="text-xs font-semibold uppercase tracking-wide text-ink-600">
              To date:
              <DatePicker
                name="end"
                className={inputClass + ' mt-1.5 w-44 text-xs font-normal tracking-normal sm:text-sm'}
                value={endDate}
                min={startDate || undefined}
                allowClear={false}
                onChange={handleEndDateChange}
              />
            </label>

            <label className="text-xs font-semibold uppercase tracking-wide text-ink-600">
              period:
              <Select name="period" value={period} onValueChange={(value) => handlePeriodChange(value)}>
                <SelectTrigger className={inputClass + ' mt-1.5 w-40 text-xs font-normal tracking-normal sm:text-sm'}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="now">Up to today</SelectItem>
                  <SelectItem value="today">Single Day</SelectItem>
                  <SelectItem value="+7 days">One Week</SelectItem>
                  <SelectItem value="+14 days">Two Weeks</SelectItem>
                  <SelectItem value="+1 month">One Month</SelectItem>
                  <SelectItem value="+3 months">One Quarter</SelectItem>
                  <SelectItem value="custom">Custom range</SelectItem>
                </SelectContent>
              </Select>
            </label>

            <Button variant="default"
              type="submit"
              disabled={refreshing}
              className={`${btnPrimary} min-h-10 px-5 text-xs font-semibold uppercase tracking-wide`}
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </Button>
          </form>
        </div>

        <hr className="border-line" />

        {/* Ticket Activity Chart */}
        <section aria-labelledby="ticket-activity-heading" className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 id="ticket-activity-heading" className="flex items-center text-base font-bold text-ink-800">
              {isAgent ? 'My Ticket Activity' : 'Ticket Activity'}
              <HelpIcon tipKey="ticket_activity" />
            </h2>
            {overview?.timeframe.granularity === 'hour' ? (
              <span className="text-xs font-medium text-ink-500">Hourly breakdown</span>
            ) : null}
          </div>

          {loading ? (
            <div className="flex h-64 items-center justify-center text-sm text-ink-500">
              Loading ticket activity graph…
            </div>
          ) : overview?.plots ? (
            <ActivityChart
              plots={overview.plots}
              visibleSeries={visibleSeries}
              onToggleSeries={toggleSeries}
              granularity={overview.timeframe.granularity || 'day'}
            />
          ) : (
            <div className="flex h-64 items-center justify-center text-sm text-ink-500">
              No ticket activity found for this timeframe.
            </div>
          )}
        </section>

        <hr className="border-line" />

        {/* Tabular Statistics Section */}
        <section aria-labelledby="statistics-heading" className="space-y-4">
          <div className="space-y-1">
            <h2 id="statistics-heading" className="flex items-center text-base font-bold text-ink-800">
              {isAgent ? 'My Statistics' : 'Statistics'}
              <HelpIcon tipKey="statistics" />
            </h2>
            <p className="text-xs text-ink-600">
              {isAgent
                ? 'Your personal ticket statistics for the selected timeframe.'
                : 'Statistics of tickets organized by department, help topic, and agent.'}
            </p>
            {overview?.timeframe && (
              <p className="text-xs font-medium text-ink-700">
                <b>Range: </b>
                <span className="text-ink-600">{overview.timeframe.displayRange}</span>
              </p>
            )}
          </div>

          {/* Hide Department/Topics tabs for agents */}
          {!isAgent ? (
            <div className="flex gap-1 border-b border-line" role="tablist" aria-label="Statistics Groups">
              {[
                { id: 'dept' as const, label: 'Department' },
                { id: 'topic' as const, label: 'Topics' },
                { id: 'staff' as const, label: 'Agent' },
              ].map((tab) => {
                const active = activeTab === tab.id
                return (
                  <Button variant="ghost"
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveTab(tab.id)}
                    className={`min-h-10 border-b-2 px-4 text-sm font-semibold transition-colors ${
                      active
                        ? 'border-brand-600 text-brand-700'
                        : 'border-transparent text-ink-600 hover:text-ink-800'
                    }`}
                  >
                    {tab.label}
                  </Button>
                )
              })}
            </div>
          ) : null}

          {/* Statistics Table */}
          <Table className="w-full min-w-[850px] text-left text-sm">
            <TableHeader className="border-b border-line bg-paper text-xs uppercase tracking-wide text-ink-700">
              <TableRow>
                <TableCell variant="header" className="w-1/3 px-4 py-3 font-semibold">
                  {effectiveTab === 'dept' ? 'Department' : effectiveTab === 'topic' ? 'Help Topic' : 'Agent'}
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Opened <HelpIcon tipKey="opened" />
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Assigned <HelpIcon tipKey="assigned" />
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Overdue <HelpIcon tipKey="overdue" />
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Closed <HelpIcon tipKey="closed" />
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Reopened <HelpIcon tipKey="reopened" />
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Deleted <HelpIcon tipKey="deleted" />
                </TableCell>
                <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                  Service Time <HelpIcon tipKey="service_time" />
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-right font-semibold">
                  Response Time <HelpIcon tipKey="response_time" />
                </TableCell>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-line">
                {currentTable.data.map((row, idx) => {
                  const name = String(row[0])
                  const opened = Number(row[1])
                  const assigned = Number(row[2])
                  const overdue = Number(row[3])
                  const closed = Number(row[4])
                  const reopened = Number(row[5])
                  const deleted = Number(row[6])
                  const serviceTime = String(row[7])
                  const responseTime = String(row[8])

                  const bubbleSize = (val: number) => {
                    if (val === 0) return 0
                    const ratio = val / maxCount
                    return Math.max(6, Math.min(18, Math.round(6 + ratio * 12)))
                  }

                  return (
                  <TableRow key={idx} className="transition-colors hover:bg-paper/50">
                    <TableCell variant="header" scope="row" className="px-4 py-2.5 font-medium text-ink-800">
                      {name}
                    </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {opened > 0 && (
                            <span
                              className="shrink-0 rounded-full bg-blue-500/20 text-blue-700"
                              style={{ width: `${bubbleSize(opened)}px`, height: `${bubbleSize(opened)}px` }}
                            />
                          )}
                          <span>{opened}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {assigned > 0 && (
                            <span
                              className="shrink-0 rounded-full bg-purple-500/20 text-purple-700"
                              style={{ width: `${bubbleSize(assigned)}px`, height: `${bubbleSize(assigned)}px` }}
                            />
                          )}
                          <span>{assigned}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {overdue > 0 && (
                            <span
                              className="shrink-0 rounded-full bg-rose-500/20 text-rose-700"
                              style={{ width: `${bubbleSize(overdue)}px`, height: `${bubbleSize(overdue)}px` }}
                            />
                          )}
                          <span className={overdue > 0 ? 'font-semibold text-rose-600' : ''}>{overdue}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {closed > 0 && (
                            <span
                              className="shrink-0 rounded-full bg-green-500/20 text-green-700"
                              style={{ width: `${bubbleSize(closed)}px`, height: `${bubbleSize(closed)}px` }}
                            />
                          )}
                          <span>{closed}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {reopened > 0 && (
                            <span
                              className="shrink-0 rounded-full bg-amber-500/20 text-amber-700"
                              style={{ width: `${bubbleSize(reopened)}px`, height: `${bubbleSize(reopened)}px` }}
                            />
                          )}
                          <span>{reopened}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span className="inline-flex items-center justify-end gap-1.5">
                          {deleted > 0 && (
                            <span
                              className="shrink-0 rounded-full bg-slate-500/20 text-slate-700"
                              style={{ width: `${bubbleSize(deleted)}px`, height: `${bubbleSize(deleted)}px` }}
                            />
                          )}
                          <span>{deleted}</span>
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-ink-700">
                        {serviceTime !== '0.0' ? `${serviceTime} hrs` : '0.0 hrs'}
                      </TableCell>
                      <TableCell className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-ink-700">
                        {responseTime !== '0.0' ? `${responseTime} hrs` : '0.0 hrs'}
                      </TableCell>
                    </TableRow>
                  )
                })}

                {!currentTable.data.length && (
                  <TableRow>
                    <TableCell colSpan={9} className="px-4 py-8 text-center text-sm text-ink-500">
                      No ticket statistics available for this selection.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>

              {currentTable.data.length > 0 && !isAgent && (
                <TableFooter className="border-t-2 border-line bg-paper/80 font-semibold text-ink-800">
                  <TableRow>
                    <TableCell className="px-4 py-3">Total / Average</TableCell>
                    <TableCell className="px-3 py-3 text-right tabular-nums">{totals[0]}</TableCell>
                    <TableCell className="px-3 py-3 text-right tabular-nums">{totals[1]}</TableCell>
                    <TableCell className="px-3 py-3 text-right tabular-nums text-rose-600">{totals[2]}</TableCell>
                    <TableCell className="px-3 py-3 text-right tabular-nums">{totals[3]}</TableCell>
                    <TableCell className="px-3 py-3 text-right tabular-nums">{totals[4]}</TableCell>
                    <TableCell className="px-3 py-3 text-right tabular-nums">{totals[5]}</TableCell>
                    <TableCell className="px-3 py-3 text-right font-mono text-xs tabular-nums">{totals[6]} hrs</TableCell>
                    <TableCell className="px-4 py-3 text-right font-mono text-xs tabular-nums">{totals[7]} hrs</TableCell>
                  </TableRow>
                </TableFooter>
              )}
            </Table>

          {/* Export Button */}
          <div className="flex items-center justify-between pt-1">
            <Button variant="outline"
              type="button"
              onClick={handleExport}
              disabled={exporting}
              className={`${btnGhost} inline-flex items-center gap-2 text-xs font-semibold tracking-wide`}
            >
              <svg className="h-4 w-4 text-ink-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth="2"
                  d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4"
                />
              </svg>
              {exporting ? 'Exporting CSV…' : 'Export'}
            </Button>
            <span className="text-xs text-ink-400">
              {isAgent
                ? 'Download CSV report of your statistics'
                : `Download CSV report for ${effectiveTab === 'dept' ? 'Departments' : effectiveTab === 'topic' ? 'Topics' : 'Agents'}`}
            </span>
          </div>
        </section>
      </Card>
    </div>
  )
}

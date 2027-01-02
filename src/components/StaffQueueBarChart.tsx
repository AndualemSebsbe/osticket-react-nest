import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  XAxis,
  YAxis,
} from 'recharts'
import type { StaffQueueBreakdown } from '../lib/api'
import { Button } from './ui/button'
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from './ui/chart'
import { PaginationBar } from './ui/pagination'
import { ScrollArea } from './ui/scroll-area'

/**
 * StaffQueueBarChart
 *
 * Grouped (clustered) bar chart rendered with the shadcn chart primitives
 * (ChartContainer / ChartTooltip) on top of Recharts, used beneath the Staff
 * Report table:
 *   - X axis: one category per staff member
 *   - Y axis: number of tickets
 *   - Each ticket queue is its own bar inside every staff group.
 *
 * Queue memberships overlap by design (e.g. an overdue ticket is also open),
 * which is why bars are grouped side-by-side rather than stacked.
 *
 * The chart scrolls horizontally when there are more staff than fit
 * comfortably and clicking a staff group focuses that staff in the table.
 */

const CHART_HEIGHT = 360
/** Maximum number of staff shown per chart page. */
const STAFF_PER_PAGE = 10
/** Minimum horizontal space reserved for each staff category. */
const STAFF_SLOT = 92
const CHART_MIN_WIDTH = 640

const QUEUE_COLORS: Record<string, string> = {
  open: '#2563eb', // blue
  assigned: '#9333ea', // purple
  pending: '#d97706', // amber
  overdue: '#dc2626', // red
  closed: '#16a34a', // green
  reopened: '#0d9488', // teal
}

const FALLBACK_COLORS = ['#0891b2', '#ca8a04', '#e11d48', '#4f46e5', '#65a30d', '#ea580c']

function colorForQueue(id: string, index: number): string {
  return QUEUE_COLORS[id] || FALLBACK_COLORS[index % FALLBACK_COLORS.length]
}

function shortName(name: string, maxLength = 14): string {
  const clean = name.trim()
  if (clean.length <= maxLength) return clean
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`
}

export interface StaffQueueBarChartProps {
  data: StaffQueueBreakdown
  selectedStaffId?: string | null
  /** When provided, clicking a staff group toggles focus on that staff. */
  onSelectStaff?: (staffId: string) => void
  /** Optional controlled current page (1-indexed) to sync with the report table. */
  page?: number
  /** Optional callback fired when pagination changes in the chart. */
  onPageChange?: (page: number) => void
  /** Maximum number of staff shown per page. Defaults to 10. */
  pageSize?: number
}

type StaffChartRow = {
  id: string
  name: string
  total: number
  [queueId: string]: string | number
}

export function StaffQueueBarChart({
  data,
  selectedStaffId = null,
  onSelectStaff,
  page: controlledPage,
  onPageChange,
  pageSize = STAFF_PER_PAGE,
}: StaffQueueBarChartProps) {
  const [hiddenQueues, setHiddenQueues] = useState<Record<string, boolean>>({})
  const [internalPage, setInternalPage] = useState(1)
  // Cursor position in viewport coordinates, used to place the portaled
  // tooltip outside of the horizontally scrollable chart container.
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null)

  const allQueues = data.queues
  const staff = data.staff
  const isControlled = controlledPage !== undefined && onPageChange !== undefined
  const totalPages = Math.max(1, Math.ceil(staff.length / pageSize))
  const currentPage = Math.min(Math.max(1, isControlled ? controlledPage : internalPage), totalPages)

  const handlePageChange = (nextPage: number) => {
    const clamped = Math.min(Math.max(1, nextPage), totalPages)
    if (isControlled) {
      onPageChange(clamped)
    } else {
      setInternalPage(clamped)
    }
  }

  // Keep the internal page within bounds when filters narrow the staff list.
  useEffect(() => {
    if (isControlled) return
    setInternalPage((prev) => (prev > totalPages ? totalPages : prev))
  }, [isControlled, totalPages])

  // Jump to the page containing the selected staff member when focused from the table.
  useEffect(() => {
    if (isControlled) return
    if (!selectedStaffId || staff.length <= pageSize) return
    const index = staff.findIndex((person) => person.id === selectedStaffId)
    if (index === -1) return
    const targetPage = Math.floor(index / pageSize) + 1
    setInternalPage(targetPage)
  }, [isControlled, selectedStaffId, staff, pageSize])

  const pagedStaff = useMemo(() => {
    if (staff.length <= pageSize) return staff
    const start = (currentPage - 1) * pageSize
    return staff.slice(start, start + pageSize)
  }, [staff, currentPage, pageSize])

  const colorById = useMemo(() => {
    const map: Record<string, string> = {}
    allQueues.forEach((queue, index) => {
      map[queue.id] = colorForQueue(queue.id, index)
    })
    return map
  }, [allQueues])

  const chartConfig = useMemo<ChartConfig>(() => {
    const config: ChartConfig = {}
    allQueues.forEach((queue, index) => {
      config[queue.id] = {
        label: queue.title,
        color: colorForQueue(queue.id, index),
      }
    })
    return config
  }, [allQueues])

  const visibleQueues = useMemo(
    () => allQueues.filter((queue) => hiddenQueues[queue.id] !== true),
    [allQueues, hiddenQueues],
  )

  const seriesTotals = useMemo(() => {
    const totals: Record<string, number> = {}
    for (const queue of allQueues) {
      totals[queue.id] = staff.reduce(
        (sum, person) => sum + (Number(person.counts[queue.id]) || 0),
        0,
      )
    }
    return totals
  }, [allQueues, staff])

  const personById = useMemo(
    () => new Map(staff.map((person) => [person.id, person] as const)),
    [staff],
  )

  const chartData = useMemo<StaffChartRow[]>(
    () =>
      pagedStaff.map((person) => {
        const row: StaffChartRow = {
          id: person.id,
          name: person.name,
          total: person.total,
        }
        for (const queue of allQueues) {
          row[queue.id] = Number(person.counts[queue.id]) || 0
        }
        return row
      }),
    [pagedStaff, allQueues],
  )

  const hasVisibleTickets = useMemo(
    () =>
      pagedStaff.some((person) =>
        visibleQueues.some(
          (queue) => (Number(person.counts[queue.id]) || 0) > 0,
        ),
      ),
    [pagedStaff, visibleQueues],
  )

  const chartMinWidth = Math.max(
    CHART_MIN_WIDTH,
    72 + pagedStaff.length * STAFF_SLOT,
  )

  function toggleQueue(queueId: string) {
    setHiddenQueues((current) => ({ ...current, [queueId]: current[queueId] !== true }))
  }

  function handleChartClick(state: { activeLabel?: string | number }) {
    if (!onSelectStaff) return
    const staffId = state.activeLabel
    if (staffId === undefined || staffId === null || staffId === '') return
    onSelectStaff(String(staffId))
  }

  // The tooltip is portaled to <body> so the horizontal scroll container can
  // never clip it. Recharts skips its own positioning for portaled tooltips,
  // so position the wrapper next to the cursor and keep it inside the viewport.
  const tooltipWrapperStyle: CSSProperties = (() => {
    if (typeof window === 'undefined' || !pointer) {
      return { position: 'fixed', left: 8, top: 8, zIndex: 80, pointerEvents: 'none' }
    }
    const estimatedWidth = 236
    const estimatedHeight = 196
    const gap = 14
    const left = Math.max(
      8,
      pointer.x + gap + estimatedWidth > window.innerWidth - 8
        ? pointer.x - gap - estimatedWidth
        : pointer.x + gap,
    )
    const top = Math.min(
      Math.max(pointer.y - estimatedHeight / 2, 8),
      Math.max(8, window.innerHeight - estimatedHeight - 8),
    )
    return {
      position: 'fixed',
      left,
      top,
      maxWidth: 'calc(100vw - 16px)',
      zIndex: 80,
      pointerEvents: 'none',
    }
  })()

  return (
    <section
      aria-labelledby="staff-queue-chart-heading"
      className="space-y-3 border-t border-line pt-5"
    >
      {/* Heading */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h4
            id="staff-queue-chart-heading"
            className="flex flex-wrap items-center gap-2 text-sm font-bold text-ink-800 dark:text-white"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              aria-hidden="true"
              className="text-ink-500 dark:text-slate-400"
            >
              <path
                d="M3 4v16h18"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="7" y="13" width="3" height="6" rx="1" fill="currentColor" />
              <rect x="12" y="9" width="3" height="10" rx="1" fill="currentColor" />
              <rect x="17" y="6" width="3" height="13" rx="1" fill="currentColor" />
            </svg>
            Staff Ticket Queues
            <span className="rounded-full bg-blue-50 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-blue-700 dark:bg-blue-500/15 dark:text-blue-300">
              Live
            </span>
          </h4>
          <p className="text-xs text-ink-500 dark:text-slate-400">
            Current workload ticket queue counts per staff member, matching the
            dashboard Current Workload rules. Click a staff group to focus the report.
          </p>
        </div>
        <span className="rounded-lg bg-paper px-2.5 py-1 text-[11px] font-semibold text-ink-500 ring-1 ring-line dark:bg-slate-900/60 dark:text-slate-400 dark:ring-slate-800">
          {staff.length} staff · {allQueues.length} queues
        </span>
      </div>

      {staff.length === 0 ? (
        <div className="flex h-48 items-center justify-center rounded-xl border border-dashed border-line text-sm text-ink-500 dark:border-slate-800 dark:text-slate-400">
          No staff data available for the current filters.
        </div>
      ) : (
        <>
          {/* Legend / queue toggles */}
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Queue series">
            {allQueues.map((queue, index) => {
              const active = hiddenQueues[queue.id] !== true
              const color = colorForQueue(queue.id, index)
              return (
                <Button
                  key={queue.id}
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-pressed={active}
                  onClick={() => toggleQueue(queue.id)}
                  className={`h-auto gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition ${
                    active
                      ? 'border-line bg-surface text-ink-800 shadow-sm hover:bg-surface dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'
                      : 'border-transparent bg-paper text-ink-400 line-through opacity-60 hover:bg-paper dark:bg-slate-900/40 dark:text-slate-500'
                  }`}
                >
                  <span
                    className="h-2.5 w-2.5 shrink-0 rounded-sm"
                    style={{ backgroundColor: active ? color : '#cbd5e1' }}
                  />
                  {queue.title}
                  <span className="font-semibold text-ink-500 dark:text-slate-400">
                    {seriesTotals[queue.id] || 0}
                  </span>
                </Button>
              )
            })}
          </div>

          {visibleQueues.length === 0 ? (
            <div className="flex h-64 items-center justify-center rounded-xl border border-line bg-surface text-sm text-ink-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
              All queue series are hidden — enable a queue in the legend above.
            </div>
          ) : !hasVisibleTickets ? (
            <div className="flex h-64 items-center justify-center rounded-xl border border-line bg-surface text-sm text-ink-500 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
              No tickets currently in these queues for the listed staff.
            </div>
          ) : (
            <ScrollArea
              orientation="horizontal"
              className="rounded-xl border border-line bg-surface dark:border-slate-800 dark:bg-slate-900/30"
              viewportClassName="p-2"
            >
              <ChartContainer
                config={chartConfig}
                style={{ minWidth: chartMinWidth, height: CHART_HEIGHT }}
                className="aspect-auto w-full text-ink-500 dark:text-slate-400"
                aria-label="Bar chart of ticket queue counts per staff member"
                role="img"
              >
                <BarChart
                  data={chartData}
                  margin={{ top: 12, right: 12, bottom: 0, left: 0 }}
                  barCategoryGap="28%"
                  barGap={3}
                  onClick={handleChartClick}
                  onMouseMove={(_state, event) =>
                    setPointer({ x: event.clientX, y: event.clientY })
                  }
                  onMouseLeave={() => setPointer(null)}
                  style={{ cursor: onSelectStaff ? 'pointer' : 'default' }}
                >
                  <CartesianGrid vertical={false} strokeDasharray="3 3" />
                  <XAxis
                    dataKey="id"
                    tickLine={false}
                    axisLine={false}
                    tickMargin={10}
                    height={38}
                    interval={0}
                    tick={{ fontSize: 11, fill: 'currentColor' }}
                    tickFormatter={(value) => {
                      const person = personById.get(String(value))
                      return shortName(person?.name ?? String(value))
                    }}
                  />
                  <YAxis
                    width={40}
                    tickLine={false}
                    axisLine={false}
                    tickMargin={8}
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: 'currentColor' }}
                  />
                  <ChartTooltip
                    portal={document.body}
                    wrapperStyle={tooltipWrapperStyle}
                    cursor={{ fill: 'rgba(100, 116, 139, 0.10)' }}
                    content={
                      <ChartTooltipContent
                        labelFormatter={(value) => {
                          const person = personById.get(String(value))
                          return (
                            <span className="flex w-full items-center justify-between gap-4">
                              <span className="truncate">
                                {person?.name ?? String(value)}
                              </span>
                              {person ? (
                                <span className="shrink-0 font-mono text-[10px] font-normal text-ink-400 dark:text-slate-500">
                                  {person.total} total
                                </span>
                              ) : null}
                            </span>
                          )
                        }}
                      />
                    }
                  />
                  {allQueues.map((queue) => {
                    const color = colorById[queue.id]
                    return (
                      <Bar
                        key={queue.id}
                        dataKey={queue.id}
                        name={queue.title}
                        fill={color}
                        hide={hiddenQueues[queue.id] === true}
                        radius={[3, 3, 0, 0]}
                        maxBarSize={22}
                      >
                        {chartData.map((row) => {
                          const dimmed =
                            Boolean(selectedStaffId) &&
                            selectedStaffId !== row.id
                          return (
                            <Cell
                              key={row.id}
                              fill={color}
                              fillOpacity={dimmed ? 0.35 : 1}
                            />
                          )
                        })}
                      </Bar>
                    )
                  })}
                </BarChart>
              </ChartContainer>
            </ScrollArea>
          )}

          <PaginationBar
            page={currentPage}
            totalPages={totalPages}
            onPageChange={handlePageChange}
            totalItems={staff.length}
            pageSize={pageSize}
            itemNoun="staff"
            ariaLabel="Staff queue chart pagination"
            className="pt-1"
          />
        </>
      )}
    </section>
  )
}

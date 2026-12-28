import { useRef, useState, type MouseEvent } from 'react'
import type { DashboardPlotData } from '../lib/api'
import { Button } from './ui/button'

export const EVENT_COLORS: Record<string, string> = {
  Open: '#2563eb', // blue
  Created: '#2563eb', // blue
  Closed: '#16a34a', // green
  Reopened: '#d97706', // amber
  Assigned: '#9333ea', // purple
  Overdue: '#dc2626', // red
  Transferred: '#0d9488', // teal
}

export function ActivityChart({
  plots,
  visibleSeries,
  onToggleSeries,
  granularity = 'day',
}: {
  plots: DashboardPlotData
  visibleSeries: Record<string, boolean>
  onToggleSeries: (event: string) => void
  granularity?: 'hour' | 'day'
}) {
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)
  const svgRef = useRef<SVGSVGElement | null>(null)

  const { times, events, plots: seriesData } = plots
  const n = times.length

  const allVals = events.flatMap((e) => (visibleSeries[e] !== false ? seriesData[e] || [] : []))
  const maxVal = Math.max(5, ...allVals)

  const width = 800
  const height = 260
  const padding = { top: 20, right: 30, bottom: 40, left: 45 }
  const chartW = width - padding.left - padding.right
  const chartH = height - padding.top - padding.bottom

  const getX = (idx: number) => {
    if (n <= 1) return padding.left + chartW / 2
    return padding.left + (idx / (n - 1)) * chartW
  }

  const getY = (val: number) => {
    return padding.top + chartH - (val / maxVal) * chartH
  }

  const yTicks = [0, Math.round(maxVal / 4), Math.round(maxVal / 2), Math.round((3 * maxVal) / 4), maxVal]
  const uniqueYTicks = Array.from(new Set(yTicks)).sort((a, b) => a - b)

  const step = Math.max(1, Math.ceil(n / 7))
  const xLabels = times
    .map((t, i) => ({
      text: granularity === 'hour' ? t : t.length >= 10 ? t.slice(5) : t,
      full: t,
      idx: i,
    }))
    .filter((_, i) => i === 0 || i === n - 1 || i % step === 0)

  const handleMouseMove = (e: MouseEvent<SVGSVGElement>) => {
    if (!svgRef.current || n <= 0) return
    const rect = svgRef.current.getBoundingClientRect()
    const svgX = ((e.clientX - rect.left) / rect.width) * width
    const plotX = svgX - padding.left
    const ratio = Math.max(0, Math.min(1, plotX / chartW))
    const index = Math.round(ratio * (n - 1))
    setHoverIndex(index)
  }

  return (
    <div className="space-y-3">
      {/* Legend */}
      <div className="flex flex-wrap items-center justify-end gap-2 text-xs font-medium" id="line-chart-legend">
        {events.map((e) => {
          const color = EVENT_COLORS[e] || '#64748b'
          const isVisible = visibleSeries[e] !== false
          const total = plots.totals[e] ?? 0
          return (
            <Button
              key={e}
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => onToggleSeries(e)}
              className={`inline-flex h-auto items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                isVisible
                  ? 'border border-line bg-surface text-ink-800 shadow-sm hover:bg-surface'
                  : 'bg-paper text-ink-400 line-through opacity-60 hover:bg-paper'
              }`}
            >
              <span
                className="h-2.5 w-2.5 rounded-full"
                style={{ backgroundColor: isVisible ? color : '#cbd5e1' }}
              />
              <span>{e}</span>
              <span className="font-semibold text-ink-500">({total})</span>
            </Button>
          )
        })}
      </div>

      {/* SVG Chart */}
      <div className="relative overflow-hidden rounded-xl border border-line bg-surface p-2">
        <svg
          ref={svgRef}
          viewBox={`0 0 ${width} ${height}`}
          className="h-auto w-full select-none"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIndex(null)}
        >
          {/* Grid lines */}
          {uniqueYTicks.map((tick) => {
            const y = getY(tick)
            return (
              <g key={tick} className="text-slate-300 dark:text-slate-700">
                <line
                  x1={padding.left}
                  y1={y}
                  x2={padding.left + chartW}
                  y2={y}
                  stroke="currentColor"
                  strokeDasharray="3 3"
                  strokeWidth="1"
                />
                <text
                  x={padding.left - 8}
                  y={y + 3}
                  textAnchor="end"
                  className="fill-slate-400 text-[10px] font-mono"
                >
                  {tick}
                </text>
              </g>
            )
          })}

          {/* X axis line */}
          <line
            x1={padding.left}
            y1={padding.top + chartH}
            x2={padding.left + chartW}
            y2={padding.top + chartH}
            stroke="#94a3b8"
            strokeWidth="1"
          />

          {/* X axis labels */}
          {xLabels.map((item) => (
            <text
              key={item.idx}
              x={getX(item.idx)}
              y={padding.top + chartH + 18}
              textAnchor="middle"
              className="fill-slate-500 text-[11px]"
            >
              {item.text}
            </text>
          ))}

          {/* Event series lines and points */}
          {events.map((e) => {
            if (visibleSeries[e] === false) return null
            const color = EVENT_COLORS[e] || '#64748b'
            const data = seriesData[e] || []

            const points = data.map((val, idx) => `${getX(idx)},${getY(val)}`).join(' ')

            return (
              <g key={e}>
                <polyline
                  fill="none"
                  stroke={color}
                  strokeWidth="2.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  points={points}
                />
                {data.map((val, idx) => {
                  if (val === 0 && n > 15 && idx !== hoverIndex) return null
                  const cx = getX(idx)
                  const cy = getY(val)
                  const isHovered = hoverIndex === idx
                  return (
                    <circle
                      key={idx}
                      cx={cx}
                      cy={cy}
                      r={isHovered ? 5.5 : val > 0 ? 3.5 : 2}
                      fill="#ffffff"
                      stroke={color}
                      strokeWidth={isHovered ? 3 : 2}
                    />
                  )
                })}
              </g>
            )
          })}

          {/* Hover indicator vertical line */}
          {hoverIndex !== null && (
            <line
              x1={getX(hoverIndex)}
              y1={padding.top}
              x2={getX(hoverIndex)}
              y2={padding.top + chartH}
              stroke="#64748b"
              strokeDasharray="2 2"
              strokeWidth="1.5"
            />
          )}
        </svg>

        {/* Hover Tooltip Popup */}
        {hoverIndex !== null && (
          <div
            className="pointer-events-none absolute z-20 rounded-xl bg-slate-900/95 px-3 py-2 text-xs text-white shadow-xl backdrop-blur-sm"
            style={{
              left: `${Math.min(85, Math.max(15, (getX(hoverIndex) / width) * 100))}%`,
              top: '15px',
              transform: 'translateX(-50%)',
            }}
          >
            <div className="mb-1 border-b border-slate-700 pb-1 font-semibold text-slate-300">
              {times[hoverIndex]}
            </div>
            <div className="grid grid-cols-2 gap-x-3 gap-y-0.5">
              {events.map((e) => {
                if (visibleSeries[e] === false) return null
                const color = EVENT_COLORS[e] || '#64748b'
                const count = seriesData[e]?.[hoverIndex] || 0
                return (
                  <div key={e} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-slate-300">
                      <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} />
                      {e}:
                    </span>
                    <span className="font-mono font-bold text-white">{count}</span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}

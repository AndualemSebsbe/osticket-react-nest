import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Building2,
  CalendarDays,
  Download,
  RefreshCw,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react'
import { ActivityChart } from './ActivityChart'
import { UserAvatar } from './UserAvatar'
import { Card, btnGhost, inputClass } from './ui'
import { useAuth } from '../context/AuthContext'
import {
  downloadAgentReportExport,
  getAgentReport,
  type AgentReportParams,
  type AgentReportPerson,
  type AgentReportPreset,
  type AgentReportResponse,
} from '../lib/api'
import { isSuperAdminRole } from '../lib/roles'

function daysAgoYMD(days: number) {
  const d = new Date()
  d.setDate(d.getDate() - days)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

function todayYMD() {
  return daysAgoYMD(0)
}

function RoleBadge({ role }: { role: AgentReportPerson['role'] }) {
  if (role === 'superadmin') {
    return (
      <span className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800 dark:bg-violet-500/20 dark:text-violet-200">
        Superadmin
      </span>
    )
  }
  if (role === 'admin') {
    return (
      <span className="inline-flex items-center rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 dark:bg-brand-500/20 dark:text-brand-200">
        Admin
      </span>
    )
  }
  return (
    <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
      Agent
    </span>
  )
}

const PRESET_OPTIONS: Array<{ id: AgentReportPreset; label: string }> = [
  { id: 'today', label: 'That Day' },
  { id: 'week', label: 'One Week' },
  { id: 'month', label: 'One Month' },
  { id: 'custom', label: 'Custom' },
]

export function AgentReportsPanel() {
  const { user } = useAuth()
  const isSuperAdmin = isSuperAdminRole(user?.role)

  const [preset, setPreset] = useState<AgentReportPreset>('week')
  const [startDate, setStartDate] = useState<string>(() => daysAgoYMD(6))
  const [endDate, setEndDate] = useState<string>(todayYMD)
  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0)
  const [allDirectory, setAllDirectory] = useState<AgentReportPerson[]>([])
  const [deptId, setDeptId] = useState('')
  const [roleFilter, setRoleFilter] = useState<'all' | 'admin' | 'agent'>('all')
  const [selectedStaffId, setSelectedStaffId] = useState<string>('')

  const searchBoxRef = useRef<HTMLDivElement | null>(null)
  const searchInputRef = useRef<HTMLInputElement | null>(null)
  const debounceTimerRef = useRef<number | null>(null)

  const [report, setReport] = useState<AgentReportResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')

  const [visibleSeries, setVisibleSeries] = useState<Record<string, boolean>>({
    Created: true,
    Closed: true,
    Reopened: true,
    Assigned: true,
    Overdue: true,
    Transferred: true,
  })

  // Close suggestion dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (searchBoxRef.current && !searchBoxRef.current.contains(e.target as Node)) {
        setDropdownOpen(false)
      }
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => {
      document.removeEventListener('mousedown', handleClickOutside)
      if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current)
    }
  }, [])

  function handleSearchInputChange(value: string) {
    setSearchInput(value)
    setActiveSuggestionIdx(0)
    setDropdownOpen(true)
    setSelectedStaffId('')
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current)
    debounceTimerRef.current = window.setTimeout(() => {
      setDebouncedQuery(value.trim())
    }, 250)
  }

  function handleSelectSuggestion(person: AgentReportPerson) {
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current)
    setSearchInput(person.name)
    setDebouncedQuery(person.name)
    setSelectedStaffId(person.id)
    setDropdownOpen(false)
    setActiveSuggestionIdx(0)
  }

  function handleClearSearch() {
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current)
    setSearchInput('')
    setDebouncedQuery('')
    setSelectedStaffId('')
    setActiveSuggestionIdx(0)
    searchInputRef.current?.focus()
    setDropdownOpen(true)
  }

  // Keep a client-side directory of staff matching current scope for instant popup filtering
  const availableDirectory = useMemo(() => {
    if (allDirectory.length > 0) return allDirectory
    if (!report) return []
    const merged = new Map<string, AgentReportPerson>()
    for (const p of report.deptAdmins) merged.set(p.id, p)
    for (const p of report.staff) merged.set(p.id, p)
    return Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name))
  }, [allDirectory, report])

  const suggestions = useMemo(() => {
    const q = searchInput.trim().toLowerCase()
    return availableDirectory.filter((p) => {
      if (isSuperAdmin && deptId && p.deptId !== deptId) return false
      if (isSuperAdmin && roleFilter === 'admin' && p.role === 'agent') return false
      if (isSuperAdmin && roleFilter === 'agent' && p.role !== 'agent') return false
      if (!q) return true
      return (
        p.name.toLowerCase().includes(q) ||
        p.username.toLowerCase().includes(q) ||
        p.email.toLowerCase().includes(q) ||
        p.deptName.toLowerCase().includes(q)
      )
    })
  }, [availableDirectory, searchInput, isSuperAdmin, deptId, roleFilter])

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!dropdownOpen) {
        setDropdownOpen(true)
        setActiveSuggestionIdx(0)
      } else if (suggestions.length > 0) {
        setActiveSuggestionIdx((idx) => (idx + 1) % suggestions.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (dropdownOpen && suggestions.length > 0) {
        setActiveSuggestionIdx((idx) => (idx - 1 + suggestions.length) % suggestions.length)
      }
    } else if (e.key === 'Enter') {
      if (dropdownOpen && suggestions[activeSuggestionIdx]) {
        e.preventDefault()
        handleSelectSuggestion(suggestions[activeSuggestionIdx])
      }
    } else if (e.key === 'Escape') {
      setDropdownOpen(false)
    }
  }

  const queryParams = useMemo<AgentReportParams>(() => {
    const params: AgentReportParams = { preset }
    if (preset === 'today') {
      params.start = startDate
      params.end = startDate
    } else {
      params.start = startDate
      params.end = endDate
    }
    if (debouncedQuery) params.q = debouncedQuery
    if (isSuperAdmin && deptId) params.deptId = deptId
    if (isSuperAdmin && roleFilter !== 'all') params.role = roleFilter
    if (selectedStaffId) params.staffId = selectedStaffId
    return params
  }, [preset, startDate, endDate, debouncedQuery, isSuperAdmin, deptId, roleFilter, selectedStaffId])

  const loadReport = useCallback(async (params: AgentReportParams) => {
    try {
      setRefreshing(true)
      setError('')
      const data = await getAgentReport(params)
      setReport(data)
      if (!params.q && (!isSuperAdmin || (!params.deptId && (!params.role || params.role === 'all')))) {
        const merged = new Map<string, AgentReportPerson>()
        for (const p of data.deptAdmins) merged.set(p.id, p)
        for (const p of data.staff) merged.set(p.id, p)
        setAllDirectory(Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name)))
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agent report.')
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [isSuperAdmin])

  useEffect(() => {
    void loadReport(queryParams)
  }, [loadReport, queryParams])

  function handlePresetChange(next: AgentReportPreset) {
    setPreset(next)
    if (next === 'today') {
      const t = todayYMD()
      setStartDate(t)
      setEndDate(t)
    } else if (next === 'week') {
      setStartDate(daysAgoYMD(6))
      setEndDate(todayYMD())
    } else if (next === 'month') {
      setStartDate(daysAgoYMD(29))
      setEndDate(todayYMD())
    } else if (next === 'custom' && report?.timeframe) {
      setStartDate(report.timeframe.startDateInput)
      setEndDate(report.timeframe.endDateInput)
    }
  }

  function handleStartDateChange(val: string) {
    setStartDate(val)
    if (preset === 'today') {
      setEndDate(val)
    } else {
      setPreset('custom')
      if (endDate && val > endDate) setEndDate(val)
    }
  }

  function handleEndDateChange(val: string) {
    setEndDate(val)
    setPreset('custom')
    if (startDate && val < startDate) setStartDate(val)
  }

  function handleDeptChange(nextDeptId: string) {
    setDeptId(nextDeptId)
    setSelectedStaffId('')
  }

  function handleToggleSelectPerson(person: AgentReportPerson) {
    setSelectedStaffId((current) => (current === person.id ? '' : person.id))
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
      await downloadAgentReportExport(queryParams)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not export report.')
    } finally {
      setExporting(false)
    }
  }

  const selectedPerson = useMemo(() => {
    if (!report?.selectedStaffId) return null
    return (
      report.staff.find((p) => p.id === report.selectedStaffId) ||
      report.deptAdmins.find((p) => p.id === report.selectedStaffId) ||
      null
    )
  }, [report])

  const summary = report?.summary || {
    totalStaff: 0,
    openInPeriod: 0,
    pendingInPeriod: 0,
    openedInPeriod: 0,
    assignedInPeriod: 0,
    closedInPeriod: 0,
    reopenedInPeriod: 0,
    overdueInPeriod: 0,
    deletedInPeriod: 0,
    liveOpen: 0,
    livePending: 0,
    liveOverdue: 0,
  }

  const showRoleCol = isSuperAdmin
  const showDeptCol = isSuperAdmin && !deptId

  const avgServiceAll = useMemo(() => {
    if (!report?.staff.length) return '0.0'
    const vals = report.staff.map((p) => Number(p.avgServiceHours)).filter((v) => v > 0)
    return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '0.0'
  }, [report])

  const avgResponseAll = useMemo(() => {
    if (!report?.staff.length) return '0.0'
    const vals = report.staff.map((p) => Number(p.avgResponseHours)).filter((v) => v > 0)
    return vals.length ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1) : '0.0'
  }, [report])

  return (
    <Card className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-ink-900 dark:text-white">
              {isSuperAdmin ? 'Department & Staff Ticket Reports' : 'My Department Agent Reports'}
            </h2>
            {!isSuperAdmin && report?.currentDept ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-semibold text-brand-700 dark:bg-brand-500/20 dark:text-brand-200">
                <Building2 className="h-3.5 w-3.5" />
                {report.currentDept.name}
              </span>
            ) : null}
          </div>
          <p className="text-sm text-ink-600">
            {isSuperAdmin
              ? 'Select a department to inspect its administrators, or search every admin and agent across the system by timeline.'
              : 'Search agents in your department and pick a day, week, month, or custom timeline to review open and handled tickets.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadReport(queryParams)}
            disabled={refreshing}
            className={`${btnGhost} inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold`}
          >
            <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={() => void handleExport()}
            disabled={exporting || loading}
            className={`${btnGhost} inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold`}
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? 'Exporting…' : 'Export CSV'}
          </button>
        </div>
      </div>

      {/* Controls */}
      <div className="space-y-3 rounded-xl border border-line bg-paper/60 p-3.5 dark:bg-slate-900/40">
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-12">
          {/* Search input with live autocomplete dropdown */}
          <div ref={searchBoxRef} className={isSuperAdmin ? 'xl:col-span-4' : 'xl:col-span-5'}>
            <label
              htmlFor="agent-report-search"
              className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-ink-500"
            >
              {isSuperAdmin ? 'Search admin or agent' : 'Search agent name'}
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
              <input
                ref={searchInputRef}
                id="agent-report-search"
                name="staff_directory_lookup"
                type="text"
                role="combobox"
                aria-expanded={dropdownOpen}
                aria-controls="agent-report-suggestions"
                aria-autocomplete="list"
                autoComplete="new-password"
                data-lpignore="true"
                data-1p-ignore="true"
                spellCheck={false}
                value={searchInput}
                onFocus={() => setDropdownOpen(true)}
                onClick={() => setDropdownOpen(true)}
                onKeyDown={handleSearchKeyDown}
                onChange={(e) => handleSearchInputChange(e.target.value)}
                placeholder={isSuperAdmin ? 'Click to list or type name…' : 'Click to list or type agent name…'}
                className={`${inputClass} pl-9 pr-8 text-sm`}
              />
              {searchInput ? (
                <button
                  type="button"
                  aria-label="Clear search"
                  onClick={handleClearSearch}
                  className="absolute right-2 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded-md text-ink-400 hover:bg-paper hover:text-ink-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}

              {dropdownOpen ? (
                <div
                  id="agent-report-suggestions"
                  role="listbox"
                  aria-label={isSuperAdmin ? 'Admins and agents' : 'Agents'}
                  className="absolute left-0 right-0 top-full z-50 mt-1.5 max-h-72 overflow-y-auto rounded-xl border border-line bg-surface p-1 shadow-2xl"
                >
                  <div className="flex items-center justify-between border-b border-line/60 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500">
                    <span>
                      {isSuperAdmin
                        ? deptId
                          ? 'Admins & agents in department'
                          : 'All admins & agents'
                        : 'Agents in your department'}
                    </span>
                    <span className="tabular-nums">{suggestions.length}</span>
                  </div>
                  {suggestions.length > 0 ? (
                    suggestions.map((person, idx) => {
                      const highlighted = idx === activeSuggestionIdx
                      const selected = selectedStaffId === person.id
                      return (
                        <button
                          key={person.id}
                          type="button"
                          role="option"
                          aria-selected={selected || highlighted}
                          onMouseEnter={() => setActiveSuggestionIdx(idx)}
                          onMouseDown={(e) => {
                            // Prevent input blur before selection runs
                            e.preventDefault()
                            handleSelectSuggestion(person)
                          }}
                          className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            highlighted
                              ? 'bg-brand-50 text-brand-900 dark:bg-brand-500/20 dark:text-white'
                              : selected
                                ? 'bg-paper text-ink-900 dark:bg-slate-800 dark:text-white'
                                : 'text-ink-800 hover:bg-paper dark:text-slate-200 dark:hover:bg-slate-800/70'
                          }`}
                        >
                          <UserAvatar name={person.name} avatar={person.avatar} size="sm" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-semibold">{person.name}</span>
                              {!person.active ? (
                                <span className="rounded bg-slate-200 px-1 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                  Disabled
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-xs text-ink-500">
                              {person.email || person.username}
                              {isSuperAdmin && !deptId ? ` · ${person.deptName}` : ''}
                            </p>
                          </div>
                          {isSuperAdmin ? <RoleBadge role={person.role} /> : null}
                        </button>
                      )
                    })
                  ) : (
                    <div className="px-3 py-4 text-center text-xs text-ink-500">
                      {loading && availableDirectory.length === 0
                        ? 'Loading staff list…'
                        : `No matching ${isSuperAdmin ? 'admins or agents' : 'agents'} found.`}
                    </div>
                  )}
                </div>
              ) : null}
            </div>
          </div>

          {/* Superadmin Department Picker */}
          {isSuperAdmin ? (
            <div className="xl:col-span-4">
              <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
                Department
              </label>
              <select
                value={deptId}
                onChange={(e) => handleDeptChange(e.target.value)}
                className={`${inputClass} text-sm`}
              >
                <option value="">All departments</option>
                {(report?.departments || []).map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.adminCount} admin{d.adminCount === 1 ? '' : 's'}, {d.agentCount} agent
                    {d.agentCount === 1 ? '' : 's'})
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {/* Timeline Preset Pills */}
          <div className={isSuperAdmin ? 'xl:col-span-4' : 'xl:col-span-7'}>
            <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              Timeline
            </span>
            <div className="flex flex-wrap gap-1.5">
              {PRESET_OPTIONS.map((opt) => {
                const active = preset === opt.id
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => handlePresetChange(opt.id)}
                    className={`min-h-10 rounded-xl px-3.5 text-xs font-semibold transition ${
                      active
                        ? 'bg-brand-600 text-white shadow-sm'
                        : 'border border-line bg-surface text-ink-700 hover:bg-paper'
                    }`}
                  >
                    {opt.label}
                  </button>
                )
              })}
            </div>
          </div>
        </div>

        {/* Date inputs & Superadmin Role filter */}
        <div className="flex flex-wrap items-end justify-between gap-3 border-t border-line/70 pt-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <span className="mb-1 flex items-center gap-1">
                <CalendarDays className="h-3.5 w-3.5" />
                From date
              </span>
              <input
                type="date"
                value={startDate}
                max={preset === 'today' ? undefined : endDate || undefined}
                onChange={(e) => handleStartDateChange(e.target.value)}
                className={`${inputClass} w-44 text-sm font-normal`}
              />
            </label>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <span className="mb-1 flex items-center gap-1">
                <CalendarDays className="h-3.5 w-3.5" />
                To date
              </span>
              <input
                type="date"
                value={preset === 'today' ? startDate : endDate}
                min={preset === 'today' ? undefined : startDate || undefined}
                onChange={(e) => handleEndDateChange(e.target.value)}
                className={`${inputClass} w-44 text-sm font-normal`}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isSuperAdmin ? (
              <div className="flex items-center gap-1 rounded-xl border border-line bg-surface p-1">
                {(
                  [
                    { id: 'all', label: 'All staff' },
                    { id: 'admin', label: 'Admins' },
                    { id: 'agent', label: 'Agents' },
                  ] as const
                ).map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setRoleFilter(item.id)
                      setSelectedStaffId('')
                    }}
                    className={`rounded-lg px-2.5 py-1 text-xs font-semibold transition ${
                      roleFilter === item.id
                        ? 'bg-brand-600 text-white'
                        : 'text-ink-600 hover:bg-paper'
                    }`}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ) : null}

            {report?.timeframe ? (
              <span className="text-xs font-medium text-ink-600">
                Range: <strong className="text-ink-800 dark:text-slate-200">{report.timeframe.displayRange}</strong>
              </span>
            ) : null}
          </div>
        </div>
      </div>

      {error ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
          {error}
        </div>
      ) : null}

      {/* Superadmin: Department Administrators strip */}
      {isSuperAdmin && report ? (
        <section aria-labelledby="dept-admins-heading" className="space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <h3 id="dept-admins-heading" className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-ink-500">
              <ShieldCheck className="h-4 w-4 text-brand-600" />
              {report.currentDept
                ? `Administrators in ${report.currentDept.name} (${report.deptAdmins.length})`
                : `All Administrators (${report.deptAdmins.length})`}
            </h3>
            {selectedPerson ? (
              <button
                type="button"
                onClick={() => setSelectedStaffId('')}
                className="text-xs font-semibold text-brand-600 hover:text-brand-700"
              >
                Clear focused person
              </button>
            ) : null}
          </div>
          {report.deptAdmins.length > 0 ? (
            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {report.deptAdmins.map((admin) => {
                const isSelected = selectedStaffId === admin.id
                return (
                  <button
                    key={admin.id}
                    type="button"
                    onClick={() => handleToggleSelectPerson(admin)}
                    className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${
                      isSelected
                        ? 'border-brand-500 bg-brand-50/70 ring-1 ring-brand-500 dark:bg-brand-500/15'
                        : 'border-line bg-surface hover:border-brand-400 hover:bg-paper/70'
                    }`}
                  >
                    <UserAvatar name={admin.name} avatar={admin.avatar} size="sm" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="truncate text-sm font-semibold text-ink-900 dark:text-white">
                          {admin.name}
                        </p>
                        <span
                          className={`h-2 w-2 shrink-0 rounded-full ${
                            admin.active ? 'bg-emerald-500' : 'bg-slate-400'
                          }`}
                          title={admin.active ? 'Active' : 'Disabled'}
                        />
                      </div>
                      <p className="truncate text-xs text-ink-500">{admin.email || admin.username}</p>
                      <div className="mt-1 flex flex-wrap items-center gap-1.5">
                        <RoleBadge role={admin.role} />
                        {!report.currentDept ? (
                          <span className="truncate text-[11px] text-ink-500">{admin.deptName}</span>
                        ) : null}
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="rounded-xl border border-dashed border-line px-4 py-3 text-xs text-ink-500">
              No administrators are assigned to {report.currentDept?.name || 'this department'}.
            </p>
          )}
        </section>
      ) : null}

      {/* KPI Summary Cards */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <div className="rounded-xl border border-line bg-surface p-3.5">
          <p className="flex items-center gap-1.5 text-xs font-medium text-ink-500">
            <UserCheck className="h-3.5 w-3.5 text-blue-600" />
            Open (in timeline)
          </p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-blue-700 dark:text-blue-400">
            {summary.openInPeriod}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">
            Live open now: <strong className="text-ink-700 dark:text-slate-300">{summary.liveOpen}</strong>
          </p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <p className="text-xs font-medium text-ink-500">Opened (events)</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-ink-900 dark:text-white">
            {summary.openedInPeriod}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">Created in selected range</p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <p className="text-xs font-medium text-ink-500">Assigned</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-purple-700 dark:text-purple-400">
            {summary.assignedInPeriod}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">Matched staff: {summary.totalStaff}</p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <p className="text-xs font-medium text-ink-500">Closed</p>
          <p className="mt-2 text-2xl font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {summary.closedInPeriod}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">Reopened: {summary.reopenedInPeriod}</p>
        </div>

        <div className="rounded-xl border border-line bg-surface p-3.5">
          <p className="text-xs font-medium text-ink-500">Overdue</p>
          <p className={`mt-2 text-2xl font-bold tabular-nums ${summary.overdueInPeriod > 0 ? 'text-rose-600' : 'text-ink-900 dark:text-white'}`}>
            {summary.overdueInPeriod}
          </p>
          <p className="mt-0.5 text-[11px] text-ink-500">
            Live overdue: <strong className={summary.liveOverdue > 0 ? 'text-rose-600' : 'text-ink-700 dark:text-slate-300'}>{summary.liveOverdue}</strong>
          </p>
        </div>
      </div>

      {/* Activity Timeline Chart */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-ink-800 dark:text-white">
              Ticket Activity Timeline
            </h3>
            {selectedPerson ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-2.5 py-0.5 text-xs font-semibold text-white">
                Focused: {selectedPerson.name}
                <button
                  type="button"
                  onClick={() => setSelectedStaffId('')}
                  aria-label="Show all matching staff"
                  className="rounded-full p-0.5 hover:bg-white/20"
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ) : (
              <span className="text-xs text-ink-500">
                Click any row below to inspect a single {isSuperAdmin ? 'person' : 'agent'}
              </span>
            )}
          </div>
          {report?.timeframe.granularity === 'hour' ? (
            <span className="text-xs font-medium text-ink-500">Hourly breakdown</span>
          ) : (
            <span className="text-xs font-medium text-ink-500">Daily breakdown</span>
          )}
        </div>

        {loading ? (
          <div className="flex h-56 items-center justify-center rounded-xl border border-line text-sm text-ink-500">
            Loading report timeline…
          </div>
        ) : report?.chart ? (
          <ActivityChart
            plots={report.chart}
            visibleSeries={visibleSeries}
            onToggleSeries={toggleSeries}
            granularity={report.timeframe.granularity}
          />
        ) : null}
      </section>

      {/* Staff Table */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-2 text-sm font-bold text-ink-800 dark:text-white">
            <Users className="h-4 w-4 text-ink-500" />
            {isSuperAdmin ? 'Staff Report' : 'Agents Report'} ({report?.staff.length || 0})
          </h3>
          {debouncedQuery ? (
            <span className="text-xs text-ink-500">
              Filtered by &ldquo;{debouncedQuery}&rdquo;
            </span>
          ) : null}
        </div>

        <div className="overflow-x-auto rounded-xl border border-line">
          <table className="w-full min-w-[960px] text-left text-sm">
            <thead className="border-b border-line bg-paper text-[11px] uppercase tracking-wide text-ink-600">
              <tr>
                <th className="px-4 py-3 font-semibold">Person</th>
                {showRoleCol ? <th className="px-3 py-3 font-semibold">Role</th> : null}
                {showDeptCol ? <th className="px-3 py-3 font-semibold">Department</th> : null}
                <th className="px-3 py-3 text-right font-semibold text-blue-700 dark:text-blue-400">
                  Open (Timeline)
                </th>
                <th className="px-3 py-3 text-right font-semibold">Live Open</th>
                <th className="px-3 py-3 text-right font-semibold">Pending</th>
                <th className="px-3 py-3 text-right font-semibold">Opened</th>
                <th className="px-3 py-3 text-right font-semibold">Assigned</th>
                <th className="px-3 py-3 text-right font-semibold">Closed</th>
                <th className="px-3 py-3 text-right font-semibold">Reopened</th>
                <th className="px-3 py-3 text-right font-semibold">Overdue</th>
                <th className="px-3 py-3 text-right font-semibold">Avg Service</th>
                <th className="px-4 py-3 text-right font-semibold">Avg Response</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading ? (
                <tr>
                  <td colSpan={13} className="px-4 py-8 text-center text-sm text-ink-500">
                    Loading agent ticket report…
                  </td>
                </tr>
              ) : report?.staff.length ? (
                report.staff.map((person) => {
                  const activeRow = selectedStaffId === person.id
                  return (
                    <tr
                      key={person.id}
                      onClick={() => handleToggleSelectPerson(person)}
                      className={`cursor-pointer transition-colors ${
                        activeRow
                          ? 'bg-brand-50/70 dark:bg-brand-500/15'
                          : 'hover:bg-paper/60'
                      }`}
                    >
                      <td className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <UserAvatar name={person.name} avatar={person.avatar} size="sm" />
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate font-semibold text-ink-900 dark:text-white">
                                {person.name}
                              </span>
                              {!person.active ? (
                                <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                  Disabled
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-xs text-ink-500">
                              {person.email || person.username}
                            </p>
                          </div>
                        </div>
                      </td>
                      {showRoleCol ? (
                        <td className="px-3 py-2.5">
                          <RoleBadge role={person.role} />
                        </td>
                      ) : null}
                      {showDeptCol ? (
                        <td className="px-3 py-2.5 text-xs text-ink-700 dark:text-slate-300">
                          {person.deptName}
                        </td>
                      ) : null}
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        <span
                          className={`inline-flex min-w-8 items-center justify-center rounded-lg px-2 py-0.5 text-xs font-bold ${
                            person.openInPeriod > 0
                              ? 'bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300'
                              : 'text-ink-500'
                          }`}
                        >
                          {person.openInPeriod}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums font-medium text-ink-800 dark:text-slate-200">
                        {person.liveOpen}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-amber-700 dark:text-amber-400">
                        {person.livePending}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-ink-700 dark:text-slate-300">
                        {person.openedInPeriod}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-purple-700 dark:text-purple-400">
                        {person.assignedInPeriod}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                        {person.closedInPeriod}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums text-ink-700 dark:text-slate-300">
                        {person.reopenedInPeriod}
                      </td>
                      <td className={`px-3 py-2.5 text-right tabular-nums ${person.overdueInPeriod > 0 ? 'font-semibold text-rose-600' : 'text-ink-500'}`}>
                        {person.overdueInPeriod}
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-ink-600 dark:text-slate-300">
                        {person.avgServiceHours} hrs
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-ink-600 dark:text-slate-300">
                        {person.avgResponseHours} hrs
                      </td>
                    </tr>
                  )
                })
              ) : (
                <tr>
                  <td colSpan={13} className="px-4 py-8 text-center text-sm text-ink-500">
                    No matching {isSuperAdmin ? 'admins or agents' : 'agents'} found for your filters.
                  </td>
                </tr>
              )}
            </tbody>
            {report?.staff.length ? (
              <tfoot className="border-t-2 border-line bg-paper/80 font-semibold text-ink-900 dark:text-white">
                <tr>
                  <td className="px-4 py-3">Total / Average</td>
                  {showRoleCol ? <td /> : null}
                  {showDeptCol ? <td /> : null}
                  <td className="px-3 py-3 text-right tabular-nums text-blue-700 dark:text-blue-400">
                    {summary.openInPeriod}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{summary.liveOpen}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-amber-700 dark:text-amber-400">
                    {summary.livePending}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{summary.openedInPeriod}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-purple-700 dark:text-purple-400">
                    {summary.assignedInPeriod}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                    {summary.closedInPeriod}
                  </td>
                  <td className="px-3 py-3 text-right tabular-nums">{summary.reopenedInPeriod}</td>
                  <td className="px-3 py-3 text-right tabular-nums text-rose-600">
                    {summary.overdueInPeriod}
                  </td>
                  <td className="px-3 py-3 text-right font-mono text-xs tabular-nums">
                    {avgServiceAll} hrs
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                    {avgResponseAll} hrs
                  </td>
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      </section>
    </Card>
  )
}

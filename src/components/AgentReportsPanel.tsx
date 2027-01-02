import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Building2,
  CalendarDays,
  Download,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import { ActivityChart } from "./ActivityChart";
import { StaffQueueBarChart } from "./StaffQueueBarChart";
import { UserAvatar } from "./UserAvatar";
import { Card, inputClass } from "./ui";
import { Button } from "./ui/button";
import { DatePicker } from "./ui/date-picker";
import { PaginationBar } from "./ui/pagination";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./ui/select";
import { ScrollArea } from "./ui/scroll-area";
import { Table, TableBody, TableCell, TableFooter, TableHeader, TableRow } from "./ui/table";
import { useAuth } from "../context/AuthContext";
import {
  downloadAgentReportExport,
  getAgentReport,
  type AgentReportParams,
  type AgentReportPerson,
  type AgentReportPreset,
  type AgentReportResponse,
} from "../lib/api";
import { isSuperAdminRole } from "../lib/roles";

function daysAgoYMD(days: number) {
  const d = new Date();
  d.setDate(d.getDate() - days);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function todayYMD() {
  return daysAgoYMD(0);
}

function formatYMD(d: Date) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseLocalYMD(value: string) {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return new Date();
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function computeStartFromEnd(endStr: string, periodVal: string) {
  const end = parseLocalYMD(endStr);
  const start = new Date(end);
  if (periodVal === "today") {
    return formatYMD(end);
  }
  if (periodVal === "+7 days") {
    start.setDate(start.getDate() - 6);
    return formatYMD(start);
  }
  if (periodVal === "+14 days") {
    start.setDate(start.getDate() - 13);
    return formatYMD(start);
  }
  if (periodVal === "+1 month") {
    start.setMonth(start.getMonth() - 1);
    start.setDate(start.getDate() + 1);
    return formatYMD(start);
  }
  if (periodVal === "+3 months") {
    start.setMonth(start.getMonth() - 3);
    start.setDate(start.getDate() + 1);
    return formatYMD(start);
  }
  return formatYMD(start);
}

function RoleBadge({ role }: { role: AgentReportPerson["role"] }) {
  if (role === "superadmin") {
    return (
      <span className="inline-flex items-center rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800 dark:bg-violet-500/20 dark:text-violet-200">
        Superadmin
      </span>
    );
  }
  if (role === "admin") {
    return (
      <span className="inline-flex items-center rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 dark:bg-brand-500/20 dark:text-brand-200">
        Admin
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
      Agent
    </span>
  );
}

const STAFF_PER_PAGE = 10;

export function AgentReportsPanel() {
  const { user } = useAuth();
  const isSuperAdmin = isSuperAdminRole(user?.role);

  const [preset, setPreset] = useState<AgentReportPreset>("custom");
  const [period, setPeriod] = useState("+7 days");
  const [startDate, setStartDate] = useState<string>(() =>
    computeStartFromEnd(todayYMD(), "+7 days"),
  );
  const [endDate, setEndDate] = useState<string>(todayYMD);
  const [searchInput, setSearchInput] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [activeSuggestionIdx, setActiveSuggestionIdx] = useState(0);
  const [allDirectory, setAllDirectory] = useState<AgentReportPerson[]>([]);
  const [deptId, setDeptId] = useState("");
  const [roleFilter, setRoleFilter] = useState<"all" | "admin" | "agent">(
    "all",
  );
  const [selectedStaffId, setSelectedStaffId] = useState<string>("");
  const [staffPage, setStaffPage] = useState(1);

  const searchBoxRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const debounceTimerRef = useRef<number | null>(null);

  const [report, setReport] = useState<AgentReportResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState("");

  const [visibleSeries, setVisibleSeries] = useState<Record<string, boolean>>({
    Open: true,
    Closed: true,
    Reopened: true,
    Assigned: true,
    Overdue: true,
    Transferred: true,
  });

  // Close suggestion dropdown when clicking outside
  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (
        searchBoxRef.current &&
        !searchBoxRef.current.contains(e.target as Node)
      ) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("mousedown", handleClickOutside);
      if (debounceTimerRef.current)
        window.clearTimeout(debounceTimerRef.current);
    };
  }, []);

  function handleSearchInputChange(value: string) {
    setSearchInput(value);
    setActiveSuggestionIdx(0);
    setDropdownOpen(true);
    setSelectedStaffId("");
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    debounceTimerRef.current = window.setTimeout(() => {
      setDebouncedQuery(value.trim());
    }, 250);
  }

  function handleSelectSuggestion(person: AgentReportPerson) {
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    setSearchInput(person.name);
    setDebouncedQuery(person.name);
    setSelectedStaffId(person.id);
    setDropdownOpen(false);
    setActiveSuggestionIdx(0);
  }

  function handleClearSearch() {
    if (debounceTimerRef.current) window.clearTimeout(debounceTimerRef.current);
    setSearchInput("");
    setDebouncedQuery("");
    setSelectedStaffId("");
    setActiveSuggestionIdx(0);
    searchInputRef.current?.focus();
    setDropdownOpen(true);
  }

  // Keep a client-side directory of staff matching current scope for instant popup filtering
  const availableDirectory = useMemo(() => {
    if (allDirectory.length > 0) return allDirectory;
    if (!report) return [];
    const merged = new Map<string, AgentReportPerson>();
    for (const p of report.deptAdmins) merged.set(p.id, p);
    for (const p of report.staff) merged.set(p.id, p);
    return Array.from(merged.values()).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }, [allDirectory, report]);

  const suggestions = useMemo(() => {
    const q = searchInput.trim().toLowerCase();
    return availableDirectory.filter((p) => {
      if (isSuperAdmin && deptId && p.deptId !== deptId) return false;
      if (isSuperAdmin && roleFilter === "admin" && p.role === "agent")
        return false;
      if (isSuperAdmin && roleFilter === "agent" && p.role !== "agent")
        return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.username.toLowerCase().includes(q) ||
        p.email.toLowerCase().includes(q) ||
        p.deptName.toLowerCase().includes(q)
      );
    });
  }, [availableDirectory, searchInput, isSuperAdmin, deptId, roleFilter]);

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!dropdownOpen) {
        setDropdownOpen(true);
        setActiveSuggestionIdx(0);
      } else if (suggestions.length > 0) {
        setActiveSuggestionIdx((idx) => (idx + 1) % suggestions.length);
      }
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (dropdownOpen && suggestions.length > 0) {
        setActiveSuggestionIdx(
          (idx) => (idx - 1 + suggestions.length) % suggestions.length,
        );
      }
    } else if (e.key === "Enter") {
      if (dropdownOpen && suggestions[activeSuggestionIdx]) {
        e.preventDefault();
        handleSelectSuggestion(suggestions[activeSuggestionIdx]);
      }
    } else if (e.key === "Escape") {
      setDropdownOpen(false);
    }
  }

  const queryParams = useMemo<AgentReportParams>(() => {
    const params: AgentReportParams = { preset };
    if (preset === "today") {
      params.start = startDate;
      params.end = startDate;
    } else {
      params.start = startDate;
      params.end = endDate;
    }
    if (debouncedQuery) params.q = debouncedQuery;
    if (isSuperAdmin && deptId) params.deptId = deptId;
    if (isSuperAdmin && roleFilter !== "all") params.role = roleFilter;
    if (selectedStaffId) params.staffId = selectedStaffId;
    return params;
  }, [
    preset,
    startDate,
    endDate,
    debouncedQuery,
    isSuperAdmin,
    deptId,
    roleFilter,
    selectedStaffId,
  ]);

  const loadReport = useCallback(
    async (params: AgentReportParams) => {
      try {
        setRefreshing(true);
        setError("");
        const data = await getAgentReport(params);
        setReport(data);
        if (
          !params.q &&
          (!isSuperAdmin ||
            (!params.deptId && (!params.role || params.role === "all")))
        ) {
          const merged = new Map<string, AgentReportPerson>();
          for (const p of data.deptAdmins) merged.set(p.id, p);
          for (const p of data.staff) merged.set(p.id, p);
          setAllDirectory(
            Array.from(merged.values()).sort((a, b) =>
              a.name.localeCompare(b.name),
            ),
          );
        }
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to load agent report.",
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [isSuperAdmin],
  );

  const staffList = report?.staff ?? [];
  const staffTotalPages = Math.max(1, Math.ceil(staffList.length / STAFF_PER_PAGE));
  const currentStaffPage = Math.min(staffPage, staffTotalPages);

  const pagedStaff = useMemo(() => {
    if (staffList.length <= STAFF_PER_PAGE) return staffList;
    const start = (currentStaffPage - 1) * STAFF_PER_PAGE;
    return staffList.slice(start, start + STAFF_PER_PAGE);
  }, [staffList, currentStaffPage]);

  // Reset to page 1 when filters change.
  useEffect(() => {
    setStaffPage(1);
  }, [debouncedQuery, deptId, roleFilter]);

  // Keep page within bounds if the result count shrinks.
  useEffect(() => {
    setStaffPage((prev) => (prev > staffTotalPages ? staffTotalPages : prev));
  }, [staffTotalPages]);

  // Jump to the page containing the focused staff member.
  useEffect(() => {
    if (!selectedStaffId || staffList.length <= STAFF_PER_PAGE) return;
    const index = staffList.findIndex((person) => person.id === selectedStaffId);
    if (index === -1) return;
    setStaffPage(Math.floor(index / STAFF_PER_PAGE) + 1);
  }, [selectedStaffId, staffList]);

  useEffect(() => {
    void loadReport(queryParams);
  }, [loadReport, queryParams]);

  function handlePeriodChange(newPeriod: string) {
    setPeriod(newPeriod);
    const todayStr = todayYMD();
    if (newPeriod === "now") {
      setEndDate(todayStr);
      setPreset("custom");
    } else if (newPeriod === "custom") {
      setPreset("custom");
    } else if (newPeriod === "today") {
      const anchorEnd = endDate || todayStr;
      setStartDate(anchorEnd);
      setEndDate(anchorEnd);
      setPreset("today");
    } else {
      const anchorEnd = endDate || todayStr;
      const nextStart = computeStartFromEnd(anchorEnd, newPeriod);
      setStartDate(nextStart);
      setEndDate(anchorEnd);
      setPreset("custom");
    }
  }

  function handleStartDateChange(val: string) {
    setStartDate(val);
    setPeriod("custom");
    if (preset === "today") {
      setEndDate(val);
    } else {
      setPreset("custom");
      if (endDate && val > endDate) setEndDate(val);
    }
  }

  function handleEndDateChange(val: string) {
    setEndDate(val);
    setPeriod("custom");
    setPreset("custom");
    if (startDate && val < startDate) setStartDate(val);
  }

  function handleDeptChange(nextDeptId: string) {
    setDeptId(nextDeptId);
    setSelectedStaffId("");
  }

  function handleToggleSelectPerson(person: AgentReportPerson) {
    setSelectedStaffId((current) => (current === person.id ? "" : person.id));
  }

  function toggleSeries(event: string) {
    setVisibleSeries((prev) => ({
      ...prev,
      [event]: prev[event] === false ? true : false,
    }));
  }

  async function handleExport() {
    try {
      setExporting(true);
      await downloadAgentReportExport(queryParams);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export report.");
    } finally {
      setExporting(false);
    }
  }

  const selectedPerson = useMemo(() => {
    if (!report?.selectedStaffId) return null;
    return (
      report.staff.find((p) => p.id === report.selectedStaffId) ||
      report.deptAdmins.find((p) => p.id === report.selectedStaffId) ||
      null
    );
  }, [report]);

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
  };

  const showRoleCol = isSuperAdmin;
  const showDeptCol = isSuperAdmin && !deptId;

  const avgServiceAll = useMemo(() => {
    if (!report?.staff.length) return "0.0";
    const vals = report.staff
      .map((p) => Number(p.avgServiceHours))
      .filter((v) => v > 0);
    return vals.length
      ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)
      : "0.0";
  }, [report]);

  const avgResponseAll = useMemo(() => {
    if (!report?.staff.length) return "0.0";
    const vals = report.staff
      .map((p) => Number(p.avgResponseHours))
      .filter((v) => v > 0);
    return vals.length
      ? (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1)
      : "0.0";
  }, [report]);

  return (
    <Card className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-bold text-ink-900 dark:text-white">
              {isSuperAdmin
                ? "Department & Staff Ticket Reports"
                : "My Department Agent Reports"}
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
              ? "Select a department to inspect its administrators, or search every admin and agent across the system by timeline."
              : "Search agents in your department and pick a day, week, month, or custom timeline to review open and handled tickets."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void loadReport(queryParams)}
            disabled={refreshing}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`}
            />
            Refresh
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleExport()}
            disabled={exporting || loading}
            className="inline-flex min-h-9 items-center gap-1.5 text-xs font-semibold"
          >
            <Download className="h-3.5 w-3.5" />
            {exporting ? "Exporting…" : "Export CSV"}
          </Button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
        >
          {error}
        </div>
      ) : null}

      {/* Controls */}
      <div className="space-y-3 rounded-xl border border-line bg-paper/60 p-3.5 dark:bg-slate-900/40">
        {/* Date inputs, Period, Department & Superadmin Role filter */}
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-wrap items-end gap-3">
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <span className="mb-1 flex items-center gap-1">
                <CalendarDays className="h-3.5 w-3.5" />
                From date
              </span>
              <DatePicker
                value={startDate}
                max={preset === "today" ? undefined : endDate || undefined}
                onChange={handleStartDateChange}
                allowClear={false}
                className={`${inputClass} w-44 text-sm font-normal`}
              />
            </label>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <span className="mb-1 flex items-center gap-1">
                <CalendarDays className="h-3.5 w-3.5" />
                To date
              </span>
              <DatePicker
                value={preset === "today" ? startDate : endDate}
                min={preset === "today" ? undefined : startDate || undefined}
                onChange={handleEndDateChange}
                allowClear={false}
                className={`${inputClass} w-44 text-sm font-normal`}
              />
            </label>
            <label className="block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
              <span className="mb-1 block">Period</span>
              <Select name="period" value={period} onValueChange={handlePeriodChange}>
                <SelectTrigger className={`${inputClass} w-40 text-sm font-normal`}>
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
            {isSuperAdmin ? (
              <label className="block text-[11px] font-semibold uppercase tracking-wide text-ink-500">
                <span className="mb-1 block">Department</span>
                <Select value={deptId || "__all__"} onValueChange={(value) => handleDeptChange(value === "__all__" ? "" : value)}>
                  <SelectTrigger aria-label="Department" className={`${inputClass} w-56 text-sm font-normal`}>
                    <SelectValue placeholder="All departments" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__all__">All departments</SelectItem>
                    {(report?.departments || []).map((d) => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.name} ({d.adminCount} admin
                        {d.adminCount === 1 ? "" : "s"}, {d.agentCount} agent
                        {d.agentCount === 1 ? "" : "s"})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {isSuperAdmin ? (
              <div className="flex items-center gap-1 rounded-xl border border-line bg-surface p-1">
                {(
                  [
                    { id: "all", label: "All staff" },
                    { id: "admin", label: "Admins" },
                    { id: "agent", label: "Agents" },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.id}
                    type="button"
                    variant={roleFilter === item.id ? "default" : "ghost"}
                    size="sm"
                    onClick={() => {
                      setRoleFilter(item.id);
                      setSelectedStaffId("");
                    }}
                    className={`h-auto rounded-lg px-2.5 py-1 text-xs font-semibold ${
                      roleFilter === item.id ? "" : "text-ink-600 hover:bg-paper"
                    }`}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            ) : null}

            {report?.timeframe ? (
              <span className="text-xs font-medium text-ink-600">
                Range:{" "}
                <strong className="text-ink-800 dark:text-slate-200">
                  {report.timeframe.displayRange}
                </strong>
              </span>
            ) : null}
          </div>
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
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={() => setSelectedStaffId("")}
                  aria-label="Show all matching staff"
                  className="h-auto w-auto rounded-full p-0.5 text-white hover:bg-white/20 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </Button>
              </span>
            ) : (
              <span className="text-xs text-ink-500">
                Click any row below to inspect a single{" "}
                {isSuperAdmin ? "person" : "agent"}
              </span>
            )}
          </div>
          {report?.timeframe.granularity === "hour" ? (
            <span className="text-xs font-medium text-ink-500">
              Hourly breakdown
            </span>
          ) : (
            <span className="text-xs font-medium text-ink-500">
              Daily breakdown
            </span>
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
      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="space-y-0.5">
            <h3 className="flex items-center gap-2 text-sm font-bold text-ink-800 dark:text-white">
              <Users className="h-4 w-4 text-ink-500" />
              {isSuperAdmin ? "Staff Report" : "Agents Report"} (
              {report?.staff.length || 0})
            </h3>
            {debouncedQuery ? (
              <span className="block text-xs text-ink-500">
                Filtered by &ldquo;{debouncedQuery}&rdquo;
              </span>
            ) : null}
          </div>

          {/* Search input with live autocomplete dropdown */}
          <div ref={searchBoxRef} className="w-full sm:w-80">
            <label
              htmlFor="agent-report-search"
              className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-ink-500"
            >
              {isSuperAdmin ? "Search admin or agent" : "Search agent name"}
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
                placeholder={
                  isSuperAdmin
                    ? "Click to list or type name…"
                    : "Click to list or type agent name…"
                }
                className={`${inputClass} pl-9 pr-8 text-sm`}
              />
              {searchInput ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Clear search"
                  onClick={handleClearSearch}
                  className="absolute right-2 top-1/2 h-6 w-6 -translate-y-1/2 rounded-md text-ink-400 hover:bg-paper hover:text-ink-800"
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              ) : null}

              {dropdownOpen ? (
                <ScrollArea
                  className="absolute left-0 right-0 top-full z-50 mt-1.5 max-h-72 rounded-xl border border-line bg-surface shadow-2xl"
                  viewportClassName="p-1 [&>div]:!block"
                >
                  <div
                    id="agent-report-suggestions"
                    role="listbox"
                    aria-label={isSuperAdmin ? "Admins and agents" : "Agents"}
                  >
                  <div className="flex items-center justify-between border-b border-line/60 px-2.5 py-1.5 text-[10px] font-semibold uppercase tracking-wide text-ink-500">
                    <span>
                      {isSuperAdmin
                        ? deptId
                          ? "Admins & agents in department"
                          : "All admins & agents"
                        : "Agents in your department"}
                    </span>
                    <span className="tabular-nums">{suggestions.length}</span>
                  </div>
                  {suggestions.length > 0 ? (
                    suggestions.map((person, idx) => {
                      const highlighted = idx === activeSuggestionIdx;
                      const selected = selectedStaffId === person.id;
                      return (
                        <Button
                          key={person.id}
                          type="button"
                          variant="ghost"
                          role="option"
                          aria-selected={selected || highlighted}
                          onMouseEnter={() => setActiveSuggestionIdx(idx)}
                          onMouseDown={(e) => {
                            // Prevent input blur before selection runs
                            e.preventDefault();
                            handleSelectSuggestion(person);
                          }}
                          className={`flex h-auto w-full items-center justify-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition-colors ${
                            highlighted
                              ? "bg-brand-50 text-brand-900 hover:bg-brand-50 dark:bg-brand-500/20 dark:text-white dark:hover:bg-brand-500/20"
                              : selected
                                ? "bg-paper text-ink-900 hover:bg-paper dark:bg-slate-800 dark:text-white dark:hover:bg-slate-800"
                                : "text-ink-800 hover:bg-paper dark:text-slate-200 dark:hover:bg-slate-800/70"
                          }`}
                        >
                          <UserAvatar
                            name={person.name}
                            avatar={person.avatar}
                            size="sm"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-sm font-semibold">
                                {person.name}
                              </span>
                              {!person.active ? (
                                <span className="rounded bg-slate-200 px-1 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                                  Disabled
                                </span>
                              ) : null}
                            </div>
                            <p className="truncate text-xs text-ink-500">
                              {person.email || person.username}
                              {isSuperAdmin && !deptId
                                ? ` · ${person.deptName}`
                                : ""}
                            </p>
                          </div>
                          {isSuperAdmin ? (
                            <RoleBadge role={person.role} />
                          ) : null}
                        </Button>
                      );
                    })
                  ) : (
                    <div className="px-3 py-4 text-center text-xs text-ink-500">
                      {loading && availableDirectory.length === 0
                        ? "Loading staff list…"
                        : `No matching ${isSuperAdmin ? "admins or agents" : "agents"} found.`}
                    </div>
                  )}
                  </div>
                </ScrollArea>
              ) : null}
            </div>
          </div>
        </div>

        <Table className="w-full min-w-[1040px] text-left text-sm">
          <TableHeader className="border-b border-line bg-paper text-[11px] uppercase tracking-wide text-ink-600">
            <TableRow>
              <TableCell variant="header" className="px-4 py-3 font-semibold">Person</TableCell>
              {showRoleCol ? (
                <TableCell variant="header" className="w-32 min-w-[110px] whitespace-nowrap px-3 py-3 font-semibold">Role</TableCell>
              ) : null}
              {showDeptCol ? (
                <TableCell variant="header" className="px-3 py-3 font-semibold">Department</TableCell>
              ) : null}
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold text-blue-700 dark:text-blue-400">
                Open (Timeline)
              </TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                Live Open
              </TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">Pending</TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">Opened</TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">Assigned</TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">Closed</TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">Reopened</TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">Overdue</TableCell>
              <TableCell variant="header" className="px-3 py-3 text-right font-semibold">
                Avg Service
              </TableCell>
              <TableCell variant="header" className="px-4 py-3 text-right font-semibold">
                Avg Response
              </TableCell>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-line">
              {loading ? (
                <TableRow>
                  <TableCell
                    colSpan={13}
                    className="px-4 py-8 text-center text-sm text-ink-500"
                  >
                    Loading agent ticket report…
                  </TableCell>
                </TableRow>
              ) : pagedStaff.length ? (
                pagedStaff.map((person) => {
                  const activeRow = selectedStaffId === person.id;
                  return (
                    <TableRow
                      key={person.id}
                      onClick={() => handleToggleSelectPerson(person)}
                      className={`cursor-pointer transition-colors ${
                        activeRow
                          ? "bg-brand-50/70 dark:bg-brand-500/15"
                          : "hover:bg-paper/60"
                      }`}
                    >
                      <TableCell className="px-4 py-2.5">
                        <div className="flex items-center gap-2.5">
                          <UserAvatar
                            name={person.name}
                            avatar={person.avatar}
                            size="sm"
                          />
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
                      </TableCell>
                      {showRoleCol ? (
                        <TableCell className="w-32 min-w-[110px] whitespace-nowrap px-3 py-2.5">
                          <RoleBadge role={person.role} />
                        </TableCell>
                      ) : null}
                      {showDeptCol ? (
                        <TableCell className="px-3 py-2.5 text-xs text-ink-700 dark:text-slate-300">
                          {person.deptName}
                        </TableCell>
                      ) : null}
                      <TableCell className="px-3 py-2.5 text-right tabular-nums">
                        <span
                          className={`inline-flex min-w-8 items-center justify-center rounded-lg px-2 py-0.5 text-xs font-bold ${
                            person.openInPeriod > 0
                              ? "bg-blue-100 text-blue-800 dark:bg-blue-500/20 dark:text-blue-300"
                              : "text-ink-500"
                          }`}
                        >
                          {person.openInPeriod}
                        </span>
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums font-medium text-ink-800 dark:text-slate-200">
                        {person.liveOpen}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums text-amber-700 dark:text-amber-400">
                        {person.livePending}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums text-ink-700 dark:text-slate-300">
                        {person.openedInPeriod}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums text-purple-700 dark:text-purple-400">
                        {person.assignedInPeriod}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                        {person.closedInPeriod}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right tabular-nums text-ink-700 dark:text-slate-300">
                        {person.reopenedInPeriod}
                      </TableCell>
                      <TableCell
                        className={`px-3 py-2.5 text-right tabular-nums ${person.overdueInPeriod > 0 ? "font-semibold text-rose-600" : "text-ink-500"}`}
                      >
                        {person.overdueInPeriod}
                      </TableCell>
                      <TableCell className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-ink-600 dark:text-slate-300">
                        {person.avgServiceHours} hrs
                      </TableCell>
                      <TableCell className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-ink-600 dark:text-slate-300">
                        {person.avgResponseHours} hrs
                      </TableCell>
                    </TableRow>
                  );
                })
              ) : (
                <TableRow>
                  <TableCell
                    colSpan={13}
                    className="px-4 py-8 text-center text-sm text-ink-500"
                  >
                    No matching {isSuperAdmin ? "admins or agents" : "agents"}{" "}
                    found for your filters.
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
            {report?.staff.length ? (
              <TableFooter className="border-t-2 border-line bg-paper/80 font-semibold text-ink-900 dark:text-white">
                <TableRow>
                  <TableCell className="px-4 py-3">Total / Average</TableCell>
                  {showRoleCol ? <TableCell /> : null}
                  {showDeptCol ? <TableCell /> : null}
                  <TableCell className="px-3 py-3 text-right tabular-nums text-blue-700 dark:text-blue-400">
                    {summary.openInPeriod}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums">
                    {summary.liveOpen}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums text-amber-700 dark:text-amber-400">
                    {summary.livePending}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums">
                    {summary.openedInPeriod}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums text-purple-700 dark:text-purple-400">
                    {summary.assignedInPeriod}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums text-emerald-700 dark:text-emerald-400">
                    {summary.closedInPeriod}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums">
                    {summary.reopenedInPeriod}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right tabular-nums text-rose-600">
                    {summary.overdueInPeriod}
                  </TableCell>
                  <TableCell className="px-3 py-3 text-right font-mono text-xs tabular-nums">
                    {avgServiceAll} hrs
                  </TableCell>
                  <TableCell className="px-4 py-3 text-right font-mono text-xs tabular-nums">
                    {avgResponseAll} hrs
                  </TableCell>
                </TableRow>
              </TableFooter>
            ) : null}
          </Table>

          <PaginationBar
            page={currentStaffPage}
            totalPages={staffTotalPages}
            onPageChange={setStaffPage}
            totalItems={staffList.length}
            pageSize={STAFF_PER_PAGE}
            itemNoun="staff"
            ariaLabel="Staff report table pagination"
            className="pt-1"
          />

          {/* Staff vs ticket-queue distribution bar chart */}
          {report?.queueBreakdown ? (
            <StaffQueueBarChart
              data={report.queueBreakdown}
              selectedStaffId={selectedStaffId}
              page={currentStaffPage}
              onPageChange={setStaffPage}
              pageSize={STAFF_PER_PAGE}
              onSelectStaff={(staffId) =>
                setSelectedStaffId((current) =>
                  current === staffId ? "" : staffId,
                )
              }
            />
          ) : null}
      </section>
    </Card>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  Clock,
  Inbox,
  RefreshCw,
  Search,
  Ticket,
} from "lucide-react";
import { PriorityBadge, StatusBadge } from "../../components/Badges";
import {
  btnGhost,
  btnPrimary,
  Card,
  inputClass,
  PageHeader,
} from "../../components/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { useAuth } from "../../context/AuthContext";
import { useDialogs } from "../../context/DialogContext";
import { useAgents } from "../../hooks/useAgents";
import { useDb } from "../../hooks/useDb";
import { useTicketPermissions } from "../../hooks/useTicketPermissions";
import { ticketQueues } from "../../layouts/staffNav";
import {
  getApiAdvancedSearchOptions,
  getApiQueueCounts,
  listApiQueueTickets,
  listApiQueues,
  type ApiAdvancedSearchOptions,
  type ApiQueueTicketsInput,
  type ApiQueueTicketsResult,
  type ApiSearchCriterion,
  type ApiSearchField,
  type ApiSearchTicket,
} from "../../lib/api";
import { formatDate, relativeTime, stripHtml } from "../../lib/format";
import { isAdminRole } from "../../lib/roles";
import { bulkTickets } from "../../lib/store";
import type { Priority, TicketStatus } from "../../types";
import { Button } from "../../components/ui/button";

type QueueTab = { id: string; title: string; sort: number };

const PAGE_SIZES = [10, 25, 50, 100, 200];
const QUEUE_FLAG_DISABLED = 0x0004;
const SKELETON_ROWS = 7;

const FALLBACK_COLUMNS: ApiSearchField[] = [
  { path: "number", label: "Ticket", type: "text", group: "Ticket" },
  { path: "subject", label: "Subject", type: "text", group: "Ticket" },
  { path: "priority", label: "Priority", type: "select", group: "Ticket" },
  { path: "status", label: "Status", type: "select", group: "Ticket" },
  { path: "department", label: "Department", type: "select", group: "Ticket" },
  { path: "assignee", label: "Assigned To", type: "select", group: "Ticket" },
  { path: "updated", label: "Last Updated", type: "date", group: "Dates" },
];

function formatCellValue(value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.join(", ");
  return String(value);
}

function formatDateTime(value: unknown): string {
  const text = String(value ?? "");
  if (!text) return "—";
  const parsed = new Date(text);
  return Number.isFinite(parsed.getTime()) ? formatDate(text) : text;
}

function escapeCsv(value: string) {
  const text = value.replace(/\r?\n/g, " ");
  return /[",]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

function lastSegment(value: unknown): string {
  const text = String(value ?? "").trim();
  if (!text) return "";
  return text.split(/[\s,]+/).pop() || text;
}

function renderUpdated(value: unknown) {
  const text = String(value ?? "");
  if (!text) return "—";
  const parsed = new Date(text);
  if (!Number.isFinite(parsed.getTime())) return text;
  return (
    <span
      title={formatDate(text)}
      className="inline-flex items-center gap-1 text-ink-600"
    >
      <Clock className="h-3.5 w-3.5 shrink-0 text-ink-400" />
      {relativeTime(text)}
    </span>
  );
}

export function StaffQueuePage() {
  const [params, setParams] = useSearchParams();
  const queueId = params.get("queue") || "open";
  const dept = params.get("dept") ?? "all";
  const qParam = params.get("q") ?? "";
  const sortParam = params.get("sort") ?? "";
  const dirParam: "asc" | "desc" = params.get("dir") === "asc" ? "asc" : "desc";
  const requestedPageSize = Number(params.get("pageSize") || 25);
  const pageSize = PAGE_SIZES.includes(requestedPageSize)
    ? requestedPageSize
    : 25;
  const page = Math.max(1, Number(params.get("page") || 1) || 1);

  const db = useDb();
  const { user } = useAuth();
  const { success: showSuccess, error: showError } = useDialogs();
  const { can } = useTicketPermissions();
  const agents = useAgents();
  const canFilterDepartments = user?.role === "superadmin";
  const effectiveDept = canFilterDepartments ? dept : "all";

  const [search, setSearch] = useState(qParam);
  const [catalog, setCatalog] = useState<QueueTab[]>(() =>
    ticketQueues.map((queue, index) => ({
      id: queue.id,
      title: queue.label,
      sort: index + 1,
    })),
  );
  const [options, setOptions] = useState<ApiAdvancedSearchOptions | null>(null);
  const [result, setResult] = useState<ApiQueueTicketsResult | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const [bulkAssign, setBulkAssign] = useState("__pick__");
  const [queueBucketCounts, setQueueBucketCounts] = useState(true);
  const [queueCounts, setQueueCounts] = useState<Record<string, number>>({});

  const searchRef = useRef<HTMLInputElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);

  const notify = (
    message: string,
    type: "success" | "error" | "info" = "info",
  ) => {
    if (type === "error") {
      void showError({ title: "Action Failed", description: message });
    } else {
      void showSuccess({
        title: type === "success" ? "Changes Saved" : "Notice",
        description: message,
      });
    }
  };

  useEffect(() => {

    let active = true;
    Promise.allSettled([listApiQueues(), getApiAdvancedSearchOptions()]).then(
      ([queuesResult, optionsResult]) => {
        if (!active) return;
        if (queuesResult.status === "fulfilled") {
          if (typeof queuesResult.value.queueBucketCounts === "boolean") {
            setQueueBucketCounts(queuesResult.value.queueBucketCounts);
          }
          const serverQueues = queuesResult.value.queues
            .filter((queue) => {
              const flags = Number(queue.flags || 0);
              if (!queue.builtin && flags & QUEUE_FLAG_DISABLED) return false;
              const owner = queue.staffId || "0";
              return owner === "0" || owner === String(user?.id || "");
            })
            .map((queue) => ({
              id: queue.id,
              title: queue.title,
              sort: Number(queue.sort) || 0,
            }));
          const appQueues = queuesResult.value.customQueues
            .filter((queue) => queue.enabled)
            .map((queue) => ({
              id: queue.id,
              title: queue.title,
              sort: Number(queue.sort) || 0,
            }));
          const seen = new Set<string>();
          const merged = [...serverQueues, ...appQueues].filter((queue) => {
            if (seen.has(queue.id)) return false;
            seen.add(queue.id);
            return true;
          });
          merged.sort(
            (left, right) =>
              left.sort - right.sort || left.title.localeCompare(right.title),
          );
          const builtinQueueIds = [
            "open",
            "answered",
            "mine",
            "overdue",
            "closed",
            "reopened",
            "assigned",
            "unassigned",
            "pending",
            "all",
          ];
          // Numeric ids are database-backed queues: admin-defined custom queues
          // (ost_queue, staff_id=0) and the agent's own saved searches. The
          // server already filters these by owner/disabled state above.
          const visible =
            user?.role === "agent"
              ? merged.filter(
                  (queue) =>
                    builtinQueueIds.includes(queue.id) || /^\d+$/.test(queue.id),
                )
              : merged;
          setCatalog(visible.length ? visible : merged);
        }
        if (optionsResult.status === "fulfilled")
          setOptions(optionsResult.value);
      },
    );
    return () => {
      active = false;
    };
  }, [user?.id]);


  useEffect(() => {
    if (!queueBucketCounts || !catalog.length) {
      setQueueCounts({});
      return;
    }
    let active = true;
    void getApiQueueCounts(
      catalog.map((queue) => queue.id),
      effectiveDept,
    )
      .then((res) => {
        if (!active) return;
        setQueueBucketCounts(res.enabled);
        setQueueCounts(res.enabled ? res.counts : {});
      })
      .catch(() => {
        if (active) setQueueCounts({});
      });
    return () => {
      active = false;
    };
  }, [queueBucketCounts, catalog, effectiveDept, refreshKey]);

  useEffect(() => {
    setSearch(qParam);
  }, [qParam]);

  useEffect(() => {
    if (search === qParam) return;
    const timer = window.setTimeout(() => {
      setParams((current) => {
        const copy = new URLSearchParams(current);
        const value = search.trim();
        if (value) copy.set("q", value);
        else copy.delete("q");
        copy.set("page", "1");
        return copy;
      });
    }, 350);
    return () => window.clearTimeout(timer);
  }, [search, qParam, setParams]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const criteria: ApiSearchCriterion[] =
      effectiveDept !== "all"
        ? [{ field: "department", operator: "equals", value: effectiveDept }]
        : [];
    const input: ApiQueueTicketsInput = { q: qParam, criteria, page, pageSize };
    if (sortParam) input.sort = { field: sortParam, direction: dirParam };
    listApiQueueTickets(queueId, input)
      .then((queueResult) => {
        if (!active) return;
        setResult(queueResult);
        setSelected([]);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setResult(null);
        notify(
          err instanceof Error ? err.message : "Could not load this queue.",
          "error",
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [
    queueId,
    effectiveDept,
    qParam,
    sortParam,
    dirParam,
    page,
    pageSize,
    refreshKey,
  ]);

  const tickets = result?.tickets ?? [];

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate =
        selected.length > 0 && selected.length < tickets.length;
    }
  }, [selected, tickets]);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "/" || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement;
      if (target.closest("input, select, textarea, [contenteditable]")) return;
      event.preventDefault();
      searchRef.current?.focus();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const columns = useMemo(
    () => (result?.columns?.length ? result.columns : FALLBACK_COLUMNS),
    [result],
  );
  const departments =
    options?.departments ??
    db.departments.map((department) => ({
      id: department.id,
      name: department.name,
    }));
  const assignableAgents =
    agents.length > 0
      ? agents.map((agent) => ({
          id: agent.id,
          name: agent.name,
          email: agent.email,
        }))
      : (options?.agents ?? []);
  const canAssignOthers = can("ticket.assign", null);
  const canReleaseTickets = can("ticket.release", null);
  const selfOption = user
    ? [{ id: String(user.id), name: user.name, email: user.email || "" }]
    : [];
  const bulkAssignableAgents = canAssignOthers
    ? user && !assignableAgents.some((agent) => agent.id === String(user.id))
      ? [...selfOption, ...assignableAgents]
      : assignableAgents
    : selfOption;
  const activeQueue = catalog.find((queue) => queue.id === queueId);
  const activeSort = sortParam
    ? { field: sortParam, direction: dirParam }
    : result?.sort;
  const allSelected = tickets.length > 0 && selected.length === tickets.length;
  const hasActiveFilters =
    dept !== "all" || search.trim() !== "" || sortParam !== "";

  function patch(key: string, value: string) {
    setSelected([]);
    setParams((current) => {
      const copy = new URLSearchParams(current);
      if (!value || (value === "all" && key !== "queue")) copy.delete(key);
      else copy.set(key, value);
      if (key !== "page") copy.set("page", "1");
      return copy;
    });
  }

  function resetFilters() {
    setSelected([]);
    setSearch("");
    setParams((current) => {
      const copy = new URLSearchParams(current);
      copy.delete("dept");
      copy.delete("q");
      copy.delete("sort");
      copy.delete("dir");
      copy.set("page", "1");
      return copy;
    });
  }

  function changeSort(column: ApiSearchField) {
    const direction: "asc" | "desc" =
      activeSort?.field === column.path && activeSort.direction === "desc"
        ? "asc"
        : "desc";
    setSelected([]);
    setParams((current) => {
      const copy = new URLSearchParams(current);
      copy.set("sort", column.path);
      copy.set("dir", direction);
      copy.set("page", "1");
      return copy;
    });
  }

  function toggle(id: string) {
    setSelected((current) =>
      current.includes(id)
        ? current.filter((item) => item !== id)
        : [...current, id],
    );
  }

  async function applyBulk(patchValues: {
    status?: TicketStatus;
    assigneeId?: string | null;
  }) {
    if (!user || selected.length === 0) return;
    setBusy(true);
    try {
      await bulkTickets(selected, patchValues, user);
      setSelected([]);
      setRefreshKey((key) => key + 1);
      notify(
        patchValues.status === "closed"
          ? "Tickets closed."
          : patchValues.status === "open"
            ? "Tickets reopened."
            : "Ticket assignment updated.",
        "success",
      );
    } catch (err) {
      notify(
        err instanceof Error
          ? err.message
          : "Could not update the selected tickets.",
        "error",
      );
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    if (!result) return;
    setExporting(true);
    void (async () => {
      try {
        const exportColumns = result.columns?.length
          ? result.columns
          : FALLBACK_COLUMNS;
        const criteria: ApiSearchCriterion[] =
          effectiveDept !== "all"
            ? [
                {
                  field: "department",
                  operator: "equals",
                  value: effectiveDept,
                },
              ]
            : [];
        const sort = sortParam
          ? { field: sortParam, direction: dirParam }
          : result.sort;
        let rows = result.tickets;
        if (result.pages > 1) {
          const collected: ApiSearchTicket[] = [];
          const lastPage = Math.min(result.pages, 50);
          for (let index = 1; index <= lastPage; index += 1) {
            const pageResult = await listApiQueueTickets(queueId, {
              q: qParam,
              criteria,
              sort,
              page: index,
              pageSize: 200,
            });
            collected.push(...pageResult.tickets);
          }
          rows = collected;
        }
        const header = exportColumns
          .map((column) => escapeCsv(column.label))
          .join(",");
        const body = rows
          .map((ticket) =>
            exportColumns
              .map((column) =>
                escapeCsv(formatCellValue(ticket.values[column.path])),
              )
              .join(","),
          )
          .join("\r\n");
        const blob = new Blob([header + "\r\n" + body], {
          type: "text/csv;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = `tickets-${queueId}-${new Date().toISOString().slice(0, 10)}.csv`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        notify(
          `${rows.length} ticket${rows.length === 1 ? "" : "s"} exported.`,
          "success",
        );
      } catch (err) {
        notify(
          err instanceof Error ? err.message : "Could not export this queue.",
          "error",
        );
      } finally {
        setExporting(false);
      }
    })();
  }

  function renderCell(ticket: ApiSearchTicket, column: ApiSearchField) {
    const value = ticket.values[column.path];
    if (column.path === "number") {
      return (
        <Link
          to={`/scp/tickets/${ticket.id}`}
          className="font-medium text-brand-600"
        >
          {formatCellValue(value) === "—"
            ? ticket.number
            : formatCellValue(value)}
        </Link>
      );
    }
    if (column.path === "subject") {
      return (
        <div>
          <Link to={`/scp/tickets/${ticket.id}`} className="hover:underline">
            {formatCellValue(value) === "—"
              ? ticket.subject
              : formatCellValue(value)}
          </Link>
          {ticket.snippet ? (
            <p className="mt-1 max-w-xl text-xs text-ink-500">
              {stripHtml(ticket.snippet)}
            </p>
          ) : null}
        </div>
      );
    }
    if (column.path === "status") {
      return (
        <StatusBadge
          status={
            String(
              ticket.status || lastSegment(value),
            ).toLowerCase() as TicketStatus
          }
        />
      );
    }
    if (column.path === "priority") {
      return (
        <PriorityBadge
          priority={String(value || ticket.priority).toLowerCase() as Priority}
        />
      );
    }
    if (column.path === "updated") return renderUpdated(value);
    if (column.type === "date") return formatDateTime(value);
    if (column.type === "boolean")
      return value === true ? "Yes" : value === false ? "No" : "—";
    return formatCellValue(value);
  }

  function renderSkeletonCell() {
    return <div className="h-4 w-48 rounded-full bg-paper animate-pulse" />;
  }

  return (
    <div>
      <PageHeader
        title="Ticket queues"
        subtitle="Open, answered, mine, overdue, closed, reopened, unassigned, and pending tickets."
        actions={
          <>
            <Link to="/scp/tickets/new" className={btnPrimary}>
              <Ticket className="mr-2 h-4 w-4" /> Open ticket
            </Link>
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={exportCsv}
              disabled={!result || result.tickets.length === 0 || exporting}
            >
              {exporting ? "Exporting…" : "Export CSV"}
            </Button>
            {isAdminRole(user?.role) ? (
              <Link to="/scp/admin/queues" className={btnGhost}>
                Manage queues
              </Link>
            ) : null}
          </>
        }
      />

      <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3 text-sm shadow-sm">
        {catalog.map((queue) => (
          <Button
            variant="ghost"
            key={queue.id}
            type="button"
            onClick={() => patch("queue", queue.id)}
            className={`shrink-0 rounded-full border px-3 py-1.5 text-sm font-medium transition-colors ${
              queueId === queue.id
                ? "bg-brand-600 border-brand-600 hover:bg-brand-700 text-white shadow-sm"
                : "bg-surface border-line text-ink-700 hover:bg-paper hover:border-brand-200"
            }`}
          >
            <span>{queue.title}</span>
            {queueBucketCounts && typeof queueCounts[queue.id] === "number" ? (
              <span
                className={`ml-1.5 inline-flex min-w-5 items-center justify-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                  queueId === queue.id
                    ? "bg-white/20 text-white"
                    : "bg-paper text-ink-600 ring-1 ring-line"
                }`}
              >
                {queueCounts[queue.id]}
              </span>
            ) : null}
          </Button>
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3 lg:flex-row lg:items-center">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -mt-2.5 h-4 w-4 text-ink-400" />
          <input
            ref={searchRef}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              }
            }}
            placeholder="Search number, subject, requester, or message body"
            className={inputClass + " pl-9 flex-1"}
            aria-label="Search this queue"
          />
        </div>
        <Select value={dept} onValueChange={(value) => patch("dept", value)}>
          <SelectTrigger className="lg:w-56" aria-label="Filter by department">
            <SelectValue placeholder="All departments" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All departments</SelectItem>
            {departments.map((department) => (
              <SelectItem key={department.id} value={department.id}>
                {department.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={String(pageSize)}
          onValueChange={(value) => patch("pageSize", value)}
        >
          <SelectTrigger className="lg:w-36" aria-label="Tickets per page">
            <SelectValue placeholder="Tickets per page" />
          </SelectTrigger>
          <SelectContent>
            {PAGE_SIZES.map((size) => (
              <SelectItem key={size} value={String(size)}>
                {size} / page
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Link to="/scp/search" className={btnGhost}>
          <Search className="mr-2 h-4 w-4" /> Advanced search
        </Link>
        {hasActiveFilters ? (
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            onClick={resetFilters}
          >
            <AlertTriangle className="mr-2 h-4 w-4" /> Reset filters
          </Button>
        ) : null}
      </div>

      {selected.length > 0 && user ? (
        <div className="mt-4 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-surface p-3 text-sm shadow-sm">
          <span className="font-medium text-ink-800">
            {selected.length} selected
          </span>
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            disabled={busy}
            onClick={() => void applyBulk({ status: "closed" })}
          >
            Close
          </Button>
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            disabled={busy}
            onClick={() => void applyBulk({ status: "open" })}
          >
            Reopen
          </Button>
          <Select
            value={bulkAssign}
            disabled={busy}
            onValueChange={(value) => {
              setBulkAssign("__pick__");
              if (!value || value === "__pick__") return;
              void applyBulk({ assigneeId: value === "none" ? null : value });
            }}
          >
            <SelectTrigger
              className="w-auto min-w-[10rem]"
              aria-label="Assign selected tickets"
            >
              <SelectValue placeholder="Assign…" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__pick__">Assign…</SelectItem>
              {canReleaseTickets ? (
                <SelectItem value="none">Unassigned</SelectItem>
              ) : null}
              {bulkAssignableAgents.map((agent) => (
                <SelectItem key={agent.id} value={agent.id}>
                  {agent.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            disabled={busy}
            onClick={() => setSelected([])}
          >
            Clear selection
          </Button>
        </div>
      ) : null}

      <div className="mt-6 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h2 className="text-lg font-semibold text-ink-800">
              {activeQueue?.title ?? queueId}
            </h2>
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={() => setRefreshKey((key) => key + 1)}
              disabled={loading}
              aria-label="Refresh queue"
            >
              <RefreshCw className="h-4 w-4 shrink-0" />
            </Button>
          </div>
          <p className="text-sm text-ink-600">
            {loading && !result
              ? "Loading tickets…"
              : result
                ? `${result.total.toLocaleString()} ticket${result.total === 1 ? "" : "s"}`
                : "No queue loaded"}
            {result && result.total > 0
              ? ` · page ${result.page} of ${Math.max(1, result.pages)}`
              : ""}
            {result?.keyword ? ` · keyword “${result.keyword}”` : ""}
          </p>
        </div>
        {loading && result ? (
          <span className="text-sm text-ink-500 animate-pulse">
            Refreshing…
          </span>
        ) : null}
      </div>

      {loading && !result ? (
        <div className="mt-4">
          <Table className="w-full min-w-[52rem] text-left text-sm">
            <TableHeader className="sticky top-0 z-20 bg-paper text-ink-600">
              <TableRow>
                <TableCell variant="header" className="w-10 px-4 py-3">
                  <span className="sr-only">Select all</span>
                </TableCell>
                {columns.map((column) => (
                  <TableCell
                    key={column.path}
                    variant="header"
                    className="px-4 py-3 font-medium"
                  >
                    {column.label}
                  </TableCell>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-line">
              {Array.from({ length: SKELETON_ROWS }).map((_, index) => (
                <TableRow key={index} className="border-t border-line">
                  <TableCell className="px-4 py-3">
                    <div className="h-4 w-8 rounded-full bg-paper animate-pulse" />
                  </TableCell>
                  {columns.map((column) => (
                    <TableCell key={column.path} className="px-4 py-3">
                      {renderSkeletonCell()}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <ul className="mt-4 grid gap-3 lg:hidden">
          {tickets.length === 0
            ? null
            : tickets.map((ticket) => (
                <li
                  key={ticket.id}
                  className="rounded-2xl border border-line bg-surface p-4 shadow-sm hover:shadow-md transition-shadow"
                >
                  <label className="mb-2 flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={selected.includes(ticket.id)}
                      onChange={() => toggle(ticket.id)}
                    />
                    Select
                  </label>
                  <Link to={`/scp/tickets/${ticket.id}`} className="block">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-medium text-ink-800">
                          #{ticket.number} {ticket.subject}
                        </p>
                        {ticket.snippet ? (
                          <p className="mt-1 line-clamp-2 text-xs text-ink-500">
                            {stripHtml(ticket.snippet)}
                          </p>
                        ) : null}
                      </div>
                      <StatusBadge
                        status={
                          String(
                            ticket.status || lastSegment(ticket.values.status),
                          ).toLowerCase() as TicketStatus
                        }
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2 text-sm text-ink-600">
                      <PriorityBadge
                        priority={
                          String(ticket.priority).toLowerCase() as Priority
                        }
                      />
                      {ticket.department ? (
                        <span className="truncate max-w-[12rem]">
                          {ticket.department}
                        </span>
                      ) : null}
                      <span className="truncate max-w-[12rem]">
                        {ticket.assignee || "Unassigned"}
                      </span>
                      <span>{renderUpdated(ticket.updatedAt)}</span>
                      {ticket.overdue ? (
                        <span className="text-rose-600 font-medium">
                          overdue
                        </span>
                      ) : null}
                    </div>
                  </Link>
                </li>
              ))}
          {tickets.length === 0 && (
            <Card className="mt-6 text-center py-12">
              <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-100 text-brand-600">
                <Inbox className="h-7 w-7" />
              </div>
              <h3 className="mt-4 text-sm font-semibold text-ink-800">
                No tickets in this queue.
              </h3>
              <p className="mt-1 text-sm text-ink-500">
                There are no tickets matching{" "}
                {hasActiveFilters ? "the current filters" : "this queue"}.{" "}
                {hasActiveFilters ? (
                  <Button
                    variant="ghost"
                    type="button"
                    className="text-brand-600 hover:text-brand-700 font-medium underline underline-offset-4"
                    onClick={resetFilters}
                  >
                    Reset filters
                  </Button>
                ) : null}
              </p>
              <div className="mt-6 flex items-center justify-center gap-2">
                <Link to="/scp/tickets/new" className={btnPrimary}>
                  Open ticket
                </Link>
              </div>
            </Card>
          )}
        </ul>
      )}

      {!loading && tickets.length === 0 ? (
        <p className="mt-4 text-sm text-ink-600 lg:hidden">
          No tickets in this queue.
        </p>
      ) : null}

      <div className="-mx-3 hidden overflow-x-auto px-3 lg:mx-0 lg:block lg:px-0">
        <Table className="w-full min-w-[52rem] text-left text-sm">
          <TableHeader className="sticky top-0 z-20 bg-paper text-ink-600">
            <TableRow>
              <TableCell variant="header" className="w-10 px-4 py-3">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  defaultChecked={allSelected}
                  onChange={(event) =>
                    setSelected(
                      event.target.checked
                        ? tickets.map((ticket) => ticket.id)
                        : [],
                    )
                  }
                  aria-label="Select all tickets on this page"
                />
              </TableCell>
              {columns.map((column) => {
                const active = activeSort?.field === column.path;
                return (
                  <TableCell
                    key={column.path}
                    variant="header"
                    className="bg-paper whitespace-nowrap px-4 py-3 font-medium"
                  >
                    <Button
                      variant="ghost"
                      type="button"
                      className={active ? "text-brand-700" : undefined}
                      onClick={() => changeSort(column)}
                    >
                      {column.label}
                      {active
                        ? activeSort?.direction === "asc"
                          ? " ↑"
                          : " ↓"
                        : ""}
                    </Button>
                  </TableCell>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {tickets.map((ticket) => (
              <TableRow
                key={ticket.id}
                className={`border-t border-line align-top transition-colors ${
                  selected.includes(ticket.id)
                    ? "bg-brand-50 ring-1 ring-brand-200"
                    : "hover:bg-paper/50"
                }`}
              >
                <TableCell className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={selected.includes(ticket.id)}
                    onChange={() => toggle(ticket.id)}
                    aria-label={`Select ticket ${ticket.number}`}
                  />
                </TableCell>
                {columns.map((column) => (
                  <TableCell
                    key={column.path}
                    className="max-w-[22rem] break-words px-4 py-3 align-top"
                  >
                    {renderCell(ticket, column)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
            {tickets.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={1 + columns.length}
                  className="px-4 py-12 text-center"
                >
                  <Card className="inline-block text-center py-10">
                    <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-100 text-brand-600 mb-4">
                      <Inbox className="h-7 w-7" />
                    </div>
                    <h3 className="text-sm font-semibold text-ink-800">
                      No tickets in this queue.
                    </h3>
                    <p className="mt-1 text-sm text-ink-500">
                      There are no tickets matching{" "}
                      {hasActiveFilters ? "the current filters" : "this queue"}.{" "}
                      {hasActiveFilters ? (
                        <Button
                          variant="ghost"
                          type="button"
                          className="text-brand-600 hover:text-brand-700 font-medium underline underline-offset-4"
                          onClick={resetFilters}
                        >
                          Reset filters
                        </Button>
                      ) : null}
                    </p>
                    {!hasActiveFilters && (
                      <div className="mt-6 flex items-center justify-center gap-2">
                        <Link to="/scp/tickets/new" className={btnPrimary}>
                          Open ticket
                        </Link>
                      </div>
                    )}
                  </Card>
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
        {loading && tickets.length === 0 ? (
          <p className="px-4 py-6 text-sm text-ink-600">Loading tickets…</p>
        ) : null}
      </div>

      {result && result.pages > 1 ? (
        <div className="mt-4 flex items-center justify-between gap-3">
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            disabled={result.page <= 1 || loading}
            onClick={() => patch("page", String(result.page - 1))}
          >
            Previous
          </Button>
          <span className="text-sm text-ink-600">
            Page {result.page} of {result.pages}
          </span>
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            disabled={result.page >= result.pages || loading}
            onClick={() => patch("page", String(result.page + 1))}
          >
            Next
          </Button>
        </div>
      ) : null}
    </div>
  );
}

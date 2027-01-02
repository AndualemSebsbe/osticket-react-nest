import { Injectable, Inject, ForbiddenException } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { scopedDeptId } from "../common/staff-scope";

export interface DashboardActor {
  staffId: number;
  role: "agent" | "admin" | "superadmin";
  email?: string;
  deptId?: number;
}

export interface TabularReport {
  columns: string[];
  data: Array<Array<string | number>>;
}

export interface PlotData {
  times: string[];
  timestamps: number[];
  events: string[];
  plots: Record<string, number[]>;
  totals: Record<string, number>;
}

export interface Timeframe {
  start: string;
  stop: string;
  period: string;
  displayRange: string;
  startDateInput: string;
  endDateInput?: string;
  granularity?: "hour" | "day";
}

export interface Workload {
  open: number;
  pending: number;
  overdue: number;
  assigned?: number;
  unassigned: number;
  closed?: number;
  reopened?: number;
}

export interface DashboardOverview {
  scope?: "agent" | "admin" | "superadmin";
  timeframe: Timeframe;
  workload: Workload;
  plots: PlotData;
  tables: {
    dept: TabularReport;
    topic: TabularReport;
    staff: TabularReport;
  };
}

export type ReportPreset = "today" | "week" | "month" | "custom";

export interface AgentReportDepartment {
  id: string;
  name: string;
  active: boolean;
  adminCount: number;
  agentCount: number;
}

export interface AgentReportPerson {
  id: string;
  name: string;
  username: string;
  email: string;
  avatar: string;
  role: "agent" | "admin" | "superadmin";
  active: boolean;
  deptId: string;
  deptName: string;
  openedInPeriod: number;
  openInPeriod: number;
  pendingInPeriod: number;
  assignedInPeriod: number;
  closedInPeriod: number;
  reopenedInPeriod: number;
  overdueInPeriod: number;
  deletedInPeriod: number;
  liveOpen: number;
  liveAssigned: number;
  livePending: number;
  liveOverdue: number;
  liveClosed: number;
  liveReopened: number;
  liveTotal: number;
  avgServiceHours: string;
  avgResponseHours: string;
}

export interface AgentReportSummary {
  totalStaff: number;
  openInPeriod: number;
  pendingInPeriod: number;
  openedInPeriod: number;
  assignedInPeriod: number;
  closedInPeriod: number;
  reopenedInPeriod: number;
  overdueInPeriod: number;
  deletedInPeriod: number;
  liveOpen: number;
  livePending: number;
  liveOverdue: number;
}

export interface StaffQueueSeries {
  id: string;
  title: string;
}

export interface StaffQueueBreakdownPerson {
  id: string;
  name: string;
  /** Count of tickets currently in each queue, keyed by StaffQueueSeries.id. */
  counts: Record<string, number>;
  /** Total tickets currently assigned to this staff member (all statuses). */
  total: number;
}

export interface StaffQueueBreakdown {
  queues: StaffQueueSeries[];
  staff: StaffQueueBreakdownPerson[];
}

export interface AgentReportResponse {
  scope: "admin" | "superadmin";
  timeframe: {
    preset: ReportPreset;
    start: string;
    stop: string;
    startDateInput: string;
    endDateInput: string;
    displayRange: string;
    granularity: "hour" | "day";
  };
  currentDept: AgentReportDepartment | null;
  departments: AgentReportDepartment[];
  deptAdmins: AgentReportPerson[];
  staff: AgentReportPerson[];
  summary: AgentReportSummary;
  chart: PlotData;
  queueBreakdown: StaffQueueBreakdown;
  selectedStaffId: string | null;
}

export interface AgentReportQuery {
  preset?: string;
  start?: string;
  end?: string;
  q?: string;
  deptId?: string;
  role?: string;
  staffId?: string;
}

const EVENT_NAMES: Record<number, string> = {
  1: "Created",
  2: "Closed",
  3: "Reopened",
  4: "Assigned",
  5: "Released",
  6: "Transferred",
  7: "Referred",
  8: "Overdue",
  9: "Edited",
  10: "Viewed",
  11: "Error",
  12: "Collab",
  13: "Resent",
  14: "Deleted",
  15: "Merged",
  16: "Unlinked",
  17: "Linked",
};

const PLOT_EVENT_IDS = [1, 2, 3, 4, 8, 6]; // Created, Closed, Reopened, Assigned, Overdue, Transferred

const PERIOD_CHOICES: Record<string, string> = {
  now: "Up to today",
  today: "Single Day",
  "+7 days": "One Week",
  "+14 days": "Two Weeks",
  "+1 month": "One Month",
  "+3 months": "One Quarter",
};

/**
 * Current-workload ticket queues shown in the per-staff queue distribution bar
 * chart. These are the same live queue metrics as the dashboard's Current
 * Workload cards (getWorkload) and the report table's Live columns, broken down
 * by direct assignee. Ownership/global queues such as "Unassigned" and
 * "All Tickets" are intentionally excluded because they are not attributable
 * to a single staff member.
 *
 * Queue membership is a live snapshot (current ticket state), independent of
 * the report's historical timeframe. Queues overlap by design (Overdue and
 * Reopened are subsets of Open/Pending; Assigned is the staff's total active
 * workload), so each count is an independent queue membership.
 */
const STAFF_QUEUE_SERIES: StaffQueueSeries[] = [
  { id: "open", title: "Open" },
  { id: "assigned", title: "Assigned" },
  { id: "pending", title: "Pending" },
  { id: "overdue", title: "Overdue" },
  { id: "closed", title: "Closed" },
  { id: "reopened", title: "Reopened" },
];

function parseExtra(raw: string | null | undefined): Record<string, any> {
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return {};
  }
}

function formatDateYMD(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseLocalDateYMD(input?: string): Date | null {
  if (!input) return null;
  const trimmed = String(input).trim();
  const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]) - 1;
    const day = Number(m[3]);
    const d = new Date(year, month, day, 0, 0, 0, 0);
    return isNaN(d.getTime()) ? null : d;
  }
  const parsed = new Date(trimmed);
  if (isNaN(parsed.getTime())) return null;
  parsed.setHours(0, 0, 0, 0);
  return parsed;
}

function buildDisplayRange(startDate: Date, stopDate: Date): string {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const startFmt = startDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  const stopFmt = stopDate.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
  if (formatDateYMD(startDate) === formatDateYMD(stopDate)) {
    return `${startFmt} (${timezone})`;
  }
  return `${startFmt} - ${stopFmt} (${timezone})`;
}

@Injectable()
export class DashboardService {
  constructor(@Inject(PrismaService) private prisma: PrismaService) {}

  parseTimeframe(
    startInput?: string,
    periodInput?: string,
    endInput?: string,
  ): { startDate: Date; stopDate: Date; timeframe: Timeframe } {
    const explicitEnd = parseLocalDateYMD(endInput);
    const hasCustomRange =
      Boolean(
        explicitEnd && String(periodInput || "").toLowerCase() === "custom",
      ) || Boolean(explicitEnd && !periodInput);

    const period = hasCustomRange
      ? "custom"
      : periodInput &&
          Object.prototype.hasOwnProperty.call(PERIOD_CHOICES, periodInput)
        ? periodInput
        : "now";

    let startDate = parseLocalDateYMD(startInput);
    if (!startDate) {
      startDate = new Date();
      if (period !== "today") {
        startDate.setMonth(startDate.getMonth() - 1);
      }
    }
    startDate.setHours(0, 0, 0, 0);

    let stopDate: Date;
    if (explicitEnd && (period === "custom" || !periodInput)) {
      stopDate = new Date(explicitEnd);
      stopDate.setHours(23, 59, 59, 999);
      if (startDate > stopDate) {
        const tmp = new Date(startDate);
        startDate = new Date(stopDate);
        startDate.setHours(0, 0, 0, 0);
        stopDate = tmp;
        stopDate.setHours(23, 59, 59, 999);
      }
    } else if (explicitEnd && period !== "now") {
      stopDate = new Date(explicitEnd);
      stopDate.setHours(23, 59, 59, 999);
      startDate = new Date(explicitEnd);
      startDate.setHours(0, 0, 0, 0);
      if (period === "+7 days") {
        startDate.setDate(startDate.getDate() - 6);
      } else if (period === "+14 days") {
        startDate.setDate(startDate.getDate() - 13);
      } else if (period === "+1 month") {
        startDate.setMonth(startDate.getMonth() - 1);
        startDate.setDate(startDate.getDate() + 1);
      } else if (period === "+3 months") {
        startDate.setMonth(startDate.getMonth() - 3);
        startDate.setDate(startDate.getDate() + 1);
      }
    } else if (period === "today") {
      stopDate = new Date(startDate);
      stopDate.setHours(23, 59, 59, 999);
    } else if (period === "now") {
      stopDate = new Date();
    } else if (period === "+7 days") {
      stopDate = new Date(startDate.getTime() + 6 * 86400000);
      stopDate.setHours(23, 59, 59, 999);
    } else if (period === "+14 days") {
      stopDate = new Date(startDate.getTime() + 13 * 86400000);
      stopDate.setHours(23, 59, 59, 999);
    } else if (period === "+1 month") {
      stopDate = new Date(startDate);
      stopDate.setMonth(stopDate.getMonth() + 1);
      stopDate.setDate(stopDate.getDate() - 1);
      stopDate.setHours(23, 59, 59, 999);
    } else if (period === "+3 months") {
      stopDate = new Date(startDate);
      stopDate.setMonth(stopDate.getMonth() + 3);
      stopDate.setDate(stopDate.getDate() - 1);
      stopDate.setHours(23, 59, 59, 999);
    } else {
      stopDate = new Date();
    }

    const granularity: "hour" | "day" =
      formatDateYMD(startDate) === formatDateYMD(stopDate) ? "hour" : "day";

    return {
      startDate,
      stopDate,
      timeframe: {
        start: startDate.toISOString(),
        stop: stopDate.toISOString(),
        period,
        displayRange: buildDisplayRange(startDate, stopDate),
        startDateInput: formatDateYMD(startDate),
        endDateInput: formatDateYMD(stopDate),
        granularity,
      },
    };
  }

  parseReportTimeframe(
    presetInput?: string,
    startInput?: string,
    endInput?: string,
  ): {
    startDate: Date;
    stopDate: Date;
    preset: ReportPreset;
    granularity: "hour" | "day";
    startDateInput: string;
    endDateInput: string;
    displayRange: string;
  } {
    const rawPreset = String(presetInput || "week").toLowerCase();
    const preset: ReportPreset =
      rawPreset === "today" || rawPreset === "day"
        ? "today"
        : rawPreset === "month"
          ? "month"
          : rawPreset === "custom"
            ? "custom"
            : "week";

    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let startDate: Date;
    let stopDate: Date;

    if (preset === "today") {
      startDate = parseLocalDateYMD(startInput) || new Date(today);
      startDate.setHours(0, 0, 0, 0);
      stopDate = new Date(startDate);
      stopDate.setHours(23, 59, 59, 999);
    } else if (preset === "week") {
      const parsedStart = parseLocalDateYMD(startInput);
      const parsedEnd = parseLocalDateYMD(endInput);
      if (parsedStart && parsedEnd) {
        startDate = parsedStart;
        stopDate = parsedEnd;
      } else if (parsedStart) {
        startDate = parsedStart;
        stopDate = new Date(parsedStart.getTime() + 6 * 86400000);
      } else {
        // "This week": Monday of the current week through today.
        startDate = new Date(today);
        startDate.setDate(
          today.getDate() - ((today.getDay() + 6) % 7),
        );
        stopDate = new Date(today);
      }
      startDate.setHours(0, 0, 0, 0);
      stopDate.setHours(23, 59, 59, 999);
    } else if (preset === "month") {
      const parsedStart = parseLocalDateYMD(startInput);
      const parsedEnd = parseLocalDateYMD(endInput);
      if (parsedStart && parsedEnd) {
        startDate = parsedStart;
        stopDate = parsedEnd;
      } else if (parsedStart) {
        startDate = parsedStart;
        stopDate = new Date(parsedStart);
        stopDate.setMonth(stopDate.getMonth() + 1);
        stopDate.setDate(stopDate.getDate() - 1);
      } else {
        // "This month": 1st of the current month through today.
        startDate = new Date(today.getFullYear(), today.getMonth(), 1);
        stopDate = new Date(today);
      }
      startDate.setHours(0, 0, 0, 0);
      stopDate.setHours(23, 59, 59, 999);
    } else {
      startDate =
        parseLocalDateYMD(startInput) ||
        new Date(today.getTime() - 6 * 86400000);
      stopDate = parseLocalDateYMD(endInput) || new Date(today);
      startDate.setHours(0, 0, 0, 0);
      stopDate.setHours(23, 59, 59, 999);
    }

    if (startDate > stopDate) {
      const tmp = new Date(startDate);
      startDate = new Date(stopDate);
      startDate.setHours(0, 0, 0, 0);
      stopDate = tmp;
      stopDate.setHours(23, 59, 59, 999);
    }

    const startDateInput = formatDateYMD(startDate);
    const endDateInput = formatDateYMD(stopDate);
    const granularity: "hour" | "day" =
      startDateInput === endDateInput ? "hour" : "day";

    return {
      startDate,
      stopDate,
      preset,
      granularity,
      startDateInput,
      endDateInput,
      displayRange: buildDisplayRange(startDate, stopDate),
    };
  }

  private async resolveDeptScope(
    actor?: DashboardActor,
  ): Promise<number | null> {
    if (!actor || actor.role === "superadmin") return null;
    if (actor.role === "admin") {
      return scopedDeptId(this.prisma, {
        id: actor.staffId,
        email: actor.email,
        role: actor.role,
      });
    }
    return actor.deptId || null;
  }

  async getWorkload(filter?: {
    staffId?: number;
    deptId?: number;
  }): Promise<Workload> {
    const where: Record<string, any> = {};
    const targetStaffId = filter?.staffId ? BigInt(filter.staffId) : null;
    const teamIdSet = new Set<number>();

    if (filter?.staffId) {
      // Match the agent's Open queue scope (staffTicketScope / ticketInScope):
      // own tickets, team tickets, plus unassigned tickets in their departments
      // unless assigned_only is enabled.
      const [staff, deptAccess, teamMembers] = await Promise.all([
        this.prisma.staff.findUnique({
          where: { staff_id: filter.staffId },
          select: { dept_id: true, assigned_only: true },
        }),
        this.prisma.staffDeptAccess.findMany({
          where: { staff_id: filter.staffId },
          select: { dept_id: true },
        }),
        this.prisma.teamMember.findMany({
          where: { staff_id: BigInt(filter.staffId) },
          select: { team_id: true },
        }),
      ]);

      const deptIds = [
        ...new Set(
          [
            Number(staff?.dept_id || 0),
            ...deptAccess.map((access) => Number(access.dept_id)),
          ].filter(Boolean),
        ),
      ];
      const teamIds = [
        ...new Set(
          teamMembers.map((member) => Number(member.team_id)).filter(Boolean),
        ),
      ];
      for (const id of teamIds) teamIdSet.add(id);
      const assignedOnly = Boolean(Number(staff?.assigned_only));

      const orConditions: Record<string, any>[] = [
        { staff_id: BigInt(filter.staffId) },
      ];
      if (teamIds.length > 0) {
        orConditions.push({ team_id: { in: teamIds.map((id) => BigInt(id)) } });
      }
      if (!assignedOnly && deptIds.length > 0) {
        orConditions.push({
          staff_id: 0n,
          dept_id: { in: deptIds.map((id) => BigInt(id)) },
        });
      }
      where.OR = orConditions;
    } else if (filter?.deptId) {
      where.dept_id = BigInt(filter.deptId);
    }

    const [tickets, statuses] = await Promise.all([
      this.prisma.ticket.findMany({
        where,
        select: {
          status_id: true,
          isoverdue: true,
          staff_id: true,
          team_id: true,
          reopened: true,
        },
      }),
      this.prisma.ticketStatus.findMany({
        select: { id: true, state: true, name: true },
      }),
    ]);

    const statusMap = new Map(
      statuses.map((s) => [s.id.toString(), (s.state || s.name).toLowerCase()]),
    );

    let open = 0;
    let pending = 0;
    let overdue = 0;
    let assigned = 0;
    let unassigned = 0;
    let closed = 0;
    let reopened = 0;

    for (const t of tickets) {
      const state = statusMap.get(t.status_id.toString()) || "open";
      const isTeamAssigned = targetStaffId
        ? t.team_id > 0n && teamIdSet.has(Number(t.team_id))
        : false;
      const isAssignedToTarget = targetStaffId
        ? t.staff_id === targetStaffId || isTeamAssigned
        : false;
      const isDirectOrGlobal = !targetStaffId || isAssignedToTarget;

      const isClosedLike =
        state === "closed" || state === "archived" || state === "deleted";

      if (filter?.staffId && !isClosedLike && isAssignedToTarget) {
        assigned++;
      }

      if (state === "open") {
        open++;
        if (isDirectOrGlobal) {
          if (t.isoverdue === 1) overdue++;
          if (t.staff_id === 0n && t.team_id === 0n) {
            if (!filter?.staffId) unassigned++;
          } else if (!filter?.staffId) {
            assigned++;
          }
          if (t.reopened !== null) reopened++;
        }
      } else if (state === "pending" && isDirectOrGlobal) {
        pending++;
        if (t.isoverdue === 1) overdue++;
        if (t.reopened !== null) reopened++;
      } else if (state === "closed" && isDirectOrGlobal) {
        if (!filter?.staffId || isAssignedToTarget) {
          closed++;
        }
      }
    }

    return { open, pending, overdue, assigned, unassigned, closed, reopened };
  }

  async getPlotData(
    startDate: Date,
    stopDate: Date,
    filter?: { staffIds?: number[]; deptId?: number },
  ): Promise<PlotData> {
    const events = PLOT_EVENT_IDS.map((id) => EVENT_NAMES[id] || `Event ${id}`);
    const plots: Record<string, number[]> = {};
    const totals: Record<string, number> = {};
    for (const e of events) {
      plots[e] = [];
      totals[e] = 0;
    }

    const isSingleDay = formatDateYMD(startDate) === formatDateYMD(stopDate);
    const times: string[] = [];
    const timestamps: number[] = [];

    if (isSingleDay) {
      for (let h = 0; h < 24; h++) {
        const label = `${String(h).padStart(2, "0")}:00`;
        const dt = new Date(startDate);
        dt.setHours(h, 0, 0, 0);
        times.push(label);
        timestamps.push(Math.floor(dt.getTime() / 1000));
      }
    } else {
      const dayMs = 86400000;
      const current = new Date(startDate);
      current.setHours(0, 0, 0, 0);
      const endTarget = new Date(stopDate);
      endTarget.setHours(23, 59, 59, 999);

      while (current <= endTarget) {
        times.push(formatDateYMD(current));
        timestamps.push(Math.floor(current.getTime() / 1000));
        current.setTime(current.getTime() + dayMs);
      }

      if (!times.length) {
        times.push(formatDateYMD(startDate));
        timestamps.push(Math.floor(startDate.getTime() / 1000));
      }
    }

    if (filter?.staffIds && filter.staffIds.length === 0) {
      for (const e of events) {
        plots[e] = times.map(() => 0);
      }
      return { times, timestamps, events, plots, totals };
    }

    const params: any[] = [startDate, stopDate, PLOT_EVENT_IDS];
    let extraClause = "";
    if (filter?.staffIds && filter.staffIds.length > 0) {
      params.push(filter.staffIds.map((id) => BigInt(id)));
      extraClause += ` AND (e.staff_id = ANY($${params.length}::bigint[]) OR t.staff_id = ANY($${params.length}::bigint[]))`;
    }
    if (filter?.deptId) {
      params.push(BigInt(filter.deptId));
      extraClause += ` AND t.dept_id = $${params.length}::bigint`;
    }

    const bucketExpr = isSingleDay
      ? `LPAD(EXTRACT(HOUR FROM e.timestamp)::int::text, 2, '0') || ':00'`
      : `TO_CHAR(e.timestamp, 'YYYY-MM-DD')`;

    const rows: Array<{
      event_id: bigint | number;
      bucket: string;
      count: bigint | number;
    }> = await this.prisma.$queryRawUnsafe(
      `
        SELECT
          e.event_id,
          ${bucketExpr} AS bucket,
          COUNT(DISTINCT e.id) AS count
        FROM ost_thread_event e
        JOIN ost_thread th ON th.id = e.thread_id AND th.object_type = 'T'
        JOIN ost_ticket t ON t.ticket_id = th.object_id
        WHERE e.timestamp BETWEEN $1 AND $2
          AND e.annulled = 0
          AND e.thread_type = 'T'
          AND e.event_id = ANY($3::bigint[])
          ${extraClause}
        GROUP BY e.event_id, ${bucketExpr}
        ORDER BY bucket ASC;
        `,
      ...params,
    );

    const dataLookup = new Map<string, number>();
    for (const r of rows) {
      const eName = EVENT_NAMES[Number(r.event_id)];
      if (eName) {
        dataLookup.set(`${r.bucket}:${eName}`, Number(r.count));
      }
    }

    for (const t of times) {
      for (const e of events) {
        const count = dataLookup.get(`${t}:${e}`) || 0;
        plots[e].push(count);
        totals[e] += count;
      }
    }

    return { times, timestamps, events, plots, totals };
  }

  /**
   * Builds the Agent Report KPI totals and timeline chart from ticket activity
   * events, so each metric is counted at the time it actually happened:
   *   Open = created event, Reopened = reopened event, Assigned = assigned
   *   event, Closed = closed event, Overdue = overdue event, Transferred =
   *   transferred event. Updating a ticket later does not move its earlier
   *   activity into today.
   *
   * Chart buckets and KPI boxes come from the same rows, so every chart series
   * total always equals its KPI box.
   */
  private async getAgentReportEventData(
    startDate: Date,
    stopDate: Date,
    scope: {
      params: any[];
      deptClause: string;
      ticketStaffClause: string;
      assignedEventStaffClause: string;
      transferredStaffClause: string;
    },
  ): Promise<PlotData> {
    const events = [
      "Open",
      "Reopened",
      "Assigned",
      "Closed",
      "Overdue",
      "Transferred",
    ];
    const seriesByEventId: Record<number, string> = {
      1: "Open",
      3: "Reopened",
      4: "Assigned",
      2: "Closed",
      8: "Overdue",
      6: "Transferred",
    };
    const plots: Record<string, number[]> = {};
    const totals: Record<string, number> = {};
    for (const e of events) {
      plots[e] = [];
      totals[e] = 0;
    }

    const isSingleDay = formatDateYMD(startDate) === formatDateYMD(stopDate);
    const times: string[] = [];
    const timestamps: number[] = [];

    if (isSingleDay) {
      for (let h = 0; h < 24; h++) {
        const label = `${String(h).padStart(2, "0")}:00`;
        const dt = new Date(startDate);
        dt.setHours(h, 0, 0, 0);
        times.push(label);
        timestamps.push(Math.floor(dt.getTime() / 1000));
      }
    } else {
      const dayMs = 86400000;
      const current = new Date(startDate);
      current.setHours(0, 0, 0, 0);
      const endTarget = new Date(stopDate);
      endTarget.setHours(23, 59, 59, 999);
      while (current <= endTarget) {
        times.push(formatDateYMD(current));
        timestamps.push(Math.floor(current.getTime() / 1000));
        current.setTime(current.getTime() + dayMs);
      }
      if (!times.length) {
        times.push(formatDateYMD(startDate));
        timestamps.push(Math.floor(startDate.getTime() / 1000));
      }
    }

    for (const e of events) {
      plots[e] = times.map(() => 0);
    }

    const bucketExpr = isSingleDay
      ? `LPAD(EXTRACT(HOUR FROM e.timestamp)::int::text, 2, '0') || ':00'`
      : `TO_CHAR(e.timestamp, 'YYYY-MM-DD')`;

    const rows = await this.prisma.$queryRawUnsafe<any[]>(
      `
      SELECT e.event_id, ${bucketExpr} AS bucket, COUNT(DISTINCT e.id)::int AS count
      FROM ost_thread_event e
      JOIN ost_thread th ON th.id = e.thread_id AND th.object_type = 'T'
      JOIN ost_ticket t ON t.ticket_id = th.object_id
      WHERE e.timestamp BETWEEN $1 AND $2
        AND e.annulled = 0
        AND e.thread_type = 'T'
        AND e.event_id IN (1, 2, 3, 4, 6, 8)
        ${scope.deptClause}
        AND (
          (e.event_id IN (1, 2, 3, 8) ${scope.ticketStaffClause})
          OR (e.event_id = 4 ${scope.assignedEventStaffClause})
          OR (e.event_id = 6 ${scope.transferredStaffClause})
        )
        -- Closed and Reopened are mutually exclusive: only the latest of the
        -- two counts, so a reopened ticket is not also counted as closed and
        -- a ticket closed again after reopening is not also counted as reopened.
        AND (
          e.event_id NOT IN (2, 3)
          OR NOT EXISTS (
            SELECT 1
            FROM ost_thread_event e2
            WHERE e2.thread_id = e.thread_id
              AND e2.annulled = 0
              AND e2.thread_type = 'T'
              AND e2.event_id IN (2, 3)
              AND (
                e2.timestamp > e.timestamp
                OR (e2.timestamp = e.timestamp AND e2.id > e.id)
              )
          )
        )
      GROUP BY e.event_id, ${bucketExpr};
      `,
      ...scope.params,
    );

    const timeIndex = new Map(times.map((t, idx) => [t, idx]));
    for (const row of rows) {
      const series = seriesByEventId[Number(row.event_id)];
      const idx = timeIndex.get(String(row.bucket));
      const count = Number(row.count || 0);
      if (!series || idx === undefined || !plots[series]) continue;
      plots[series][idx] += count;
      totals[series] += count;
    }

    return { times, timestamps, events, plots, totals };
  }

  async getTabularData(
    group: "dept" | "topic" | "staff",
    startDate: Date,
    stopDate: Date,
    scope?: { staffId?: number; deptId?: number },
  ): Promise<TabularReport> {
    const dashHeaders = [
      "Opened",
      "Assigned",
      "Overdue",
      "Closed",
      "Reopened",
      "Deleted",
      "Service Time",
      "Response Time",
    ];

    if (group === "dept") {
      const headers = ["Department", ...dashHeaders];
      const departments = await this.prisma.department.findMany({
        where: scope?.deptId ? { id: BigInt(scope.deptId) } : undefined,
        orderBy: { name: "asc" },
      });

      const deptParams: any[] = [startDate, stopDate];
      const deptFilterEvent = scope?.deptId ? ` AND dept_id = $3::bigint` : "";
      const deptFilterCEvent = scope?.deptId
        ? ` AND c.dept_id = $3::bigint`
        : "";
      const deptFilterTicket = scope?.deptId
        ? ` AND t.dept_id = $3::bigint`
        : "";
      if (scope?.deptId) deptParams.push(BigInt(scope.deptId));

      const stats: any[] = await this.prisma.$queryRawUnsafe(
        `
        SELECT
          dept_id,
          COUNT(CASE WHEN event_id = 1 THEN 1 END)::int as opened,
          COUNT(CASE WHEN event_id = 4 THEN 1 END)::int as assigned,
          COUNT(CASE WHEN event_id = 8 THEN 1 END)::int as overdue,
          COUNT(CASE WHEN event_id = 2 THEN 1 END)::int as closed,
          COUNT(CASE WHEN event_id = 3 THEN 1 END)::int as reopened,
          COUNT(CASE WHEN event_id = 14 THEN 1 END)::int as deleted
        FROM ost_thread_event
        WHERE timestamp BETWEEN $1 AND $2
          AND annulled = 0
          AND thread_type = 'T'
          ${deptFilterEvent}
        GROUP BY dept_id;
      `,
        ...deptParams,
      );

      const serviceTimes: any[] = await this.prisma.$queryRawUnsafe(
        `
        SELECT
          c.dept_id,
          AVG(EXTRACT(EPOCH FROM (c.timestamp - o.timestamp)) / 3600.0) as avg_service_hours
        FROM ost_thread_event c
        JOIN ost_thread_event o ON c.thread_id = o.thread_id AND o.event_id = 1 AND o.annulled = 0
        WHERE c.event_id = 2
          AND c.annulled = 0
          AND c.thread_type = 'T'
          AND c.timestamp BETWEEN $1 AND $2
          ${deptFilterCEvent}
        GROUP BY c.dept_id;
      `,
        ...deptParams,
      );

      const responseTimes: any[] = await this.prisma.$queryRawUnsafe(
        `
        SELECT
          t.dept_id,
          AVG(EXTRACT(EPOCH FROM (r.created - m.created)) / 3600.0) as avg_response_hours
        FROM ost_thread_entry r
        JOIN ost_thread th ON th.id = r.thread_id AND th.object_type = 'T'
        JOIN ost_ticket t ON t.ticket_id = th.object_id
        CROSS JOIN LATERAL (
          SELECT created
          FROM ost_thread_entry
          WHERE thread_id = r.thread_id
            AND type = 'M'
            AND created <= r.created
          ORDER BY created DESC
          LIMIT 1
        ) m
        WHERE r.type = 'R'
          AND r.created BETWEEN $1 AND $2
          ${deptFilterTicket}
        GROUP BY t.dept_id;
      `,
        ...deptParams,
      );

      const statsMap = new Map(stats.map((s) => [String(s.dept_id), s]));
      const serviceMap = new Map(
        serviceTimes.map((s) => [
          String(s.dept_id),
          Number(s.avg_service_hours),
        ]),
      );
      const responseMap = new Map(
        responseTimes.map((r) => [
          String(r.dept_id),
          Number(r.avg_response_hours),
        ]),
      );

      const rows: Array<Array<string | number>> = departments.map((dept) => {
        const id = String(dept.id);
        const st = statsMap.get(id);
        let statusSuffix = "";
        if (dept.flags & 2) statusSuffix = " - Archived";
        else if (!(dept.flags & 1)) statusSuffix = " - Disabled";

        const name = `${dept.name}${statusSuffix}`;
        const opened = st?.opened || 0;
        const assigned = st?.assigned || 0;
        const overdue = st?.overdue || 0;
        const closed = st?.closed || 0;
        const reopened = st?.reopened || 0;
        const deleted = st?.deleted || 0;

        const svc = serviceMap.get(id);
        const resp = responseMap.get(id);
        const serviceTimeStr = svc != null ? svc.toFixed(1) : "0.0";
        const responseTimeStr = resp != null ? resp.toFixed(1) : "0.0";

        return [
          name,
          opened,
          assigned,
          overdue,
          closed,
          reopened,
          deleted,
          serviceTimeStr,
          responseTimeStr,
        ];
      });

      return { columns: headers, data: rows };
    }

    if (group === "topic") {
      const headers = ["Help Topic", ...dashHeaders];
      const topics = await this.prisma.helpTopic.findMany({
        orderBy: { topic: "asc" },
      });

      const topicParams: any[] = [startDate, stopDate];
      const deptFilterEvent = scope?.deptId ? ` AND dept_id = $3::bigint` : "";
      const deptFilterCEvent = scope?.deptId
        ? ` AND c.dept_id = $3::bigint`
        : "";
      const deptFilterTicket = scope?.deptId
        ? ` AND t.dept_id = $3::bigint`
        : "";
      if (scope?.deptId) topicParams.push(BigInt(scope.deptId));

      const stats: any[] = await this.prisma.$queryRawUnsafe(
        `
        SELECT
          topic_id,
          COUNT(CASE WHEN event_id = 1 THEN 1 END)::int as opened,
          COUNT(CASE WHEN event_id = 4 THEN 1 END)::int as assigned,
          COUNT(CASE WHEN event_id = 8 THEN 1 END)::int as overdue,
          COUNT(CASE WHEN event_id = 2 THEN 1 END)::int as closed,
          COUNT(CASE WHEN event_id = 3 THEN 1 END)::int as reopened,
          COUNT(CASE WHEN event_id = 14 THEN 1 END)::int as deleted
        FROM ost_thread_event
        WHERE timestamp BETWEEN $1 AND $2
          AND annulled = 0
          AND thread_type = 'T'
          AND topic_id > 0
          ${deptFilterEvent}
        GROUP BY topic_id;
      `,
        ...topicParams,
      );

      const serviceTimes: any[] = await this.prisma.$queryRawUnsafe(
        `
        SELECT
          c.topic_id,
          AVG(EXTRACT(EPOCH FROM (c.timestamp - o.timestamp)) / 3600.0) as avg_service_hours
        FROM ost_thread_event c
        JOIN ost_thread_event o ON c.thread_id = o.thread_id AND o.event_id = 1 AND o.annulled = 0
        WHERE c.event_id = 2
          AND c.annulled = 0
          AND c.thread_type = 'T'
          AND c.topic_id > 0
          AND c.timestamp BETWEEN $1 AND $2
          ${deptFilterCEvent}
        GROUP BY c.topic_id;
      `,
        ...topicParams,
      );

      const responseTimes: any[] = await this.prisma.$queryRawUnsafe(
        `
        SELECT
          t.topic_id,
          AVG(EXTRACT(EPOCH FROM (r.created - m.created)) / 3600.0) as avg_response_hours
        FROM ost_thread_entry r
        JOIN ost_thread th ON th.id = r.thread_id AND th.object_type = 'T'
        JOIN ost_ticket t ON t.ticket_id = th.object_id
        CROSS JOIN LATERAL (
          SELECT created
          FROM ost_thread_entry
          WHERE thread_id = r.thread_id
            AND type = 'M'
            AND created <= r.created
          ORDER BY created DESC
          LIMIT 1
        ) m
        WHERE r.type = 'R'
          AND t.topic_id > 0
          AND r.created BETWEEN $1 AND $2
          ${deptFilterTicket}
        GROUP BY t.topic_id;
      `,
        ...topicParams,
      );

      const statsMap = new Map(stats.map((s) => [String(s.topic_id), s]));
      const serviceMap = new Map(
        serviceTimes.map((s) => [
          String(s.topic_id),
          Number(s.avg_service_hours),
        ]),
      );
      const responseMap = new Map(
        responseTimes.map((r) => [
          String(r.topic_id),
          Number(r.avg_response_hours),
        ]),
      );

      const rows: Array<Array<string | number>> = topics.map((t) => {
        const id = String(t.topic_id);
        const st = statsMap.get(id);
        let statusSuffix = "";
        if (Number(t.flags || 0) & 2) statusSuffix = " - Archived";
        else if (t.ispublic === 0) statusSuffix = " - Disabled";

        const name = `${t.topic}${statusSuffix}`;
        const opened = st?.opened || 0;
        const assigned = st?.assigned || 0;
        const overdue = st?.overdue || 0;
        const closed = st?.closed || 0;
        const reopened = st?.reopened || 0;
        const deleted = st?.deleted || 0;

        const svc = serviceMap.get(id);
        const resp = responseMap.get(id);
        const serviceTimeStr = svc != null ? svc.toFixed(1) : "0.0";
        const responseTimeStr = resp != null ? resp.toFixed(1) : "0.0";

        return [
          name,
          opened,
          assigned,
          overdue,
          closed,
          reopened,
          deleted,
          serviceTimeStr,
          responseTimeStr,
        ];
      });

      return { columns: headers, data: rows };
    }

    // Default to 'staff'
    const headers = ["Agent", ...dashHeaders];
    const staffWhere: Record<string, any> = {};
    if (scope?.staffId) {
      staffWhere.staff_id = scope.staffId;
    } else if (scope?.deptId) {
      staffWhere.dept_id = scope.deptId;
    }

    const staffList = await this.prisma.staff.findMany({
      where: staffWhere,
      orderBy: [{ firstname: "asc" }, { lastname: "asc" }],
    });

    const staffParams: any[] = [startDate, stopDate];
    let staffClause = "";
    let cStaffClause = "";
    let rStaffClause = "";
    if (scope?.staffId) {
      staffParams.push(BigInt(scope.staffId));
      staffClause = ` AND staff_id = $3::bigint`;
      cStaffClause = ` AND c.staff_id = $3::bigint`;
      rStaffClause = ` AND r.staff_id = $3::bigint`;
    } else if (scope?.deptId) {
      staffParams.push(BigInt(scope.deptId));
      staffClause = ` AND dept_id = $3::bigint`;
      cStaffClause = ` AND c.dept_id = $3::bigint`;
      rStaffClause = "";
    }

    const stats: any[] = await this.prisma.$queryRawUnsafe(
      `
      SELECT
        staff_id,
        COUNT(CASE WHEN event_id = 1 THEN 1 END)::int as opened,
        COUNT(CASE WHEN event_id = 4 THEN 1 END)::int as assigned,
        COUNT(CASE WHEN event_id = 8 THEN 1 END)::int as overdue,
        COUNT(CASE WHEN event_id = 2 THEN 1 END)::int as closed,
        COUNT(CASE WHEN event_id = 3 THEN 1 END)::int as reopened,
        COUNT(CASE WHEN event_id = 14 THEN 1 END)::int as deleted
      FROM ost_thread_event
      WHERE timestamp BETWEEN $1 AND $2
        AND annulled = 0
        AND thread_type = 'T'
        AND staff_id > 0
        ${staffClause}
      GROUP BY staff_id;
    `,
      ...staffParams,
    );

    const serviceTimes: any[] = await this.prisma.$queryRawUnsafe(
      `
      SELECT
        c.staff_id,
        AVG(EXTRACT(EPOCH FROM (c.timestamp - o.timestamp)) / 3600.0) as avg_service_hours
      FROM ost_thread_event c
      JOIN ost_thread_event o ON c.thread_id = o.thread_id AND o.event_id = 1 AND o.annulled = 0
      WHERE c.event_id = 2
        AND c.annulled = 0
        AND c.thread_type = 'T'
        AND c.staff_id > 0
        AND c.timestamp BETWEEN $1 AND $2
        ${cStaffClause}
      GROUP BY c.staff_id;
    `,
      ...staffParams,
    );

    const responseTimes: any[] = await this.prisma.$queryRawUnsafe(
      `
      SELECT
        r.staff_id,
        AVG(EXTRACT(EPOCH FROM (r.created - m.created)) / 3600.0) as avg_response_hours
      FROM ost_thread_entry r
      CROSS JOIN LATERAL (
        SELECT created
        FROM ost_thread_entry
        WHERE thread_id = r.thread_id
          AND type = 'M'
          AND created <= r.created
        ORDER BY created DESC
        LIMIT 1
      ) m
      WHERE r.type = 'R'
        AND r.staff_id > 0
        AND r.created BETWEEN $1 AND $2
        ${rStaffClause}
      GROUP BY r.staff_id;
    `,
      ...(rStaffClause ? staffParams : [startDate, stopDate]),
    );

    const statsMap = new Map(stats.map((s) => [String(s.staff_id), s]));
    const serviceMap = new Map(
      serviceTimes.map((s) => [
        String(s.staff_id),
        Number(s.avg_service_hours),
      ]),
    );
    const responseMap = new Map(
      responseTimes.map((r) => [
        String(r.staff_id),
        Number(r.avg_response_hours),
      ]),
    );

    const rows: Array<Array<string | number>> = staffList.map((s) => {
      const id = String(s.staff_id);
      const st = statsMap.get(id);
      let statusSuffix = "";
      if (!s.isactive) statusSuffix = " - Disabled";

      const agentName =
        [s.firstname, s.lastname].filter(Boolean).join(" ") || s.username;
      const name = `${agentName}${statusSuffix}`;
      const opened = st?.opened || 0;
      const assigned = st?.assigned || 0;
      const overdue = st?.overdue || 0;
      const closed = st?.closed || 0;
      const reopened = st?.reopened || 0;
      const deleted = st?.deleted || 0;

      const svc = serviceMap.get(id);
      const resp = responseMap.get(id);
      const serviceTimeStr = svc != null ? svc.toFixed(1) : "0.0";
      const responseTimeStr = resp != null ? resp.toFixed(1) : "0.0";

      return [
        name,
        opened,
        assigned,
        overdue,
        closed,
        reopened,
        deleted,
        serviceTimeStr,
        responseTimeStr,
      ];
    });

    return { columns: headers, data: rows };
  }

  async getOverview(
    startInput?: string,
    periodInput?: string,
    actor?: DashboardActor,
    endInput?: string,
  ): Promise<DashboardOverview> {
    const { startDate, stopDate, timeframe } = this.parseTimeframe(
      startInput,
      periodInput,
      endInput,
    );

    // Agents may strictly see ONLY their own current statistics and activity.
    if (actor?.role === "agent") {
      const [workload, plots, staffTable] = await Promise.all([
        this.getWorkload({ staffId: actor.staffId }),
        this.getPlotData(startDate, stopDate, { staffIds: [actor.staffId] }),
        this.getTabularData("staff", startDate, stopDate, {
          staffId: actor.staffId,
        }),
      ]);
      return {
        scope: "agent",
        timeframe,
        workload,
        plots,
        tables: {
          dept: { columns: ["Department"], data: [] },
          topic: { columns: ["Help Topic"], data: [] },
          staff: staffTable,
        },
      };
    }

    const deptId =
      actor?.role === "admin" ? await this.resolveDeptScope(actor) : null;
    const filter = deptId ? { deptId } : undefined;

    const [workload, plots, deptTable, topicTable, staffTable] =
      await Promise.all([
        this.getWorkload(filter),
        this.getPlotData(startDate, stopDate, filter),
        this.getTabularData("dept", startDate, stopDate, filter),
        this.getTabularData("topic", startDate, stopDate, filter),
        this.getTabularData("staff", startDate, stopDate, filter),
      ]);

    return {
      scope: actor?.role === "admin" ? "admin" : "superadmin",
      timeframe,
      workload,
      plots,
      tables: {
        dept: deptTable,
        topic: topicTable,
        staff: staffTable,
      },
    };
  }

  async exportCsv(
    group: "dept" | "topic" | "staff",
    startInput?: string,
    periodInput?: string,
    actor?: DashboardActor,
    endInput?: string,
  ) {
    if (actor?.role === "agent" && group !== "staff") {
      throw new ForbiddenException(
        "Agents can only export their own statistics.",
      );
    }

    const { startDate, stopDate } = this.parseTimeframe(
      startInput,
      periodInput,
      endInput,
    );
    const scope =
      actor?.role === "agent"
        ? { staffId: actor.staffId }
        : actor?.role === "admin"
          ? { deptId: (await this.resolveDeptScope(actor)) || undefined }
          : undefined;

    const table = await this.getTabularData(group, startDate, stopDate, scope);

    const escapeCell = (v: string | number) =>
      '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const lines = [
      table.columns.map(escapeCell).join(","),
      ...table.data.map((row) => row.map(escapeCell).join(",")),
    ];

    const csvContent = "\uFEFF" + lines.join("\r\n");
    const ts = formatDateYMD(new Date()).replace(/-/g, "");
    const filename = `stats-${group}-${ts}.csv`;

    return { filename, csvContent };
  }

  private async computeStaffMetrics(
    staffRows: any[],
    deptMap: Map<number, string>,
    startDate: Date,
    stopDate: Date,
  ): Promise<AgentReportPerson[]> {
    if (!staffRows.length) return [];

    const staffIds = staffRows.map((s) => Number(s.staff_id));
    const staffBigIds = staffIds.map((id) => BigInt(id));

    const [eventStats, ticketStats, serviceTimes, responseTimes] =
      await Promise.all([
        this.prisma.$queryRawUnsafe<any[]>(
          `
        SELECT
          staff_id,
          COUNT(CASE WHEN event_id = 1 THEN 1 END)::int as opened,
          COUNT(CASE WHEN event_id = 4 THEN 1 END)::int as assigned,
          COUNT(CASE WHEN event_id = 8 THEN 1 END)::int as overdue,
          COUNT(CASE WHEN event_id = 2 THEN 1 END)::int as closed,
          COUNT(CASE WHEN event_id = 3 THEN 1 END)::int as reopened,
          COUNT(CASE WHEN event_id = 14 THEN 1 END)::int as deleted
        FROM ost_thread_event
        WHERE timestamp BETWEEN $1 AND $2
          AND annulled = 0
          AND thread_type = 'T'
          AND staff_id = ANY($3::bigint[])
        GROUP BY staff_id;
        `,
          startDate,
          stopDate,
          staffBigIds,
        ),
        this.prisma.$queryRawUnsafe<any[]>(
          `
        SELECT
          t.staff_id,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'open' AND t.updated BETWEEN $1 AND $2 THEN 1 END)::int as open_in_period,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'pending')) = 'pending' AND t.updated BETWEEN $1 AND $2 THEN 1 END)::int as pending_in_period,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'closed' AND t.updated BETWEEN $1 AND $2 THEN 1 END)::int as closed_in_period,
          COUNT(CASE WHEN t.reopened BETWEEN $1 AND $2 THEN 1 END)::int as reopened_in_period,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'open' AND t.isoverdue = 1 AND t.updated BETWEEN $1 AND $2 THEN 1 END)::int as overdue_in_period,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'open' THEN 1 END)::int as live_open,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'pending' THEN 1 END)::int as live_pending,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) IN ('open', 'pending') AND t.isoverdue = 1 THEN 1 END)::int as live_overdue,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) NOT IN ('closed', 'archived', 'deleted') THEN 1 END)::int as live_assigned,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'closed' THEN 1 END)::int as live_closed,
          COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) IN ('open', 'pending') AND t.reopened IS NOT NULL THEN 1 END)::int as live_reopened,
          COUNT(*)::int as live_total
        FROM ost_ticket t
        LEFT JOIN ost_ticket_status s ON s.id = t.status_id
        WHERE t.staff_id = ANY($3::bigint[])
        GROUP BY t.staff_id;
        `,
          startDate,
          stopDate,
          staffBigIds,
        ),
        this.prisma.$queryRawUnsafe<any[]>(
          `
        SELECT
          c.staff_id,
          AVG(EXTRACT(EPOCH FROM (c.timestamp - o.timestamp)) / 3600.0) as avg_service_hours
        FROM ost_thread_event c
        JOIN ost_thread_event o ON c.thread_id = o.thread_id AND o.event_id = 1 AND o.annulled = 0
        WHERE c.event_id = 2
          AND c.annulled = 0
          AND c.thread_type = 'T'
          AND c.staff_id = ANY($3::bigint[])
          AND c.timestamp BETWEEN $1 AND $2
        GROUP BY c.staff_id;
        `,
          startDate,
          stopDate,
          staffBigIds,
        ),
        this.prisma.$queryRawUnsafe<any[]>(
          `
        SELECT
          r.staff_id,
          AVG(EXTRACT(EPOCH FROM (r.created - m.created)) / 3600.0) as avg_response_hours
        FROM ost_thread_entry r
        CROSS JOIN LATERAL (
          SELECT created
          FROM ost_thread_entry
          WHERE thread_id = r.thread_id
            AND type = 'M'
            AND created <= r.created
          ORDER BY created DESC
          LIMIT 1
        ) m
        WHERE r.type = 'R'
          AND r.staff_id = ANY($3::bigint[])
          AND r.created BETWEEN $1 AND $2
        GROUP BY r.staff_id;
        `,
          startDate,
          stopDate,
          staffBigIds,
        ),
      ]);

    const evMap = new Map(eventStats.map((r) => [String(r.staff_id), r]));
    const tkMap = new Map(ticketStats.map((r) => [String(r.staff_id), r]));
    const svcMap = new Map(
      serviceTimes.map((r) => [
        String(r.staff_id),
        Number(r.avg_service_hours),
      ]),
    );
    const respMap = new Map(
      responseTimes.map((r) => [
        String(r.staff_id),
        Number(r.avg_response_hours),
      ]),
    );

    return staffRows.map((s) => {
      const id = String(s.staff_id);
      const extra = parseExtra(s.extra);
      const ev = evMap.get(id);
      const tk = tkMap.get(id);
      const svc = svcMap.get(id);
      const resp = respMap.get(id);
      const role: "agent" | "admin" | "superadmin" = Number(s.issuperadmin)
        ? "superadmin"
        : Number(s.isadmin)
          ? "admin"
          : "agent";
      const name =
        [s.firstname, s.lastname].filter(Boolean).join(" ") || s.username;

      return {
        id,
        name,
        username: s.username || "",
        email: s.email || "",
        avatar: String(extra.avatar || ""),
        role,
        active: Boolean(Number(s.isactive)),
        deptId: String(s.dept_id || ""),
        deptName: deptMap.get(Number(s.dept_id)) || "Unassigned",
        openedInPeriod: Number(ev?.opened || 0),
        openInPeriod: Number(tk?.open_in_period || 0),
        pendingInPeriod: Number(tk?.pending_in_period || 0),
        assignedInPeriod: Number(tk?.open_in_period || 0),
        closedInPeriod: Number(tk?.closed_in_period || 0),
        reopenedInPeriod: Number(tk?.reopened_in_period || 0),
        overdueInPeriod: Number(tk?.overdue_in_period || 0),
        deletedInPeriod: Number(ev?.deleted || 0),
        liveOpen: Number(tk?.live_open || 0),
        liveAssigned: Number(tk?.live_assigned || 0),
        livePending: Number(tk?.live_pending || 0),
        liveOverdue: Number(tk?.live_overdue || 0),
        liveClosed: Number(tk?.live_closed || 0),
        liveReopened: Number(tk?.live_reopened || 0),
        liveTotal: Number(tk?.live_total || 0),
        avgServiceHours:
          svc != null && Number.isFinite(svc) ? svc.toFixed(1) : "0.0",
        avgResponseHours:
          resp != null && Number.isFinite(resp) ? resp.toFixed(1) : "0.0",
      };
    });
  }

  /**
   * Builds the per-staff current-workload queue breakdown for the chart using
   * the exact same scoping and counting rules as getWorkload({ staffId }) on
   * the dashboard ("Current Workload" / "My Current Statistics"):
   *   - Own tickets (ost_ticket.staff_id = staffId)
   *   - Team tickets (ost_ticket.team_id in the staff member's teams)
   *   - Unassigned tickets in the staff member's departments (primary + access)
   *     when assigned_only is disabled (counted under Open)
   *
   * Batched into a single ticket query across all filtered staff rows so the
   * chart stays fast even for large staff lists while matching each staff
   * member's dashboard workload counts exactly.
   */
  private async buildStaffQueueBreakdown(
    staffRows: any[],
  ): Promise<StaffQueueBreakdown> {
    const queues = STAFF_QUEUE_SERIES.map((q) => ({ ...q }));
    if (staffRows.length === 0) {
      return { queues, staff: [] };
    }

    const staffIds = staffRows.map((s) => Number(s.staff_id));
    const staffBigIds = staffIds.map((id) => BigInt(id));

    const [deptAccessRows, teamMemberRows, statuses] = await Promise.all([
      this.prisma.staffDeptAccess.findMany({
        where: { staff_id: { in: staffIds } },
        select: { staff_id: true, dept_id: true },
      }),
      this.prisma.teamMember.findMany({
        where: { staff_id: { in: staffBigIds } },
        select: { staff_id: true, team_id: true },
      }),
      this.prisma.ticketStatus.findMany({
        select: { id: true, state: true, name: true },
      }),
    ]);

    const statusMap = new Map(
      statuses.map((s) => [s.id.toString(), (s.state || s.name).toLowerCase()]),
    );

    const accessDeptsByStaff = new Map<number, number[]>();
    for (const row of deptAccessRows) {
      const sid = Number(row.staff_id);
      const did = Number(row.dept_id);
      if (!did) continue;
      const list = accessDeptsByStaff.get(sid) || [];
      list.push(did);
      accessDeptsByStaff.set(sid, list);
    }

    const teamsByStaff = new Map<number, Set<number>>();
    const allTeamIds = new Set<number>();
    for (const row of teamMemberRows) {
      const sid = Number(row.staff_id);
      const tid = Number(row.team_id);
      if (!tid) continue;
      let set = teamsByStaff.get(sid);
      if (!set) {
        set = new Set<number>();
        teamsByStaff.set(sid, set);
      }
      set.add(tid);
      allTeamIds.add(tid);
    }

    const staffScopes = staffRows.map((s) => {
      const sid = Number(s.staff_id);
      const assignedOnly = Boolean(Number(s.assigned_only));
      const deptIdSet = new Set<number>(
        [
          Number(s.dept_id || 0),
          ...(accessDeptsByStaff.get(sid) || []),
        ].filter(Boolean),
      );
      const teamIdSet = teamsByStaff.get(sid) || new Set<number>();
      return {
        id: String(s.staff_id),
        name:
          [s.firstname, s.lastname].filter(Boolean).join(" ") || s.username,
        targetStaffId: BigInt(sid),
        assignedOnly,
        deptIdSet,
        teamIdSet,
      };
    });

    const allUnassignedDeptIds = new Set<number>();
    for (const scope of staffScopes) {
      if (!scope.assignedOnly) {
        for (const did of scope.deptIdSet) {
          allUnassignedDeptIds.add(did);
        }
      }
    }

    const orConditions: Record<string, any>[] = [
      { staff_id: { in: staffBigIds } },
    ];
    if (allTeamIds.size > 0) {
      orConditions.push({
        team_id: { in: Array.from(allTeamIds, (id) => BigInt(id)) },
      });
    }
    if (allUnassignedDeptIds.size > 0) {
      orConditions.push({
        staff_id: 0n,
        dept_id: { in: Array.from(allUnassignedDeptIds, (id) => BigInt(id)) },
      });
    }

    const tickets = await this.prisma.ticket.findMany({
      where: { OR: orConditions },
      select: {
        status_id: true,
        isoverdue: true,
        staff_id: true,
        team_id: true,
        dept_id: true,
        reopened: true,
      },
    });

    const staff: StaffQueueBreakdownPerson[] = staffScopes.map((scope) => {
      let open = 0;
      let pending = 0;
      let overdue = 0;
      let assigned = 0;
      let closed = 0;
      let reopened = 0;
      let total = 0;

      for (const t of tickets) {
        const isDirect = t.staff_id === scope.targetStaffId;
        const isTeamAssigned =
          t.team_id > 0n && scope.teamIdSet.has(Number(t.team_id));
        const isDeptUnassigned =
          !scope.assignedOnly &&
          t.staff_id === 0n &&
          scope.deptIdSet.has(Number(t.dept_id));

        if (!isDirect && !isTeamAssigned && !isDeptUnassigned) {
          continue;
        }

        total++;
        const state = statusMap.get(t.status_id.toString()) || "open";
        const isAssignedToTarget = isDirect || isTeamAssigned;
        const isClosedLike =
          state === "closed" || state === "archived" || state === "deleted";

        if (!isClosedLike && isAssignedToTarget) {
          assigned++;
        }

        if (state === "open") {
          open++;
          if (isAssignedToTarget) {
            if (t.isoverdue === 1) overdue++;
            if (t.reopened !== null) reopened++;
          }
        } else if (state === "pending" && isAssignedToTarget) {
          pending++;
          if (t.isoverdue === 1) overdue++;
          if (t.reopened !== null) reopened++;
        } else if (state === "closed" && isAssignedToTarget) {
          closed++;
        }
      }

      return {
        id: scope.id,
        name: scope.name,
        total,
        counts: { open, assigned, pending, overdue, closed, reopened },
      };
    });

    return { queues, staff };
  }

  async getAgentReport(
    query: AgentReportQuery,
    actor: DashboardActor,
  ): Promise<AgentReportResponse> {
    if (actor.role === "agent") {
      throw new ForbiddenException(
        "Only administrators can access agent reports.",
      );
    }

    const isSuperAdmin = actor.role === "superadmin";
    const tf = this.parseReportTimeframe(query.preset, query.start, query.end);

    const [allDepartments, allStaff] = await Promise.all([
      this.prisma.department.findMany({ orderBy: { name: "asc" } }),
      this.prisma.staff.findMany({
        orderBy: [{ firstname: "asc" }, { lastname: "asc" }],
      }),
    ]);

    const deptMap = new Map<number, string>(
      allDepartments.map((d) => [Number(d.id), d.name]),
    );

    // Count admins & agents per department
    const deptAdminCounts = new Map<number, number>();
    const deptAgentCounts = new Map<number, number>();
    for (const s of allStaff) {
      const did = Number(s.dept_id || 0);
      if (Number(s.isadmin) || Number(s.issuperadmin)) {
        deptAdminCounts.set(did, (deptAdminCounts.get(did) || 0) + 1);
      } else {
        deptAgentCounts.set(did, (deptAgentCounts.get(did) || 0) + 1);
      }
    }

    const toDeptSummary = (d: any): AgentReportDepartment => ({
      id: String(d.id),
      name: d.name,
      active: !(d.flags & 2) && Boolean(d.flags & 1),
      adminCount: deptAdminCounts.get(Number(d.id)) || 0,
      agentCount: deptAgentCounts.get(Number(d.id)) || 0,
    });

    // Resolve authorized department scope
    let selectedDeptId: number | null = null;
    if (isSuperAdmin) {
      const parsedDept =
        query.deptId && /^\d+$/.test(String(query.deptId).trim())
          ? Number(String(query.deptId).trim())
          : null;
      selectedDeptId =
        parsedDept && deptMap.has(parsedDept) ? parsedDept : null;
    } else {
      selectedDeptId = await this.resolveDeptScope(actor);
    }

    const visibleDepartments = isSuperAdmin
      ? allDepartments.map(toDeptSummary)
      : allDepartments
          .filter((d) => Number(d.id) === selectedDeptId)
          .map(toDeptSummary);

    const currentDept =
      selectedDeptId !== null
        ? visibleDepartments.find((d) => Number(d.id) === selectedDeptId) ||
          null
        : null;

    // Admins list for the selected department (superadmin uses this to see who the admins are)
    const adminRows = isSuperAdmin
      ? allStaff.filter((s) => {
          const elevated = Boolean(Number(s.isadmin) || Number(s.issuperadmin));
          if (!elevated) return false;
          if (selectedDeptId !== null)
            return Number(s.dept_id) === selectedDeptId;
          return true;
        })
      : [];

    // Candidate staff rows subject to role/department scope
    const roleFilter = isSuperAdmin
      ? query.role === "admin" || query.role === "agent"
        ? query.role
        : "all"
      : "agent";

    let candidateStaff = allStaff.filter((s) => {
      const elevated = Boolean(Number(s.isadmin) || Number(s.issuperadmin));
      if (!isSuperAdmin) {
        // Admins see only agents within their own primary department
        return !elevated && Number(s.dept_id) === selectedDeptId;
      }
      if (selectedDeptId !== null && Number(s.dept_id) !== selectedDeptId)
        return false;
      if (roleFilter === "admin") return elevated;
      if (roleFilter === "agent") return !elevated;
      return true;
    });

    // Apply search query (name, username, email)
    const search = String(query.q || "")
      .trim()
      .toLowerCase();
    if (search) {
      candidateStaff = candidateStaff.filter((s) => {
        const fullName = [s.firstname, s.lastname]
          .filter(Boolean)
          .join(" ")
          .toLowerCase();
        const username = String(s.username || "").toLowerCase();
        const email = String(s.email || "").toLowerCase();
        return (
          fullName.includes(search) ||
          username.includes(search) ||
          email.includes(search)
        );
      });
    }

    // Compute metrics in one batched pass for candidateStaff + adminRows (deduped)
    const unionMap = new Map<number, any>();
    for (const s of candidateStaff) unionMap.set(Number(s.staff_id), s);
    for (const s of adminRows) unionMap.set(Number(s.staff_id), s);
    const unionRows = Array.from(unionMap.values());

    const computedAll = await this.computeStaffMetrics(
      unionRows,
      deptMap,
      tf.startDate,
      tf.stopDate,
    );
    const computedById = new Map(computedAll.map((p) => [p.id, p]));

    const staff = candidateStaff
      .map((s) => {
        const item = computedById.get(String(s.staff_id));
        return item ? { ...item } : null;
      })
      .filter((item): item is AgentReportPerson => item !== null);

    const deptAdmins = adminRows
      .map((s) => {
        const item = computedById.get(String(s.staff_id));
        return item ? { ...item } : null;
      })
      .filter((item): item is AgentReportPerson => item !== null);

    // Optional single-person focus for chart
    const requestedStaffId =
      query.staffId && /^\d+$/.test(String(query.staffId).trim())
        ? String(query.staffId).trim()
        : null;

    let selectedStaffId: string | null = null;
    if (requestedStaffId && unionMap.has(Number(requestedStaffId))) {
      selectedStaffId = requestedStaffId;
    }

    const roleNarrowed = isSuperAdmin && roleFilter !== "all";
    const staffNarrowed = roleNarrowed || search.length > 0;

    const summary: AgentReportSummary = staff.reduce<AgentReportSummary>(
      (acc, row) => ({
        totalStaff: acc.totalStaff + 1,
        openInPeriod: acc.openInPeriod + row.openInPeriod,
        pendingInPeriod: acc.pendingInPeriod + row.pendingInPeriod,
        openedInPeriod: acc.openedInPeriod + row.openedInPeriod,
        assignedInPeriod: acc.assignedInPeriod + row.assignedInPeriod,
        closedInPeriod: acc.closedInPeriod + row.closedInPeriod,
        reopenedInPeriod: acc.reopenedInPeriod + row.reopenedInPeriod,
        overdueInPeriod: acc.overdueInPeriod + row.overdueInPeriod,
        deletedInPeriod: acc.deletedInPeriod + row.deletedInPeriod,
        liveOpen: acc.liveOpen + row.liveOpen,
        livePending: acc.livePending + row.livePending,
        liveOverdue: acc.liveOverdue + row.liveOverdue,
      }),
      {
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
      },
    );

    // KPI totals and the activity chart are computed from the same activity
    // events so each metric uses the time it actually happened (created,
    // assigned, closed, reopened, overdue, transferred) instead of the ticket's
    // last-updated timestamp. Chart totals therefore always equal the KPI
    // boxes for the selected timeframe, department and staff filters.
    //   - Department filter matches the ticket's department.
    //   - Open includes unassigned tickets; Assigned uses the assignment event.
    //   - Focusing a staff row narrows both the boxes and the chart.
    const scopedIds = staff.map((p) => BigInt(p.id));
    const scopedParams: any[] = [tf.startDate, tf.stopDate];
    let staffParamIndex: number | null = null;
    let focusParamIndex: number | null = null;
    let deptParamIndex: number | null = null;

    if (selectedStaffId) {
      scopedParams.push(BigInt(selectedStaffId));
      focusParamIndex = scopedParams.length;
    } else if (staffNarrowed) {
      scopedParams.push(scopedIds);
      staffParamIndex = scopedParams.length;
    }
    if (selectedDeptId !== null) {
      scopedParams.push(BigInt(selectedDeptId));
      deptParamIndex = scopedParams.length;
    }

    const deptClause =
      deptParamIndex !== null
        ? `AND t.dept_id = $${deptParamIndex}::bigint`
        : "";
    let ticketStaffClause = "";
    let assignedEventStaffClause = "";
    let transferredStaffClause = "";
    if (focusParamIndex !== null) {
      ticketStaffClause = `AND t.staff_id = $${focusParamIndex}::bigint`;
      assignedEventStaffClause = `AND e.staff_id = $${focusParamIndex}::bigint`;
      transferredStaffClause = `AND (e.staff_id = $${focusParamIndex}::bigint OR t.staff_id = $${focusParamIndex}::bigint)`;
    } else if (staffParamIndex !== null) {
      ticketStaffClause = `AND (t.staff_id IS NULL OR t.staff_id = 0 OR t.staff_id = ANY($${staffParamIndex}::bigint[]))`;
      assignedEventStaffClause = `AND e.staff_id = ANY($${staffParamIndex}::bigint[])`;
      transferredStaffClause = `AND (e.staff_id = ANY($${staffParamIndex}::bigint[]) OR t.staff_id = ANY($${staffParamIndex}::bigint[]))`;
    } else {
      assignedEventStaffClause = `AND e.staff_id IS NOT NULL AND e.staff_id <> 0`;
    }

    const chart = await this.getAgentReportEventData(tf.startDate, tf.stopDate, {
      params: scopedParams,
      deptClause,
      ticketStaffClause,
      assignedEventStaffClause,
      transferredStaffClause,
    });

    summary.openInPeriod = chart.totals.Open || 0;
    summary.reopenedInPeriod = chart.totals.Reopened || 0;
    summary.assignedInPeriod = chart.totals.Assigned || 0;
    summary.closedInPeriod = chart.totals.Closed || 0;
    summary.overdueInPeriod = chart.totals.Overdue || 0;

    const pendingRows = await this.prisma.$queryRawUnsafe<any[]>(
      `
    SELECT
      COUNT(CASE WHEN LOWER(COALESCE(s.state, s.name, 'open')) = 'pending'
            AND t.updated BETWEEN $1 AND $2 ${deptClause} ${ticketStaffClause}
            THEN 1 END)::int AS pending_total
    FROM ost_ticket t
    LEFT JOIN ost_ticket_status s ON s.id = t.status_id
  `,
      ...scopedParams,
    );
    summary.pendingInPeriod = Number(pendingRows[0]?.pending_total || 0);

    // Current-workload queue breakdown for the chart rendered beneath the
    // Staff Report table, computed with the same scoping/counting rules as the
    // dashboard's Current Workload cards (getWorkload({ staffId })).
    const queueBreakdown = await this.buildStaffQueueBreakdown(candidateStaff);

    return {
      scope: isSuperAdmin ? "superadmin" : "admin",
      timeframe: {
        preset: tf.preset,
        start: tf.startDate.toISOString(),
        stop: tf.stopDate.toISOString(),
        startDateInput: tf.startDateInput,
        endDateInput: tf.endDateInput,
        displayRange: tf.displayRange,
        granularity: tf.granularity,
      },
      currentDept,
      departments: visibleDepartments,
      deptAdmins,
      staff,
      summary,
      chart,
      queueBreakdown,
      selectedStaffId,
    };
  }

  async exportAgentReportCsv(query: AgentReportQuery, actor: DashboardActor) {
    const report = await this.getAgentReport(query, actor);
    const headers = [
      "Name",
      "Username",
      "Email",
      "Role",
      "Department",
      "Status",
      "Open (Timeline)",
      "Pending (Timeline)",
      "Opened (Events)",
      "Assigned (Events)",
      "Closed (Events)",
      "Reopened (Events)",
      "Overdue (Events)",
      "Deleted (Events)",
      "Live Open",
      "Live Pending",
      "Live Overdue",
      "Avg Service Time (hrs)",
      "Avg Response Time (hrs)",
    ];

    const escapeCell = (v: string | number) =>
      '"' + String(v ?? "").replace(/"/g, '""') + '"';
    const lines = [
      headers.map(escapeCell).join(","),
      ...report.staff.map((p) =>
        [
          p.name,
          p.username,
          p.email,
          p.role,
          p.deptName,
          p.active ? "Active" : "Disabled",
          p.openInPeriod,
          p.pendingInPeriod,
          p.openedInPeriod,
          p.assignedInPeriod,
          p.closedInPeriod,
          p.reopenedInPeriod,
          p.overdueInPeriod,
          p.deletedInPeriod,
          p.liveOpen,
          p.livePending,
          p.liveOverdue,
          p.avgServiceHours,
          p.avgResponseHours,
        ]
          .map(escapeCell)
          .join(","),
      ),
    ];

    const csvContent = "\uFEFF" + lines.join("\r\n");
    const filename = `agent-report-${report.timeframe.startDateInput}-to-${report.timeframe.endDateInput}.csv`;
    return { filename, csvContent };
  }
}

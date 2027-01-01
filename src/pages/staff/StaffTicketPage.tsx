import {
  FormEvent,
  useEffect,
  useState,
} from "react";
import { ChevronDown, Clock, Paperclip, Trash2 } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { AttachmentsCard, MAX_ATTACHMENT_FILES } from "../../components/AttachmentsCard";
import { PriorityBadge, StatusBadge } from "../../components/Badges";
import { EmptyState, TicketThread } from "../../components/TicketThread";
import { CollaboratorModal } from "../../components/CollaboratorModal";
import { FormModal } from "../../components/FormModal";
import { Button } from "../../components/ui/button";
import { DateTimePicker } from "../../components/ui/date-picker";
import { btnGhost, btnPrimary, inputClass } from "../../components/ui";
import { useAuth } from "../../context/AuthContext";
import { useDialogs } from "../../context/DialogContext";
import { useAgents } from "../../hooks/useAgents";
import { useStaffDepartments } from "../../hooks/useStaffDepartments";
import { useStaffTicketOptions } from "../../hooks/useStaffTicketOptions";
import { useDb } from "../../hooks/useDb";
import { useTicketAttachmentSettings } from "../../hooks/useTicketAttachmentSettings";
import { useTicketPermissions } from "../../hooks/useTicketPermissions";
import type { RelatedTicket } from "../../types";
import {
  ApiRequestError,
  fetchApiCannedAttachmentFile,
  listApiBranches,
  listApiCannedResponses,
  updateApiTicket,
  updateApiTicketBranch,
} from "../../lib/api";
import { formatDate } from "../../lib/format";
import { isAdminRole } from "../../lib/roles";
import { resolveCannedPlainText } from "../../lib/cannedVariables";
import { printTicket, type PrintPaperSize } from "../../lib/printTicket";
import {
  accountSessionToken,
  acquireTicketLock,
  addReply,
  banEmailFromTicket,
  createTask,
  deleteTicket,
  editTicketMessage,
  getTicket,
  hydrateTasksFromApi,
  hydrateTicketDetailFromApi,
  isCannedVisibleToUser,
  linkTickets,
  markOverdue,
  mergeTickets,
  unmergeTickets,
  messagesFor,
  referTicket,
  releaseTicket,
  releaseTicketLock,
  reopenTicket,
  replaceCanned,
  setTicketAssignee,
  setTicketTeam,
  setTicketBranch,
  setTicketCollaborators,
  setTicketDepartment,
  setTicketPriority,
  setTicketStatus,
  tasksForTicket,
  unlinkTicket,
  updateTicket,
} from "../../lib/store";

const MAX_FILES = MAX_ATTACHMENT_FILES;

function RelatedTicketRow({
  ticket,
  badge,
  onUnlink,
  onUnmerge,
}: {
  ticket: RelatedTicket;
  badge: string;
  onUnlink?: () => void;
  onUnmerge?: () => void;
}) {
  const details = [
    ticket.statusName || ticket.status,
    ticket.department,
    ticket.assignee ? `Assigned to ${ticket.assignee}` : "Unassigned",
    ticket.createdAt ? formatDate(ticket.createdAt) : "",
  ].filter(Boolean);
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-2.5">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="rounded-full bg-paper px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-ink-500 ring-1 ring-line">
            {badge}
          </span>
          <Link
            to={`/scp/tickets/${ticket.id}`}
            className="font-medium text-brand-600 hover:underline"
          >
            #{ticket.number}
          </Link>
          <span className="text-sm text-ink-700">{ticket.subject}</span>
        </div>
        <p className="mt-1 text-xs text-ink-400">{details.join(" \u00b7 ")}</p>
      </div>
      <div className="flex items-center gap-2">
        {onUnmerge ? (
          <button type="button" className={btnGhost} onClick={onUnmerge}>
            Unmerge
          </button>
        ) : null}
        {onUnlink ? (
          <button type="button" className={btnGhost} onClick={onUnlink}>
            Unlink
          </button>
        ) : null}
      </div>
    </li>
  );
}

function toDateTimeLocal(value?: string) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function formatSlaCountdown(
  deadlineMs: number,
  nowMs: number,
  createdMs?: number,
) {
  const diffMs = deadlineMs - nowMs;
  const overdue = diffMs < 0;
  const totalMinutes = overdue
    ? Math.floor(Math.abs(diffMs) / 60000)
    : Math.ceil(diffMs / 60000);
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${String(minutes).padStart(2, "0")}m`);
  const formatted = parts.join(" ");
  const totalWindowMs =
    createdMs !== undefined &&
    !Number.isNaN(createdMs) &&
    deadlineMs > createdMs
      ? deadlineMs - createdMs
      : 0;
  return {
    text: overdue && totalMinutes > 0 ? `-${formatted}` : formatted,
    overdue,
    soon:
      !overdue &&
      (diffMs <= 60 * 60 * 1000 ||
        (totalWindowMs > 0 && diffMs <= totalWindowMs * 0.25)),
  };
}

function SlaCountdown({
  deadline,
  createdAt,
  label,
}: {
  deadline: string;
  createdAt?: string;
  label: string;
}) {
  const deadlineMs = new Date(deadline).getTime();
  const createdMs = createdAt ? new Date(createdAt).getTime() : undefined;
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    if (Number.isNaN(deadlineMs)) return;
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [deadlineMs]);

  if (Number.isNaN(deadlineMs)) return null;

  const { text, overdue, soon } = formatSlaCountdown(
    deadlineMs,
    nowMs,
    createdMs,
  );
  const toneClass = overdue
    ? "border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200"
    : soon
      ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-200"
      : "border-line bg-surface text-ink-700";
  const tooltip = `${label}: ${formatDate(deadline)}${overdue ? " (overdue)" : ""}`;

  return (
    <span
      className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold tabular-nums sm:min-h-0 ${toneClass}`}
      title={tooltip}
      aria-label={`${label} countdown ${text}${overdue ? " overdue" : ""}`}
    >
      <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
      {text}
    </span>
  );
}

function OverdueElapsed({ since }: { since: string }) {
  const sinceMs = new Date(since).getTime();
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setNowMs(Date.now());
    if (Number.isNaN(sinceMs)) return;
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [sinceMs]);

  if (Number.isNaN(sinceMs)) return null;

  const totalMinutes = Math.max(
    0,
    Math.floor((Math.max(nowMs, sinceMs) - sinceMs) / 60000),
  );
  const days = Math.floor(totalMinutes / (60 * 24));
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  parts.push(`${String(minutes).padStart(2, "0")}m`);
  const text = parts.join(" ");

  return (
    <span
      className="inline-flex min-h-11 items-center gap-1.5 rounded-xl border border-rose-300 bg-rose-50 px-3 py-2 text-sm font-semibold tabular-nums text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200 sm:min-h-0"
      title={`Overdue since ${formatDate(since)}`}
      aria-label={`Overdue for ${text}`}
    >
      <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
      {text}
    </span>
  );
}

export function StaffTicketPage() {
  const { alert: showAlert, confirm, success: showSuccess, error: showError } = useDialogs();
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const db = useDb();
  const ticketAttachments = useTicketAttachmentSettings(db.settings.maxFileSize);
  const agents = useAgents();
  const departments = useStaffDepartments();
  const ticketOptions = useStaffTicketOptions();
  const { authorization, can, requirePermission, handleError } = useTicketPermissions();
  const ticket = id ? getTicket(id) : undefined;
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
  const [loadingCannedAttachmentsId, setLoadingCannedAttachmentsId] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState("");
  const [isOverdue, setIsOverdue] = useState(Boolean(ticket?.overdue));
  const [showRelated, setShowRelated] = useState(false);
  const [showMerged, setShowMerged] = useState(false);
  const [mergeNumber, setMergeNumber] = useState("");
  const [showMerge, setShowMerge] = useState(false);
  const [mergeParticipants, setMergeParticipants] = useState<"all" | "user">(
    "all",
  );
  const [mergeType, setMergeType] = useState<"combine" | "separate">("combine");
  const [mergeDeleteChild, setMergeDeleteChild] = useState(false);
  const [mergeMoveTasks, setMergeMoveTasks] = useState(false);
  const [linkNumber, setLinkNumber] = useState("");
  const [showLink, setShowLink] = useState(false);
  const [showRefer, setShowRefer] = useState(false);
  const [referTargetType, setReferTargetType] = useState<
    "staff" | "team" | "department"
  >("staff");
  const [referTargetId, setReferTargetId] = useState("");
  const [showCollaborators, setShowCollaborators] = useState(false);
  const [showPrintOptions, setShowPrintOptions] = useState(false);
  const [printIncludeNotes, setPrintIncludeNotes] = useState(false);
  const [printIncludeEvents, setPrintIncludeEvents] = useState(false);
  const [printPaperSize, setPrintPaperSize] = useState<PrintPaperSize>("Letter");
  const [ticketLoadError, setTicketLoadError] = useState("");
  const [ticketLoading, setTicketLoading] = useState(
    Boolean(id && /^\d+$/.test(id) && !ticket),
  );

  useEffect(() => {
    let active = true;
    void listApiCannedResponses()
      .then((res) => {
        if (active && Array.isArray(res?.canned)) replaceCanned(res.canned);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [user?.id, user?.role]);
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDescription, setTaskDescription] = useState("");
  const [taskDeptId, setTaskDeptId] = useState("");
  const [taskAssigneeId, setTaskAssigneeId] = useState("");
  const [taskDueAt, setTaskDueAt] = useState("");
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>(
    [],
  );
  const [branchSaving, setBranchSaving] = useState(false);
  const [statusSaving, setStatusSaving] = useState(false);
  const [deptSaving, setDeptSaving] = useState(false);
  const [assigneeSaving, setAssigneeSaving] = useState(false);
  const [teamSaving, setTeamSaving] = useState(false);
  const [prioritySaving, setPrioritySaving] = useState(false);
  const [slaSaving, setSlaSaving] = useState(false);
  const [dueSaving, setDueSaving] = useState(false);
  const [dueInput, setDueInput] = useState("");

  useEffect(() => {
    setIsOverdue(Boolean(ticket?.overdue));
  }, [ticket?.id, ticket?.overdue]);

  useEffect(() => {
    setShowRelated(false);
    setShowMerged(false);
  }, [ticket?.id]);

  useEffect(() => {
    setDueInput(toDateTimeLocal(ticket?.duedate));
  }, [ticket?.id, ticket?.duedate]);

  useEffect(() => {
    setTaskDeptId(ticket?.deptId || "");
  }, [ticket?.id, ticket?.deptId]);

  useEffect(() => {
    if (!id || !user) return;
    let active = true;
    setTicketLoading(Boolean(/^\d+$/.test(id) && !getTicket(id)));
    setTicketLoadError("");
    const prepare = async () => {
      if (/^\d+$/.test(id)) {
        try {
          await hydrateTicketDetailFromApi(id, { isOpen: true });
        } catch (error) {
          if (active) {
            const message =
              error instanceof Error
                ? error.message
                : "Could not load the ticket.";
            setTicketLoadError(message);
            if (error instanceof ApiRequestError && error.status === 403) {
              setTicketLoading(false);
              void showAlert({
                title: "Access Restricted",
                description: message,
              });
              return;
            }
          }
        }
      }
      if (!active) return;
      try {
        await acquireTicketLock(id, user, { reason: "view" });
        if (!active) void releaseTicketLock(id, user);
      } catch (error) {
        if (active)
          void showError({
            title: "Unable to Lock Ticket",
            description:
              error instanceof Error
                ? error.message
                : "Could not lock the ticket.",
          });
      } finally {
        if (active) setTicketLoading(false);
      }
    };
    void prepare();
    return () => {
      active = false;
      void releaseTicketLock(id, user);
    };
  }, [id, user?.id]);

  useEffect(() => {
    let active = true;
    void listApiBranches()
      .then(({ branches: items }) => {
        if (active) setBranches(items);
      })
      .catch((error: unknown) => {
        if (active)
          void showError({
            title: "Unable to Load Branches",
            description:
              error instanceof Error ? error.message : "Could not load branches.",
          });
      });
    return () => {
      active = false;
    };
  }, []);

  if (!user)
    return (
      <EmptyState
        title="Ticket not found"
        body="This ticket may have been deleted or is no longer available."
        to="/scp/tickets"
        cta="Back to queue"
      />
    );
  if (!ticket || ticketLoadError) {
    if (ticketLoading)
      return (
        <EmptyState
          title="Loading ticket"
          body="Fetching the ticket from the help desk…"
          to="/scp/tickets"
          cta="Back to queue"
        />
      );
    return (
      <EmptyState
        title={ticketLoadError ? "Access Restricted" : "Ticket not found"}
        body={
          ticketLoadError ||
          "This ticket may have been deleted or is no longer available."
        }
        to="/scp/tickets"
        cta="Back to queue"
      />
    );
  }

  const current = ticket;
  const actor = user;
  const assignableAgents: Array<{
    id: string;
    name: string;
    deptId?: string;
    deptIds?: string[];
  }> = agents.some((agent) => agent.id === actor.id)
    ? agents
    : [
        {
          id: actor.id,
          name: actor.name,
          deptId: actor.deptId,
          deptIds: actor.deptId ? [actor.deptId] : undefined,
        },
        ...agents,
      ];
  const effectiveTaskDeptId = taskDeptId || current.deptId;
  const taskAssignableAgents = assignableAgents.filter((agent) => {
    if (!effectiveTaskDeptId) return true;
    if (agent.deptIds?.length) return agent.deptIds.includes(effectiveTaskDeptId);
    if (agent.deptId) return agent.deptId === effectiveTaskDeptId;
    return false;
  });
  const currentAssignee = current.assigneeId
    ? db.users.find((person) => person.id === current.assigneeId)
    : undefined;
  const currentDepartment = db.departments.find(
    (department) => department.id === current.deptId,
  );
  const currentTopicName = db.topics.find(
    (topic) => topic.id === current.topicId,
  )?.name;
  const selectedTopic = ticketOptions.topics.find(
    (topic) =>
      topic.id === current.topicId ||
      topic.name.toLowerCase() === currentTopicName?.toLowerCase(),
  );
  const statusChoicesBase = ticketOptions.statuses.length
    ? ticketOptions.statuses
    : (["open", "pending", "closed"] as const).map((state) => ({
        id: state,
        name: state[0].toUpperCase() + state.slice(1),
        state,
        sort: 0,
      }));
  const allowedNames =
    current.status === "closed"
      ? ["resolved", "reopened"]
      : ["open", "pending", "resolved"];
  const statusChoices = allowedNames.map((wanted) => {
    const fromBase =
      statusChoicesBase.find(
        (status) => status.name.trim().toLowerCase() === wanted,
      ) ||
      statusChoicesBase.find(
        (status) =>
          String(status.state || "")
            .trim()
            .toLowerCase() === wanted,
      );
    if (fromBase)
      return {
        ...fromBase,
        name: fromBase.name || wanted.charAt(0).toUpperCase() + wanted.slice(1),
      };
    return {
      id: wanted,
      name: wanted.charAt(0).toUpperCase() + wanted.slice(1),
      state:
        wanted === "resolved"
          ? "closed"
          : wanted === "reopened"
            ? "open"
            : wanted,
      sort: 0,
    };
  });
  const selectedStatus =
    statusChoices.find((status) => status.id === current.statusId) ??
    statusChoices.find(
      (status) =>
        status.name.toLowerCase() === (current.statusName || "").toLowerCase(),
    ) ??
    statusChoices.find(
      (status) => status.state.toLowerCase() === current.status,
    );
  const currentStatusValue =
    selectedStatus?.id ?? current.statusId ?? current.status;
  const reopenedStatusOption = statusChoices.find(
    (status) => status.name.trim().toLowerCase() === "reopened",
  );
  const owner = db.users.find((u) => u.id === current.userId);
  const collaboratorEntries =
    current.collaborators ||
    (current.collaboratorIds || [])
      .map((cid) => db.users.find((u) => u.id === cid))
      .filter((person) => Boolean(person))
      .map((person) => ({
        userId: person!.id,
        name: person!.name,
        email: person!.email,
        active: true,
      }));
  const thread = messagesFor(current.id, true);
  const relatedFromTicket = (
    related: typeof current,
    relation?: "linked" | "merged",
  ): RelatedTicket => ({
    id: related.id,
    number: related.number,
    subject: related.subject,
    status: related.status,
    statusName: related.statusName,
    priority: related.priority,
    department:
      db.departments.find((department) => department.id === related.deptId)
        ?.name || "",
    assignee: related.assigneeId
      ? db.users.find((person) => person.id === related.assigneeId)?.name || ""
      : "",
    createdAt: related.createdAt,
    relation,
  });
  const linkedTickets: RelatedTicket[] = current.linkedTickets?.length
    ? current.linkedTickets
    : (current.linkedTicketIds ?? [])
        .map((relatedId) => db.tickets.find((item) => item.id === relatedId))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .map((item) => relatedFromTicket(item, "linked"));
  const mergedTickets: RelatedTicket[] = current.mergedTickets?.length
    ? current.mergedTickets
    : (current.mergedTicketIds ?? [])
        .map((relatedId) => db.tickets.find((item) => item.id === relatedId))
        .filter((item): item is NonNullable<typeof item> => Boolean(item))
        .map((item) => relatedFromTicket(item, "merged"));
  const parentTicket: RelatedTicket | undefined = current.parentTicket
    ? {
        ...current.parentTicket,
        relation:
          current.parentTicket.relation ??
          (db.tickets
            .find((item) => item.id === current.parentTicketId)
            ?.linkedTicketIds?.includes(current.id)
            ? "linked"
            : "merged"),
      }
    : (() => {
        if (!current.parentTicketId) return undefined;
        const parent = db.tickets.find(
          (item) => item.id === current.parentTicketId,
        );
        if (!parent) return undefined;
        return relatedFromTicket(
          parent,
          parent.linkedTicketIds?.includes(current.id) ? "linked" : "merged",
        );
      })();
  const linkedTasks = tasksForTicket(current.id);
  const locker = current.lockedBy
    ? db.users.find((u) => u.id === current.lockedBy)
    : undefined;
  const lockedByOther = current.lockedBy && current.lockedBy !== actor.id;
  const assignedSla =
    current.slaId && current.slaId !== "0"
      ? (ticketOptions.slas.find((sla) => sla.id === current.slaId) ??
        db.slas.find((sla) => sla.id === current.slaId))
      : undefined;
  const currentSlaName =
    current.slaId && current.slaId !== "0"
      ? assignedSla?.name || current.slaName || `SLA #${current.slaId}`
      : "No SLA";
  const slaAnchorMs = new Date(
    current.slaStartedAt || current.createdAt,
  ).getTime();
  const fallbackSlaDeadline =
    assignedSla && assignedSla.graceHours > 0 && !Number.isNaN(slaAnchorMs)
      ? new Date(
          slaAnchorMs + assignedSla.graceHours * 60 * 60 * 1000,
        ).toISOString()
      : undefined;
  const underlyingSlaDeadline = current.estDueAt || fallbackSlaDeadline;
  const underlyingMs = underlyingSlaDeadline
    ? new Date(underlyingSlaDeadline).getTime()
    : NaN;
  const explicitMs = current.duedate
    ? new Date(current.duedate).getTime()
    : NaN;
  const usingExplicitDue =
    !Number.isNaN(explicitMs) &&
    (Number.isNaN(underlyingMs) || explicitMs > underlyingMs);
  const effectiveSlaDeadline = usingExplicitDue
    ? current.duedate
    : !Number.isNaN(underlyingMs)
      ? underlyingSlaDeadline
      : current.duedate;
  const slaDeadline =
    current.status !== "closed" ? effectiveSlaDeadline : undefined;
  const canOverrideDeadline = true;
  const systemFromEmail = db.settings.defaultFromEmail;
  const fromEmailOptions = [
    { email: systemFromEmail, label: `${systemFromEmail} (default)` },
    ...(actor.email &&
    actor.email.toLowerCase() !== systemFromEmail.toLowerCase()
      ? [{ email: actor.email, label: `${actor.email} (your login)` }]
      : []),
  ];
  const currentFromEmail = current.fromEmail?.toLowerCase();
  const fromEmailDefault =
    fromEmailOptions.find(
      (option) => option.email.toLowerCase() === currentFromEmail,
    )?.email || systemFromEmail;

  async function onReply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (
      !(await requirePermission(
        "ticket.reply",
        current,
        "reply to this ticket",
      ))
    )
      return;
    const wantsClose = data.get("action") === "close";
    if (
      wantsClose &&
      !(await requirePermission("ticket.close", current, "close this ticket"))
    )
      return;
    try {
      const isInternal = data.get("internal") === "on";
      await addReply({
        ticketId: current.id,
        author: actor,
        body: String(data.get("body")),
        internal: isInternal,
        close: wantsClose,
        pending: data.get("action") === "pending",
        attachments: attachments.map((file) => file.name),
        files: attachments,
        recipients: data.getAll("toRecipients").map(String),
        fromEmail: String(
          data.get("fromEmail") || db.settings.defaultFromEmail,
        ),
      });
      form.reset();
      setBody("");
      setAttachments([]);
      setAttachmentError("");
      void showSuccess({
        title: isInternal ? "Internal Note Posted" : "Reply Sent",
        description: wantsClose
          ? "Response posted and ticket closed."
          : isInternal
            ? "Internal note added to the ticket thread."
            : "Reply sent to the ticket thread.",
      });
    } catch (error) {
      if (await handleError(error, "reply to this ticket")) return;
      void showError({
        title: "Unable to Post Reply",
        description:
          error instanceof Error ? error.message : "Could not post the reply.",
      });
    }
  }

  async function onBranchChange(branchId: string) {
    if (
      !(await requirePermission(
        "ticket.edit",
        current,
        "change the ticket branch",
      ))
    )
      return;
    setBranchSaving(true);
    try {
      const updated = await updateApiTicketBranch(current.number, branchId);
      setTicketBranch(
        current.id,
        updated.ticket.branchId || "",
        updated.ticket.branchName || "",
        actor,
      );
      void showSuccess({
        title: "Branch Updated",
        description: updated.ticket.branchName
          ? `Ticket branch updated to “${updated.ticket.branchName}”.`
          : "Ticket branch updated.",
      });
    } catch (error) {
      if (await handleError(error, "change the ticket branch")) return;
      void showError({
        title: "Unable to Update Branch",
        description:
          error instanceof Error
            ? error.message
            : "Could not update the ticket branch.",
      });
    } finally {
      setBranchSaving(false);
    }
  }

  async function onStatusChange(statusId: string) {
    const status = statusChoices.find((item) => item.id === statusId);
    if (!status) return;
    const nextState = String(status.state || status.name || "").toLowerCase();
    const currentState = String(current.status || "open").toLowerCase();
    const closes = nextState === "closed" && currentState !== "closed";
    const reopens = nextState !== "closed" && currentState === "closed";
    if (closes || reopens) {
      if (
        !(await requirePermission(
          "ticket.close",
          current,
          closes ? "close this ticket" : "reopen this ticket",
        ))
      )
        return;
    } else {
      if (
        !(await requirePermission(
          "ticket.edit",
          current,
          "change this ticket status",
        ))
      )
        return;
    }
    if (closes && !current.assigneeId && !current.teamId) {
      void showError({
        title: "Assignee Required",
        description: "Assign this ticket before resolving or closing it.",
      });
      return;
    }
    setStatusSaving(true);
    try {
      const updated = /^\d+$/.test(current.id)
        ? await updateApiTicket(
            current.number,
            status.id && /^\d+$/.test(status.id)
              ? { statusId: status.id }
              : { status: status.name },
          )
        : undefined;
      const nextStatusName = updated?.ticket?.statusName || status.name;
      setTicketStatus(
        current.id,
        {
          ...status,
          id: updated?.ticket?.statusId || status.id,
          name: nextStatusName,
          state: updated?.ticket?.status || status.state,
        },
        actor,
      );
      void showSuccess({
        title: "Status Updated",
        description: `Ticket status changed to “${nextStatusName}”.`,
      });
    } catch (error) {
      if (await handleError(error, "change this ticket status")) return;
      void showError({
        title: "Unable to Update Status",
        description:
          error instanceof Error
            ? error.message
            : "Could not update the ticket status.",
      });
    } finally {
      setStatusSaving(false);
    }
  }

  async function onDepartmentChange(deptId: string) {
    const dept =
      departments.find((item) => item.id === deptId) ??
      db.departments.find((item) => item.id === deptId);
    if (!dept || dept.id === current.deptId) return;
    if (
      !(await requirePermission(
        "ticket.transfer",
        current,
        "transfer this ticket",
      ))
    )
      return;
    setDeptSaving(true);
    try {
      if (/^\d+$/.test(current.id)) {
        await updateApiTicket(current.number, {
          department: dept.name,
          assigneeEmail: "",
        });
        setTicketDepartment(current.id, dept.id, dept.name, actor);
        const token = accountSessionToken();
        if (token) await hydrateTasksFromApi(token).catch(() => undefined);
        const canStillAccess =
          user?.role === "superadmin" ||
          Boolean(authorization?.isSuperAdmin) ||
          Boolean(
            authorization?.departments?.some(
              (d: { id: string }) => String(d.id) === String(dept.id),
            ),
          );
        if (!canStillAccess) {
          void showSuccess({
            title: "Ticket Transferred",
            description: `Ticket transferred to “${dept.name}”.`,
          });
          navigate("/scp/tickets");
          return;
        }
        await hydrateTicketDetailFromApi(current.number);
      } else {
        setTicketDepartment(current.id, dept.id, dept.name, actor);
      }
      void showSuccess({
        title: "Ticket Transferred",
        description: `Ticket transferred to “${dept.name}”.`,
      });
    } catch (error) {
      if (await handleError(error, "transfer this ticket")) return;
      void showError({
        title: "Unable to Transfer Ticket",
        description:
          error instanceof Error
            ? error.message
            : "Could not transfer the ticket.",
      });
    } finally {
      setDeptSaving(false);
    }
  }

  async function onAssigneeChange(assigneeId: string) {
    const assignee = assigneeId
      ? (agents.find((person) => person.id === assigneeId) ??
        db.users.find((person) => person.id === assigneeId) ??
        (assigneeId === actor.id
          ? { id: actor.id, name: actor.name, email: actor.email || "" }
          : undefined))
      : undefined;
    const assigningSelf = Boolean(assigneeId && assigneeId === actor.id);
    if (!assigningSelf) {
      const perm: "ticket.assign" | "ticket.release" = assigneeId
        ? "ticket.assign"
        : "ticket.release";
      if (
        !(await requirePermission(
          perm,
          current,
          assigneeId ? "assign this ticket" : "release this ticket",
        ))
      )
        return;
    }
    setAssigneeSaving(true);
    try {
      if (/^\d+$/.test(current.id))
        await updateApiTicket(current.number, {
          assigneeEmail: assignee?.email ?? "",
        });
      setTicketAssignee(
        current.id,
        assigneeId || undefined,
        assignee?.name,
        actor,
      );
      void showSuccess({
        title: assignee
          ? assigningSelf
            ? "Ticket Claimed"
            : "Ticket Assigned"
          : "Ticket Released",
        description: assignee
          ? assigningSelf
            ? `You claimed ticket #${current.number}.`
            : `Ticket assigned to ${assignee.name}.`
          : "Ticket has been released.",
      });
    } catch (error) {
      if (
        await handleError(
          error,
          assignee ? "assign this ticket" : "release this ticket",
        )
      )
        return;
      void showError({
        title: "Unable to Assign Ticket",
        description:
          error instanceof Error ? error.message : "Could not assign the ticket.",
      });
    } finally {
      setAssigneeSaving(false);
    }
  }

  async function onTeamChange(teamId: string) {
    const team = teamId
      ? (ticketOptions.teams || []).find((item) => item.id === teamId)
      : undefined;
    const perm: "ticket.assign" | "ticket.release" = teamId
      ? "ticket.assign"
      : "ticket.release";
    if (
      !(await requirePermission(
        perm,
        current,
        teamId ? "assign this ticket to a team" : "release this ticket from the team",
      ))
    )
      return;
    setTeamSaving(true);
    try {
      if (/^\d+$/.test(current.id))
        await updateApiTicket(current.number, {
          teamId: teamId || "",
        });
      setTicketTeam(
        current.id,
        teamId || undefined,
        team?.name ?? (teamId ? current.teamName : undefined),
        actor,
      );
      void showSuccess({
        title: teamId ? "Team Assigned" : "Team Released",
        description: teamId
          ? `Ticket assigned to team ${team?.name || `#${teamId}`}.`
          : "Ticket has been released from the team.",
      });
    } catch (error) {
      if (
        await handleError(
          error,
          teamId ? "assign this ticket to a team" : "release this ticket from the team",
        )
      )
        return;
      void showError({
        title: "Unable to Assign Team",
        description:
          error instanceof Error ? error.message : "Could not assign the team.",
      });
    } finally {
      setTeamSaving(false);
    }
  }

  async function onPriorityChange(priority: typeof current.priority) {
    if (!(await requirePermission("ticket.edit", current, "edit this ticket")))
      return;
    setPrioritySaving(true);
    try {
      if (/^\d+$/.test(current.id))
        await updateApiTicket(current.number, { priority });
      setTicketPriority(current.id, priority, actor);
      void showSuccess({
        title: "Priority Updated",
        description: `Ticket priority changed to ${priority}.`,
      });
    } catch (error) {
      if (await handleError(error, "edit this ticket")) return;
      void showError({
        title: "Unable to Update Priority",
        description:
          error instanceof Error
            ? error.message
            : "Could not update the ticket priority.",
      });
    } finally {
      setPrioritySaving(false);
    }
  }

  async function onSlaChange(slaId: string) {
    if (!(await requirePermission("ticket.edit", current, "edit this ticket")))
      return;
    setSlaSaving(true);
    try {
      await updateApiTicket(current.number, { slaId: slaId || "0" });
      await hydrateTicketDetailFromApi(current.number);
      void showSuccess({
        title: slaId ? "SLA Plan Updated" : "SLA Plan Removed",
        description: slaId
          ? "SLA plan updated and the deadline recalculated."
          : "SLA plan removed from this ticket.",
      });
    } catch (error) {
      if (await handleError(error, "edit this ticket")) return;
      void showError({
        title: "Unable to Update SLA Plan",
        description:
          error instanceof Error
            ? error.message
            : "Could not update the SLA plan.",
      });
    } finally {
      setSlaSaving(false);
    }
  }

  async function onDueChange(value: string) {
    if (!(await requirePermission("ticket.edit", current, "edit this ticket")))
      return;
    setDueSaving(true);
    try {
      const iso = value ? new Date(value).toISOString() : null;
      await updateApiTicket(current.number, { dueAt: iso });
      await hydrateTicketDetailFromApi(current.number);
      void showSuccess({
        title: value ? "Due Date Updated" : "Due Date Cleared",
        description: value
          ? "Ticket due date has been updated."
          : "Explicit due date cleared; the SLA deadline applies.",
      });
    } catch (error) {
      if (await handleError(error, "edit this ticket")) return;
      void showError({
        title: "Unable to Update Due Date",
        description:
          error instanceof Error
            ? error.message
            : "Could not update the due date.",
      });
    } finally {
      setDueSaving(false);
    }
  }

  async function onMerge() {
    // Check role/permission first for every action.
    if (!(await requirePermission("ticket.merge", current, "merge tickets")))
      return;
    if (
      mergeDeleteChild &&
      !(await requirePermission(
        "ticket.delete",
        current,
        "delete merged child tickets",
      ))
    )
      return;
    const numbers = mergeNumber
      .split(/[,\s]+/)
      .map((v) => v.trim())
      .filter(Boolean);
    if (numbers.length === 0) {
      void showError({
        title: "Ticket Number Required",
        description: "Enter a ticket number to merge.",
      });
      return;
    }
    try {
      await mergeTickets(current.id, numbers[0], actor, {
        participants: mergeParticipants,
        mergeType,
        deleteChild: mergeDeleteChild,
        moveTasks: mergeMoveTasks || mergeDeleteChild,
      });
      setMergeNumber("");
      setShowMerge(false);
      setMergeDeleteChild(false);
      setMergeMoveTasks(false);
      setMergeParticipants("all");
      setMergeType("combine");
      void showSuccess({
        title: "Tickets Merged",
        description: mergeDeleteChild
          ? "Ticket merged and child ticket deleted."
          : "Ticket merged successfully.",
      });
    } catch (err) {
      if (await handleError(err, "merge tickets")) return;
      void showError({
        title: "Unable to Merge Tickets",
        description: err instanceof Error ? err.message : "Merge failed.",
      });
    }
  }

  async function onUnmerge(otherNumber?: string) {
    // Check role/permission first for every action.
    if (!(await requirePermission("ticket.merge", current, "unmerge tickets")))
      return;
    const isMergedChild =
      Boolean(current.parentTicketId) && parentTicket?.relation === "merged";
    const primaryTicket = isMergedChild
      ? db.tickets.find((t) => t.id === current.parentTicketId)
      : current;
    const secondaryNumber = isMergedChild ? current.number : otherNumber || "";
    if (!primaryTicket || !secondaryNumber) {
      void showError({
        title: "Select a Ticket",
        description: "Select a merged ticket to unmerge.",
      });
      return;
    }
    if (
      !(await confirm({
        title: "Unmerge ticket",
        description: `Unmerge ticket #${secondaryNumber} from #${primaryTicket.number}? This will restore the child ticket and undo merge actions (including moved tasks).`,
        confirmLabel: "Unmerge",
      }))
    )
      return;
    try {
      await unmergeTickets(primaryTicket.id, secondaryNumber, actor);
      void showSuccess({
        title: "Ticket Unmerged",
        description: "Ticket unmerged successfully.",
      });
    } catch (err) {
      if (await handleError(err, "unmerge tickets")) return;
      void showError({
        title: "Unable to Unmerge Ticket",
        description: err instanceof Error ? err.message : "Unmerge failed.",
      });
    }
  }

  async function onLink() {
    if (!(await requirePermission("ticket.link", current, "link tickets")))
      return;
    try {
      await linkTickets(current.id, linkNumber, actor);
      setLinkNumber("");
      setShowLink(false);
      void showSuccess({
        title: "Ticket Linked",
        description: "Ticket linked successfully.",
      });
    } catch (err) {
      if (await handleError(err, "link tickets")) return;
      void showError({
        title: "Unable to Link Ticket",
        description: err instanceof Error ? err.message : "Link failed.",
      });
    }
  }

  async function onUnlink(otherNumber?: string) {
    if (!(await requirePermission("ticket.link", current, "unlink tickets")))
      return;
    try {
      await unlinkTicket(current.id, otherNumber, actor);
      void showSuccess({
        title: "Ticket Unlinked",
        description: "Ticket unlinked.",
      });
    } catch (err) {
      if (await handleError(err, "unlink tickets")) return;
      void showError({
        title: "Unable to Unlink Ticket",
        description: err instanceof Error ? err.message : "Unlink failed.",
      });
    }
  }

  async function onRefer() {
    if (
      !(await requirePermission("ticket.refer", current, "refer this ticket"))
    )
      return;
    if (!referTargetId) {
      void showError({
        title: "Referral Target Required",
        description: "Choose a referral target.",
      });
      return;
    }
    try {
      await referTicket(
        current.id,
        { targetType: referTargetType, targetId: referTargetId },
        actor,
      );
      setReferTargetId("");
      setShowRefer(false);
      void showSuccess({
        title: "Ticket Referred",
        description: "Ticket referred successfully.",
      });
    } catch (err) {
      if (await handleError(err, "refer this ticket")) return;
      void showError({
        title: "Unable to Refer Ticket",
        description:
          err instanceof Error ? err.message : "Could not refer ticket.",
      });
    }
  }

  async function onAddTask(e: FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim() || !db.settings.tasksEnabled) return;
    if (!taskDueAt) {
      void showError({
        title: "Missing Mandatory Fields",
        description: "Due date is required.",
        missingFields: ["Due Date"],
      });
      return;
    }
    if (!(await requirePermission("task.create", current, "create tasks")))
      return;
    try {
      const createdTitle = taskTitle.trim();
      await createTask({
        title: createdTitle,
        description: taskDescription.trim() || createdTitle,
        deptId: taskDeptId || current.deptId,
        ticketId: current.id,
        assigneeId:
          can("task.assign", current) && taskAssigneeId
            ? taskAssigneeId
            : undefined,
        dueAt: new Date(taskDueAt).toISOString(),
      });
      setTaskTitle("");
      setTaskDescription("");
      setTaskAssigneeId("");
      setTaskDueAt("");
      void showSuccess({
        title: "Task Created",
        description: `Task “${createdTitle}” has been created.`,
      });
    } catch (error) {
      if (await handleError(error, "create tasks")) return;
      void showError({
        title: "Unable to Create Task",
        description:
          error instanceof Error ? error.message : "Could not create the task.",
      });
    }
  }

  async function runAction(
    action: () => Promise<unknown>,
    fallback: string,
    successTitle?: string,
    successDescription?: string,
  ) {
    try {
      await action();
      if (successTitle) {
        void showSuccess({
          title: successTitle,
          description: successDescription,
        });
      }
    } catch (error) {
      void showError({
        title: "Action Failed",
        description: error instanceof Error ? error.message : fallback,
      });
    }
  }

  async function onDelete() {
    if (
      !(await requirePermission("ticket.delete", current, "delete this ticket"))
    )
      return;
    if (
      !(await confirm({
        title: "Delete ticket",
        description: `Delete ticket #${current.number} from the database? This cannot be undone.`,
        confirmLabel: "Delete",
      }))
    )
      return;
    try {
      await deleteTicket(current.id, actor);
      void showSuccess({
        title: "Ticket Deleted",
        description: `Ticket #${current.number} has been deleted.`,
      });
      navigate("/scp/tickets");
    } catch (error) {
      if (await handleError(error, "delete this ticket")) return;
      void showError({
        title: "Unable to Delete Ticket",
        description:
          error instanceof Error ? error.message : "Could not delete ticket.",
      });
    }
  }

  async function onToggleOverdue() {
    if (
      !(await requirePermission(
        "ticket.overdue",
        current,
        isOverdue ? "clear overdue on this ticket" : "mark this ticket overdue",
      ))
    )
      return;
    const nextOverdue = !isOverdue;
    setIsOverdue(nextOverdue);
    try {
      await markOverdue(current.id, actor, nextOverdue);
      void showSuccess({
        title: nextOverdue ? "Marked Overdue" : "Overdue Cleared",
        description: nextOverdue
          ? `Ticket #${current.number} is now marked overdue.`
          : `Overdue flag cleared for ticket #${current.number}.`,
      });
    } catch (error) {
      setIsOverdue(!nextOverdue);
      if (await handleError(error, "mark this ticket overdue")) return;
      void showError({
        title: "Unable to Update Overdue Status",
        description:
          error instanceof Error
            ? error.message
            : "Could not update overdue status.",
      });
    }
  }

  return (
    <div className="space-y-6">
      <Link to="/scp/tickets" className="text-sm text-brand-600">
        ← Queue
      </Link>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <h1 className="text-2xl font-semibold">
          {current.subject}{" "}
          <span className="text-ink-400">#{current.number}</span>
        </h1>
        <div className="flex flex-wrap gap-2">
          <StatusBadge status={current.status} label={current.statusName} />
          <PriorityBadge priority={current.priority} />
          {isOverdue ? (
            <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
              Overdue
            </span>
          ) : null}
          {locker ? (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
              Locked{locker.id === actor.id ? " by you" : ` by ${locker.name}`}
            </span>
          ) : null}
        </div>
      </div>
      {lockedByOther ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This ticket is locked by {locker?.name}. You can still view it, but be
          careful editing concurrently.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          className={btnGhost}
          onClick={() => setShowPrintOptions(true)}
        >
          Print
        </button>
        {current.assigneeId ? (
          <button
            type="button"
            className={btnGhost}
            onClick={async () => {
              if (
                !(await requirePermission(
                  "ticket.release",
                  current,
                  "release this ticket",
                ))
              )
                return;
              void runAction(
                () => releaseTicket(current.id, actor),
                "Could not release the ticket.",
                "Ticket Released",
                "Ticket has been released.",
              );
            }}
          >
            Release
          </button>
        ) : null}
        {current.status === "closed" ? (
          <button
            type="button"
            className={btnGhost}
            onClick={async () => {
              if (
                !(await requirePermission(
                  "ticket.close",
                  current,
                  "reopen this ticket",
                ))
              )
                return;
              if (reopenedStatusOption)
                void onStatusChange(reopenedStatusOption.id);
              else
                void runAction(
                  () => reopenTicket(current.id, actor),
                  "Could not reopen the ticket.",
                  "Ticket Reopened",
                  "Ticket has been reopened.",
                );
            }}
          >
            Reopen
          </button>
        ) : null}
        <button
          type="button"
          className={btnGhost}
          onClick={() => {
            void onToggleOverdue();
          }}
        >
          {isOverdue ? "Clear overdue" : "Mark overdue"}
        </button>
        <button
          type="button"
          className={btnGhost}
          onClick={async () => {
            if (
              !(await requirePermission(
                "ticket.merge",
                current,
                "merge tickets",
              ))
            )
              return;
            setShowMerge((v) => !v);
          }}
        >
          Merge
        </button>
        <button
          type="button"
          className={btnGhost}
          onClick={() => setShowLink((v) => !v)}
        >
          Link
        </button>
        <button
          type="button"
          className={btnGhost}
          onClick={() => setShowRefer((v) => !v)}
        >
          Refer
        </button>
        <button
          type="button"
          className={btnGhost}
          onClick={async () => {
            if (
              !(await requirePermission(
                "ticket.ban",
                current,
                "ban this ticket requester",
              ))
            )
              return;
            void banEmailFromTicket(current.id, actor)
              .then(() => {
                void showSuccess({
                  title: "Email Banned",
                  description: "Requester email has been banned.",
                });
              })
              .catch(async (error: unknown) => {
                if (await handleError(error, "ban this ticket requester"))
                  return;
                void showError({
                  title: "Unable to Ban Email",
                  description:
                    error instanceof Error
                      ? error.message
                      : "Could not ban requester email.",
                });
              });
          }}
        >
          Ban email
        </button>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          title="Delete ticket"
          aria-label="Delete ticket"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-rose-600 transition-colors hover:bg-rose-50"
          onClick={onDelete}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
        {isOverdue && current.overdueAt ? (
          <OverdueElapsed since={current.overdueAt} />
        ) : slaDeadline ? (
          <SlaCountdown
            deadline={slaDeadline}
            createdAt={current.slaStartedAt || current.createdAt}
            label={usingExplicitDue ? "Due date" : "SLA deadline"}
          />
        ) : null}
      </div>
      {showMerge ? (
        <div className="space-y-3 rounded-2xl border border-line bg-surface p-4">
          <div>
            <p className="text-sm font-semibold text-ink-900">Merge tickets</p>
            <p className="mt-1 text-xs text-ink-500">
              Merge another ticket into this ticket. The selected ticket becomes
              a child and replies are routed to this parent ticket.
            </p>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <label className="text-sm font-medium">
              Ticket # to merge
              <input
                value={mergeNumber}
                onChange={(e) => setMergeNumber(e.target.value)}
                placeholder="e.g. 481188"
                className={inputClass + " mt-1 block"}
              />
            </label>
            <label className="text-sm font-medium">
              Participants
              <select
                value={mergeParticipants}
                onChange={(e) =>
                  setMergeParticipants(e.target.value as "all" | "user")
                }
                className={inputClass + " mt-1 block"}
              >
                <option value="all">User and Collaborators</option>
                <option value="user">Ticket Owner only</option>
              </select>
            </label>
          </div>
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Merge type</legend>
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input
                type="radio"
                name="mergeType"
                checked={mergeType === "combine"}
                onChange={() => setMergeType("combine")}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Combine thread entries</span>{" "}
                <span className="text-ink-500">
                  (oldest to newest in this ticket&apos;s thread)
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input
                type="radio"
                name="mergeType"
                checked={mergeType === "separate"}
                onChange={() => setMergeType("separate")}
                className="mt-0.5"
              />
              <span>
                <span className="font-medium">Separate thread entries</span>{" "}
                <span className="text-ink-500">
                  (keep merged entries marked by ticket)
                </span>
              </span>
            </label>
          </fieldset>
          <div className="space-y-2">
            <label className="flex items-start gap-2 text-sm text-ink-700">
              <input
                type="checkbox"
                checked={mergeDeleteChild}
                onChange={(e) => {
                  const checked = e.target.checked;
                  setMergeDeleteChild(checked);
                  if (checked) setMergeMoveTasks(true);
                }}
                className="mt-0.5"
              />
              <span>
                Delete child ticket after merge (requires delete permission)
              </span>
            </label>
            <label
              className={`flex items-start gap-2 text-sm text-ink-700 ${mergeDeleteChild ? "opacity-60" : ""}`}
            >
              <input
                type="checkbox"
                checked={mergeMoveTasks || mergeDeleteChild}
                disabled={mergeDeleteChild}
                onChange={(e) => setMergeMoveTasks(e.target.checked)}
                className="mt-0.5"
              />
              <span>Move child tasks to parent ticket</span>
            </label>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={btnPrimary}
              onClick={() => {
                void onMerge();
              }}
            >
              Merge into this ticket
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setShowMerge(false)}
            >
              Cancel
            </button>
          </div>
        </div>
      ) : null}
      {showLink ? (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-line bg-surface p-4">
          <label className="text-sm font-medium">
            Link ticket #
            <input
              value={linkNumber}
              onChange={(e) => setLinkNumber(e.target.value)}
              placeholder="Ticket number"
              className={inputClass + " mt-1 block"}
            />
          </label>
          <button type="button" className={btnPrimary} onClick={onLink}>
            Link to this ticket
          </button>
          <button
            type="button"
            className={btnGhost}
            onClick={() => setShowLink(false)}
          >
            Cancel
          </button>
        </div>
      ) : null}
      {showRefer ? (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-line bg-surface p-4">
          <label className="text-sm font-medium">
            Refer to
            <select
              value={referTargetType}
              onChange={(e) => {
                setReferTargetType(
                  e.target.value as "staff" | "team" | "department",
                );
                setReferTargetId("");
              }}
              className={inputClass + " mt-1 block"}
            >
              <option value="staff">Agent</option>
              <option value="department">Department</option>
            </select>
          </label>
          <label className="text-sm font-medium">
            Target
            <select
              value={referTargetId}
              onChange={(e) => setReferTargetId(e.target.value)}
              className={inputClass + " mt-1 block min-w-48"}
            >
              <option value="">Select…</option>
              {referTargetType === "staff"
                ? agents.map((a) => (
                    <option key={a.id} value={String(a.id)}>
                      {a.name}
                    </option>
                  ))
                : departments.map((d) => (
                    <option key={d.id} value={String(d.id)}>
                      {d.name}
                    </option>
                  ))}
            </select>
          </label>
          <button type="button" className={btnPrimary} onClick={onRefer}>
            Refer
          </button>
          <button
            type="button"
            className={btnGhost}
            onClick={() => setShowRefer(false)}
          >
            Cancel
          </button>
        </div>
      ) : null}
      {/* merged tickets moved into left column */}
      {(current.referrals?.length ?? 0) > 0 ? (
        <div className="rounded-2xl border border-line bg-surface p-4 text-sm text-ink-700">
          <p className="font-medium">Referrals</p>
          <ul className="mt-2 space-y-1">
            {current.referrals!.map((r) => (
              <li key={r.id}>
                {r.targetType}: {r.targetName}{" "}
                <span className="text-ink-400">
                  by {r.by} · {formatDate(r.at)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
          {mergedTickets.length > 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowMerged((value) => !value)}
                  aria-expanded={showMerged}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-900"
                >
                  <ChevronDown
                    className={`h-4 w-4 text-ink-400 transition-transform ${showMerged ? "" : "-rotate-90"}`}
                    aria-hidden="true"
                  />
                  Merged tickets
                </button>
                <span className="text-xs text-ink-400">
                  {mergedTickets.length} child ticket
                  {mergedTickets.length === 1 ? "" : "s"}
                </span>
              </div>
              {showMerged ? (
                <>
                  <p className="mt-1 text-xs text-ink-500">
                    These tickets were folded into this ticket&apos;s thread.
                  </p>
                  <ul className="mt-2 divide-y divide-line">
                    {mergedTickets.map((related) => (
                      <RelatedTicketRow
                        key={related.id}
                        ticket={related}
                        badge="Merged"
                        onUnmerge={
                          can("ticket.merge", current)
                            ? () => {
                                void onUnmerge(related.number);
                              }
                            : undefined
                        }
                      />
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          ) : null}
          {parentTicket || linkedTickets.length > 0 ? (
            <div className="rounded-2xl border border-line bg-surface p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setShowRelated((value) => !value)}
                  aria-expanded={showRelated}
                  className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink-900"
                >
                  <ChevronDown
                    className={`h-4 w-4 text-ink-400 transition-transform ${
                      showRelated ? "" : "-rotate-90"
                    }`}
                    aria-hidden="true"
                  />
                  Related tickets
                </button>
                <span className="text-xs text-ink-400">
                  {linkedTickets.length + (parentTicket ? 1 : 0)} linked ticket
                  {linkedTickets.length + (parentTicket ? 1 : 0) === 1
                    ? ""
                    : "s"}
                </span>
              </div>
              {showRelated ? (
                <>
                  <p className="mt-1 text-xs text-ink-500">
                    Linked tickets are grouped for quick access. Each ticket
                    keeps its own thread and status.
                  </p>
                  <ul className="mt-2 divide-y divide-line">
                    {parentTicket ? (
                      <RelatedTicketRow
                        ticket={parentTicket}
                        badge={
                          parentTicket.relation === "merged"
                            ? "Merged parent"
                            : "Linked parent"
                        }
                        onUnmerge={
                          can("ticket.merge", current) &&
                          parentTicket.relation === "merged"
                            ? () => {
                                void onUnmerge(parentTicket.number);
                              }
                            : undefined
                        }
                        onUnlink={
                          can("ticket.link", current) &&
                          parentTicket.relation !== "merged"
                            ? () => {
                                void onUnlink(parentTicket.number);
                              }
                            : undefined
                        }
                      />
                    ) : null}
                    {linkedTickets.map((related) => (
                      <RelatedTicketRow
                        key={related.id}
                        ticket={related}
                        badge="Linked"
                        onUnlink={
                          can("ticket.link", current)
                            ? () => {
                                void onUnlink(related.number);
                              }
                            : undefined
                        }
                      />
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          ) : null}
          <TicketThread
            messages={thread}
            includeInternal
            ticketNumber={current.number}
            canEditMessage={(m) =>
              m.authorId === actor.id && can("thread.edit", current)
            }
            onEditMessage={async (m, nextBody) => {
              if (
                !(await requirePermission(
                  "thread.edit",
                  current,
                  "edit thread entries",
                ))
              )
                return;
              try {
                await editTicketMessage(current.id, m.id, nextBody, actor);
                void showSuccess({
                  title: "Message Updated",
                  description: "Thread entry has been updated.",
                });
              } catch (error) {
                if (await handleError(error, "edit thread entries")) return;
                void showError({
                  title: "Unable to Update Message",
                  description:
                    error instanceof Error
                      ? error.message
                      : "Could not edit message.",
                });
              }
            }}
          />
          <form
            onSubmit={onReply}
            className="rounded-2xl border border-line bg-surface p-4"
          >
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-400">
              Canned replies
            </p>
            <div className="mb-3 flex flex-wrap gap-2">
              {db.canned
                .filter((c) => isCannedVisibleToUser(c, user))
                .map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className="inline-flex items-center gap-1.5 rounded-full bg-paper px-3 py-1 text-xs ring-1 ring-line transition-colors hover:bg-brand-50 hover:ring-brand-300 disabled:opacity-50"
                    disabled={loadingCannedAttachmentsId === c.id}
                    onClick={() => {
                      const deptName =
                        db.departments.find((d) => d.id === current.deptId)?.name ||
                        departments.find((d) => d.id === current.deptId)?.name ||
                        "";
                      const topicName =
                        ticketOptions.topics.find((t) => t.id === current.topicId)?.name ||
                        db.topics.find((t) => t.id === current.topicId)?.name ||
                        "";
                      const assignedAgent = current.assigneeId
                        ? agents.find((a) => a.id === current.assigneeId)?.name ||
                          db.users.find((u) => u.id === current.assigneeId)?.name ||
                          ""
                        : "";
                      setBody(
                        resolveCannedPlainText(c.body, {
                          ticket: {
                            number: current.number,
                            subject: current.subject,
                            status: current.statusName || current.status,
                            priority: current.priority,
                            deptName,
                            topicName,
                            assigned: assignedAgent,
                            staff: assignedAgent || user?.name || "",
                            createDate: current.createdAt,
                            dueDate: current.duedate || "",
                            ownerName: owner?.name || "",
                            ownerEmail: owner?.email || current.fromEmail || "",
                          },
                          recipient: {
                            name: owner?.name || "",
                            email: owner?.email || current.fromEmail || "",
                          },
                          signature: user?.name || "",
                          companyName: db.settings.companyName || "",
                        }),
                      );

                      const cannedAtts = c.attachments || [];
                      if (cannedAtts.length > 0) {
                        setAttachmentError("");
                        setLoadingCannedAttachmentsId(c.id);
                        void Promise.all(
                          cannedAtts.map((att) => fetchApiCannedAttachmentFile(c.id, att)),
                        )
                          .then((loadedFiles) => {
                            setAttachments((prev) => {
                              const next = [...prev];
                              for (const file of loadedFiles) {
                                const alreadyAdded = next.some(
                                  (f) => f.name === file.name && f.size === file.size,
                                );
                                if (alreadyAdded) continue;
                                if (next.length >= MAX_FILES) {
                                  setAttachmentError(
                                    `Some canned attachments were skipped because you can attach up to ${MAX_FILES} files in total.`,
                                  );
                                  break;
                                }
                                next.push(file);
                              }
                              return next;
                            });
                          })
                          .catch((err) => {
                            setAttachmentError(
                              err instanceof Error
                                ? err.message
                                : "Could not load canned response attachments.",
                            );
                          })
                          .finally(() => {
                            setLoadingCannedAttachmentsId((cur) => (cur === c.id ? null : cur));
                          });
                      }
                    }}
                  >
                    <span>{c.title}</span>
                    {c.attachments && c.attachments.length > 0 ? (
                      <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-ink-500">
                        <Paperclip className="h-3 w-3" />
                        {c.attachments.length}
                      </span>
                    ) : null}
                  </button>
                ))}
            </div>
            <label className="block text-sm font-medium">
              Reply / note
              <textarea
                required
                name="body"
                rows={5}
                value={body}
                onChange={(e) => {
                  setBody(e.target.value);
                  if (e.target.value.trim() && id && user) {
                    void acquireTicketLock(id, user, { reason: "activity" }).catch(() => {});
                  }
                }}
                className={inputClass + " mt-1"}
              />
            </label>
            <div className="mt-3">
              {ticketAttachments.attachmentsEnabled ? (
                <AttachmentsCard
                  id="staff-ticket-reply-attachments"
                  files={attachments}
                  onFilesChange={setAttachments}
                  maxFiles={ticketAttachments.maxUploads}
                  maxFileSize={ticketAttachments.maxFileSize}
                  allowedExtensions={ticketAttachments.allowedExtensions}
                  accept={ticketAttachments.accept}
                  error={attachmentError}
                  onError={setAttachmentError}
                />
              ) : (
                <p className="rounded-xl border border-line bg-paper px-4 py-3 text-sm text-ink-500">
                  File attachments are currently disabled in ticket settings.
                </p>
              )}
            </div>
            <label className="mt-3 block text-sm font-medium">
              From email
              <select
                name="fromEmail"
                className={inputClass + " mt-1"}
                defaultValue={fromEmailDefault}
              >
                {fromEmailOptions.map((option) => (
                  <option key={option.email} value={option.email}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <fieldset className="mt-3 rounded-xl border border-line p-3">
              <legend className="px-1 text-sm font-medium">
                Email recipients
              </legend>
              {[
                ...(owner ? [{ name: owner.name, email: owner.email }] : []),
                ...collaboratorEntries.filter((person) => person.active),
              ].map((person) => (
                <label
                  key={person.email}
                  className="flex items-center gap-2 py-1 text-sm"
                >
                  <input
                    type="checkbox"
                    name="toRecipients"
                    value={person.email}
                    defaultChecked
                  />
                  {person.name} ({person.email})
                </label>
              ))}
            </fieldset>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" name="internal" />
              Internal note (hidden from client)
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                name="action"
                value="reply"
                className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white"
              >
                Post reply
              </button>
              <button
                name="action"
                value="pending"
                className="rounded-xl border border-line px-4 py-2 text-sm"
              >
                Reply & pending
              </button>
              <button
                name="action"
                value="close"
                className="rounded-xl border border-line px-4 py-2 text-sm"
              >
                Reply & close
              </button>
            </div>
          </form>
        </div>
        <aside className="space-y-4">
          <section className="rounded-2xl border border-line bg-surface p-4 text-sm">
            <h2 className="font-semibold">Details</h2>
            <dl className="mt-3 space-y-2">
              <div>
                <dt className="text-ink-400">User</dt>
                <dd>
                  {owner?.name}
                  <br />
                  {owner?.email}
                </dd>
              </div>
              <div>
                <dt className="text-ink-400">Created</dt>
                <dd>{formatDate(current.createdAt)}</dd>
              </div>
              <div>
                <dt className="text-ink-400">Department</dt>
                <dd>
                  {db.departments.find((d) => d.id === current.deptId)?.name}
                </dd>
              </div>
              <div>
                <dt className="text-ink-400">Branch</dt>
                <dd>{current.branchName || "—"}</dd>
              </div>
            </dl>

            {!current.assigneeId && !current.teamId ? (
              <button
                type="button"
                className="mt-4 w-full rounded-xl border border-line px-3 py-2 text-sm"
                disabled={assigneeSaving}
                onClick={() => void onAssigneeChange(actor.id)}
              >
                Claim ticket
              </button>
            ) : null}
            <label className="mt-4 block text-sm font-medium">
              Assign
              <select
                className={inputClass + " mt-1"}
                value={current.assigneeId ?? ""}
                disabled={assigneeSaving || Boolean(current.teamId)}
                onChange={(e) => void onAssigneeChange(e.target.value)}
              >
                <option value="">
                  {current.teamId
                    ? `Team ${current.teamName || `#${current.teamId}`}`
                    : "Unassigned"}
                </option>
                {current.assigneeId &&
                !assignableAgents.some(
                  (agent) => agent.id === current.assigneeId,
                ) ? (
                  <option value={current.assigneeId}>
                    {currentAssignee?.name || current.assigneeId} (current)
                  </option>
                ) : null}
                {assignableAgents.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              {assigneeSaving ? (
                <span className="mt-1 block text-xs text-ink-400">
                  Saving assignee…
                </span>
              ) : current.teamId ? (
                <span className="mt-1 block text-xs text-ink-500">
                  Assigned to Team {current.teamName || `#${current.teamId}`}. An administrator must unassign the team to assign an individual agent.
                </span>
              ) : null}
            </label>
            {isAdminRole(actor.role) ? (
              <label className="mt-3 block text-sm font-medium">
                Assign to team
                <select
                  className={inputClass + " mt-1"}
                  value={current.teamId ?? ""}
                  disabled={teamSaving}
                  onChange={(e) => void onTeamChange(e.target.value)}
                >
                  <option value="">No team</option>
                  {current.teamId &&
                  !(ticketOptions.teams || []).some(
                    (team) => team.id === current.teamId,
                  ) ? (
                    <option value={current.teamId}>
                      {current.teamName || `Team #${current.teamId}`} (current)
                    </option>
                  ) : null}
                  {(ticketOptions.teams || []).map((team) => (
                    <option key={team.id} value={team.id}>
                      {team.name}
                    </option>
                  ))}
                </select>
                {teamSaving ? (
                  <span className="mt-1 block text-xs text-ink-400">
                    Saving team…
                  </span>
                ) : null}
              </label>
            ) : current.teamId ? (
              <div className="mt-3 text-sm">
                <span className="block font-medium text-ink-700">Assigned team</span>
                <span className="mt-1 block rounded-xl border border-line bg-paper px-3 py-2 text-ink-700">
                  Team {current.teamName || `#${current.teamId}`}
                </span>
              </div>
            ) : null}
            <label className="mt-3 block text-sm font-medium">
              Transfer to department
              <select
                className={inputClass + " mt-1"}
                value={current.deptId}
                disabled={deptSaving}
                onChange={(e) => void onDepartmentChange(e.target.value)}
              >
                {current.deptId &&
                !departments.some(
                  (department) => department.id === current.deptId,
                ) ? (
                  <option value={current.deptId}>
                    {currentDepartment?.name || current.deptId} (current)
                  </option>
                ) : null}
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              {deptSaving ? (
                <span className="mt-1 block text-xs text-ink-400">
                  Saving department…
                </span>
              ) : null}
            </label>

            <label className="mt-3 block text-sm font-medium text-ink-400">
              Status
              <select
                className={inputClass + " mt-1"}
                value={currentStatusValue}
                disabled={statusSaving}
                onChange={(e) => void onStatusChange(e.target.value)}
              >
                {!selectedStatus ? (
                  <option value={currentStatusValue}>
                    {current.statusName || current.status}
                  </option>
                ) : null}
                {statusChoices.map((status) => (
                  <option key={status.id} value={status.id}>
                    {status.name}
                  </option>
                ))}
              </select>
              {statusSaving ? (
                <span className="mt-1 block text-xs text-ink-400">
                  Saving status…
                </span>
              ) : null}
            </label>
            {isAdminRole(actor.role) ? (
              <label className="mt-3 block text-sm font-medium">
                Help topic
                <select
                  className={inputClass + " mt-1"}
                  value={selectedTopic?.id || current.topicId || ""}
                  onChange={(e) => {
                    const topic = ticketOptions.topics.find(
                      (item) => item.id === e.target.value,
                    );
                    if (topic)
                      void runAction(
                        () =>
                          updateTicket(
                            current.id,
                            { topicId: topic.id, topicName: topic.name },
                            actor,
                          ),
                        "Could not update the ticket topic.",
                        "Help Topic Updated",
                        `Ticket help topic changed to “${topic.name}”.`,
                      );
                  }}
                >
                  {current.topicId && !selectedTopic ? (
                    <option value={current.topicId}>
                      {currentTopicName || current.topicId} (current)
                    </option>
                  ) : null}
                  {ticketOptions.topics.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">
                  Help topic
                </span>
                <p className="mt-1 text-sm">
                  {selectedTopic?.name || currentTopicName || "-"}
                </p>
              </div>
            )}
            {isAdminRole(actor.role) ? (
              <label className="mt-3 block text-sm font-medium">
                SLA plan
                <select
                  className={inputClass + " mt-1"}
                  value={
                    current.slaId && current.slaId !== "0" ? current.slaId : ""
                  }
                  disabled={slaSaving}
                  onChange={(e) => void onSlaChange(e.target.value)}
                >
                  <option value="">No SLA</option>
                  {current.slaId &&
                  current.slaId !== "0" &&
                  !ticketOptions.slas.some(
                    (sla) => sla.id === current.slaId,
                  ) ? (
                    <option value={current.slaId}>
                      {current.slaName || `SLA #${current.slaId}`} (current)
                    </option>
                  ) : null}
                  {ticketOptions.slas.map((sla) => (
                    <option key={sla.id} value={sla.id}>
                      {sla.name} ({sla.graceHours}h
                      {Number(sla.scheduleId) > 0
                        ? ", scheduled"
                        : ", calendar"}
                      )
                    </option>
                  ))}
                </select>
                {slaSaving ? (
                  <span className="mt-1 block text-xs text-ink-400">
                    Saving SLA…
                  </span>
                ) : null}
              </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">
                  SLA plan
                </span>
                <p className="mt-1 text-sm">{currentSlaName}</p>
              </div>
            )}
            {isAdminRole(actor.role) ? (
              <label className="mt-3 block text-sm font-medium">
                Due date (overrides SLA)
                <DateTimePicker
                  className={inputClass + " mt-1"}
                  value={dueInput}
                  disabled={dueSaving || !canOverrideDeadline}
                  onChange={(value) => {
                    setDueInput(value);
                    if (!value || value.length >= 16) void onDueChange(value);
                  }}
                />
                {!canOverrideDeadline ? (
                  <span className="mt-1 block text-xs text-ink-500">
                    Only admins can override the SLA deadline.
                  </span>
                ) : null}
                {dueSaving ? (
                  <span className="mt-1 block text-xs text-ink-400">
                    Saving due date…
                  </span>
                ) : null}
                {underlyingSlaDeadline ? (
                  <span className="mt-1 block text-xs text-ink-500">
                    SLA deadline: {formatDate(underlyingSlaDeadline)}
                  </span>
                ) : null}
                {current.duedate ? (
                  <span className="mt-1 block text-xs text-rose-600">
                    Explicit due: {formatDate(current.duedate)}
                  </span>
                ) : null}
              </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">
                  Due date
                </span>
                <p className="mt-1 text-sm">
                  {effectiveSlaDeadline
                    ? formatDate(effectiveSlaDeadline)
                    : "No due date"}
                </p>
                {underlyingSlaDeadline ? (
                  <span className="mt-1 block text-xs text-ink-500">
                    SLA deadline: {formatDate(underlyingSlaDeadline)}
                  </span>
                ) : null}
                {current.duedate ? (
                  <span className="mt-1 block text-xs text-rose-600">
                    Explicit due: {formatDate(current.duedate)}
                  </span>
                ) : null}
              </div>
            )}
            {isAdminRole(actor.role) ? (
              <label className="mt-3 block text-sm font-medium">
                Priority
                <select
                  className={inputClass + " mt-1"}
                  value={current.priority}
                  disabled={prioritySaving}
                  onChange={(e) =>
                    void onPriorityChange(
                      e.target.value as typeof current.priority,
                    )
                  }
                >
                  {!ticketOptions.priorities.includes(current.priority) ? (
                    <option value={current.priority}>{current.priority}</option>
                  ) : null}
                  {ticketOptions.priorities.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
                {prioritySaving ? (
                  <span className="mt-1 block text-xs text-ink-400">
                    Saving priority…
                  </span>
                ) : null}
              </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">
                  Priority
                </span>
                <p className="mt-1 text-sm capitalize">{current.priority}</p>
              </div>
            )}
            {isAdminRole(actor.role) ? (
              <label className="mt-3 block text-sm font-medium">
                Subject
                <input
                  className={inputClass + " mt-1"}
                  defaultValue={current.subject}
                  onBlur={(e) => {
                    if (
                      e.target.value.trim() &&
                      e.target.value !== current.subject
                    )
                      void runAction(
                        () =>
                          updateTicket(
                            current.id,
                            { subject: e.target.value.trim() },
                            actor,
                          ),
                        "Could not update the ticket subject.",
                        "Subject Updated",
                        "Ticket subject has been updated.",
                      );
                  }}
                />
              </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">
                  Subject
                </span>
                <p className="mt-1 text-sm">{current.subject}</p>
              </div>
            )}
            {can("ticket.edit", current) ? (
              <div className="mt-4 space-y-2">
                <button
                  type="button"
                  className={`${btnGhost} w-full`}
                  onClick={() => setShowCollaborators(true)}
                >
                  {"\u{1F465}"} {collaboratorEntries.length} · Manage collaborators
                </button>
                {collaboratorEntries.length > 0 ? (
                  <ul className="space-y-1 text-xs text-ink-600">
                    {collaboratorEntries.map((person) => (
                      <li
                        key={person.email}
                        className="flex items-center justify-between gap-2 rounded-lg bg-paper px-2.5 py-1.5"
                      >
                        <span className="min-w-0 truncate">
                          <span className="font-medium text-ink-800">{person.name}</span>{" "}
                          <span className="text-ink-500">({person.email})</span>
                        </span>
                        <span
                          className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            person.active
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200"
                              : "bg-slate-200 text-slate-600 dark:bg-slate-700/60 dark:text-slate-300"
                          }`}
                        >
                          {person.active ? "Active" : "Disabled"}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {owner ? (
              <Link
                to={`/scp/users/${owner.id}`}
                className="mt-4 inline-block text-brand-600"
              >
                View user profile
              </Link>
            ) : null}
          </section>
          {db.settings.tasksEnabled &&
          (can("task.create", current) || linkedTasks.length > 0) ? (
            <section className="rounded-2xl border border-line bg-surface p-4 text-sm">
              <h2 className="font-semibold">Tasks</h2>
              <ul className="mt-2 space-y-1">
                {linkedTasks.map((task) => (
                  <li key={task.id}>
                    <Link
                      to={`/scp/tasks/${task.id}`}
                      className="text-brand-600"
                    >
                      #{task.number} {task.title}
                    </Link>
                    <span className="ml-2 text-ink-400">{task.status}</span>
                  </li>
                ))}
                {linkedTasks.length === 0 ? (
                  <li className="text-ink-400">No linked tasks.</li>
                ) : null}
              </ul>
              {can("task.create", current) ? (
                <form onSubmit={onAddTask} className="mt-3 space-y-2">
                  <input
                    value={taskTitle}
                    onChange={(e) => setTaskTitle(e.target.value)}
                    placeholder="New task title"
                    required
                    className={inputClass}
                  />
                  <textarea
                    value={taskDescription}
                    onChange={(e) => setTaskDescription(e.target.value)}
                    placeholder="Task detail (optional, defaults to title)"
                    rows={2}
                    className={inputClass}
                  />
                  {departments.length > 0 ? (
                    <select
                      value={effectiveTaskDeptId}
                      onChange={(e) => {
                        const nextDeptId = e.target.value;
                        setTaskDeptId(nextDeptId);
                        if (
                          taskAssigneeId &&
                          !assignableAgents.some(
                            (agent) =>
                              agent.id === taskAssigneeId &&
                              (agent.deptIds?.length
                                ? agent.deptIds.includes(nextDeptId)
                                : agent.deptId === nextDeptId),
                          )
                        ) {
                          setTaskAssigneeId("");
                        }
                      }}
                      aria-label="Task department"
                      className={inputClass}
                    >
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  {can("task.assign", current) ? (
                    <select
                      value={taskAssigneeId}
                      onChange={(e) => setTaskAssigneeId(e.target.value)}
                      aria-label="Task assignee"
                      className={inputClass}
                    >
                      <option value="">Unassigned</option>
                      {taskAssignableAgents.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </select>
                  ) : null}
                  <div className="flex gap-2">
                    <DateTimePicker
                      value={taskDueAt}
                      onChange={setTaskDueAt}
                      required
                      aria-label="Task due date"
                      className={inputClass + " flex-1"}
                    />
                    <button type="submit" className={btnPrimary}>
                      Add
                    </button>
                  </div>
                </form>
              ) : null}
            </section>
          ) : null}
        </aside>
      </div>
      <CollaboratorModal
        open={showCollaborators}
        value={collaboratorEntries}
        excludeEmail={owner?.email}
        onClose={() => setShowCollaborators(false)}
        onSave={async (entries) => {
          await setTicketCollaborators(current.id, entries, actor);
          void showSuccess({
            title: "Collaborators Saved",
            description: "Ticket collaborators have been updated.",
          });
        }}
      />
      <FormModal
        open={showPrintOptions}
        onOpenChange={setShowPrintOptions}
        title="Ticket Print Options"
        description={`Choose what to include when printing Ticket #${current.number}.`}
        size="md"
      >
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            setShowPrintOptions(false);
            printTicket(current, thread, db, {
              includeNotes: printIncludeNotes,
              includeEvents: printIncludeEvents,
              paperSize: printPaperSize,
              printedBy: actor.name,
            });
          }}
        >
          <div className="space-y-3">
            <label className="flex items-center gap-2.5 text-sm text-ink-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={printIncludeNotes}
                onChange={(e) => setPrintIncludeNotes(e.target.checked)}
                className="h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
              />
              <span>
                Print <strong>Internal</strong> Notes/Comments
              </span>
            </label>
            <label className="flex items-center gap-2.5 text-sm text-ink-800 dark:text-slate-200">
              <input
                type="checkbox"
                checked={printIncludeEvents}
                onChange={(e) => setPrintIncludeEvents(e.target.checked)}
                className="h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
              />
              <span>Print Thread Events</span>
            </label>
            <div className="space-y-1.5 pt-1">
              <label
                htmlFor="print-paper-size"
                className="block text-sm font-medium text-ink-700 dark:text-slate-300"
              >
                Paper Size
              </label>
              <select
                id="print-paper-size"
                value={printPaperSize}
                onChange={(e) =>
                  setPrintPaperSize(e.target.value as PrintPaperSize)
                }
                className={inputClass}
              >
                <option value="Letter">Letter</option>
                <option value="Legal">Legal</option>
                <option value="A4">A4</option>
                <option value="A5">A5</option>
                <option value="A3">A3</option>
              </select>
            </div>
          </div>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => setShowPrintOptions(false)}
            >
              Cancel
            </Button>
            <Button type="submit" className={btnPrimary}>
              Print
            </Button>
          </div>
        </form>
      </FormModal>
    </div>
  );
}

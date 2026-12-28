import {
  ChangeEvent,
  DragEvent,
  FormEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { ChevronDown, Clock, Paperclip, Trash2, Upload, X } from "lucide-react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { PriorityBadge, StatusBadge } from "../../components/Badges";
import { EmptyState, TicketThread } from "../../components/TicketThread";
import { CollaboratorModal } from "../../components/CollaboratorModal";
import { Button } from "../../components/ui/button";
import { btnGhost, btnPrimary, inputClass } from "../../components/ui";
import { useAuth } from "../../context/AuthContext";
import { useDialogs } from "../../context/DialogContext";
import { useAgents } from "../../hooks/useAgents";
import { useStaffDepartments } from "../../hooks/useStaffDepartments";
import { useStaffTicketOptions } from "../../hooks/useStaffTicketOptions";
import { useDb } from "../../hooks/useDb";
import { useTicketPermissions } from "../../hooks/useTicketPermissions";
import type { RelatedTicket } from "../../types";
import {
  fetchApiCannedAttachmentFile,
  listApiBranches,
  listApiCannedResponses,
  updateApiTicket,
  updateApiTicketBranch,
} from "../../lib/api";
import { formatDate } from "../../lib/format";
import { isAdminRole } from "../../lib/roles";
import { resolveCannedPlainText } from "../../lib/cannedVariables";
import { printTicket } from "../../lib/printTicket";
import {
  acquireTicketLock,
  addReply,
  banEmailFromTicket,
  createTask,
  deleteTicket,
  editTicketMessage,
  getTicket,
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
  setTicketBranch,
  setTicketCollaborators,
  setTicketDepartment,
  setTicketPriority,
  setTicketStatus,
  tasksForTicket,
  unlinkTicket,
  updateTicket,
} from "../../lib/store";

const ALLOWED_EXTENSIONS = new Set([
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "txt",
  "csv",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "zip",
]);
const ATTACHMENT_ACCEPT =
  ".pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip";
const MAX_FILES = 5;
const MAX_FILE_SIZE = 8 * 1024 * 1024;

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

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
  const { confirm } = useDialogs();
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const db = useDb();
  const agents = useAgents();
  const departments = useStaffDepartments();
  const ticketOptions = useStaffTicketOptions();
  const { can, requirePermission, handleError } = useTicketPermissions();
  const ticket = id ? getTicket(id) : undefined;
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
  const [loadingCannedAttachmentsId, setLoadingCannedAttachmentsId] = useState<string | null>(null);
  const [attachmentError, setAttachmentError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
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
  const [toast, setToast] = useState("");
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
          if (active)
            setTicketLoadError(
              error instanceof Error
                ? error.message
                : "Could not load the ticket.",
            );
        }
      }
      if (!active) return;
      try {
        await acquireTicketLock(id, user);
        if (!active) void releaseTicketLock(id, user);
      } catch (error) {
        if (active)
          setToast(
            error instanceof Error
              ? error.message
              : "Could not lock the ticket.",
          );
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
          setToast(
            error instanceof Error ? error.message : "Could not load branches.",
          );
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(""), 3000);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  if (!user)
    return (
      <EmptyState
        title="Ticket not found"
        body="This ticket may have been deleted or is no longer available."
        to="/scp/tickets"
        cta="Back to queue"
      />
    );
  if (!ticket) {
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
        title={ticketLoadError ? "Could not load ticket" : "Ticket not found"}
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

  function addAttachments(files: FileList | File[]) {
    setAttachmentError("");
    const incoming = Array.from(files);
    if (!incoming.length) return;
    if (attachments.length + incoming.length > MAX_FILES) {
      setAttachmentError(`You can attach up to ${MAX_FILES} files in total.`);
      return;
    }
    const accepted: File[] = [];
    for (const file of incoming) {
      if (file.size > MAX_FILE_SIZE) {
        setAttachmentError(
          `File "${file.name}" exceeds the maximum limit of 8 MB.`,
        );
        return;
      }
      const ext = file.name.split(".").pop()?.toLowerCase() || "";
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        setAttachmentError(`File "${file.name}" has an unsupported extension.`);
        return;
      }
      accepted.push(file);
    }
    setAttachments((prev) => [...prev, ...accepted]);
  }

  function handleAttachmentInput(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) addAttachments(event.target.files);
    event.target.value = "";
  }

  function handleAttachmentDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  }

  function handleAttachmentDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }

  function handleAttachmentDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (event.dataTransfer.files?.length)
      addAttachments(event.dataTransfer.files);
  }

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
      await addReply({
        ticketId: current.id,
        author: actor,
        body: String(data.get("body")),
        internal: data.get("internal") === "on",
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
    } catch (error) {
      if (await handleError(error, "reply to this ticket")) return;
      setToast(
        error instanceof Error ? error.message : "Could not post the reply.",
      );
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
      setToast("Ticket branch updated.");
    } catch (error) {
      if (await handleError(error, "change the ticket branch")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not update the ticket branch.",
      );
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
    if (closes && !current.assigneeId) {
      setToast("Assign this ticket before resolving or closing it.");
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
      setTicketStatus(
        current.id,
        {
          ...status,
          id: updated?.ticket?.statusId || status.id,
          name: updated?.ticket?.statusName || status.name,
          state: updated?.ticket?.status || status.state,
        },
        actor,
      );
      setToast("Ticket status updated.");
    } catch (error) {
      if (await handleError(error, "change this ticket status")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not update the ticket status.",
      );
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
        await hydrateTicketDetailFromApi(current.number);
      } else {
        setTicketDepartment(current.id, dept.id, dept.name, actor);
      }
      setToast("Ticket transferred.");
    } catch (error) {
      if (await handleError(error, "transfer this ticket")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not transfer the ticket.",
      );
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
      setToast(
        assignee
          ? assigningSelf
            ? "Ticket claimed."
            : "Ticket assigned."
          : "Ticket released.",
      );
    } catch (error) {
      if (
        await handleError(
          error,
          assignee ? "assign this ticket" : "release this ticket",
        )
      )
        return;
      setToast(
        error instanceof Error ? error.message : "Could not assign the ticket.",
      );
    } finally {
      setAssigneeSaving(false);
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
      setToast("Ticket priority updated.");
    } catch (error) {
      if (await handleError(error, "edit this ticket")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not update the ticket priority.",
      );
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
      setToast(
        slaId
          ? "SLA plan updated and the deadline recalculated."
          : "SLA plan removed.",
      );
    } catch (error) {
      if (await handleError(error, "edit this ticket")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not update the SLA plan.",
      );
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
      setToast(
        value
          ? "Due date updated."
          : "Explicit due date cleared; the SLA deadline applies.",
      );
    } catch (error) {
      if (await handleError(error, "edit this ticket")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not update the due date.",
      );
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
      setToast("Enter a ticket number to merge.");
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
      setToast(
        mergeDeleteChild
          ? "Ticket merged and child ticket deleted."
          : "Ticket merged successfully.",
      );
    } catch (err) {
      if (await handleError(err, "merge tickets")) return;
      setToast(err instanceof Error ? err.message : "Merge failed.");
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
      setToast("Select a merged ticket to unmerge.");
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
      setToast("Ticket unmerged successfully.");
    } catch (err) {
      if (await handleError(err, "unmerge tickets")) return;
      setToast(err instanceof Error ? err.message : "Unmerge failed.");
    }
  }

  async function onLink() {
    if (!(await requirePermission("ticket.link", current, "link tickets")))
      return;
    try {
      await linkTickets(current.id, linkNumber, actor);
      setLinkNumber("");
      setShowLink(false);
      setToast("Ticket linked successfully.");
    } catch (err) {
      if (await handleError(err, "link tickets")) return;
      setToast(err instanceof Error ? err.message : "Link failed.");
    }
  }

  async function onUnlink(otherNumber?: string) {
    if (!(await requirePermission("ticket.link", current, "unlink tickets")))
      return;
    try {
      await unlinkTicket(current.id, otherNumber, actor);
      setToast("Ticket unlinked.");
    } catch (err) {
      if (await handleError(err, "unlink tickets")) return;
      setToast(err instanceof Error ? err.message : "Unlink failed.");
    }
  }

  async function onRefer() {
    if (
      !(await requirePermission("ticket.refer", current, "refer this ticket"))
    )
      return;
    if (!referTargetId) {
      setToast("Choose a referral target.");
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
      setToast("Ticket referred.");
    } catch (err) {
      if (await handleError(err, "refer this ticket")) return;
      setToast(err instanceof Error ? err.message : "Could not refer ticket.");
    }
  }

  async function onAddTask(e: FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim() || !db.settings.tasksEnabled) return;
    if (!taskDueAt) {
      setToast("Due date is required.");
      return;
    }
    if (!(await requirePermission("task.create", current, "create tasks")))
      return;
    try {
      await createTask({
        title: taskTitle.trim(),
        description: taskDescription.trim() || taskTitle.trim(),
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
      setToast("Task created.");
    } catch (error) {
      if (await handleError(error, "create tasks")) return;
      setToast(
        error instanceof Error ? error.message : "Could not create the task.",
      );
    }
  }

  async function runAction(action: () => Promise<unknown>, fallback: string) {
    try {
      await action();
    } catch (error) {
      setToast(error instanceof Error ? error.message : fallback);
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
      navigate("/scp/tickets");
    } catch (error) {
      if (await handleError(error, "delete this ticket")) return;
      setToast(
        error instanceof Error ? error.message : "Could not delete ticket.",
      );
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
    } catch (error) {
      setIsOverdue(!nextOverdue);
      if (await handleError(error, "mark this ticket overdue")) return;
      setToast(
        error instanceof Error
          ? error.message
          : "Could not update overdue status.",
      );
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
          onClick={() => printTicket(current, thread, db)}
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
            void banEmailFromTicket(current.id, actor).catch(
              async (error: unknown) => {
                if (await handleError(error, "ban this ticket requester"))
                  return;
                setToast(
                  error instanceof Error
                    ? error.message
                    : "Could not ban requester email.",
                );
              },
            );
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
              <option value="">Selectâ€¦</option>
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
                setToast("Message updated.");
              } catch (error) {
                if (await handleError(error, "edit thread entries")) return;
                setToast(
                  error instanceof Error
                    ? error.message
                    : "Could not edit message.",
                );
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
                onChange={(e) => setBody(e.target.value)}
                className={inputClass + " mt-1"}
              />
            </label>
            <div className="mt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">Attachments</span>
                <span className="text-xs text-ink-500">
                  {attachments.length} / {MAX_FILES} files
                </span>
              </div>
              <div
                onDragOver={handleAttachmentDragOver}
                onDragLeave={handleAttachmentDragLeave}
                onDrop={handleAttachmentDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`relative mt-1 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-4 text-center transition ${
                  isDragging
                    ? "border-brand-500 bg-brand-50/50"
                    : "border-line bg-paper/50 hover:bg-paper"
                }`}
              >
                <Upload className="mb-1.5 h-5 w-5 text-ink-400" />
                <p className="text-sm text-ink-600">
                  Drag &amp; drop files here, or
                </p>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation();
                    fileInputRef.current?.click();
                  }}
                  className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700"
                >
                  <Paperclip className="h-4 w-4" /> Attach files
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept={ATTACHMENT_ACCEPT}
                  onClick={(event) => event.stopPropagation()}
                  onChange={handleAttachmentInput}
                  className="hidden"
                />
                <p className="mt-2 text-xs text-ink-400">
                  PDF, PNG, JPG, GIF, WebP, TXT, CSV, DOC, XLS, ZIP · Up to{" "}
                  {MAX_FILES} files, 8 MB each
                </p>
              </div>
              {attachmentError ? (
                <p role="alert" className="mt-1 text-xs text-rose-600">
                  {attachmentError}
                </p>
              ) : null}
              {attachments.length > 0 ? (
                <ul className="mt-2 space-y-2">
                  {attachments.map((file, idx) => (
                    <li
                      key={`${file.name}-${idx}`}
                      className="flex items-center justify-between rounded-xl border border-line bg-paper px-3 py-2 text-sm"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Paperclip className="h-4 w-4 shrink-0 text-brand-600" />
                        <span className="truncate font-medium text-ink-800">
                          {file.name}
                        </span>
                        <span className="shrink-0 text-xs text-ink-400">
                          ({formatFileSize(file.size)})
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setAttachments((prev) =>
                            prev.filter((_, i) => i !== idx),
                          )
                        }
                        className="rounded-lg p-1 text-ink-400 transition hover:bg-rose-50 hover:text-rose-600"
                        title="Remove file"
                        aria-label={`Remove ${file.name}`}
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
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
                  {person.name} &lt;{person.email}&gt;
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
                <dd>{current.branchName || "â€”"}</dd>
              </div>
            </dl>

            {!current.assigneeId ? (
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
                disabled={assigneeSaving}
                onChange={(e) => void onAssigneeChange(e.target.value)}
              >
                <option value="">Unassigned</option>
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
              ) : null}
            </label>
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
                  Saving departmentâ€¦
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
                  Saving statusâ€¦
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
                    Saving SLAâ€¦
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
                <input
                  type="datetime-local"
                  className={inputClass + " mt-1"}
                  value={dueInput}
                  disabled={dueSaving || !canOverrideDeadline}
                  onChange={(e) => {
                    const value = e.target.value;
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
                    Saving due dateâ€¦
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
                    Saving priorityâ€¦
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
            {isAdminRole(actor.role) ? (
              <div className="mt-4">
                <button
                  type="button"
                  className={`${btnGhost} w-full`}
                  onClick={() => setShowCollaborators(true)}
                >
                  {"\u{1F465}"} {collaboratorEntries.length} · Manage collaborators
                </button>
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
                    <input
                      type="datetime-local"
                      value={taskDueAt}
                      onChange={(e) => setTaskDueAt(e.target.value)}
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
        onClose={() => setShowCollaborators(false)}
        onSave={async (entries) => {
          await setTicketCollaborators(current.id, entries, actor);
          setToast("Collaborators saved successfully.");
        }}
      />
      {toast ? (
        <div
          role={
            /assign this ticket before|could not|failed|cannot|error|no authorization|select a|choose a/i.test(
              toast,
            )
              ? "alert"
              : "status"
          }
          aria-live="polite"
          className={`fixed bottom-5 right-5 z-[60] rounded-xl px-4 py-3 text-sm font-medium text-white shadow-lg ${
            /assign this ticket before|could not|failed|cannot|error|no authorization|select a|choose a/i.test(
              toast,
            )
              ? "bg-rose-700"
              : "bg-emerald-700"
          }`}
        >
          {toast}
        </div>
      ) : null}
    </div>
  );
}

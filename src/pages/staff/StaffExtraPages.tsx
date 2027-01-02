import {
  FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { Button } from "../../components/ui/button";
import { PaginationBar } from "../../components/ui/pagination";
import { DateTimePicker } from '../../components/ui/date-picker'
import { ScrollArea } from '../../components/ui/scroll-area'

import {
  Download,
  Eye,
  Inbox,
  MessageSquareText,
  Paperclip,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { RichTextEditor } from "../../components/RichTextEditor";
import { AttachmentsCard } from "../../components/AttachmentsCard";
import { useTaskAttachmentSettings } from "../../hooks/useTaskAttachmentSettings";
import {
  AttachmentPreviewModal,
  type PreviewAttachmentTarget,
} from "../../components/AttachmentPreviewModal";
import {
  CANNED_VARIABLE_GROUPS,
  buildSampleCannedContext,
  htmlToPlainText,
  resolveCannedVariables,
} from "../../lib/cannedVariables";
import { Link, useNavigate, useParams } from "react-router-dom";
import { isSuperAdminRole } from "../../lib/roles";
import { StatusBadge } from "../../components/Badges";
import { CollaboratorModal } from "../../components/CollaboratorModal";
import { FormModal } from "../../components/FormModal";
import {
  btnGhost,
  btnPrimary,
  Card,
  DataTable,
  Field,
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
import { UserAvatar, AVATAR_COLORS } from "../../components/UserAvatar";
import {
  PasswordInput,
  generateSecurePassword,
} from "../../components/PasswordInput";
import { ActiveSessionsPanel } from "../../components/ActiveSessionsPanel";
import { useAuth } from "../../context/AuthContext";
import { isAdminRole } from "../../lib/roles";
import { useDialogs } from "../../context/DialogContext";
import { findMissingFields } from "../../lib/validation";
import {
  closeApiTask,
  createApiCannedResponse,
  deleteApiCannedResponse,
  deleteApiKbCannedAttachment,
  fetchApiCannedAttachmentFile,
  listApiCannedResponses,
  updateApiCannedResponse,
  uploadApiKbCannedAttachments,
  createApiFaqArticle,
  createApiTask,
  deleteApiFaqArticle,
  deleteApiOrganization,
  deleteApiTask,
  downloadApiTaskAttachment,
  fetchApiTaskAttachmentBlob,
  getApiTask,
  getApiTaskOptions,
  listApiDirectoryUsers,
  listApiFaqArticles,
  listApiOrganizations,
  listApiTasks,
  postApiTaskMessage,
  reopenApiTask,
  saveApiDirectoryUser,
  saveApiOrganization,
  saveApiTaskCollaborators,
  updateApiAccountPassword,
  updateApiFaqArticle,
  updateApiProfile,
  updateApiTask,
  getApiDirectoryUser,
  massActionApiDirectoryUsers,
  type ApiOrganization,
  type ApiTask,
  type ApiTaskListResult,
  type ApiTaskOptions,
  type ApiTaskQuery,
} from "../../lib/api";

import { useDb } from "../../hooks/useDb";
import { formatDate, relativeTime } from "../../lib/format";
import {
  accountSessionToken,
  clientRecordId,
  hydrateTasksFromApi,
  removeFaq,
  removeRecord,
  isCannedVisibleToUser,
  replaceCanned,
  replaceFaqs,
  syncDirectoryUsersFromApi,
  updateProfile,
  upsertFaq,
  upsertRecord,
  upsertUser,
} from "../../lib/store";
import type { CannedResponse, Faq } from "../../types";
export function StaffTasksPage() {
  const { user } = useAuth();
  const db = useDb();
  const { alert: showAlert, success: showSuccess, error: showError } = useDialogs();
  const [options, setOptions] = useState<ApiTaskOptions | null>(null);
  const [result, setResult] = useState<ApiTaskListResult | null>(null);
  const [queue, setQueue] =
    useState<NonNullable<ApiTaskQuery["queue"]>>("open");
  const [q, setQ] = useState("");
  const [departmentId, setDepartmentId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [sort, setSort] =
    useState<NonNullable<ApiTaskQuery["sort"]>>("updated");
  const [dir, setDir] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState(false);
  const taskAttachments = useTaskAttachmentSettings(undefined, `${user?.id ?? ""}:${String(adding)}`);
  const [attachmentError, setAttachmentError] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [refreshKey, setRefreshKey] = useState(0);
  const disabledAlertShownRef = useRef(false);

  const disabledMessage = isSuperAdminRole(user?.role)
    ? "The Tasks module is currently disabled. As a Super Administrator, you may activate this setting under Admin Panel → Settings → Task."
    : "The Tasks module is currently disabled. A Super Administrator must activate this setting before tasks can be accessed.";

  const tasksDisabled = db.settings.tasksEnabled === false || /disabled/i.test(error);

  function formatTaskAccessError(err: unknown, fallback: string) {
    const raw = err instanceof Error ? err.message : fallback;
    if (/disabled/i.test(raw)) {
      return disabledMessage;
    }
    return raw;
  }

  useEffect(() => {
    if (tasksDisabled) {
      if (!disabledAlertShownRef.current) {
        disabledAlertShownRef.current = true;
        void showAlert({
          variant: "error",
          title: "Tasks Module Disabled",
          description: disabledMessage,
        });
      }
    } else {
      disabledAlertShownRef.current = false;
    }
  }, [tasksDisabled, disabledMessage, showAlert]);

  useEffect(() => {
    if (db.settings.tasksEnabled === false) {
      setError(disabledMessage);
      return;
    }
    getApiTaskOptions()
      .then((data) => {
        setOptions(data);
      })
      .catch((err: unknown) => {
        const msg = formatTaskAccessError(err, "Could not load task options.");
        setError(msg);
        if (!/disabled/i.test(msg)) {
          void showError({ title: "Unable to Load Task Options", description: msg });
        }
      });
  }, [db.settings.tasksEnabled]);

  useEffect(() => {
    if (db.settings.tasksEnabled === false) {
      setLoading(false);
      setError(disabledMessage);
      return;
    }
    let active = true;
    setLoading(true);
    listApiTasks({
      queue,
      q,
      departmentId,
      assigneeId,
      sort,
      dir,
      page,
      perPage: 25,
    })
      .then((data) => {
        if (!active) return;
        setResult(data);
        setError("");
      })
      .catch((err: unknown) => {
        if (active) {
          const msg = formatTaskAccessError(err, "Could not load tasks.");
          setError(msg);
          if (!/disabled/i.test(msg)) {
            void showError({ title: "Unable to Load Tasks", description: msg });
          }
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [queue, q, departmentId, assigneeId, sort, dir, page, refreshKey, db.settings.tasksEnabled]);

  async function refresh() {
    setRefreshKey((value) => value + 1);
    const token = accountSessionToken();
    if (token) await hydrateTasksFromApi(token).catch(() => undefined);
  }

  async function onAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formElement = e.currentTarget;
    const form = new FormData(formElement);
    setBusy("create");
    try {
      const norm = (v: FormDataEntryValue | null) => {
        const s = String(v || "");
        return s === "__none__" ? "" : s;
      };
      const dueRaw = String(form.get("dueAt") || "").trim();
      if (!dueRaw) {
        void showError({
          title: "Missing Mandatory Fields",
          description: "Due date is required.",
          missingFields: ["Due Date"],
        });
        return;
      }
      const taskTitle = String(form.get("title") || "").trim();
      await createApiTask(
        {
          title: taskTitle,
          description: String(form.get("description") || ""),
          deptId: norm(form.get("deptId")),
          assigneeId: norm(form.get("assigneeId")),
          teamId: norm(form.get("teamId")),
          ticketId: norm(form.get("ticketId")),
          dueAt: new Date(dueRaw).toISOString(),
        },
        files,
      );
      formElement.reset();
      setFiles([]);
      setAttachmentError("");
      setAdding(false);
      setPage(1);
      await refresh();
      void showSuccess({
        title: "Task Created",
        description: taskTitle
          ? `Task “${taskTitle}” has been created.`
          : "Task has been created.",
      });
    } catch (err) {
      void showError({
        title: "Unable to Create Task",
        description:
          err instanceof Error ? err.message : "Could not create the task.",
      });
    } finally {
      setBusy("");
    }
  }

  async function toggleStatus(task: ApiTask) {
    setBusy(task.id);
    try {
      const wasOpen = task.status === "open";
      if (wasOpen) await closeApiTask(task.id);
      else await reopenApiTask(task.id);
      await refresh();
      void showSuccess({
        title: wasOpen ? "Task Closed" : "Task Reopened",
        description: `Task #${task.number || task.id} has been ${wasOpen ? "closed" : "reopened"}.`,
      });
    } catch (err) {
      void showError({
        title: "Unable to Update Task",
        description:
          err instanceof Error ? err.message : "Could not update the task.",
      });
    } finally {
      setBusy("");
    }
  }

  async function claim(task: ApiTask) {
    if (!user?.id) return;
    setBusy(task.id);
    try {
      await updateApiTask(task.id, { assigneeId: user.id });
      await refresh();
      void showSuccess({
        title: "Task Claimed",
        description: `You claimed task #${task.number || task.id}.`,
      });
    } catch (err) {
      void showError({
        title: "Unable to Claim Task",
        description:
          err instanceof Error ? err.message : "Could not claim the task.",
      });
    } finally {
      setBusy("");
    }
  }

  const counts = result?.counts;
  const rows = result?.tasks || [];
  const canCreateTask = (options?.permissions || []).includes("task.create");
  const canFilterDepartments = user?.role === "superadmin";
  const effectiveDepartmentId = canFilterDepartments ? departmentId : "";
  const hasActiveFilters = Boolean(
    q.trim() || effectiveDepartmentId || assigneeId,
  );
  const lockedDepartmentId = options?.departments?.[0]?.id || "";

  function resetFilters() {
    setQ("");
    setDepartmentId("");
    setAssigneeId("");
    setPage(1);
  }
  const queues: Array<{
    id: NonNullable<ApiTaskQuery["queue"]>;
    label: string;
    count?: number;
  }> = [
    { id: "open", label: "Open", count: counts?.open },
    { id: "overdue", label: "Overdue", count: counts?.overdue },
    { id: "assigned", label: "Assigned to me", count: counts?.assigned },
    { id: "closed", label: "Closed", count: counts?.closed },
    { id: "all", label: "All", count: counts?.all },
  ];

  if (tasksDisabled) {
    return (
      <div>
        <PageHeader
          title="Tasks"
          subtitle="Internal work items, optionally linked to tickets."
        />
        <Card className="py-12 text-center">
          <h3 className="text-base font-semibold text-ink-900">Tasks Module Disabled</h3>
          <p className="mx-auto mt-2 max-w-lg text-sm text-ink-600">{disabledMessage}</p>
        </Card>
      </div>
    );
  }

  return (
    <div>
      <PageHeader
        title="Tasks"
        subtitle="Internal work items, optionally linked to tickets."
        actions={
          canCreateTask ? (
            <Button
              variant="default"
              type="button"
              className={btnPrimary}
              onClick={() => setAdding((value) => !value)}
            >
              New task
            </Button>
          ) : undefined
        }
      />

      <div className="mb-4 flex flex-wrap gap-2">
        {queues.map((item) => (
          <Button
            variant="ghost"
            key={item.id}
            type="button"
            onClick={() => {
              setQueue(item.id);
              setPage(1);
            }}
            className={`rounded-full px-3 py-1.5 text-sm ${queue === item.id ? "bg-brand-600 text-white" : "bg-surface ring-1 ring-line"}`}
          >
            {item.label}
            {typeof item.count === "number" ? (
              <span className="ml-1.5 opacity-75">({item.count})</span>
            ) : null}
          </Button>
        ))}
      </div>

      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}

      <FormModal
        open={Boolean(adding && canCreateTask)}
        onOpenChange={(open) => {
          if (!open && busy !== "create") {
            setAdding(false);
            setFiles([]);
          }
        }}
        title="New task"
        description="Internal work item, optionally linked to a ticket."
        size="lg"
      >
        {adding && canCreateTask ? (
          <form onSubmit={onAdd} className="grid gap-4 sm:grid-cols-2">
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800 sm:col-span-2"
              >
                {error}
              </p>
            ) : null}
            <Field label="Title" className="sm:col-span-2">
              <input
                name="title"
                required
                maxLength={255}
                className={inputClass}
              />
            </Field>
            <Field label="Detail" className="sm:col-span-2">
              <textarea
                name="description"
                required
                rows={4}
                className={inputClass}
              />
            </Field>
            <Field label="Department">
              <Select
                name="deptId"
                required
                defaultValue={(options?.departments || [])[0]?.id || undefined}
              >
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(options?.departments || []).map((department) => (
                    <SelectItem key={department.id} value={department.id}>
                      {department.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Assignee">
              <Select name="assigneeId" defaultValue="__none__">
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Unassigned</SelectItem>
                  {(options?.staff || []).map((person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Team">
              <Select name="teamId" defaultValue="__none__">
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No team</SelectItem>
                  {(options?.teams || []).map((team) => (
                    <SelectItem key={team.id} value={team.id}>
                      {team.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Linked ticket">
              <Select name="ticketId" defaultValue="__none__">
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None</SelectItem>
                  {(options?.tickets || []).map((ticket) => (
                    <SelectItem key={ticket.id} value={ticket.id}>
                      #{ticket.number} {ticket.subject}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Due">
              <DateTimePicker name="dueAt" required className={inputClass} />
            </Field>
            <div className="sm:col-span-2">
              {taskAttachments.attachmentsEnabled ? (
                <AttachmentsCard
                  id="staff-new-task-attachments"
                  files={files}
                  onFilesChange={setFiles}
                  maxFiles={taskAttachments.maxUploads}
                  maxFileSize={taskAttachments.maxFileSize}
                  allowedExtensions={taskAttachments.allowedExtensions}
                  accept={taskAttachments.accept}
                  error={attachmentError}
                  onError={setAttachmentError}
                />
              ) : (
                <p className="rounded-xl border border-line bg-paper px-3 py-2 text-xs text-ink-500">
                  Task attachments are currently disabled by Task Settings.
                </p>
              )}
            </div>
            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
              <Button
                variant="outline"
                type="button"
                className={btnGhost}
                disabled={busy === "create"}
                onClick={() => {
                  setAdding(false);
                  setFiles([]);
                  setAttachmentError("");
                }}
              >
                Cancel
              </Button>
              <Button
                variant="default"
                className={btnPrimary}
                disabled={busy === "create"}
              >
                {busy === "create" ? "Creating..." : "Create task"}
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>

      <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <input
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setPage(1);
          }}
          placeholder="Search tasks"
          className={inputClass}
        />
        <Select
          value={
            canFilterDepartments
              ? departmentId || "__all__"
              : lockedDepartmentId
          }
          onValueChange={(value) => {
            if (!canFilterDepartments) return;
            setDepartmentId(value === "__all__" ? "" : value);
            setPage(1);
          }}
          disabled={!canFilterDepartments}
        >
          <SelectTrigger
            className={inputClass}
            aria-label="Filter by department"
          >
            <SelectValue
              placeholder={
                canFilterDepartments ? "All departments" : "Department"
              }
            />
          </SelectTrigger>
          <SelectContent>
            {canFilterDepartments ? (
              <SelectItem value="__all__">All departments</SelectItem>
            ) : null}
            {(options?.departments || []).map((department) => (
              <SelectItem key={department.id} value={department.id}>
                {department.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={assigneeId || "__all__"}
          onValueChange={(value) => {
            setAssigneeId(value === "__all__" ? "" : value);
            setPage(1);
          }}
        >
          <SelectTrigger className={inputClass}>
            <SelectValue placeholder="Anyone" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="__all__">Anyone</SelectItem>
            <SelectItem value="unassigned">Unassigned</SelectItem>
            {(options?.staff || []).map((person) => (
              <SelectItem key={person.id} value={person.id}>
                {person.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={sort}
          onValueChange={(value) =>
            setSort(value as NonNullable<ApiTaskQuery["sort"]>)
          }
        >
          <SelectTrigger className={inputClass}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="updated">Recently updated</SelectItem>
            <SelectItem value="created">Recently created</SelectItem>
            <SelectItem value="due">Due date</SelectItem>
            <SelectItem value="number">Task number</SelectItem>
            <SelectItem value="title">Title</SelectItem>
            <SelectItem value="assignee">Assignee</SelectItem>
            <SelectItem value="department">Department</SelectItem>
            <SelectItem value="closed">Recently closed</SelectItem>
          </SelectContent>
        </Select>
        <Select
          value={dir}
          onValueChange={(value) => setDir(value as "asc" | "desc")}
        >
          <SelectTrigger className={inputClass}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="desc">Descending</SelectItem>
            <SelectItem value="asc">Ascending</SelectItem>
          </SelectContent>
        </Select>
      </div>

      {loading ? (
        <Card>
          <p className="text-sm text-ink-600">Loading tasks...</p>
        </Card>
      ) : null}

      {!loading && rows.length === 0 ? (
        <Card className="mt-4 py-12 text-center">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-brand-100 text-brand-600">
            <Inbox className="h-7 w-7" />
          </div>
          <h3 className="mt-4 text-sm font-semibold text-ink-800">
            No tasks in this queue.
          </h3>
          <p className="mt-1 text-sm text-ink-500">
            There are no tasks matching{" "}
            {hasActiveFilters ? "the current filters" : "this queue"}.{" "}
            {hasActiveFilters ? (
              <Button
                variant="ghost"
                type="button"
                className="font-medium text-brand-600 underline underline-offset-4 hover:text-brand-700"
                onClick={resetFilters}
              >
                Reset filters
              </Button>
            ) : null}
          </p>
          {!hasActiveFilters && canCreateTask ? (
            <div className="mt-6 flex items-center justify-center gap-2">
              <Button
                variant="default"
                type="button"
                className={btnPrimary}
                onClick={() => setAdding(true)}
              >
                New task
              </Button>
            </div>
          ) : null}
        </Card>
      ) : null}

      {!loading && rows.length > 0 ? (
        <>
          <div className="hidden lg:block">
            <Table className="w-full min-w-[56rem] text-left text-sm">
              <TableHeader className="bg-paper text-ink-600">
                <TableRow>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Task
                  </TableCell>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Department
                  </TableCell>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Assigned
                  </TableCell>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Ticket
                  </TableCell>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Due
                  </TableCell>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Status
                  </TableCell>
                  <TableCell variant="header" className="px-4 py-3 font-medium">
                    Actions
                  </TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((task) => (
                  <TableRow
                    key={task.id}
                    className="border-t border-line align-top"
                  >
                    <TableCell className="px-4 py-3">
                      <Link
                        to={`/scp/tasks/${task.id}`}
                        className="font-medium text-brand-600 hover:underline"
                      >
                        #{task.number || task.id} {task.title}
                      </Link>
                      <p className="text-xs text-ink-400">
                        Updated {relativeTime(task.updatedAt || task.createdAt)}
                      </p>
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      {task.departmentName || "-"}
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      {task.assigneeName || task.teamName || (
                        <span className="text-ink-400">Unassigned</span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      {task.ticketId ? (
                        <Link
                          to={`/scp/tickets/${task.ticketNumber || task.ticketId}`}
                          className="text-brand-600 hover:underline"
                        >
                          #{task.ticketNumber || task.ticketId}
                        </Link>
                      ) : (
                        "-"
                      )}
                    </TableCell>
                    <TableCell
                      className={`px-4 py-3 ${task.overdue ? "font-medium text-rose-700" : ""}`}
                    >
                      {task.dueAt ? formatDate(task.dueAt) : "-"}
                      {task.overdue ? (
                        <span className="ml-1 text-xs uppercase">Overdue</span>
                      ) : null}
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      <StatusBadge
                        status={task.status === "open" ? "open" : "closed"}
                      />
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      <div className="flex flex-wrap gap-2">
                        {task.status === "open" &&
                        task.permissions?.canAssign &&
                        !task.assigneeId &&
                        !task.teamId ? (
                          <Button
                            variant="outline"
                            type="button"
                            className={btnGhost}
                            disabled={busy === task.id}
                            onClick={() => void claim(task)}
                          >
                            Claim
                          </Button>
                        ) : null}
                        {task.permissions?.canClose ? (
                          <Button
                            variant="outline"
                            type="button"
                            className={btnGhost}
                            disabled={busy === task.id}
                            onClick={() => void toggleStatus(task)}
                          >
                            {task.status === "open" ? "Close" : "Reopen"}
                          </Button>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="grid gap-3 lg:hidden">
            {rows.map((task) => (
              <li key={task.id}>
                <Card>
                  <div className="flex flex-col gap-3">
                    <div>
                      <Link
                        to={`/scp/tasks/${task.id}`}
                        className="font-medium text-brand-600"
                      >
                        #{task.number || task.id} {task.title}
                      </Link>
                      <p className="mt-1 text-sm text-ink-600">
                        {task.departmentName || "No department"}
                        {" / "}
                        {task.assigneeName || task.teamName || "Unassigned"}
                      </p>
                      <p className="text-sm text-ink-600">
                        {task.dueAt
                          ? `Due ${formatDate(task.dueAt)}`
                          : "No due date"}
                        {task.ticketId
                          ? ` / Ticket #${task.ticketNumber || task.ticketId}`
                          : ""}
                      </p>
                      {task.overdue ? (
                        <p className="text-xs font-semibold uppercase text-rose-700">
                          Overdue
                        </p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <StatusBadge
                        status={task.status === "open" ? "open" : "closed"}
                      />
                      {task.status === "open" &&
                      task.permissions?.canAssign &&
                      !task.assigneeId &&
                      !task.teamId ? (
                        <Button
                          variant="outline"
                          type="button"
                          className={btnGhost}
                          disabled={busy === task.id}
                          onClick={() => void claim(task)}
                        >
                          Claim
                        </Button>
                      ) : null}
                      {task.permissions?.canClose ? (
                        <Button
                          variant="outline"
                          type="button"
                          className={btnGhost}
                          disabled={busy === task.id}
                          onClick={() => void toggleStatus(task)}
                        >
                          {task.status === "open" ? "Close" : "Reopen"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>
        </>
      ) : null}

      <PaginationBar
        className="mt-4"
        page={page}
        totalPages={result?.pages ?? 1}
        totalItems={result?.total ?? 0}
        pageSize={result?.perPage ?? 25}
        itemNoun="tasks"
        disabled={loading}
        onPageChange={(next) => setPage(next)}
      />
    </div>
  );
}

export function StaffUsersPage() {
  const db = useDb();
  const { user: currentUser } = useAuth();
  const { alert, confirm, prompt, success: showSuccess, error: showError } = useDialogs();
  const canManageUsers = isAdminRole(currentUser?.role);
  const canViewOrgs = currentUser?.role === "superadmin";
  const [clients, setClients] = useState<any[]>([]);
  const [organizations, setOrganizations] = useState<ApiOrganization[]>([]);
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sort, setSort] = useState<
    "name" | "email" | "status" | "create" | "update"
  >("name");
  const [order, setOrder] = useState<"asc" | "desc">("asc");

  async function refreshUsers() {
    const token = accountSessionToken();
    if (!token) {
      setError("Staff session expired. Sign in again.");
      setLoading(false);
      return;
    }
    try {
      const [result, orgResult] = await Promise.all([
        listApiDirectoryUsers(token),
        canViewOrgs
          ? listApiOrganizations(token)
          : Promise.resolve({ organizations: [] as ApiOrganization[] }),
        syncDirectoryUsersFromApi(token),
      ]);
      setClients(result.users);
      setOrganizations(orgResult.organizations);
      orgResult.organizations.forEach((org) =>
        upsertRecord("organizations", {
          id: org.id,
          name: org.name,
          address: org.address,
          domain: org.domain || "",
          phone: org.phone || "",
          website: org.website,
          notes: org.notes || "",
        }),
      );
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load users from PostgreSQL.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refreshUsers();
  }, [canViewOrgs]);

  const filtered = useMemo(() => {
    let list = clients.filter((u: any) => {
      if (!q) return true;
      const hay =
        `${u.name || ""} ${u.email || u.default_email || u.default_email__address || ""} ${u.org || u.organization || ""} ${u.phone || ""}`.toLowerCase();
      return hay.includes(q.toLowerCase());
    });
    list = [...list].sort((a: any, b: any) => {
      let av = "",
        bv = "";
      if (sort === "name") {
        av = (a.name || "").toLowerCase();
        bv = (b.name || "").toLowerCase();
      } else if (sort === "email") {
        av = (a.email || a.default_email || "").toLowerCase();
        bv = (b.email || b.default_email || "").toLowerCase();
      } else if (sort === "status") {
        av = (a.status || a.user_status || "").toLowerCase();
        bv = (b.status || b.user_status || "").toLowerCase();
      } else if (sort === "create") {
        av = a.created || a.created_at || "";
        bv = b.created || b.created_at || "";
      } else if (sort === "update") {
        av = a.updated || a.updated_at || "";
        bv = b.updated || b.updated_at || "";
      }
      if (av < bv) return order === "asc" ? -1 : 1;
      if (av > bv) return order === "asc" ? 1 : -1;
      return 0;
    });
    return list;
  }, [clients, q, sort, order]);

  async function onAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const token = accountSessionToken();
    if (!token) {
      setError("Staff session expired. Sign in again.");
      return;
    }
    try {
      const orgIdRaw = String(form.get("orgId") || "");
      const result = await saveApiDirectoryUser(
        {
          name: String(form.get("name")),
          email: String(form.get("email")),
          phone: String(form.get("phone")),
          orgId: orgIdRaw === "__none__" ? "" : orgIdRaw,
          org: String(form.get("org")),
        },
        token,
      );
      upsertUser({
        ...(result.user as any),
        password: "",
        active: true,
        role: "client",
      });
      if ((result.user as any).orgId && (result.user as any).org)
        upsertRecord("organizations", {
          id: (result.user as any).orgId,
          name: (result.user as any).org,
          domain: "",
          phone: "",
          notes: "",
        });
      await refreshUsers();
      setError("");
      setAdding(false);
      void showSuccess({
        title: "User Created",
        description: `User “${String(form.get("name") || "").trim()}” has been saved.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not save user to PostgreSQL.";
      setError(msg);
      void showError({ title: "Unable to Save User", description: msg });
    }
  }

  async function massAction(action: string) {
    if (selected.size === 0) {
      await alert("You need to select at least one item");
      return;
    }
    let options: any = {};
    if (action === "add-to-org") {
      const picked = await prompt({
        title: "Add users to organization",
        description: (
          <>
            <p>Enter the Organization ID to add the selected users to:</p>
            <ScrollArea className="mt-2 max-h-40 rounded-lg border border-line bg-paper" viewportClassName="p-2 [&>div]:!block">
              <div className="whitespace-pre-wrap font-mono text-xs text-ink-600">
                {organizations.length
                  ? organizations.map((o) => `${o.id}: ${o.name}`).join("\n")
                  : "(no organizations)"}
              </div>
            </ScrollArea>
          </>
        ),
        label: "Organization ID",
      });
      if (picked == null) return;
      const orgId = picked.trim();
      if (!orgId) {
        await alert("Organization ID is required.");
        return;
      }
      options = { orgId };
    }
    const confirmed = await confirm({
      title: "Apply mass action",
      description: `Apply this action to ${selected.size} selected user${selected.size === 1 ? "" : "s"}?`,
      confirmLabel: "Apply",
    });
    if (!confirmed) return;
    const token = accountSessionToken();
    if (!token) {
      setError("Staff session expired. Sign in again.");
      return;
    }
    try {
      await massActionApiDirectoryUsers(
        action,
        Array.from(selected),
        token,
        options,
      );
      setSelected(new Set());
      await refreshUsers();
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Mass action failed.");
    }
  }

  function toggleSort(field: typeof sort) {
    if (sort === field) setOrder((o) => (o === "asc" ? "desc" : "asc"));
    else {
      setSort(field);
      setOrder("asc");
    }
  }

  const sortIcon = (field: typeof sort) =>
    sort === field ? (order === "asc" ? " ↑" : " ↓") : "";

  return (
    <div>
      <PageHeader
        title="User Directory"
        subtitle="End users stored in PostgreSQL and linked to organizations."
        actions={
          <div className="flex flex-wrap gap-2">
            {canManageUsers ? (
              <Button
                variant="default"
                type="button"
                className={btnPrimary}
                onClick={() => setAdding((v) => !v)}
              >
                Add User
              </Button>
            ) : null}
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={() => {
                void refreshUsers();
              }}
            >
              Refresh
            </Button>
          </div>
        }
      />
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search users"
          className={`${inputClass} max-w-md`}
        />
      </div>
      <FormModal
        open={Boolean(canManageUsers && adding)}
        onOpenChange={(open) => {
          if (!open) setAdding(false);
        }}
        title="Add User"
        size="lg"
      >
        {canManageUsers && adding ? (
          <form onSubmit={onAdd} className="grid gap-4 sm:grid-cols-2">
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800 sm:col-span-2"
              >
                {error}
              </p>
            ) : null}
            <Field label="Name">
              <input name="name" required className={inputClass} />
            </Field>
            <Field label="Email">
              <input
                name="email"
                type="email"
                required
                className={inputClass}
              />
            </Field>
            <Field label="Phone">
              <input name="phone" className={inputClass} />
            </Field>
            <Field label="Organization">
              <Select name="orgId" defaultValue="__none__">
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">None</SelectItem>
                  {organizations.map((o) => (
                    <SelectItem key={o.id} value={o.id}>
                      {o.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Org label">
              <input name="org" className={inputClass} />
            </Field>
            <div className="flex justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
              <Button
                variant="outline"
                type="button"
                className={btnGhost}
                onClick={() => setAdding(false)}
              >
                Cancel
              </Button>
              <Button variant="default" className={btnPrimary}>
                Save user
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>
      {selected.size > 0 ? (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm">{selected.size} selected</span>
            {canViewOrgs ? (
              <Button
                variant="outline"
                type="button"
                className={btnGhost}
                onClick={() => void massAction("add-to-org")}
              >
                Add to Organization
              </Button>
            ) : null}
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={() => void massAction("reset")}
            >
              Send Password Reset Email
            </Button>
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={() => void massAction("register")}
            >
              Register
            </Button>
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={() => void massAction("lock")}
            >
              Lock
            </Button>
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              onClick={() => void massAction("unlock")}
            >
              Unlock
            </Button>
            <Button
              variant="ghost"
              size="icon"
              type="button"
              title="Delete selected users"
              aria-label="Delete selected users"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-rose-600 transition-colors hover:bg-rose-50"
              onClick={() => void massAction("delete")}
            >
              <Trash2 className="h-4 w-4" />
            </Button>
          </div>
        </Card>
      ) : null}
      {loading ? (
        <Card className="mb-4">
          <p className="text-sm text-ink-600">Loading users…</p>
        </Card>
      ) : null}
      <Table className="w-full min-w-[60rem] text-left text-sm">
        <TableHeader className="bg-paper text-ink-600">
          <TableRow>
            <TableCell variant="header" className="px-4 py-3 font-medium">
              &nbsp;
            </TableCell>
            <TableCell
              variant="header"
              className="px-4 py-3 font-medium cursor-pointer"
              onClick={() => toggleSort("name")}
            >
              Name{sortIcon("name")}
            </TableCell>
            <TableCell
              variant="header"
              className="px-4 py-3 font-medium cursor-pointer"
              onClick={() => toggleSort("email")}
            >
              Email{sortIcon("email")}
            </TableCell>
            {canViewOrgs ? (
              <TableCell variant="header" className="px-4 py-3 font-medium">
                Organization
              </TableCell>
            ) : null}
            <TableCell
              variant="header"
              className="px-4 py-3 font-medium cursor-pointer"
              onClick={() => toggleSort("status")}
            >
              Status{sortIcon("status")}
            </TableCell>
            <TableCell
              variant="header"
              className="px-4 py-3 font-medium cursor-pointer"
              onClick={() => toggleSort("create")}
            >
              Created{sortIcon("create")}
            </TableCell>
            <TableCell
              variant="header"
              className="px-4 py-3 font-medium cursor-pointer"
              onClick={() => toggleSort("update")}
            >
              Updated{sortIcon("update")}
            </TableCell>
            <TableCell variant="header" className="px-4 py-3 font-medium">
              Tickets
            </TableCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {filtered.map((u: any) => {
            const email =
              u.email || u.default_email || u.default_email__address || "";
            const org =
              u.org ||
              u.organization ||
              db.organizations.find((o: any) => o.id === u.orgId)?.name ||
              "—";
            const status =
              u.status ||
              u.user_status ||
              (u.account__id ? "Registered" : "Guest");
            const ticketCount =
              u.ticket_count ??
              u.ticketCount ??
              db.tickets.filter(
                (t: any) => t.userId === u.id || t.user_id === u.id,
              ).length;
            const created = u.created || u.created_at;
            const updated = u.updated || u.updated_at;
            const isSel = selected.has(u.id);
            return (
              <TableRow
                key={u.id}
                className="border-t border-line hover:bg-paper/50"
              >
                <TableCell className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={isSel}
                    onChange={() => {
                      setSelected((s) => {
                        const n = new Set(s);
                        if (n.has(u.id)) n.delete(u.id);
                        else n.add(u.id);
                        return n;
                      });
                    }}
                  />
                </TableCell>
                <TableCell className="px-4 py-3">
                  <Link
                    to={`/scp/users/${u.id}`}
                    className="text-brand-600 font-medium"
                  >
                    {u.name || email}
                  </Link>
                </TableCell>
                <TableCell className="px-4 py-3">{email}</TableCell>
                {canViewOrgs ? (
                  <TableCell className="px-4 py-3">{org}</TableCell>
                ) : null}
                <TableCell className="px-4 py-3">{status}</TableCell>
                <TableCell className="px-4 py-3">
                  {created ? formatDate(created) : "—"}
                </TableCell>
                <TableCell className="px-4 py-3">
                  {updated ? formatDate(updated) : "—"}
                </TableCell>
                <TableCell className="px-4 py-3">{ticketCount}</TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      {filtered.length === 0 && !loading ? (
        <p className="mt-4 text-sm text-ink-600">No users found.</p>
      ) : null}
    </div>
  );
}

export function StaffOrgsPage() {
  const db = useDb();
  const { success: showSuccess, error: showError } = useDialogs();
  const [organizations, setOrganizations] = useState<ApiOrganization[]>([]);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  async function refreshOrganizations() {
    const token = accountSessionToken();
    if (!token) {
      setError("Staff session expired. Sign in again.");
      setLoading(false);
      return;
    }
    try {
      const result = await listApiOrganizations(token);
      setOrganizations(result.organizations);
      result.organizations.forEach((org) =>
        upsertRecord("organizations", {
          id: org.id,
          name: org.name,
          address: org.address,
          domain: org.domain || "",
          phone: org.phone || "",
          website: org.website,
          notes: org.notes || "",
        }),
      );
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load organizations from PostgreSQL.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refreshOrganizations();
  }, []);
  async function onAdd(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const token = accountSessionToken();
    if (!token) {
      setError("Staff session expired. Sign in again.");
      return;
    }
    try {
      const result = await saveApiOrganization(
        {
          name: String(form.get("name")),
          domain: String(form.get("domain")),
          phone: String(form.get("phone")),
          address: String(form.get("address")),
          website: String(form.get("website")),
          notes: String(form.get("notes")),
          status: 1,
        },
        token,
      );
      setOrganizations((current) => [result.organization, ...current]);
      upsertRecord("organizations", {
        id: result.organization.id,
        name: result.organization.name,
        address: result.organization.address,
        domain: result.organization.domain || "",
        phone: result.organization.phone || "",
        website: result.organization.website,
        notes: result.organization.notes || "",
      });
      setError("");
      setAdding(false);
      void showSuccess({
        title: "Organization Created",
        description: `Organization “${result.organization.name}” has been created.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not save organization to PostgreSQL.";
      setError(msg);
      void showError({
        title: "Unable to Create Organization",
        description: msg,
      });
    }
  }
  async function onDelete(org: ApiOrganization) {
    const token = accountSessionToken();
    if (!token) {
      setError("Staff session expired. Sign in again.");
      return;
    }
    try {
      await deleteApiOrganization(org.id, token);
      setOrganizations((items) => items.filter((item) => item.id !== org.id));
      removeRecord("organizations", org.id);
      setError("");
      void showSuccess({
        title: "Organization Deleted",
        description: `Organization “${org.name}” has been deleted.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not delete organization.";
      setError(msg);
      void showError({ title: "Unable to Delete Organization", description: msg });
    }
  }

  return (
    <div>
      <PageHeader
        title="Organizations"
        subtitle="Organizations."
        actions={
          <Button
            variant="default"
            type="button"
            className={btnPrimary}
            onClick={() => setAdding((v) => !v)}
          >
            Add organization
          </Button>
        }
      />
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      {loading ? (
        <Card className="mb-4">
          <p className="text-sm text-ink-600">Loading organizations…</p>
        </Card>
      ) : null}
      <FormModal
        open={adding}
        onOpenChange={(open) => {
          if (!open) setAdding(false);
        }}
        title="Add organization"
        size="lg"
      >
        {error ? (
          <p
            role="alert"
            className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
          >
            {error}
          </p>
        ) : null}
        <OrgForm onSubmit={onAdd} onCancel={() => setAdding(false)} />
      </FormModal>
      {!loading ? (
        <DataTable
          rows={organizations as unknown as Record<string, unknown>[]}
          rowKey={(row) => String((row as unknown as ApiOrganization).id)}
          empty="No organizations have been created."
          columns={[
            {
              key: "organization",
              label: "Organization",
              render: (row) => {
                const org = row as unknown as ApiOrganization;
                return (
                  <Link
                    to={`/scp/orgs/${org.id}`}
                    className="font-medium text-brand-600 hover:underline"
                  >
                    {org.name}
                  </Link>
                );
              },
            },
            {
              key: "contact",
              label: "Domain / Contact",
              render: (row) => {
                const org = row as unknown as ApiOrganization;
                if (!org.domain && !org.phone && !org.website)
                  return <span className="text-ink-400">—</span>;
                return (
                  <div className="space-y-1 text-sm text-ink-600">
                    {org.domain ? <p>{org.domain}</p> : null}
                    {org.phone ? <p>{org.phone}</p> : null}
                    {org.website ? (
                      <p className="break-all">{org.website}</p>
                    ) : null}
                  </div>
                );
              },
            },
            {
              key: "users",
              label: "Users",
              render: (row) => {
                const org = row as unknown as ApiOrganization;
                const count = db.users.filter((u) => u.orgId === org.id).length;
                return (
                  <span className="whitespace-nowrap">
                    {count} {count === 1 ? "user" : "users"}
                  </span>
                );
              },
            },
            {
              key: "notes",
              label: "Notes",
              render: (row) => {
                const org = row as unknown as ApiOrganization;
                return org.notes ? (
                  <span className="text-sm text-ink-600">{org.notes}</span>
                ) : (
                  <span className="text-ink-400">—</span>
                );
              },
            },
            {
              key: "actions",
              label: "Actions",
              render: (row) => {
                const org = row as unknown as ApiOrganization;
                return (
                  <Button
                    variant="ghost"
                    size="icon"
                    type="button"
                    title="Delete organization"
                    aria-label={`Delete organization ${org.name}`}
                    className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                    onClick={() => void onDelete(org)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                );
              },
            },
          ]}
          renderCard={(row) => {
            const org = row as unknown as ApiOrganization;
            const count = db.users.filter((u) => u.orgId === org.id).length;
            const contact = [org.domain, org.phone].filter(Boolean).join(" · ");
            return (
              <Card>
                <Link
                  to={`/scp/orgs/${org.id}`}
                  className="font-medium text-brand-600 hover:underline"
                >
                  {org.name}
                </Link>
                {contact ? (
                  <p className="mt-1 text-sm text-ink-600">{contact}</p>
                ) : null}
                {org.website ? (
                  <p className="mt-1 break-all text-sm text-ink-600">
                    {org.website}
                  </p>
                ) : null}
                {org.notes ? (
                  <p className="mt-2 text-sm text-ink-500">{org.notes}</p>
                ) : null}
                <p className="mt-2 text-xs text-ink-400">
                  {count} {count === 1 ? "user" : "users"}
                </p>
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  title="Delete organization"
                  aria-label={`Delete organization ${org.name}`}
                  className="mt-3 inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                  onClick={() => void onDelete(org)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </Card>
            );
          }}
        />
      ) : null}
    </div>
  );
}

function OrgForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (e: FormEvent<HTMLFormElement>) => void;
  onCancel: () => void;
}) {
  return (
    <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
      <Field label="Name">
        <input name="name" required className={inputClass} />
      </Field>
      <Field label="Domain">
        <input name="domain" className={inputClass} />
      </Field>
      <Field label="Phone">
        <input name="phone" className={inputClass} />
      </Field>
      <Field label="Address">
        <input name="address" className={inputClass} />
      </Field>
      <Field label="Website">
        <input name="website" type="url" className={inputClass} />
      </Field>
      <Field label="Notes" className="sm:col-span-2">
        <textarea name="notes" className={inputClass} rows={3} />
      </Field>
      <div className="flex justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
        <Button
          variant="outline"
          type="button"
          className={btnGhost}
          onClick={onCancel}
        >
          Cancel
        </Button>
        <Button variant="default" className={btnPrimary}>
          Save organization
        </Button>
      </div>
    </form>
  );
}

export function StaffKbManagePage() {
  const db = useDb();
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<Faq | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void listApiFaqArticles()
      .then((articles) => {
        if (active) replaceFaqs(articles);
      })
      .catch((err: unknown) => {
        if (active)
          setError(
            err instanceof Error
              ? err.message
              : "Could not load FAQ articles from PostgreSQL.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);
  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const categoryIdRaw = String(form.get("categoryId") || "");
    const payload = {
      question: String(form.get("question")),
      answer: String(form.get("answer")),
      categoryId: categoryIdRaw === "__none__" ? "" : categoryIdRaw,
      published: form.get("published") === "on",
    };
    setSaving(true);
    setError("");
    try {
      const isEdit = Boolean(editing);
      const saved = editing
        ? await updateApiFaqArticle(editing.id, payload)
        : await createApiFaqArticle(payload);
      upsertFaq(saved);
      setAdding(false);
      setEditing(null);
      void showSuccess({
        title: isEdit ? "FAQ Updated" : "FAQ Created",
        description: `FAQ article has been ${isEdit ? "updated" : "created"}.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not save the FAQ article.";
      setError(msg);
      void showError({ title: "Unable to Save FAQ", description: msg });
    } finally {
      setSaving(false);
    }
  }
  async function onDelete(id: string) {
    if (
      !(await confirm({
        title: "Delete FAQ article",
        description: "Delete this FAQ article? This action cannot be undone.",
        confirmLabel: "Delete",
      }))
    )
      return;
    setSaving(true);
    setError("");
    try {
      await deleteApiFaqArticle(id);
      removeFaq(id);
      void showSuccess({
        title: "FAQ Deleted",
        description: "FAQ article has been deleted.",
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not delete the FAQ article.";
      setError(msg);
      void showError({ title: "Unable to Delete FAQ", description: msg });
    } finally {
      setSaving(false);
    }
  }
  const categoryName = (categoryId: string) =>
    db.categories.find((c) => c.id === categoryId)?.name || "Uncategorized";
  const statusLabel = (faq: Faq) =>
    faq.published === false ? "Draft" : "Published";

  return (
    <div>
      <PageHeader
        title="Knowledgebase"
        subtitle="FAQs visible on the client portal when published."
        actions={
          <Button
            variant="default"
            type="button"
            className={btnPrimary}
            onClick={() => setAdding((v) => !v)}
          >
            New FAQ
          </Button>
        }
      />
      <FormModal
        open={Boolean(adding || editing)}
        onOpenChange={(open) => {
          if (!open && !saving) {
            setAdding(false);
            setEditing(null);
          }
        }}
        title={editing ? "Edit FAQ" : "New FAQ"}
        size="lg"
      >
        {adding || editing ? (
          <form
            key={editing?.id || "new"}
            onSubmit={(event) => void onSave(event)}
            className="grid gap-4"
          >
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
              >
                {error}
              </p>
            ) : null}
            <Field label="Category">
              <Select
                name="categoryId"
                required
                defaultValue={editing?.categoryId || "__none__"}
              >
                <SelectTrigger className={inputClass}>
                  <SelectValue placeholder="Select a category" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Select a category</SelectItem>
                  {db.categories
                    .filter((c) => c.published !== false)
                    .map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Question">
              <input
                name="question"
                required
                defaultValue={editing?.question}
                className={inputClass}
              />
            </Field>
            <Field label="Answer">
              <textarea
                name="answer"
                required
                rows={5}
                defaultValue={editing?.answer}
                className={inputClass}
              />
            </Field>
            <Field label="Published">
              <input
                name="published"
                type="checkbox"
                defaultChecked={editing?.published !== false}
              />
            </Field>
            <div className="flex justify-end gap-2 border-t border-line pt-4">
              <Button
                variant="outline"
                type="button"
                className={btnGhost}
                disabled={saving}
                onClick={() => {
                  setAdding(false);
                  setEditing(null);
                }}
              >
                Cancel
              </Button>
              <Button
                variant="default"
                className={btnPrimary}
                disabled={saving}
              >
                {saving ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      {loading ? (
        <p className="text-sm text-ink-500">
          Loading FAQ articles from PostgreSQL…
        </p>
      ) : (
        <DataTable
          rows={db.faqs as unknown as Record<string, unknown>[]}
          rowKey={(row) => String((row as unknown as Faq).id)}
          empty="No FAQ articles have been created."
          columns={[
            {
              key: "question",
              label: "Question",
              render: (row) => (
                <span className="font-medium">
                  {(row as unknown as Faq).question}
                </span>
              ),
            },
            {
              key: "category",
              label: "Category",
              render: (row) => (
                <span className="text-sm text-ink-600">
                  {categoryName((row as unknown as Faq).categoryId)}
                </span>
              ),
            },
            {
              key: "answer",
              label: "Answer",
              render: (row) => (
                <p className="line-clamp-2 text-sm text-ink-600">
                  {(row as unknown as Faq).answer}
                </p>
              ),
            },
            {
              key: "status",
              label: "Status",
              render: (row) => {
                const faq = row as unknown as Faq;
                return (
                  <span
                    className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${faq.published === false ? "bg-amber-50 text-amber-700" : "bg-emerald-50 text-emerald-700"}`}
                  >
                    {statusLabel(faq)}
                  </span>
                );
              },
            },
            {
              key: "actions",
              label: "Actions",
              render: (row) => {
                const faq = row as unknown as Faq;
                return (
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      title="Edit FAQ article"
                      aria-label={`Edit FAQ article ${faq.question}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                      onClick={() => {
                        setEditing(faq);
                        setAdding(false);
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      disabled={saving}
                      title="Delete FAQ article"
                      aria-label={`Delete FAQ article ${faq.question}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                      onClick={() => void onDelete(faq.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                );
              },
            },
          ]}
          renderCard={(row) => {
            const faq = row as unknown as Faq;
            return (
              <Card>
                <div className="flex flex-col gap-2 sm:flex-row sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium">{faq.question}</p>
                    <p className="mt-1 line-clamp-2 text-sm text-ink-600">
                      {faq.answer}
                    </p>
                    <p className="mt-2 text-xs text-ink-400">
                      {categoryName(faq.categoryId)} · {statusLabel(faq)}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      title="Edit FAQ article"
                      aria-label={`Edit FAQ article ${faq.question}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                      onClick={() => {
                        setEditing(faq);
                        setAdding(false);
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      type="button"
                      disabled={saving}
                      title="Delete FAQ article"
                      aria-label={`Delete FAQ article ${faq.question}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                      onClick={() => void onDelete(faq.id)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </Card>
            );
          }}
        />
      )}
    </div>
  );
}

function isCannedHtmlEmpty(html: string): boolean {
  return (
    htmlToPlainText(html).length === 0 &&
    !/<img|<iframe|<video|<audio/i.test(html || "")
  );
}

export function StaffCannedPage() {
  const db = useDb();
  const { user } = useAuth();
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<CannedResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const [query, setQuery] = useState("");
  const [deptFilter, setDeptFilter] = useState("all");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  const [deptIdValue, setDeptIdValue] = useState("0");
  const [responseHtml, setResponseHtml] = useState("");
  const [sharedWithAllValue, setSharedWithAllValue] = useState(true);
  const [activeTokenGroup, setActiveTokenGroup] = useState("Ticket");
  const [showTokenPicker, setShowTokenPicker] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [existingAttachments, setExistingAttachments] = useState<
    NonNullable<CannedResponse["attachments"]>
  >([]);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    void listApiCannedResponses()
      .then((res) => {
        if (!active) return;
        replaceCanned(Array.isArray(res?.canned) ? res.canned : []);
        setError("");
      })
      .catch((err: unknown) => {
        if (active)
          setError(
            err instanceof Error
              ? err.message
              : "Could not load canned responses.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [user?.id, user?.role]);

  const isSuperAdminOwned = (canned: CannedResponse) =>
    !canned.createdByStaffId || canned.createdByRole === "superadmin";

  const isShared = (canned: CannedResponse) =>
    isSuperAdminOwned(canned) && canned.sharedWithAll !== false;

  const canManage = (canned: CannedResponse) => {
    if (
      canned.createdByStaffId &&
      String(canned.createdByStaffId) === String(user?.id ?? "")
    )
      return true;
    return user?.role === "superadmin" && isSuperAdminOwned(canned);
  };

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (db.canned as CannedResponse[])
      .filter((canned) => isCannedVisibleToUser(canned, user))
      .filter((canned) => {
        if (deptFilter === "0") return !canned.deptId || canned.deptId === "0";
        if (deptFilter !== "all")
          return String(canned.deptId || "") === deptFilter;
        return true;
      })
      .filter((canned) => {
        if (!q) return true;
        return (
          canned.title.toLowerCase().includes(q) ||
          htmlToPlainText(canned.body).toLowerCase().includes(q)
        );
      });
  }, [db.canned, user, deptFilter, query]);

  const manageableVisible = visible.filter((c) => canManage(c));
  const allSelected =
    manageableVisible.length > 0 &&
    manageableVisible.every((c) => selectedIds.includes(c.id));

  function toggleAll() {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(manageableVisible.map((c) => c.id));
    }
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }

  function openCreate() {
    setEditing(null);
    setError("");
    setDeptIdValue(
      user?.role === "admin" && user?.deptId ? String(user.deptId) : "0",
    );
    setResponseHtml("");
    setSharedWithAllValue(user?.role === "superadmin");
    setShowTokenPicker(false);
    setShowPreview(false);
    setExistingAttachments([]);
    setPendingFiles([]);
    setModalOpen(true);
  }

  function openEdit(canned: CannedResponse) {
    setEditing(canned);
    setError("");
    setDeptIdValue(
      user?.role === "admin" && user?.deptId
        ? String(user.deptId)
        : canned.deptId || "0",
    );
    setResponseHtml(canned.body || "");
    setSharedWithAllValue(canned.sharedWithAll !== false);
    setShowTokenPicker(false);
    setShowPreview(false);
    setExistingAttachments(canned.attachments || []);
    setPendingFiles([]);
    setModalOpen(true);
  }

  function insertVariableToken(token: string) {
    setResponseHtml((prev) => {
      const current = prev || "";
      if (!current || isCannedHtmlEmpty(current)) {
        return `<p>${token} </p>`;
      }
      if (/<\/p>\s*$/i.test(current)) {
        return current.replace(/<\/p>\s*$/i, ` ${token} </p>`);
      }
      return `${current} ${token} `;
    });
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isCannedHtmlEmpty(responseHtml)) {
      setError("Response body is required.");
      return;
    }
    const form = new FormData(e.currentTarget);
    const effectiveDeptId =
      user?.role === "agent"
        ? undefined
        : user?.role === "admin"
          ? user?.deptId
            ? String(user.deptId)
            : undefined
          : deptIdValue === "0"
            ? undefined
            : deptIdValue;

    const payload = {
      title: String(form.get("title") || "").trim(),
      body: responseHtml.trim(),
      deptId: effectiveDeptId,
      ...(user?.role === "superadmin"
        ? { sharedWithAll: sharedWithAllValue }
        : {}),
    };
    setSaving(true);
    setError("");
    try {
      let savedCanned: CannedResponse;
      const isEdit = Boolean(editing);
      if (editing) {
        const res = await updateApiCannedResponse(editing.id, payload);
        savedCanned = res.canned;
        replaceCanned(
          (db.canned as CannedResponse[]).map((item) =>
            item.id === savedCanned.id ? savedCanned : item,
          ),
        );
      } else {
        const res = await createApiCannedResponse(payload);
        savedCanned = res.canned;
        replaceCanned([...(db.canned as CannedResponse[]), savedCanned]);
      }
      if (user?.role === "superadmin" && pendingFiles.length > 0) {
        await uploadApiKbCannedAttachments(savedCanned.id, pendingFiles);
        const refreshed = await listApiCannedResponses();
        replaceCanned(Array.isArray(refreshed?.canned) ? refreshed.canned : []);
      }
      setPendingFiles([]);
      setExistingAttachments([]);
      setModalOpen(false);
      setEditing(null);
      void showSuccess({
        title: isEdit ? "Canned Response Updated" : "Canned Response Created",
        description: `Canned response “${payload.title}” has been ${isEdit ? "updated" : "created"}.`,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error ? err.message : "Could not save canned response.";
      setError(msg);
      void showError({ title: "Unable to Save Canned Response", description: msg });
    } finally {
      setSaving(false);
    }
  }

  async function onDelete(canned: CannedResponse) {
    const ok = await confirm({
      title: "Delete canned response",
      description: `Delete "${canned.title}"? This action cannot be undone.`,
      confirmLabel: "Delete",
    });
    if (!ok) return;
    setSaving(true);
    setError("");
    try {
      await deleteApiCannedResponse(canned.id);
      replaceCanned(
        (db.canned as CannedResponse[]).filter((item) => item.id !== canned.id),
      );
      setSelectedIds((prev) => prev.filter((id) => id !== canned.id));
      void showSuccess({
        title: "Canned Response Deleted",
        description: `Canned response “${canned.title}” has been deleted.`,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not delete canned response.";
      setError(msg);
      void showError({
        title: "Unable to Delete Canned Response",
        description: msg,
      });
    } finally {
      setSaving(false);
    }
  }

  async function onMassDelete() {
    if (selectedIds.length === 0) return;
    const ok = await confirm({
      title: "Delete selected canned responses",
      description: `Delete ${selectedIds.length} selected canned response(s)?`,
      confirmLabel: "Delete",
    });
    if (!ok) return;
    setSaving(true);
    setError("");
    try {
      for (const id of selectedIds) {
        await deleteApiCannedResponse(id);
      }
      const deletedSet = new Set(selectedIds);
      replaceCanned(
        (db.canned as CannedResponse[]).filter(
          (item) => !deletedSet.has(item.id),
        ),
      );
      setSelectedIds([]);
      void showSuccess({
        title: "Canned Responses Deleted",
        description: `${deletedSet.size} canned response(s) deleted.`,
      });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not delete selected responses.";
      setError(msg);
      void showError({
        title: "Unable to Delete Canned Responses",
        description: msg,
      });
    } finally {
      setSaving(false);
    }
  }

  const scopeBadge = (canned: CannedResponse) =>
    isShared(canned) ? (
      <span className="inline-flex rounded-full bg-brand-50 px-2 py-0.5 text-[11px] font-semibold text-brand-700 dark:bg-brand-500/20 dark:text-brand-200">
        Shared (All staff)
      </span>
    ) : isSuperAdminOwned(canned) ? (
      <span className="inline-flex rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800 dark:bg-violet-500/20 dark:text-violet-200">
        Superadmin only
      </span>
    ) : canned.createdByRole === "admin" && canned.deptId ? (
      <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-200">
        Department only
      </span>
    ) : (
      <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:bg-slate-700/60 dark:text-slate-200">
        Only me
      </span>
    );

  return (
    <div className="space-y-4">
      <PageHeader
        title="Canned Responses"
        subtitle={
          user?.role === "superadmin"
            ? "Manage reusable reply templates, department restrictions, and variable tokens."
            : user?.role === "admin"
              ? "Use shared responses from Knowledgebase and create canned responses for your own department."
              : "Use shared responses from Knowledgebase and create private responses available only to you."
        }
        actions={
          <Button
            type="button"
            variant="default"
            className={btnPrimary}
            onClick={openCreate}
          >
            <Plus className="mr-1.5 h-4 w-4" /> Add New Response
          </Button>
        }
      />

      {error ? (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200"
        >
          {error}
        </p>
      ) : null}

      <Card className="p-4">
        <div className="grid gap-3 md:grid-cols-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search title, response…"
              className={`${inputClass} pl-9`}
            />
          </div>
        </div>

        {selectedIds.length > 0 ? (
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm">
            <span className="font-medium text-ink-700 dark:text-slate-200">
              {selectedIds.length} selected
            </span>
            <Button
              type="button"
              variant="outline"
              className={`${btnGhost} text-rose-600 hover:bg-rose-50`}
              disabled={saving}
              onClick={() => void onMassDelete()}
            >
              Delete
            </Button>
          </div>
        ) : null}
      </Card>

      <Card className="overflow-hidden p-0">
        {loading && visible.length === 0 ? (
          <p className="p-6 text-sm text-ink-500">Loading canned responses…</p>
        ) : visible.length === 0 ? (
          <div className="p-8 text-center">
            <MessageSquareText className="mx-auto h-8 w-8 text-ink-300" />
            <p className="mt-2 text-sm font-medium text-ink-700 dark:text-slate-200">
              No canned responses found
            </p>
            <p className="mt-1 text-xs text-ink-500">
              Add a reusable response template to speed up ticket replies.
            </p>
          </div>
        ) : (
          <div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableCell className="w-10">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      disabled={manageableVisible.length === 0}
                      onChange={toggleAll}
                      aria-label="Select all manageable canned responses"
                    />
                  </TableCell>
                  <TableCell>Title</TableCell>
                  <TableCell>Visibility</TableCell>
                  <TableCell>Department</TableCell>
                  <TableCell>Files</TableCell>
                  <TableCell className="text-right">Actions</TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((canned) => {
                  const manageable = canManage(canned);
                  const deptName =
                    db.departments.find((d) => d.id === canned.deptId)?.name ||
                    "All departments";
                  const attCount = canned.attachments?.length || 0;
                  return (
                    <TableRow key={canned.id}>
                      <TableCell>
                        <input
                          type="checkbox"
                          disabled={!manageable}
                          checked={selectedIds.includes(canned.id)}
                          onChange={() => toggleOne(canned.id)}
                          aria-label={`Select ${canned.title}`}
                        />
                      </TableCell>
                      <TableCell>
                        {manageable ? (
                          <button
                            type="button"
                            onClick={() => openEdit(canned)}
                            className="text-left font-medium text-ink-900 hover:text-brand-700 dark:text-slate-100"
                          >
                            {canned.title}
                          </button>
                        ) : (
                          <span className="font-medium text-ink-900 dark:text-slate-100">
                            {canned.title}
                          </span>
                        )}
                        <p className="mt-0.5 line-clamp-1 text-xs text-ink-500">
                          {htmlToPlainText(canned.body) || "—"}
                        </p>
                      </TableCell>
                      <TableCell>{scopeBadge(canned)}</TableCell>
                      <TableCell className="text-sm text-ink-600 dark:text-slate-300">
                        {deptName}
                      </TableCell>
                      <TableCell className="text-sm text-ink-600">
                        {attCount > 0 ? (
                          <span className="inline-flex items-center gap-1">
                            <Paperclip className="h-3.5 w-3.5" /> {attCount}
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-right">
                        {manageable ? (
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              type="button"
                              disabled={saving}
                              title="Edit canned response"
                              aria-label={`Edit canned response ${canned.title}`}
                              className="h-8 w-8 text-ink-500 hover:bg-paper hover:text-brand-700 disabled:opacity-50"
                              onClick={() => openEdit(canned)}
                            >
                              <Pencil className="h-4 w-4" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              type="button"
                              disabled={saving}
                              title="Delete canned response"
                              aria-label={`Delete canned response ${canned.title}`}
                              className="h-8 w-8 text-ink-500 hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                              onClick={() => void onDelete(canned)}
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-400">
                            Read-only
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Card>

      <FormModal
        open={modalOpen}
        onOpenChange={(open) => {
          if (!open && !saving) setModalOpen(false);
        }}
        title={editing ? "Edit Canned Response" : "Add New Canned Response"}
        size="lg"
      >
        <form
          key={editing?.id || "new-staff-canned"}
          onSubmit={(e) => void onSave(e)}
          className="grid gap-4"
        >
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Title">
              <input
                name="title"
                required
                maxLength={255}
                defaultValue={editing?.title || ""}
                className={inputClass}
              />
            </Field>
            <Field label="Department">
              {user?.role === "agent" ? (
                <div
                  className={`${inputClass} flex items-center text-ink-500 bg-paper/60`}
                >
                  Personal (Only me)
                </div>
              ) : user?.role === "admin" ? (
                <div
                  className={`${inputClass} flex items-center text-ink-700 bg-paper/60 dark:text-slate-200`}
                >
                  {db.departments.find(
                    (d) => String(d.id) === String(user?.deptId || ""),
                  )?.name || "Your department"}
                </div>
              ) : (
                <Select value={deptIdValue} onValueChange={setDeptIdValue}>
                  <SelectTrigger className={inputClass}>
                    <SelectValue placeholder="All departments" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="0">All departments</SelectItem>
                    {db.departments.map((d) => (
                      <SelectItem key={d.id} value={d.id}>
                        {d.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </Field>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink-800 dark:text-slate-200">
                Response
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  className="h-7 rounded-lg px-2.5 text-xs"
                  onClick={() => setShowPreview((v) => !v)}
                >
                  {showPreview ? "Back to editor" : "Preview variables"}
                </Button>
                {!showPreview ? (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-7 rounded-lg px-2.5 text-xs"
                    onClick={() => setShowTokenPicker((v) => !v)}
                  >
                    {showTokenPicker ? "Hide variables" : "Insert variable"}
                  </Button>
                ) : null}
              </div>
            </div>

            {showPreview ? (
              <div className="space-y-2 rounded-xl border border-line bg-paper/50 p-4 dark:bg-slate-900/40">
                <p className="text-xs text-ink-500">
                  Preview with sample ticket data (empty fields such as{" "}
                  <code>{"%{ticket.due_date}"}</code> are left blank).
                </p>
                <div
                  className="prose prose-sm max-w-none rounded-lg border border-line bg-surface p-3 text-ink-900 dark:prose-invert dark:text-slate-100"
                  dangerouslySetInnerHTML={{
                    __html:
                      resolveCannedVariables(
                        responseHtml,
                        buildSampleCannedContext(),
                      ) ||
                      '<p class="text-ink-400">Nothing to preview yet.</p>',
                  }}
                />
              </div>
            ) : (
              <>
                {showTokenPicker ? (
                  <div className="rounded-xl border border-line bg-paper/60 p-3 dark:bg-slate-900/40">
                    <p className="mb-2 text-xs text-ink-500">
                      Click a token to insert it into the response body.
                      Correlating fields are populated automatically when
                      applied to a ticket; empty fields are left blank.
                    </p>
                    <div className="mb-2 flex flex-wrap gap-1.5">
                      {CANNED_VARIABLE_GROUPS.map((group) => (
                        <button
                          key={group.label}
                          type="button"
                          onClick={() => setActiveTokenGroup(group.label)}
                          className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                            activeTokenGroup === group.label
                              ? "bg-brand-600 text-white"
                              : "bg-surface text-ink-700 hover:bg-paper dark:text-slate-200"
                          }`}
                        >
                          {group.label}
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        CANNED_VARIABLE_GROUPS.find(
                          (g) => g.label === activeTokenGroup,
                        ) || CANNED_VARIABLE_GROUPS[0]
                      ).tokens.map((item) => (
                        <button
                          key={item.token}
                          type="button"
                          title={`${item.desc} (e.g. ${item.sample})`}
                          onClick={() => insertVariableToken(item.token)}
                          className="inline-flex items-center gap-1 rounded-md border border-line bg-surface px-2 py-1 text-xs transition-colors hover:border-brand-400 hover:bg-brand-50 dark:hover:bg-brand-500/15"
                        >
                          <code className="font-mono font-semibold text-brand-700 dark:text-brand-300">
                            {item.token}
                          </code>
                          <span className="text-ink-500">{item.desc}</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ) : null}

                <RichTextEditor
                  value={responseHtml}
                  onChange={setResponseHtml}
                  placeholder="Write the reusable reply. Click Insert variable to add dynamic tokens like %{ticket.number} or %{ticket.name}."
                  minHeight="min-h-[200px]"
                />
              </>
            )}
          </div>

          <AttachmentsCard
            id="staff-canned-attachments"
            files={pendingFiles}
            onFilesChange={setPendingFiles}
            existingAttachments={existingAttachments}
            disabled={saving || user?.role !== "superadmin"}
            hint={
              user?.role === "superadmin"
                ? "PDF, PNG, JPG, GIF, WebP, TXT, CSV, DOC, XLS, ZIP · Up to 5 files (8 MB each, 15 MB combined) stored in database"
                : "Uploading and removing canned response attachments is restricted to superadmins."
            }
            onPreviewExisting={(att) => {
              if (!editing) return;
              const match = existingAttachments.find(
                (item) => item.id === att.id,
              );
              if (!match) return;
              setPreviewTarget({
                name: match.name,
                mimeType: match.mimeType,
                size: match.size,
                load: async () => {
                  const file = await fetchApiCannedAttachmentFile(
                    editing.id,
                    match,
                  );
                  return { blob: file, mimeType: file.type };
                },
                onDownload: () => {
                  void fetchApiCannedAttachmentFile(editing.id, match)
                    .then((file) => {
                      const url = URL.createObjectURL(file);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = file.name;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      URL.revokeObjectURL(url);
                    })
                    .catch((err) => {
                      setError(
                        err instanceof Error
                          ? err.message
                          : "Could not download attachment.",
                      );
                    });
                },
              });
            }}
            onDownloadExisting={(att) => {
              if (!editing) return;
              const match = existingAttachments.find(
                (item) => item.id === att.id,
              );
              if (!match) return;
              void fetchApiCannedAttachmentFile(editing.id, match)
                .then((file) => {
                  const url = URL.createObjectURL(file);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = file.name;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  URL.revokeObjectURL(url);
                })
                .catch((err) => {
                  setError(
                    err instanceof Error
                      ? err.message
                      : "Could not download attachment.",
                  );
                });
            }}
            onDeleteExisting={
              user?.role === "superadmin" && editing
                ? (att) => {
                    void (async () => {
                      const ok = await confirm({
                        title: "Remove attachment",
                        description: `Remove "${att.name}" from this canned response?`,
                        confirmLabel: "Remove",
                      });
                      if (!ok) return;
                      try {
                        await deleteApiKbCannedAttachment(editing.id, att.id);
                        setExistingAttachments((prev) =>
                          prev.filter((item) => item.id !== att.id),
                        );
                        replaceCanned(
                          (db.canned as CannedResponse[]).map((item) =>
                            item.id === editing.id
                              ? {
                                  ...item,
                                  attachments: (item.attachments || []).filter(
                                    (a) => a.id !== att.id,
                                  ),
                                }
                              : item,
                          ),
                        );
                      } catch (err) {
                        setError(
                          err instanceof Error
                            ? err.message
                            : "Could not remove attachment.",
                        );
                      }
                    })();
                  }
                : undefined
            }
          />

          {user?.role === "superadmin" ? (
            <button
              type="button"
              role="switch"
              aria-checked={sharedWithAllValue}
              onClick={() => setSharedWithAllValue((v) => !v)}
              className="flex w-full items-center justify-between rounded-xl border border-line bg-paper/60 px-3 py-2.5 text-left text-sm text-ink-800 dark:bg-slate-900/40 dark:text-slate-200"
            >
              <span>
                <span className="block font-medium">
                  Share with all admins and agents
                </span>
                <span className="block text-xs text-ink-500">
                  If disabled, this canned response will only be available to
                  superadmins.
                </span>
              </span>
              <span
                className={`relative inline-flex h-5 w-9 shrink-0 rounded-full transition-colors ${
                  sharedWithAllValue
                    ? "bg-emerald-600"
                    : "bg-slate-300 dark:bg-slate-600"
                }`}
              >
                <span
                  className={`mt-0.5 inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${
                    sharedWithAllValue ? "translate-x-4.5" : "translate-x-0.5"
                  }`}
                />
              </span>
            </button>
          ) : user?.role === "admin" ? (
            <p className="text-xs text-ink-500">
              Visibility: department only — admins can only create canned
              responses for their own department.
            </p>
          ) : (
            <p className="text-xs text-ink-500">
              Visibility: private — agents can only create canned responses for
              themselves.
            </p>
          )}

          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button
              variant="outline"
              type="button"
              disabled={saving}
              className={btnGhost}
              onClick={() => setModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="default"
              type="submit"
              disabled={saving}
              className={btnPrimary}
            >
              {saving
                ? "Saving…"
                : editing
                  ? "Save Changes"
                  : "Create Response"}
            </Button>
          </div>
        </form>
      </FormModal>
      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </div>
  );
}

export function StaffProfilePage() {
  const { user, updateUser } = useAuth();
  const { success, error: showError } = useDialogs();
  const [avatar, setAvatar] = useState(user?.avatar || "");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [generated, setGenerated] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  if (!user) return null;
  const staffUser = user;

  function onGeneratePassword() {
    const pwd = generateSecurePassword(12);
    setNewPassword(pwd);
    setConfirmPassword(pwd);
    setGenerated(true);
    setTimeout(() => setGenerated(false), 3000);
  }

  function onAvatarChange(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2 * 1024 * 1024) {
      void showError({
        title: "Image Too Large",
        description: "Image must be under 2MB.",
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || "");
      setAvatar(dataUrl);
      updateUser?.({ avatar: dataUrl });
      updateProfile(staffUser.id, { avatar: dataUrl });
    };
    reader.readAsDataURL(file);
  }

  function resetAvatar() {
    setAvatar("");
    updateUser?.({ avatar: "" });
    updateProfile(staffUser.id, { avatar: "" });
  }

  function selectAvatarColor(hex: string) {
    const colorAvatar = "color:" + hex;
    setAvatar(colorAvatar);
    updateUser?.({ avatar: colorAvatar });
    updateProfile(staffUser.id, { avatar: colorAvatar });
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") || "").trim();
    const missingFields = findMissingFields([{ label: "Name", value: name }]);
    if (missingFields.length > 0) {
      void showError({
        title: "Missing Mandatory Fields",
        description:
          "Please complete the following mandatory fields before saving your profile:",
        missingFields,
      });
      return;
    }

    const phone = String(form.get("phone") || "")
      .trim()
      .replace(/\D/g, "");
    const title = String(form.get("title") || "").trim();

    if (phone && !/^0[79]\d{8}$/.test(phone)) {
      void showError({
        title: "Invalid Phone Number",
        description:
          "Phone number must be in the format 0909090909 or 0707070707 (10 digits starting with 09 or 07).",
      });
      return;
    }
    const currentPwd = String(form.get("currentPassword") || "").trim();
    const nextPwd = String(form.get("newPassword") || "").trim();
    const confirmPwd = String(form.get("confirmPassword") || "").trim();

    if (currentPwd || nextPwd || confirmPwd) {
      const missingPasswordFields = findMissingFields([
        { label: "Current Password", value: currentPwd },
        { label: "New Password", value: nextPwd },
        { label: "Confirm New Password", value: confirmPwd },
      ]);
      if (missingPasswordFields.length > 0) {
        void showError({
          title: "Missing Mandatory Fields",
          description:
            "To update your password, please complete the following fields:",
          missingFields: missingPasswordFields,
        });
        return;
      }
      if (nextPwd.length < 8) {
        void showError({
          title: "Invalid Password",
          description: "New password must be at least 8 characters long.",
        });
        return;
      }
      if (nextPwd !== confirmPwd) {
        void showError({
          title: "Password Mismatch",
          description: "New password and confirmation password do not match.",
        });
        return;
      }
    }

    const patch = { name, phone, title, avatar: avatar || "" };
    updateUser?.(patch);
    updateProfile(staffUser.id, patch, staffUser.email);

    const token = accountSessionToken();
    if (token) {
      try {
        await updateApiProfile(
          token,
          {
            name,
            phone,
            org: staffUser.org || "",
            title,
            avatar: avatar || "",
          },
          staffUser.role,
        );
      } catch (err) {
        console.warn("[StaffProfilePage] API sync warning:", err);
      }
      if (nextPwd) {
        try {
          await updateApiAccountPassword(
            token,
            nextPwd,
            currentPwd,
            staffUser.role,
          );
          setCurrentPassword("");
          setNewPassword("");
          setConfirmPassword("");
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : "Could not update password.";
          void showError({
            title: "Unable to Update Password",
            description: msg,
          });
          return;
        }
      }
    }
    void success({
      title: "Profile Changes Saved",
      description: "Your profile changes have been saved successfully.",
    });
  }

  return (
    <div>
      <PageHeader
        title="My profile"
        subtitle="Your agent account, saved to the help desk database."
      />
      <Card className="max-w-xl">
        <form onSubmit={onSave} noValidate className="grid gap-4">
          <div>
            <span className="block mb-1 text-sm font-medium text-ink-800">
              Profile Picture & Avatar Color
            </span>
            <div className="flex flex-col gap-3 py-1">
              <div className="flex items-center gap-4">
                <UserAvatar name={staffUser.name} avatar={avatar} size="xl" />
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/*"
                      onChange={onAvatarChange}
                      className="hidden"
                    />
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex cursor-pointer items-center justify-center rounded-lg border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink-700 shadow-sm transition hover:bg-paper"
                    >
                      Change picture
                    </Button>
                    {avatar ? (
                      <Button
                        variant="ghost"
                        type="button"
                        onClick={resetAvatar}
                        className="inline-flex items-center justify-center rounded-lg border border-line px-3 py-1.5 text-xs font-semibold text-rose-600 transition hover:bg-rose-50 dark:hover:bg-rose-950/20"
                      >
                        Reset to default
                      </Button>
                    ) : null}
                  </div>
                  <span className="text-[11px] text-ink-400">
                    Upload a custom image or pick from 12 colors below
                  </span>
                </div>
              </div>
              <div>
                <span className="block text-xs font-semibold text-ink-700 mb-2">
                  Choose avatar color (12 standard colors)
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {AVATAR_COLORS.map((c) => {
                    const isSelected =
                      avatar === `color:${c.hex}` ||
                      avatar === c.hex ||
                      (!avatar && c.id === "emerald");
                    return (
                      <Button
                        variant="ghost"
                        key={c.id}
                        type="button"
                        title={c.name}
                        onClick={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          selectAvatarColor(c.hex);
                        }}
                        style={{ backgroundColor: c.hex }}
                        className={`h-7 w-7 rounded-full shadow-sm transition-transform hover:scale-110 flex items-center justify-center text-white text-xs font-bold ring-2 ${
                          isSelected
                            ? "ring-offset-2 ring-brand-600 dark:ring-white scale-110"
                            : "ring-transparent"
                        }`}
                      >
                        {isSelected ? "✓" : ""}
                      </Button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
          <Field label="Name">
            <input
              name="name"
              defaultValue={staffUser.name}
              required
              className={inputClass}
            />
          </Field>
          <Field label="Email">
            <input readOnly value={staffUser.email} className={inputClass} />
          </Field>
          <Field label="Job Title">
            <input
              name="title"
              defaultValue={staffUser.title}
              placeholder="e.g. Support Agent, Team Lead"
              className={inputClass}
            />
          </Field>
          <Field label="Phone">
            <input
              name="phone"
              defaultValue={staffUser.phone}
              inputMode="numeric"
              maxLength={10}
              placeholder="Please enter your phone number"
              className={inputClass}
              onInput={(e) => {
                const el = e.currentTarget;
                el.value = el.value.replace(/\D/g, "").slice(0, 10);
              }}
            />
          </Field>
          <div className="border-t border-line pt-4">
            <h3 className="text-sm font-semibold text-ink-800 mb-1">
              Change Password
            </h3>
            <p className="text-xs text-ink-500 mb-3">
              Write your current password first, then enter or generate a new
              password and confirm it.
            </p>
            <div className="grid gap-3">
              <Field label="Current password">
                <PasswordInput
                  name="currentPassword"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Type your current password"
                  autoComplete="off"
                  readOnly
                  onFocus={(e) => {
                    e.currentTarget.readOnly = false;
                  }}
                  data-lpignore="true"
                  data-1p-ignore="true"
                />
              </Field>
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="block text-sm font-medium text-ink-800">
                    New password
                  </span>
                  <div className="flex items-center gap-2">
                    {generated ? (
                      <span className="text-xs font-semibold text-emerald-600">
                        ✓ Generated & filled
                      </span>
                    ) : null}
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={onGeneratePassword}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-line bg-surface px-2.5 py-1 text-xs font-semibold text-brand-700 shadow-sm transition hover:bg-paper"
                    >
                      <span>⚡</span> Generate Password
                    </Button>
                  </div>
                </div>
                <PasswordInput
                  name="newPassword"
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  minLength={8}
                  placeholder="Enter or generate new password"
                  autoComplete="new-password"
                />
              </div>
              <Field label="Confirm new password">
                <PasswordInput
                  name="confirmPassword"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter the new password"
                  autoComplete="new-password"
                />
              </Field>
            </div>
          </div>
          <p className="text-sm text-ink-400">
            Signed in {relativeTime(new Date().toISOString())} · role{" "}
            {staffUser.role}
          </p>
          <Button variant="default" className={btnPrimary}>
            Save profile
          </Button>
        </form>
      </Card>
      <ActiveSessionsPanel />
    </div>
  );
}

export function StaffUserPage() {
  const { id } = useParams();
  const db = useDb();
  const { user: currentUser } = useAuth();
  const { success, error: showError } = useDialogs();
  const canViewOrgs = currentUser?.role === "superadmin";
  const [organizations, setOrganizations] = useState<ApiOrganization[]>([]);
  const [organizationError, setOrganizationError] = useState("");
  const [tab, setTab] = useState<"tickets" | "notes">("tickets");
  const [details, setDetails] = useState<any>(null);
  const [loadingDetails, setLoadingDetails] = useState(false);
  useEffect(() => {
    let active = true;
    async function loadOrganizations() {
      if (!canViewOrgs) return;
      const token = accountSessionToken();
      if (!token) {
        setOrganizationError("Staff session expired. Sign in again.");
        return;
      }
      try {
        const result = await listApiOrganizations(token);
        if (!active) return;
        setOrganizations(result.organizations);
        result.organizations.forEach((organization) =>
          upsertRecord("organizations", {
            id: organization.id,
            name: organization.name,
            address: organization.address,
            domain: organization.domain || "",
            phone: organization.phone || "",
            website: organization.website,
            notes: organization.notes || "",
          }),
        );
        setOrganizationError("");
      } catch (err) {
        if (active)
          setOrganizationError(
            err instanceof Error
              ? err.message
              : "Could not load organizations.",
          );
      }
    }
    void loadOrganizations();
    return () => {
      active = false;
    };
  }, [canViewOrgs]);
  useEffect(() => {
    let active = true;
    async function loadDetails() {
      if (!id) return;
      const token = accountSessionToken();
      if (!token) return;
      setLoadingDetails(true);
      try {
        const res = await getApiDirectoryUser(id, token);
        if (active) setDetails(res);
      } catch (e) {
        // ignore
      } finally {
        if (active) setLoadingDetails(false);
      }
    }
    void loadDetails();
    return () => {
      active = false;
    };
  }, [id]);
  const person =
    details?.user ||
    db.users.find(
      (u) => u.role === "client" && u.id === clientRecordId(id || ""),
    );
  if (!person && !loadingDetails) {
    return (
      <div>
        <PageHeader title="User not found" />
        <Link to="/scp/users" className="text-sm text-brand-600">
          Back to users
        </Link>
      </div>
    );
  }
  const tickets = details?.tickets?.length
    ? details.tickets
    : db.tickets.filter((t) => t.userId === person?.id);
  const notes = details?.notes || [];
  const org =
    organizations.find((o) => o.id === person?.orgId) ??
    db.organizations.find((o) => o.id === person?.orgId);

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") || "").trim();
    const missingFields = findMissingFields([{ label: "Name", value: name }]);
    if (missingFields.length > 0) {
      void showError({
        title: "Missing Mandatory Fields",
        description:
          "Please complete the following mandatory fields before saving user information:",
        missingFields,
      });
      return;
    }
    const token = accountSessionToken();
    if (!token) return;
    try {
      const orgIdRaw = String(form.get("orgId") || "");
      const result = await saveApiDirectoryUser(
        {
          id,
          name,
          email: String(form.get("email")),
          phone: String(form.get("phone")),
          org: String(form.get("org")),
          orgId: orgIdRaw === "__none__" ? "" : orgIdRaw,
        },
        token,
      );
      upsertUser({
        ...(result.user as any),
        password: "",
        active: true,
        role: "client",
      });
      void success({
        title: "User Information Saved",
        description:
          "The user profile information has been saved successfully.",
      });
    } catch (err) {
      void showError({
        title: "Unable to Save User Information",
        description:
          err instanceof Error ? err.message : "Could not save user.",
      });
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={person?.name || "User"}
        subtitle={person?.email || ""}
      />
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <Card>
          <div className="mb-4 flex gap-4 border-b border-line">
            <Button
              variant="ghost"
              className={`pb-2 text-sm ${tab === "tickets" ? "border-b-2 border-brand-600 text-brand-700" : "text-ink-600"}`}
              onClick={() => setTab("tickets")}
            >
              Tickets
            </Button>
            <Button
              variant="ghost"
              className={`pb-2 text-sm ${tab === "notes" ? "border-b-2 border-brand-600 text-brand-700" : "text-ink-600"}`}
              onClick={() => setTab("notes")}
            >
              Notes
            </Button>
          </div>
          {tab === "tickets" ? (
            tickets.length ? (
              <Table className="w-full min-w-[24rem] text-left text-sm">
                <TableHeader className="border-b border-line bg-paper text-xs uppercase tracking-wide text-ink-500">
                  <TableRow>
                    <TableCell
                      variant="header"
                      className="px-3 py-2 font-medium"
                    >
                      Ticket
                    </TableCell>
                    <TableCell
                      variant="header"
                      className="px-3 py-2 font-medium"
                    >
                      Status
                    </TableCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {tickets.map((t: any) => (
                    <TableRow
                      key={t.id}
                      className="border-b border-line last:border-0"
                    >
                      <TableCell className="px-3 py-2">
                        <Link
                          to={`/scp/tickets/${t.id}`}
                          className="text-brand-600 hover:underline"
                        >
                          #{t.number || t.id} {t.subject || ""}
                        </Link>
                      </TableCell>
                      <TableCell className="px-3 py-2 capitalize text-ink-600">
                        {t.status || "—"}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : (
              <p className="text-sm text-ink-400">No tickets.</p>
            )
          ) : notes.length ? (
            <Table className="w-full min-w-[24rem] text-left text-sm">
              <TableHeader className="border-b border-line bg-paper text-xs uppercase tracking-wide text-ink-500">
                <TableRow>
                  <TableCell variant="header" className="px-3 py-2 font-medium">
                    Note
                  </TableCell>
                  <TableCell variant="header" className="px-3 py-2 font-medium">
                    Created
                  </TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {notes.map((n: any) => (
                  <TableRow
                    key={n.id}
                    className="border-b border-line align-top last:border-0"
                  >
                    <TableCell className="whitespace-pre-wrap px-3 py-2 text-ink-700">
                      {n.body}
                    </TableCell>
                    <TableCell className="whitespace-nowrap px-3 py-2 text-xs text-ink-400">
                      {n.created ? formatDate(n.created) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="text-sm text-ink-400">No notes.</p>
          )}
        </Card>
        <Card>
          <h2 className="font-semibold">User Information</h2>
          <form
            onSubmit={onSave}
            noValidate
            className="mt-3 grid gap-3 text-sm"
          >
            <Field label="Name">
              <input
                name="name"
                defaultValue={person?.name || ""}
                required
                className={inputClass}
              />
            </Field>
            <Field label="Email">
              <input
                name="email"
                type="email"
                defaultValue={person?.email || ""}
                className={inputClass}
              />
            </Field>
            <Field label="Phone">
              <input
                name="phone"
                defaultValue={person?.phone || ""}
                className={inputClass}
              />
            </Field>
            {canViewOrgs ? (
              <>
                <Field label="Organization">
                  <Select
                    name="orgId"
                    defaultValue={person?.orgId || "__none__"}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue placeholder="None" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">None</SelectItem>
                      {organizations.map((o) => (
                        <SelectItem key={o.id} value={o.id}>
                          {o.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                {organizationError ? (
                  <p role="alert" className="text-rose-700">
                    {organizationError}
                  </p>
                ) : null}
                <Field label="Org label">
                  <input
                    name="org"
                    defaultValue={person?.org || org?.name || ""}
                    className={inputClass}
                  />
                </Field>
              </>
            ) : null}
            <div className="text-xs text-ink-500">
              <div>
                Created: {person?.created ? formatDate(person.created) : "—"}
              </div>
              <div>
                Updated: {person?.updated ? formatDate(person.updated) : "—"}
              </div>
              <div>
                Status:{" "}
                {details?.user?.status ||
                  person?.status ||
                  (person?.account__id ? "Registered" : "Guest")}
              </div>
            </div>
            <Button variant="default" className={btnPrimary}>
              Save
            </Button>
            {canViewOrgs && org ? (
              <p>
                Linked org:{" "}
                <Link to={`/scp/orgs/${org.id}`} className="text-brand-600">
                  {org.name}
                </Link>
              </p>
            ) : null}
          </form>
        </Card>
      </div>
    </div>
  );
}

export function StaffOrgPage() {
  const { id } = useParams();
  const db = useDb();
  const { success, error: showError } = useDialogs();
  const org = db.organizations.find((o) => o.id === id);
  if (!org) {
    return (
      <div>
        <PageHeader title="Organization not found" />
        <Link to="/scp/orgs" className="text-sm text-brand-600">
          Back to organizations
        </Link>
      </div>
    );
  }
  const members = db.users.filter((u) => u.orgId === org.id);

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = String(form.get("name") || "").trim();
    const missingFields = findMissingFields([{ label: "Name", value: name }]);
    if (missingFields.length > 0) {
      void showError({
        title: "Missing Mandatory Fields",
        description:
          "Please complete the following mandatory fields before saving the organization:",
        missingFields,
      });
      return;
    }
    const token = accountSessionToken();
    if (!token) return;
    try {
      const result = await saveApiOrganization(
        {
          id: org!.id,
          name,
          domain: String(form.get("domain")),
          phone: String(form.get("phone")),
          address: String(form.get("address")),
          website: String(form.get("website")),
          notes: String(form.get("notes")),
          status: 1,
        },
        token,
      );
      const updated = result.organization;
      upsertRecord("organizations", {
        id: updated.id,
        name: updated.name,
        address: updated.address,
        domain: updated.domain,
        phone: updated.phone,
        website: updated.website,
        notes: updated.notes,
      });
      void success({
        title: "Organization Saved",
        description: "The organization details have been saved successfully.",
      });
    } catch (err) {
      void showError({
        title: "Unable to Save Organization",
        description:
          err instanceof Error ? err.message : "Could not save organization.",
      });
    }
  }

  return (
    <div className="space-y-6">
      <Link to="/scp/orgs" className="text-sm text-brand-600">
        ← Organizations
      </Link>
      <PageHeader title={org.name} subtitle={org.domain || "No domain"} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <h2 className="font-semibold">Users</h2>
          {members.length ? (
            <Table className="w-full min-w-[18rem] text-left text-sm">
              <TableHeader className="border-b border-line bg-paper text-xs uppercase tracking-wide text-ink-500">
                <TableRow>
                  <TableCell variant="header" className="px-3 py-2 font-medium">
                    Name
                  </TableCell>
                  <TableCell variant="header" className="px-3 py-2 font-medium">
                    Email
                  </TableCell>
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.map((u) => (
                  <TableRow
                    key={u.id}
                    className="border-b border-line last:border-0"
                  >
                    <TableCell className="px-3 py-2">
                      <Link
                        to={`/scp/users/${u.id}`}
                        className="text-brand-600 hover:underline"
                      >
                        {u.name}
                      </Link>
                    </TableCell>
                    <TableCell className="break-all px-3 py-2 text-ink-500">
                      {u.email}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          ) : (
            <p className="mt-3 text-sm text-ink-400">No users linked.</p>
          )}
        </Card>
        <Card>
          <h2 className="font-semibold">Edit organization</h2>
          <form
            onSubmit={onSave}
            noValidate
            className="mt-3 grid gap-3 text-sm"
          >
            <Field label="Name">
              <input
                name="name"
                defaultValue={org.name}
                required
                className={inputClass}
              />
            </Field>
            <Field label="Domain">
              <input
                name="domain"
                defaultValue={org.domain}
                className={inputClass}
              />
            </Field>
            <Field label="Address">
              <input
                name="address"
                defaultValue={org.address}
                className={inputClass}
              />
            </Field>
            <Field label="Phone">
              <input
                name="phone"
                defaultValue={org.phone}
                className={inputClass}
              />
            </Field>
            <Field label="Website">
              <input
                name="website"
                type="url"
                defaultValue={org.website}
                className={inputClass}
              />
            </Field>
            <Field label="Notes">
              <textarea
                name="notes"
                rows={3}
                defaultValue={org.notes}
                className={inputClass}
              />
            </Field>
            <Button variant="default" className={btnPrimary}>
              Save
            </Button>
          </form>
        </Card>
      </div>
    </div>
  );
}

export function StaffTaskPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const taskAttachments = useTaskAttachmentSettings();
  const { alert: showAlert, confirm, success: showSuccess, error: showError } = useDialogs();
  const [task, setTask] = useState<ApiTask | null>(null);
  const [options, setOptions] = useState<ApiTaskOptions | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [tab, setTab] = useState<"reply" | "note">("reply");
  const [files, setFiles] = useState<File[]>([]);
  const [showCollaborators, setShowCollaborators] = useState(false);
  const [previewTarget, setPreviewTarget] =
    useState<PreviewAttachmentTarget | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    if (!id) {
      setError("Task not found.");
      setLoading(false);
      return;
    }
    Promise.all([getApiTask(id), getApiTaskOptions()])
      .then(([detail, taskOptions]) => {
        if (!active) return;
        setTask(detail.task);
        setOptions(taskOptions);
        setError("");
      })
      .catch((err: unknown) => {
        if (active) {
          const raw = err instanceof Error ? err.message : "Could not load the task.";
          if (/disabled/i.test(raw)) {
            const msg = isSuperAdminRole(user?.role)
              ? "The Tasks module is currently disabled. As a Super Administrator, you may activate this setting under Admin Panel → Settings → Task."
              : "The Tasks module is currently disabled. A Super Administrator must activate this setting before tasks can be accessed.";
            setError(msg);
            void showAlert({
              variant: "error",
              title: "Tasks Module Disabled",
              description: msg,
            });
          } else {
            setError(raw);
          }
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [id]);

  async function reload() {
    if (!id) return;
    const detail = await getApiTask(id);
    setTask(detail.task);
    const token = accountSessionToken();
    if (token) await hydrateTasksFromApi(token).catch(() => undefined);
  }

  async function run(
    action: () => Promise<unknown>,
    fallback: string,
    successTitle = "Task Updated",
    successDescription = "Task has been updated.",
  ) {
    setBusy("action");
    try {
      await action();
      await reload();
      void showSuccess({
        title: successTitle,
        description: successDescription,
      });
    } catch (err) {
      void showError({
        title: "Unable to Update Task",
        description: err instanceof Error ? err.message : fallback,
      });
    } finally {
      setBusy("");
    }
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!task) return;
    const form = new FormData(e.currentTarget);
    const patch: Record<string, unknown> = {};
    const norm = (v: FormDataEntryValue | null) => {
      const s = String(v || "");
      return s === "__none__" ? "" : s;
    };
    const title = String(form.get("title") || "").trim();
    const description = String(form.get("description") || "").trim();
    const deptId = norm(form.get("deptId"));
    const assigneeId = norm(form.get("assigneeId"));
    const teamId = norm(form.get("teamId"));
    const ticketId = norm(form.get("ticketId"));
    const dueValue = String(form.get("dueAt") || "");
    const dueAt = dueValue ? new Date(dueValue).toISOString() : "";
    if (title !== task.title) patch.title = title;
    if (description !== task.description) patch.description = description;
    if (deptId !== task.deptId) {
      if (!ticketId) {
        void showError({
          title: "Cannot Transfer Task",
          description: "A task must be linked to a ticket in order to be transferred.",
        });
        return;
      }
      patch.deptId = deptId;
    }
    if (assigneeId !== (task.assigneeId || "")) patch.assigneeId = assigneeId;
    if (teamId !== (task.teamId || "")) patch.teamId = teamId;
    if (ticketId !== (task.ticketId || "")) patch.ticketId = ticketId;
    if (dueAt !== (task.dueAt || "")) patch.dueAt = dueAt;
    if (Object.keys(patch).length === 0) {
      void showError({
        title: "No Changes",
        description: "No changes to save.",
      });
      return;
    }
    setBusy("save");
    try {
      const result = await updateApiTask(task.id, patch);
      setTask(result.task);
      void showSuccess({
        title: "Task Saved",
        description: `Task #${result.task.number || result.task.id} has been updated.`,
      });
      const token = accountSessionToken();
      if (token) await hydrateTasksFromApi(token).catch(() => undefined);
    } catch (err) {
      void showError({
        title: "Unable to Save Task",
        description:
          err instanceof Error ? err.message : "Could not save the task.",
      });
    } finally {
      setBusy("");
    }
  }

  async function onPost(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!task) return;
    const formElement = e.currentTarget;
    const form = new FormData(formElement);
    const message = String(form.get("message") || "").trim();
    if (!message) return;
    const statusRaw = String(form.get("status") || "");
    const status = (statusRaw === "__none__" ? "" : statusRaw) as
      | ""
      | "open"
      | "closed";
    setBusy("post");
    try {
      const result = await postApiTaskMessage(
        task.id,
        {
          message,
          internal: tab === "note",
          ...(status ? { status } : {}),
        },
        files,
      );
      setTask(result.task);
      formElement.reset();
      setFiles([]);
      void showSuccess({
        title: tab === "note" ? "Note Added" : "Reply Posted",
        description:
          tab === "note"
            ? "Internal note added to the task."
            : "Reply posted to the task.",
      });
      const token = accountSessionToken();
      if (token) await hydrateTasksFromApi(token).catch(() => undefined);
    } catch (err) {
      void showError({
        title: "Unable to Post Message",
        description:
          err instanceof Error ? err.message : "Could not post the message.",
      });
    } finally {
      setBusy("");
    }
  }

  async function onDelete() {
    if (!task) return;
    if (
      !(await confirm({
        title: "Delete task",
        description: `Delete task #${task.number || task.id}? This cannot be undone.`,
        confirmLabel: "Delete",
      }))
    )
      return;
    setBusy("delete");
    try {
      await deleteApiTask(task.id);
      const token = accountSessionToken();
      if (token) await hydrateTasksFromApi(token).catch(() => undefined);
      void showSuccess({
        title: "Task Deleted",
        description: `Task #${task.number || task.id} has been deleted.`,
      });
      navigate("/scp/tasks");
    } catch (err) {
      void showError({
        title: "Unable to Delete Task",
        description:
          err instanceof Error ? err.message : "Could not delete the task.",
      });
      setBusy("");
    }
  }

  if (loading) {
    return (
      <div>
        <PageHeader title="Loading task..." />
        <Card>
          <p className="text-sm text-ink-600">
            Fetching the task from the API.
          </p>
        </Card>
      </div>
    );
  }

  if (!task || error) {
    return (
      <div>
        <PageHeader title="Task not found" subtitle={error || undefined} />
        <Link to="/scp/tasks" className="text-sm text-brand-600">
          Back to tasks
        </Link>
      </div>
    );
  }

  const permissions = task.permissions;
  const canEditAny =
    permissions.canEdit || permissions.canAssign || permissions.canTransfer;
  const collaboratorEntries = task.collaborators.map((person) => ({
    userId: person.userId,
    name: person.name,
    email: person.email,
    active: person.active,
  }));

  return (
    <div className="space-y-6">
      <Link to="/scp/tasks" className="text-sm text-brand-600">
        Back to tasks
      </Link>

      <PageHeader
        title={`#${task.number || task.id} ${task.title}`}
        subtitle={`${task.departmentName || "No department"}${task.assigneeName ? " / " + task.assigneeName : task.teamName ? " / " + task.teamName : " / Unassigned"}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {task.status === "open" &&
            permissions.canAssign &&
            !task.assigneeId &&
            !task.teamId &&
            user?.id ? (
              <Button
                variant="outline"
                type="button"
                className={btnGhost}
                disabled={busy === "action"}
                onClick={() =>
                  void run(
                    () => updateApiTask(task.id, { assigneeId: user.id }),
                    "Could not claim the task.",
                    "Task Claimed",
                    `You claimed task #${task.number || task.id}.`,
                  )
                }
              >
                Claim
              </Button>
            ) : null}
            {permissions.canClose ? (
              <Button
                variant="outline"
                type="button"
                className={btnGhost}
                disabled={busy === "action"}
                onClick={() =>
                  void run(
                    () =>
                      task.status === "open"
                        ? closeApiTask(task.id)
                        : reopenApiTask(task.id),
                    "Could not change the task status.",
                    task.status === "open" ? "Task Closed" : "Task Reopened",
                    `Task #${task.number || task.id} has been ${task.status === "open" ? "closed" : "reopened"}.`,
                  )
                }
              >
                {task.status === "open" ? "Close task" : "Reopen task"}
              </Button>
            ) : null}
            {permissions.canDelete ? (
              <Button
                variant="ghost"
                size="icon"
                type="button"
                title="Delete task"
                aria-label="Delete task"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50"
                disabled={busy === "delete"}
                onClick={() => void onDelete()}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            ) : null}
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-2">
        <StatusBadge status={task.status === "open" ? "open" : "closed"} />
        {task.overdue ? (
          <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold uppercase text-rose-800">
            Overdue
          </span>
        ) : null}
        {task.ticketId ? (
          <Link
            to={`/scp/tickets/${task.ticketNumber || task.ticketId}`}
            className="text-sm text-brand-600"
          >
            Linked ticket #{task.ticketNumber || task.ticketId}
          </Link>
        ) : null}
        <span className="text-sm text-ink-500">
          Created {formatDate(task.createdAt)}
        </span>
        {task.dueAt ? (
          <span
            className={`text-sm ${task.overdue ? "font-medium text-rose-700" : "text-ink-500"}`}
          >
            Due {formatDate(task.dueAt)}
          </span>
        ) : null}
      </div>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="space-y-6">
          <Card>
            <h2 className="mb-4 text-base font-semibold text-ink-800">
              Task details
            </h2>
            <form onSubmit={onSave} className="grid gap-4 sm:grid-cols-2">
              <Field label="Title" className="sm:col-span-2">
                <input
                  name="title"
                  defaultValue={task.title}
                  required
                  maxLength={255}
                  disabled={!permissions.canEdit}
                  className={inputClass}
                />
              </Field>
              <Field label="Detail" className="sm:col-span-2">
                <textarea
                  name="description"
                  defaultValue={task.description}
                  required
                  rows={6}
                  disabled={!permissions.canEdit}
                  className={inputClass}
                />
              </Field>
              <Field label="Department">
                <Select
                  name="deptId"
                  defaultValue={task.deptId}
                  disabled={!permissions.canTransfer || !task.ticketId}
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(options?.departments || []).some(
                      (department) => department.id === task.deptId,
                    ) ? null : (
                      <SelectItem value={task.deptId}>
                        {task.departmentName || task.deptId}
                      </SelectItem>
                    )}
                    {(options?.departments || []).map((department) => (
                      <SelectItem key={department.id} value={department.id}>
                        {department.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!task.ticketId && permissions.canTransfer ? (
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Link this task to a ticket before transferring it to another department.
                  </span>
                ) : null}
              </Field>
              <Field label="Assignee">
                <Select
                  name="assigneeId"
                  defaultValue={task.assigneeId || "__none__"}
                  disabled={!permissions.canAssign}
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">Unassigned</SelectItem>
                    {(options?.staff || []).some(
                      (person) => person.id === task.assigneeId,
                    ) || !task.assigneeId ? null : (
                      <SelectItem value={task.assigneeId}>
                        {task.assigneeName || task.assigneeId}
                      </SelectItem>
                    )}
                    {(options?.staff || []).map((person) => (
                      <SelectItem key={person.id} value={person.id}>
                        {person.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Team">
                <Select
                  name="teamId"
                  defaultValue={task.teamId || "__none__"}
                  disabled={!permissions.canAssign}
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">No team</SelectItem>
                    {(options?.teams || []).some(
                      (team) => team.id === task.teamId,
                    ) || !task.teamId ? null : (
                      <SelectItem value={task.teamId}>
                        {task.teamName || task.teamId}
                      </SelectItem>
                    )}
                    {(options?.teams || []).map((team) => (
                      <SelectItem key={team.id} value={team.id}>
                        {team.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Linked ticket">
                <Select
                  name="ticketId"
                  defaultValue={task.ticketId || "__none__"}
                  disabled={!permissions.canEdit}
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">None</SelectItem>
                    {(options?.tickets || []).some(
                      (ticket) => ticket.id === task.ticketId,
                    ) || !task.ticketId ? null : (
                      <SelectItem value={task.ticketId}>
                        #{task.ticketNumber || task.ticketId}
                      </SelectItem>
                    )}
                    {(options?.tickets || []).map((ticket) => (
                      <SelectItem key={ticket.id} value={ticket.id}>
                        #{ticket.number} {ticket.subject}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Due">
                <DateTimePicker
                  key={`${task.id}:${task.dueAt || ''}`}
                  name="dueAt"
                  defaultValue={task.dueAt ? task.dueAt.slice(0, 16) : ''}
                  disabled={!permissions.canEdit}
                  className={inputClass}
                />
              </Field>
              {canEditAny ? (
                <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <Button
                    variant="default"
                    className={btnPrimary}
                    disabled={busy === "save"}
                  >
                    {busy === "save" ? "Saving..." : "Save task"}
                  </Button>
                </div>
              ) : null}
            </form>
          </Card>

          <Card>
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-ink-800">Thread</h2>
              <span className="text-xs text-ink-500">
                {task.messages.length} entries
              </span>
            </div>
            {task.messages.length === 0 ? (
              <p className="text-sm text-ink-600">No messages yet.</p>
            ) : null}
            <ol className="space-y-4">
              {task.messages.map((message) => (
                <li
                  key={message.id}
                  className={`rounded-2xl border p-4 ${message.internal ? "border-amber-200 bg-amber-50" : message.kind === "reply" ? "border-brand-100 bg-brand-50" : "border-line bg-paper"}`}
                >
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                    <div>
                      <p className="font-semibold text-ink-800">
                        {message.author || "System"}
                      </p>
                      <p className="text-xs uppercase tracking-wide text-ink-500">
                        {message.internal
                          ? "Internal note"
                          : message.kind === "reply"
                            ? "Agent reply"
                            : "Task detail"}
                      </p>
                    </div>
                    <p className="text-xs text-ink-500">
                      {formatDate(message.createdAt)}
                    </p>
                  </div>
                  <p className="whitespace-pre-wrap text-sm text-ink-800">
                    {message.body}
                  </p>
                  {message.attachments.length ? (
                    <ul className="mt-3 flex flex-wrap gap-2">
                      {message.attachments.map((attachment) => {
                        const triggerDownload = () => {
                          void downloadApiTaskAttachment(
                            task.id,
                            attachment.id,
                            attachment.name,
                          ).catch(async (err: unknown) => {
                            await alert(
                              err instanceof Error
                                ? err.message
                                : "Could not download the attachment.",
                            );
                          });
                        };
                        return (
                          <li
                            key={attachment.id}
                            className="inline-flex items-center gap-1 rounded-lg border border-line bg-paper px-2 py-1 text-xs"
                          >
                            <button
                              type="button"
                              className="inline-flex items-center gap-1 text-brand-700 hover:underline dark:text-brand-300"
                              title={`Preview ${attachment.name}`}
                              onClick={() => {
                                setPreviewTarget({
                                  name: attachment.name,
                                  mimeType: attachment.type,
                                  size: attachment.size,
                                  load: () =>
                                    fetchApiTaskAttachmentBlob(
                                      task.id,
                                      attachment.id,
                                    ),
                                  onDownload: triggerDownload,
                                });
                              }}
                            >
                              <Eye className="h-3.5 w-3.5 shrink-0" />
                              <span>
                                {attachment.name} (
                                {Math.max(1, Math.round(attachment.size / 1024))}{" "}
                                KB)
                              </span>
                            </button>
                            <button
                              type="button"
                              title={`Download ${attachment.name}`}
                              aria-label={`Download ${attachment.name}`}
                              className="ml-0.5 rounded p-0.5 text-ink-500 hover:bg-black/10 hover:text-brand-700 dark:text-slate-300 dark:hover:bg-white/10 dark:hover:text-brand-300"
                              onClick={triggerDownload}
                            >
                              <Download className="h-3 w-3" />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </li>
              ))}
            </ol>
          </Card>

          {permissions.canReply ? (
            <Card>
              <div className="mb-4 flex flex-wrap gap-2">
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => setTab("reply")}
                  className={`rounded-full px-3 py-1.5 text-sm ${tab === "reply" ? "bg-brand-600 text-white" : "bg-surface ring-1 ring-line"}`}
                >
                  Reply
                </Button>
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => setTab("note")}
                  className={`rounded-full px-3 py-1.5 text-sm ${tab === "note" ? "bg-amber-600 text-white" : "bg-surface ring-1 ring-line"}`}
                >
                  Internal note
                </Button>
              </div>
              <form onSubmit={onPost} className="space-y-4">
                <Field label={tab === "note" ? "Internal note" : "Reply"}>
                  <textarea
                    name="message"
                    required
                    rows={4}
                    placeholder={
                      tab === "note"
                        ? "Visible to agents only"
                        : "Posted to the task thread"
                    }
                    className={inputClass}
                  />
                </Field>
                <div className="space-y-4">
                  {permissions.canClose ? (
                    <Field label="Status">
                      <Select name="status" defaultValue="__none__">
                        <SelectTrigger className={inputClass}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="__none__">
                            Leave status unchanged
                          </SelectItem>
                          <SelectItem value="closed">Close task</SelectItem>
                          <SelectItem value="open">Reopen task</SelectItem>
                        </SelectContent>
                      </Select>
                    </Field>
                  ) : null}
                  {taskAttachments.attachmentsEnabled ? (
                    <AttachmentsCard
                      id="staff-task-reply-attachments"
                      files={files}
                      onFilesChange={setFiles}
                      maxFiles={taskAttachments.maxUploads}
                      maxFileSize={taskAttachments.maxFileSize}
                      allowedExtensions={taskAttachments.allowedExtensions}
                      accept={taskAttachments.accept}
                    />
                  ) : (
                    <p className="rounded-xl border border-line bg-paper px-3 py-2 text-xs text-ink-500">
                      Task attachments are currently disabled by Task Settings.
                    </p>
                  )}
                </div>
                <Button
                  variant="default"
                  className={btnPrimary}
                  disabled={busy === "post"}
                >
                  {busy === "post"
                    ? "Posting..."
                    : tab === "note"
                      ? "Add note"
                      : "Post reply"}
                </Button>
              </form>
            </Card>
          ) : null}
        </div>

        <aside className="space-y-6">
          <Card>
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-ink-800">
                Collaborators
              </h2>
              {permissions.canEdit ? (
                <Button
                  variant="ghost"
                  size="icon"
                  type="button"
                  title="Edit collaborators"
                  aria-label="Edit collaborators"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                  onClick={() => setShowCollaborators(true)}
                >
                  <Pencil className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
            {task.collaborators.length === 0 ? (
              <p className="text-sm text-ink-600">No collaborators.</p>
            ) : null}
            <ul className="space-y-2">
              {task.collaborators.map((person) => (
                <li key={person.userId} className="text-sm">
                  <p className="font-medium text-ink-800">
                    {person.name || person.email}
                  </p>
                  <p className="text-ink-500">
                    {person.email}
                    {person.active ? "" : " (inactive)"}
                  </p>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-ink-500">
              Third-party collaborators receive activity notices but cannot see
              tasks in the client portal.
            </p>
          </Card>

          <Card>
            <h2 className="mb-3 text-base font-semibold text-ink-800">
              Activity
            </h2>
            {task.events.length === 0 ? (
              <p className="text-sm text-ink-600">No recorded events.</p>
            ) : null}
            <ol className="space-y-3">
              {task.events.map((event) => (
                <li
                  key={event.id}
                  className="border-l-2 border-line pl-3 text-sm"
                >
                  <p className="font-medium capitalize text-ink-800">
                    {event.event || "Updated"}
                  </p>
                  <p className="text-ink-500">
                    {event.actor || "System"} / {formatDate(event.at)}
                  </p>
                </li>
              ))}
            </ol>
          </Card>
        </aside>
      </div>

      <CollaboratorModal
        open={showCollaborators}
        value={collaboratorEntries}
        onClose={() => setShowCollaborators(false)}
        onSave={async (entries) => {
          const result = await saveApiTaskCollaborators(task.id, entries);
          setTask(result.task);
          setShowCollaborators(false);
          void showSuccess({
            title: "Collaborators Saved",
            description: "Task collaborators have been updated.",
          });
        }}
      />
      <AttachmentPreviewModal
        target={previewTarget}
        onClose={() => setPreviewTarget(null)}
      />
    </div>
  );
}

import {
  DragEvent,
  FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import { useNavigate } from "react-router-dom";
import { Paperclip, Upload, X } from "lucide-react";
import { FormModal } from "../../components/FormModal";
import { btnGhost, btnPrimary, Field, inputClass } from "../../components/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { RichTextEditor } from "../../components/RichTextEditor";
import { useAuth } from "../../context/AuthContext";
import { useAgents } from "../../hooks/useAgents";
import { useDb } from "../../hooks/useDb";
import { useStaffTicketOptions } from "../../hooks/useStaffTicketOptions";
import { useTicketPermissions } from "../../hooks/useTicketPermissions";
import {
  listApiBranches,
  listApiPublicHelpTopics,
  type ApiHelpTopicFormField,
  type ApiPublicHelpTopic,
} from "../../lib/api";
import { isStaffRole } from "../../lib/roles";
import {
  accountSessionToken,
  createTicket,
  syncDirectoryUsersFromApi,
  upsertRecord,
} from "../../lib/store";
import type { Priority, User } from "../../types";
import { Button } from "../../components/ui/button";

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

export function StaffOpenTicketPage() {
  const db = useDb();
  const { user } = useAuth();
  const agents = useAgents();
  const ticketOptions = useStaffTicketOptions();
  const { can, requirePermission, handleError } = useTicketPermissions();
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [topicId, setTopicId] = useState("");
  const [topics, setTopics] = useState<ApiPublicHelpTopic[]>([]);
  const [clients, setClients] = useState<User[]>([]);
  const [clientsLoading, setClientsLoading] = useState(true);
  const [clientsError, setClientsError] = useState("");
  const [slaId, setSlaId] = useState("");
  const [assigneeId, setAssigneeId] = useState(user?.id || "");
  const [priority, setPriority] = useState<Priority>(
    db.settings.defaultPriority,
  );
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>(
    [],
  );
  const [ticketDetailsFields, setTicketDetailsFields] = useState<
    ApiHelpTopicFormField[]
  >([]);
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [attachments, setAttachments] = useState<File[]>([]);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [attachmentError, setAttachmentError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState("");
  const [userQuery, setUserQuery] = useState("");
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const userSearchRef = useRef<HTMLDivElement>(null);
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactBranchId, setContactBranchId] = useState("");
  const [contactEmployeeId, setContactEmployeeId] = useState("");

  const topic = useMemo(
    () => db.topics.find((t) => t.id === topicId),
    [db.topics, topicId],
  );
  const myselfOption = user
    ? {
        id: user.id,
        name: user.name,
        email: user.email || "",
        phone: user.phone || "",
        employeeId: user.employeeId || "",
        branchId: user.branchId || "",
      }
    : null;
  const selectableClients = useMemo(() => {
    if (!myselfOption) return clients;
    return clients.filter((client) => client.id !== myselfOption.id);
  }, [clients, myselfOption?.id]);

  const userOptions = useMemo(() => {
    const options: Array<{
      id: string;
      name: string;
      email: string;
      phone?: string;
      employeeId?: string;
      branchId?: string;
      branchName?: string;
      isMyself?: boolean;
    }> = [];
    if (myselfOption) options.push({ ...myselfOption, isMyself: true });
    for (const client of selectableClients) {
      options.push({
        id: client.id,
        name: client.name,
        email: client.email || "",
        phone: client.phone,
        employeeId: client.employeeId,
        branchId: client.branchId,
        branchName: client.branchName,
      });
    }
    const q = userQuery.trim().toLowerCase();
    if (!q) return options;
    return options.filter(
      (option) =>
        option.name.toLowerCase().includes(q) ||
        option.email.toLowerCase().includes(q),
    );
  }, [myselfOption, selectableClients, userQuery]);

  const selectUserOption = (option: {
    id: string;
    name: string;
    email: string;
    phone?: string;
    employeeId?: string;
    branchId?: string;
  }) => {
    setSelectedUserId(option.id);
    setUserQuery(option.name);
    setContactName(option.name || "");
    setContactEmail(option.email || "");
    setContactPhone(option.phone || "");
    setContactBranchId(option.branchId || "");
    setContactEmployeeId(option.employeeId || "");
    setUserMenuOpen(false);
  };

  const handleUserQueryChange = (value: string) => {
    setUserQuery(value);
    if (selectedUserId) {
      setContactEmail("");
      setContactPhone("");
      setContactBranchId("");
      setContactEmployeeId("");
    }
    setSelectedUserId("");
    setContactName(value);
    setUserMenuOpen(true);
  };

  useEffect(() => {
    let active = true;
    const token = accountSessionToken();
    if (!token) {
      setClientsError("Staff session expired. Sign in again.");
      setClientsLoading(false);
      return;
    }
    setClientsLoading(true);
    void syncDirectoryUsersFromApi(token)
      .then((users) => {
        if (!active) return;
        setClients(
          users.filter((u) => u.role === "client" && Boolean(u.email?.trim())),
        );
        setClientsError("");
      })
      .catch((err: unknown) => {
        if (active)
          setClientsError(
            err instanceof Error
              ? err.message
              : "Could not load clients from PostgreSQL.",
          );
      })
      .finally(() => {
        if (active) setClientsLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!userMenuOpen) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (!userSearchRef.current?.contains(event.target as Node))
        setUserMenuOpen(false);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [userMenuOpen]);

  useEffect(() => {
    let active = true;
    void listApiBranches()
      .then(({ branches: persisted }) => {
        if (active) setBranches(persisted);
      })
      .catch((err: unknown) => {
        if (active)
          setError(
            err instanceof Error ? err.message : "Could not load branches.",
          );
      });
    void listApiPublicHelpTopics()
      .then((res) => {
        if (!active) return;
        const loadedTopics = (res.topics || []).filter(
          (topic) => topic.active !== false,
        );
        setTopics(loadedTopics);
        if (res.ticketDetailsForm?.fields) {
          setTicketDetailsFields(res.ticketDetailsForm.fields);
        }
        for (const item of loadedTopics) {
          upsertRecord("topics", {
            id: item.id,
            name: item.name,
            deptId: item.deptId || "",
            hint: item.hint || "",
            priority: (item.priority as Priority) || "normal",
            active: true,
          });
        }
        for (const department of res.departments || []) {
          upsertRecord("departments", {
            id: department.id,
            name: department.name,
            active: true,
          });
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const subjectField = useMemo(
    () => ticketDetailsFields.find((f) => f.name === "subject"),
    [ticketDetailsFields],
  );
  const issueDetailsField = useMemo(
    () =>
      ticketDetailsFields.find(
        (f) => f.name === "issue_details" || f.name === "message",
      ),
    [ticketDetailsFields],
  );

  const subjectPlaceholder =
    (subjectField?.configuration?.placeholder as string) ||
    "Brief summary of the issue...";
  const bodyPlaceholder =
    (issueDetailsField?.configuration?.placeholder as string) ||
    "Please provide full details, error messages, and steps to reproduce ...";
  const isBodyHtml = issueDetailsField?.configuration?.html !== false;

  const addAttachments = (files: FileList | File[]) => {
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
  };

  const handleAttachmentInput = (event: ChangeEvent<HTMLInputElement>) => {
    if (event.target.files) addAttachments(event.target.files);
    event.target.value = "";
  };

  const handleAttachmentDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  };

  const handleAttachmentDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  };

  const handleAttachmentDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (event.dataTransfer.files?.length)
      addAttachments(event.dataTransfer.files);
  };

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (!user) return;
    if (!(await requirePermission("ticket.create", null, "create a ticket")))
      return;
    const contactEmailLower = contactEmail.trim().toLowerCase();
    const targetIsOtherStaff = db.users.some(
      (person) =>
        isStaffRole(person.role) &&
        Boolean(person.email) &&
        person.email.trim().toLowerCase() === contactEmailLower &&
        person.id !== user.id &&
        person.email.trim().toLowerCase() !== user.email.trim().toLowerCase(),
    );
    if (targetIsOtherStaff) {
      setError("Tickets can only be created on behalf of clients or yourself.");
      return;
    }
    const formData = new FormData(form);
    const assigneeId = String(formData.get("assigneeId") || "");
    if (assigneeId && assigneeId !== user.id) {
      const deptContext = topic?.deptId ? { deptId: topic.deptId } : null;
      if (
        !(await requirePermission(
          "ticket.assign",
          deptContext,
          "assign this ticket",
        ))
      )
        return;
    }
    setSaving(true);
    try {
      const { ticket } = await createTicket({
        userId: selectedUserId || String(formData.get("userId") || ""),
        name: contactName.trim(),
        email: contactEmail.trim(),
        phone: contactPhone.trim(),
        employeeId: contactEmployeeId.trim(),
        branchId: contactBranchId,
        branchName:
          branches.find((branch) => branch.id === contactBranchId)?.name || "",
        topicId: String(formData.get("topicId")),
        subject: subject.trim() || String(formData.get("subject") || ""),
        body: body.trim() || String(formData.get("body") || ""),
        priority: String(formData.get("priority")) as Priority,
        source: "phone",
        assigneeId: selectedAssigneeId || undefined,
        slaId: slaId || undefined,
        fromEmail: String(
          formData.get("fromEmail") || db.settings.defaultFromEmail,
        ),
        attachments,
      });
      navigate(`/scp/tickets/${ticket.id}`);
    } catch (err) {
      if (await handleError(err, "create a ticket")) return;
      setError(err instanceof Error ? err.message : "Could not create ticket.");
    } finally {
      setSaving(false);
    }
  }

  const closeModal = () => {
    if (saving) return;
    if (window.history.length > 1) navigate(-1);
    else navigate("/scp/tickets");
  };

  return (
    <>
      <FormModal
        open
        onOpenChange={(open) => {
          if (!open) closeModal();
        }}
        title="Open a ticket"
        description="Create a ticket on behalf of a user."
        size="xl"
      >
        {error ? (
          <p
            role="alert"
            className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
          >
            {error}
          </p>
        ) : null}
        <form onSubmit={onSubmit} className="grid gap-4 sm:grid-cols-2">
          <Field label="User">
            <div className="relative" ref={userSearchRef}>
              <input type="hidden" name="userId" value={selectedUserId} />
              <input
                type="text"
                className={inputClass}
                value={userQuery}
                onChange={(e) => handleUserQueryChange(e.target.value)}
                onFocus={() => setUserMenuOpen(true)}
                placeholder={
                  clientsLoading && !myselfOption
                    ? "Loading clientsâ€¦"
                    : "Select or type a user name"
                }
                autoComplete="off"
                disabled={clientsLoading && !myselfOption}
                required
              />
              {userMenuOpen && !clientsLoading ? (
                <div
                  className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto overscroll-contain rounded-xl border border-line bg-paper shadow-lg"
                  onWheel={(e) => e.stopPropagation()}
                >
                  {userOptions.length > 0 ? (
                    userOptions.map((option) => (
                      <Button
                        variant="ghost"
                        key={`${option.isMyself ? "myself" : "client"}-${option.id}`}
                        type="button"
                        className="block w-full px-3 py-2 text-left text-sm text-ink-800 hover:bg-surface"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => selectUserOption(option)}
                      >
                        {option.isMyself
                          ? `Myself (${option.name}${option.email ? ` <${option.email}>` : ""})`
                          : `${option.name} <${option.email}>`}
                      </Button>
                    ))
                  ) : (
                    <div className="px-3 py-2 text-sm text-ink-500">
                      No matching user. You can keep typing to create a new
                      client.
                    </div>
                  )}
                </div>
              ) : null}
            </div>
            {clientsLoading ? (
              <p className="mt-1 text-xs text-ink-500">
                Loading clients from PostgreSQLâ€¦
              </p>
            ) : null}
            {clientsError ? (
              <p role="alert" className="mt-1 text-xs text-rose-600">
                {clientsError}
              </p>
            ) : null}
          </Field>
          <Field label="Contact name">
            <input
              name="name"
              className={inputClass}
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              required
            />
          </Field>
          <Field label="Contact email">
            <input
              name="email"
              type="email"
              className={inputClass}
              value={contactEmail}
              onChange={(e) => setContactEmail(e.target.value)}
              required
            />
          </Field>
          <Field label="Phone">
            <input
              name="phone"
              className={inputClass}
              value={contactPhone}
              onChange={(e) => setContactPhone(e.target.value)}
            />
          </Field>
          <Field label="Branch (office)">
            <Select
              value={contactBranchId || "__none__"}
              onValueChange={(v) =>
                setContactBranchId(v === "__none__" ? "" : v)
              }
            >
              <SelectTrigger className={inputClass}>
                <SelectValue placeholder="(No branch)" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">(No branch)</SelectItem>
                {contactBranchId &&
                !branches.some((branch) => branch.id === contactBranchId) ? (
                  <SelectItem value={contactBranchId}>
                    {(() => {
                      const selected =
                        myselfOption?.id === selectedUserId
                          ? myselfOption
                          : selectableClients.find(
                              (client) => client.id === selectedUserId,
                            );
                      const name = (
                        selected as { branchName?: string } | undefined
                      )?.branchName;
                      return name
                        ? `${name} (current)`
                        : `Branch ${contactBranchId} (current)`;
                    })()}
                  </SelectItem>
                ) : null}
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Employee ID">
            <input
              name="employeeId"
              className={inputClass}
              value={contactEmployeeId}
              onChange={(e) => setContactEmployeeId(e.target.value)}
            />
          </Field>
          <Field label="Help topic">
            <Select
              value={topicId || "__none__"}
              onValueChange={(v) => setTopicId(v === "__none__" ? "" : v)}
            >
              <SelectTrigger className={inputClass}>
                <SelectValue placeholder="Select topic" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__" disabled>
                  Select topic
                </SelectItem>
                {topics.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Assign">
            <Select
              name="assigneeId"
              value={assigneeId || "__none__"}
              onValueChange={(value) =>
                setAssigneeId(value === "__none__" ? "" : value)
              }
            >
              <SelectTrigger className={inputClass}>
                <SelectValue placeholder="Unassigned" />
              </SelectTrigger>

              <SelectContent>
                <SelectItem value="__none__">Unassigned</SelectItem>

                {user && can("ticket.assign", null) && (
                  <SelectItem value={user.id}>{user.name} (Myself)</SelectItem>
                )}

                {can("ticket.assign", null) &&
                  agents
                    .filter((agent) => agent.id !== user?.id)
                    .map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        {agent.name}
                      </SelectItem>
                    ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="SLA plan">
            <Select
              value={slaId || "__none__"}
              onValueChange={(v) => setSlaId(v === "__none__" ? "" : v)}
            >
              <SelectTrigger className={inputClass}>
                <SelectValue placeholder="Use help topic / department default" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">
                  Use help topic / department default
                </SelectItem>
                {ticketOptions.slas.map((sla) => (
                  <SelectItem key={sla.id} value={sla.id}>
                    {sla.name} ({sla.graceHours}h
                    {Number(sla.scheduleId) > 0 ? ", scheduled" : ", calendar"})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {topic ? (
            <p className="text-sm text-ink-600 sm:col-span-2">{topic.hint}</p>
          ) : null}
          <Field label="Priority">
            <Select
              value={priority}
              onValueChange={(v) => setPriority(v as Priority)}
            >
              <SelectTrigger className={inputClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["low", "normal", "high", "emergency"].map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field
            label={subjectField?.label || "Subject"}
            className="sm:col-span-2"
          >
            <input
              name="subject"
              required
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              placeholder={subjectPlaceholder}
              className={inputClass}
            />
          </Field>
          <div className="min-w-0 sm:col-span-2">
            <div className="text-sm font-medium text-ink-800">
              {issueDetailsField?.label || "Issue details"}
            </div>
            <div className="mt-1">
              {isBodyHtml ? (
                <div className="space-y-1">
                  <RichTextEditor
                    value={body}
                    onChange={setBody}
                    placeholder={bodyPlaceholder}
                  />
                  <input type="hidden" name="body" value={body} />
                </div>
              ) : (
                <textarea
                  name="body"
                  required
                  rows={6}
                  value={body}
                  onChange={(e) => setBody(e.target.value)}
                  placeholder={bodyPlaceholder}
                  aria-label={issueDetailsField?.label || "Issue details"}
                  className={inputClass}
                />
              )}
            </div>
          </div>
          <div className="min-w-0 sm:col-span-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink-800">
                Attachments
              </span>
              <span className="text-xs text-ink-500">
                {attachments.length} / {MAX_FILES} files
              </span>
            </div>
            <div
              onDragOver={handleAttachmentDragOver}
              onDragLeave={handleAttachmentDragLeave}
              onDrop={handleAttachmentDrop}
              onClick={() => fileInputRef.current?.click()}
              className={`relative mt-1 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-5 text-center transition ${
                isDragging
                  ? "border-brand-500 bg-brand-50/50"
                  : "border-line bg-paper/50 hover:bg-paper"
              }`}
            >
              <Upload className="mb-2 h-7 w-7 text-ink-400" />
              <p className="text-sm text-ink-600">
                Drag &amp; drop files here, or
              </p>
              <Button
                variant="ghost"
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  fileInputRef.current?.click();
                }}
                className="mt-2 inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-brand-600 px-3 py-2 text-sm font-semibold text-white hover:bg-brand-700"
              >
                <Paperclip className="h-4 w-4" /> Attach files
              </Button>
              <input
                ref={fileInputRef}
                id="staff-ticket-attachments"
                type="file"
                multiple
                accept={ATTACHMENT_ACCEPT}
                onClick={(e) => e.stopPropagation()}
                onChange={handleAttachmentInput}
                className="hidden"
              />
              <p className="mt-2 text-xs text-ink-400">
                PDF, PNG, JPG, GIF, WebP, TXT, CSV, DOC, XLS, ZIP Â· Up to 5
                files, 8 MB each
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
                    <Button
                      variant="ghost"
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
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              disabled={saving}
              onClick={closeModal}
            >
              Cancel
            </Button>
            <Button variant="default" className={btnPrimary} disabled={saving}>
              {saving ? "Saving…" : "Create ticket"}
            </Button>
          </div>
        </form>
      </FormModal>
    </>
  );
}

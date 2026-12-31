import { FormEvent, useEffect, useMemo, useState } from "react";
import { Button } from '../../components/ui/button'
import { DatePicker } from '../../components/ui/date-picker'
import { Pencil, Trash2 } from "lucide-react";
import { Link, Navigate, useSearchParams } from "react-router-dom";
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
import { Table, TableBody, TableCell, TableHeader, TableRow } from "../../components/ui/table";
import { useAuth } from "../../context/AuthContext";
import { useDialogs } from "../../context/DialogContext";
import { findMissingFields } from "../../lib/validation";
import { useDb } from "../../hooks/useDb";
import {
  isAdminRole,
  isStaffRole,
  isSuperAdminRole,
} from "../../lib/roles";
import {
  createApiBranch,
  listApiSlaPlans,
  createApiSlaPlan,
  updateApiSlaPlan,
  deleteApiSlaPlan,
  createApiFaqCategory,
  createApiAgent,
  updateApiAgent,
  deleteApiBranch,
  deleteApiFaqCategory,
  deleteApiAgent,
  deleteApiStaff,
  listApiAdminBranches,
  listApiUsers,
  listApiAgents,
  getApiAgentOptions,
  saveApiTicketVisibility,
  sendMailTest,
  updateApiBranch,
  updateApiFaqCategory,
  updateApiUserVerification,
  massAgentAction,
  listApiSchedules,
  createApiSchedule,
  updateApiSchedule,
  cloneApiSchedule,
  deleteApiSchedule,
  setApiDefaultSchedule,
  type ApiBranch,
  type ApiSlaPlan,
  type ApiSchedule,
  type ApiScheduleEntry,
  type ApiSchedulesResponse,
  type ApiAgent,
  type ApiAgentOptions,
  type ApiDeptAccess,
  type ApiTeamMembership,
  type ApiStaffAccount,
  listApiStaff,
  saveApiStaff,
  getDashboardOverview,
  type DashboardWorkload,
} from "../../lib/api";
import { formatDate } from "../../lib/format";
import {
  accountSessionToken,
  addLog,
  newId,
  saveSettings,
  syncUserVerification,
} from "../../lib/store";
import type { Audit, LogLevel, SystemSettings } from "../../types";

const DEFAULT_AGENT_PASSWORD = "12345678*P";
import { EntityManager } from "./EntityManager";
import { AdminDepartmentsPage } from "./AdminDepartmentsPage";
import { AdminRolesPage } from "./AdminRolesPage";
import { AdminTeamsPage } from "./AdminTeamsPage";
import { AdminCompanySettings } from "./AdminCompanySettings";
import { AdminSystemSettings } from "./AdminSystemSettings";
import { AdminTicketSettings } from "./AdminTicketSettings";
import { AdminSystemLogsPage } from "./AdminSystemLogsPage";
import { AdminInformationPage } from "./AdminInformationPage";
import { AdminFiltersPage } from "./AdminFiltersPage";
import { AgentReportsPanel } from "../../components/AgentReportsPanel";
import { WorkloadOverview } from "../../components/WorkloadOverview";
export {
  AdminDepartmentsPage,
  AdminRolesPage,
  AdminTeamsPage,
  AdminSystemLogsPage,
  AdminSystemLogsPage as AdminLogsPage,
  AdminInformationPage,
  AdminInformationPage as AdminInfoPage,
  AdminFiltersPage,
};

export function RequireStaff({ children }: { children: React.ReactNode }) {
  const { user, ready } = useAuth();
  if (!ready)
    return (
      <div className="p-6 text-sm text-ink-500">Checking your session…</div>
    );
  if (!isStaffRole(user?.role)) return <Navigate to="/scp/login" replace />;
  return children;
}

export function RequireAdmin({ children }: { children: React.ReactNode }) {
  const { user, ready } = useAuth();
  if (!ready)
    return (
      <div className="p-6 text-sm text-ink-500">Checking your session…</div>
    );
  if (!isAdminRole(user?.role)) return <Navigate to="/scp" replace />;
  return children;
}

export function RequireSuperAdmin({ children }: { children: React.ReactNode }) {
  const { user, ready } = useAuth();
  if (!ready)
    return (
      <div className="p-6 text-sm text-ink-500">Checking your session…</div>
    );
  if (!isSuperAdminRole(user?.role)) return <Navigate to="/scp" replace />;
  return children;
}

export function AdminDashboardPage() {
  const [workload, setWorkload] = useState<DashboardWorkload>({
    open: 0,
    pending: 0,
    overdue: 0,
    assigned: 0,
    unassigned: 0,
    closed: 0,
    reopened: 0,
  });

  useEffect(() => {
    let active = true;
    void getDashboardOverview()
      .then((data) => {
        if (active && data.workload) setWorkload(data.workload);
      })
      .catch((err) => {
        console.error("Failed to load workload overview:", err);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <div className="min-w-0 space-y-8">
      <PageHeader
        title="Dashboard"
        subtitle="Review department and agent ticket reports by timeline."
      />
      <WorkloadOverview workload={workload} />
      <AgentReportsPanel />
    </div>
  );
}

export function AdminBranchesPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const [branches, setBranches] = useState<ApiBranch[]>([]);
  const [editing, setEditing] = useState<ApiBranch | "new" | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    void listApiAdminBranches()
      .then((items) => {
        if (active) setBranches(items);
      })
      .catch((err: unknown) => {
        if (active)
          setError(
            err instanceof Error
              ? err.message
              : "Could not load branches from PostgreSQL.",
          );
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function saveBranch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing) return;
    const form = new FormData(event.currentTarget);
    const payload = {
      name: String(form.get("name") || ""),
      active: form.get("active") === "on",
    };
    setSaving(true);
    setError("");
    try {
      const isNew = editing === "new";
      const saved =
        isNew
          ? await createApiBranch(payload)
          : await updateApiBranch(editing.id, payload);
      setBranches((current) =>
        [...current.filter((item) => item.id !== saved.id), saved].sort(
          (a, b) => a.name.localeCompare(b.name),
        ),
      );
      setEditing(null);
      void showSuccess({
        title: isNew ? "Branch Created" : "Branch Saved",
        description: `Branch “${saved.name}” has been ${isNew ? "created" : "updated"}.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not save the branch.";
      setError(msg);
      void showError({ title: "Unable to Save Branch", description: msg });
    } finally {
      setSaving(false);
    }
  }

  async function deleteBranch(id: string) {
    if (
      !(await confirm({
        title: "Delete branch",
        description: "Delete this branch? This action cannot be undone.",
        confirmLabel: "Delete",
      }))
    )
      return;
    setSaving(true);
    setError("");
    try {
      await deleteApiBranch(id);
      setBranches((current) => current.filter((item) => item.id !== id));
      void showSuccess({
        title: "Branch Deleted",
        description: "Branch has been deleted.",
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not delete the branch.";
      setError(msg);
      void showError({ title: "Unable to Delete Branch", description: msg });
    } finally {
      setSaving(false);
    }
  }

  const rows: Record<string, unknown>[] = branches.map((branch) => ({
    ...branch,
    active: branch.active !== false,
  }));
  const actions = (row: Record<string, unknown>) => (
    <div className="flex flex-wrap items-center gap-1">
      <Button variant="ghost" size="icon"
        type="button"
        disabled={saving}
        title="Edit branch"
        aria-label="Edit branch"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700 disabled:opacity-50"
        onClick={() =>
          setEditing(
            branches.find((branch) => branch.id === String(row.id)) || null,
          )
        }
      >
        <Pencil className="h-4 w-4" />
      </Button>
      <Button variant="ghost" size="icon"
        type="button"
        disabled={saving}
        title="Delete branch"
        aria-label="Delete branch"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
        onClick={() => void deleteBranch(String(row.id))}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );

  return (
    <div>
      <PageHeader
        title="Branches"
        subtitle="Manage ticket branches."
        actions={
          <Button variant="default"
            type="button"
            className={btnPrimary}
            onClick={() => setEditing("new")}
          >
            Add branch
          </Button>
        }
      />
      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open && !saving) setEditing(null);
        }}
        title={editing === "new" ? "Add branch" : "Edit branch"}
        size="md"
      >
        {editing ? (
          <form
            key={editing === "new" ? "new" : editing.id}
            onSubmit={(event) => void saveBranch(event)}
            className="grid gap-4 sm:grid-cols-2"
          >
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800 sm:col-span-2"
              >
                {error}
              </p>
            ) : null}
            <Field label="Branch name">
              <input
                name="name"
                required
                maxLength={128}
                defaultValue={editing === "new" ? "" : editing.name}
                className={inputClass}
              />
            </Field>
            <Field label="Active">
              <input
                name="active"
                type="checkbox"
                defaultChecked={editing === "new" || editing.active !== false}
                className="h-4 w-4"
              />
            </Field>
            <div className="flex justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
              <Button variant="outline"
                type="button"
                disabled={saving}
                className={btnGhost}
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
              <Button variant="default" type="submit" disabled={saving} className={btnPrimary}>
                {saving ? "Saving…" : "Save branch"}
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
        <p className="text-sm text-ink-500">Loading branches…</p>
      ) : (
        <DataTable
          rows={rows}
          rowKey={(row) => String(row.id)}
          empty="No branches have been created."
          columns={[
            { key: "name", label: "Branch", render: (row) => String(row.name) },
            {
              key: "active",
              label: "Status",
              render: (row) => (row.active ? "Active" : "Inactive"),
            },
            { key: "actions", label: "Actions", render: actions },
          ]}
          renderCard={(row) => (
            <Card>
              <p className="font-medium">{String(row.name)}</p>
              <p className="mt-1 text-sm text-ink-500">
                {row.active ? "Active" : "Inactive"}
              </p>
              <div className="mt-3">{actions(row)}</div>
            </Card>
          )}
        />
      )}
    </div>
  );
}

type VerificationClient = {
  id: string;
  name: string;
  email: string;
  phone?: string;
  employeeId?: string;
  branchId?: string;
  branchName?: string;
  role: "client" | "agent" | "admin" | "superadmin";
  verificationStatus: "pending" | "approved" | "rejected";
  registeredAt: string | null;
};

function VerificationStatusBadge({
  status,
}: {
  status: VerificationClient["verificationStatus"];
}) {
  return (
    <span
      className={`inline-flex w-fit rounded-full px-2.5 py-1 text-xs font-semibold capitalize ${status === "approved" ? "bg-emerald-100 text-emerald-800" : status === "rejected" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-900"}`}
    >
      {status}
    </span>
  );
}

export function AdminUserVerificationPage() {
  const { user: actor } = useAuth();
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [clients, setClients] = useState<VerificationClient[]>([]);
  const [loading, setLoading] = useState(true);

  async function refresh() {
    try {
      const token = accountSessionToken();
      if (!token)
        throw new Error("Administrator session expired. Sign in again.");
      const result = await listApiUsers(token);
      setClients(result.users);
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load accounts from PostgreSQL.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => {
      void refresh();
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  async function setStatus(
    person: VerificationClient,
    status: "approved" | "rejected",
  ) {
    if (!actor) return;
    if (status === "rejected" && isAdminRole(person.role)) {
      setError("Administrator accounts cannot be rejected.");
      return;
    }
    const prompt =
      status === "approved"
        ? `Approve ${person.name} (${person.email})?`
        : `Reject ${person.name} (${person.email})?`;
    const confirmed = await confirm({
      title: prompt,
      description:
        status === "approved"
          ? "They will be able to sign in and use their client account."
          : "They will not be able to sign in until an administrator approves the account.",
      confirmLabel: status === "approved" ? "Approve" : "Reject",
      destructive: status === "rejected",
    });
    if (!confirmed) return;
    try {
      const token = accountSessionToken();
      if (!token)
        throw new Error("Administrator session expired. Sign in again.");
      await updateApiUserVerification(person, status, actor.name, token);
      syncUserVerification(person.email, status, actor);
      setClients((items) =>
        items.map((item) =>
          item.id === person.id
            ? { ...item, verificationStatus: status }
            : item,
        ),
      );
      setError("");
      void showSuccess({
        title: status === "approved" ? "Account Approved" : "Account Rejected",
        description: `${person.name} (${person.email}) has been ${status}.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : "Could not update account verification.";
      setError(msg);
      void showError({ title: "Verification Failed", description: msg });
    }
  }

  const term = query.trim().toLowerCase();
  const filtered =
    filter === "pending"
      ? clients.filter((person) => person.verificationStatus === "pending")
      : clients;
  const visible = term
    ? filtered.filter((person) =>
        [
          person.name,
          person.email,
          person.phone,
          person.employeeId,
          person.branchName,
          person.role,
          person.verificationStatus,
        ].some((value) => (value || "").toLowerCase().includes(term)),
      )
    : filtered;
  const rows: Record<string, unknown>[] = visible.map((person) => ({
    ...person,
  }));
  const personOf = (row: Record<string, unknown>) =>
    clients.find((item) => item.id === String(row.id));

  const actions = (row: Record<string, unknown>) => {
    const person = personOf(row);
    if (!person) return null;
    const isAdmin = isAdminRole(person.role);
    return (
      <div className="flex flex-wrap items-center gap-3">
        {person.verificationStatus !== "approved" ? (
          <Button variant="ghost"
            type="button"
            className="text-brand-600 hover:text-brand-700"
            onClick={() => void setStatus(person, "approved")}
          >
            Approve
          </Button>
        ) : null}
        {person.verificationStatus !== "rejected" ? (
          <Button variant="ghost"
            type="button"
            disabled={isAdmin}
            title={
              isAdmin ? "Administrator accounts cannot be rejected." : undefined
            }
            className="text-rose-600 hover:text-rose-700 disabled:cursor-not-allowed disabled:text-ink-400 disabled:hover:text-ink-400"
            onClick={() => void setStatus(person, "rejected")}
          >
            Reject
          </Button>
        ) : null}
      </div>
    );
  };

  return (
    <div>
      <PageHeader
        title="User verification"
        subtitle="Review client registrations before allowing account sign-in."
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-ink-600">
          {clients.filter((u) => u.verificationStatus === "pending").length}{" "}
          pending approval
        </p>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          <input
            type="search"
            aria-label="Search user verifications"
            placeholder="Search name, email, phone…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className={`${inputClass} sm:max-w-xs`}
          />
          <Select
            value={filter}
            onValueChange={(value) => setFilter(value as "pending" | "all")}
          >
            <SelectTrigger aria-label="Filter accounts" className={`${inputClass} sm:w-auto`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="pending">Pending review</SelectItem>
              <SelectItem value="all">All accounts</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline"
            type="button"
            className={btnGhost}
            onClick={() => {
              setLoading(true);
              void refresh();
            }}
          >
            Refresh
          </Button>
        </div>
      </div>
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      {loading ? (
        <Card>
          <p className="text-sm text-ink-600">
            Loading accounts from the server…
          </p>
        </Card>
      ) : (
        <DataTable
          rows={rows}
          rowKey={(row) => String(row.id)}
          empty={
            term
              ? "No accounts match your search."
              : filter === "pending"
                ? "No accounts need review."
                : "No registered accounts found."
          }
          columns={[
            {
              key: "user",
              label: "User",
              render: (row) => {
                const person = personOf(row);
                if (!person) return null;
                return (
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 font-medium">
                      {person.name || "Unnamed account"}
                      {isAdminRole(person.role) ? (
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-800">
                          {person.role === "superadmin"
                            ? "Super admin"
                            : "Admin"}
                        </span>
                      ) : null}
                    </p>
                    <p className="break-all text-sm text-ink-600">
                      {person.email}
                    </p>
                  </div>
                );
              },
            },
            {
              key: "contact",
              label: "Contact",
              render: (row) => {
                const person = personOf(row);
                if (!person) return null;
                const details = [
                  person.phone || "",
                  person.employeeId ? `Employee ID: ${person.employeeId}` : "",
                  person.branchName ? `Branch: ${person.branchName}` : "",
                ].filter(Boolean);
                return details.length ? (
                  <div className="space-y-1 text-xs text-ink-600">
                    {details.map((detail) => (
                      <p key={detail}>{detail}</p>
                    ))}
                  </div>
                ) : (
                  <span className="text-ink-400">—</span>
                );
              },
            },
            {
              key: "registeredAt",
              label: "Registered",
              render: (row) => {
                const person = personOf(row);
                return person?.registeredAt ? (
                  <span className="whitespace-nowrap text-sm text-ink-600">
                    {formatDate(person.registeredAt)}
                  </span>
                ) : (
                  <span className="text-ink-400">—</span>
                );
              },
            },
            {
              key: "verificationStatus",
              label: "Status",
              render: (row) => {
                const person = personOf(row);
                return person ? (
                  <VerificationStatusBadge status={person.verificationStatus} />
                ) : null;
              },
            },
            { key: "actions", label: "Actions", render: actions },
          ]}
          renderCard={(row) => {
            const person = personOf(row);
            if (!person) return null;
            return (
              <Card>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0">
                    <h2 className="flex flex-wrap items-center gap-2 font-semibold">
                      {person.name || "Unnamed account"}
                      {isAdminRole(person.role) ? (
                        <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-xs font-semibold text-indigo-800">
                          {person.role === "superadmin"
                            ? "Super admin"
                            : "Admin"}
                        </span>
                      ) : null}
                    </h2>
                    <p className="break-all text-sm text-ink-600">
                      {person.email}
                    </p>
                    {person.phone ? (
                      <p className="mt-1 text-xs text-ink-500">
                        {person.phone}
                      </p>
                    ) : null}
                    {person.employeeId ? (
                      <p className="mt-1 text-xs text-ink-500">
                        Employee ID: {person.employeeId}
                      </p>
                    ) : null}
                    {person.branchName ? (
                      <p className="mt-1 text-xs text-ink-500">
                        Branch: {person.branchName}
                      </p>
                    ) : null}
                    {person.registeredAt ? (
                      <p className="mt-1 text-xs text-ink-500">
                        Registered {formatDate(person.registeredAt)}
                      </p>
                    ) : null}
                  </div>
                  <VerificationStatusBadge status={person.verificationStatus} />
                </div>
                <div className="mt-4">{actions(row)}</div>
              </Card>
            );
          }}
        />
      )}
    </div>
  );
}

export function AdminCategoriesPage() {
  const db = useDb();
  const categoryPayload = (record: Record<string, unknown>) => ({
    name: String(record.name || ""),
    description: String(record.description || ""),
    published: record.published !== false,
  });
  return (
    <EntityManager
      title="FAQ categories"
      subtitle="Folders for the public knowledge base. Categories containing FAQ articles must be emptied before deletion."
      collection="categories"
      rows={db.categories}
      columns={[
        { key: "name", label: "Category" },
        { key: "description", label: "Description" },
        {
          key: "published",
          label: "Published",
          render: (r) => (r.published ? "Yes" : "No"),
        },
      ]}
      fields={[
        { name: "name", label: "Name", type: "text", required: true },
        {
          name: "description",
          label: "Description",
          type: "textarea",
          span2: true,
        },
        { name: "published", label: "Published", type: "checkbox" },
      ]}
      defaults={{ name: "", description: "", published: true }}
      onCreate={async (record) => ({
        ...(await createApiFaqCategory(categoryPayload(record))),
      })}
      onUpdate={async (record) => ({
        ...(await updateApiFaqCategory(
          String(record.id),
          categoryPayload(record),
        )),
      })}
      onDelete={async (id) => {
        await deleteApiFaqCategory(id);
      }}
    />
  );
}

export function AdminSlasPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const [slas, setSlas] = useState<ApiSlaPlan[]>([]);
  const [schedules, setSchedules] = useState<
    Array<{ id: string; name: string; timezone: string; description: string }>
  >([]);
  const [defaultScheduleId, setDefaultScheduleId] = useState("0");
  const [editing, setEditing] = useState<ApiSlaPlan | "new" | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const token = accountSessionToken();

  async function refresh() {
    if (!token) {
      setError("Administrator session expired. Sign in again.");
      setLoading(false);
      return;
    }
    try {
      const result = await listApiSlaPlans(token);
      setSlas(result.slas);
      setSchedules(result.schedules);
      setDefaultScheduleId(result.defaultScheduleId || "0");
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load SLA plans from PostgreSQL.",
      );
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editing || !token) return;
    const form = new FormData(event.currentTarget);
    const payload = {
      name: String(form.get("name") || "").trim(),
      graceHours: Number(form.get("graceHours")),
      active: form.get("active") === "on",
      transient: form.get("transient") === "on",
      disableAlerts: form.get("disableAlerts") === "on",
      scheduleId: String(form.get("scheduleId") || "0"),
      notes: String(form.get("notes") || "").trim(),
    };
    setSaving(true);
    setError("");
    try {
      const isNew = editing === "new";
      const saved =
        isNew
          ? await createApiSlaPlan(payload, token)
          : await updateApiSlaPlan(editing.id, payload, token);
      setSlas((rows) =>
        [...rows.filter((row) => row.id !== saved.id), saved].sort((a, b) =>
          a.name.localeCompare(b.name),
        ),
      );
      setEditing(null);
      void showSuccess({
        title: isNew ? "SLA Plan Created" : "SLA Plan Saved",
        description: `SLA plan “${saved.name}” has been ${isNew ? "created" : "updated"}.`,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not save the SLA plan.";
      setError(msg);
      void showError({ title: "Unable to Save SLA Plan", description: msg });
    } finally {
      setSaving(false);
    }
  }
  async function remove(id: string) {
    if (!token) return;
    if (
      !(await confirm({
        title: "Delete SLA plan",
        description:
          "Delete this SLA plan? Plans assigned to tickets, departments, or help topics cannot be deleted.",
        confirmLabel: "Delete",
      }))
    )
      return;
    setSaving(true);
    setError("");
    try {
      await deleteApiSlaPlan(id, token);
      setSlas((rows) => rows.filter((row) => row.id !== id));
      void showSuccess({
        title: "SLA Plan Deleted",
        description: "SLA plan has been deleted.",
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not delete the SLA plan.";
      setError(msg);
      void showError({ title: "Unable to Delete SLA Plan", description: msg });
    } finally {
      setSaving(false);
    }
  }
  const actions = (row: Record<string, unknown>) => (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon"
        type="button"
        disabled={saving}
        title="Edit SLA plan"
        aria-label="Edit SLA plan"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700 disabled:opacity-50"
        onClick={() =>
          setEditing(slas.find((item) => item.id === String(row.id)) || null)
        }
      >
        <Pencil className="h-4 w-4" />
      </Button>
      <Button variant="ghost" size="icon"
        type="button"
        disabled={saving}
        title="Delete SLA plan"
        aria-label="Delete SLA plan"
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
        onClick={() => void remove(String(row.id))}
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
  return (
    <div>
      <PageHeader
        title="SLA plans"
        subtitle="Set ticket grace periods, business schedules, and overdue alert behavior."
        actions={
          <Button variant="default"
            type="button"
            className={btnPrimary}
            onClick={() => setEditing("new")}
          >
            Add new SLA plan
          </Button>
        }
      />
      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open && !saving) setEditing(null);
        }}
        title={editing === "new" ? "Add new SLA plan" : "Edit SLA plan"}
        size="lg"
      >
        {editing ? (
          <form
            key={editing === "new" ? "new" : editing.id}
            onSubmit={(event) => void save(event)}
            className="grid gap-4 sm:grid-cols-2"
          >
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800 sm:col-span-2"
              >
                {error}
              </p>
            ) : null}
            <Field label="Name">
              <input
                name="name"
                required
                maxLength={64}
                defaultValue={editing === "new" ? "" : editing.name}
                className={inputClass}
              />
            </Field>
            <Field label="Grace period (hours)">
              <input
                name="graceHours"
                type="number"
                min="0"
                max="87600"
                step="1"
                required
                defaultValue={editing === "new" ? 24 : editing.graceHours}
                className={inputClass}
              />
              <span className="text-xs text-ink-500">
                Hours before an open ticket becomes overdue.
              </span>
            </Field>
            <Field label="Schedule">
              <Select
                name="scheduleId"
                defaultValue={
                  editing === "new" ? defaultScheduleId : editing.scheduleId
                }
              >
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="0">No schedule</SelectItem>
                  {schedules.map((item) => (
                    <SelectItem key={item.id} value={item.id}>
                      {item.name}
                      {item.timezone ? " (" + item.timezone + ")" : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Status">
              <Select
                name="active"
                defaultValue={
                  editing === "new" || editing.active ? "on" : "off"
                }
              >
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="on">Active</SelectItem>
                  <SelectItem value="off">Disabled</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field label="Transient">
              <input
                name="transient"
                type="checkbox"
                defaultChecked={editing !== "new" && editing.transient}
                className="h-4 w-4"
              />
              <span className="text-xs text-ink-500">
                Allow a non-transient SLA to replace this plan when department
                or help topic changes.
              </span>
            </Field>
            <Field label="Ticket overdue alerts">
              <input
                name="disableAlerts"
                type="checkbox"
                defaultChecked={editing !== "new" && editing.disableAlerts}
                className="h-4 w-4"
              />
              <span className="text-xs text-ink-500">
                Disable overdue alert notices to staff for tickets on this plan.
              </span>
            </Field>
            <Field label="Notes" className="sm:col-span-2">
              <textarea
                name="notes"
                rows={3}
                defaultValue={editing === "new" ? "" : editing.notes}
                className={inputClass}
              />
            </Field>
            <div className="flex justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
              <Button variant="outline"
                type="button"
                disabled={saving}
                className={btnGhost}
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
              <Button variant="default" type="submit" disabled={saving} className={btnPrimary}>
                {saving ? "Saving…" : "Save SLA plan"}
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
        <p className="text-sm text-ink-500">Loading SLA plans…</p>
      ) : (
        <DataTable
          rows={slas as unknown as Record<string, unknown>[]}
          rowKey={(row) => String(row.id)}
          empty="No SLA plans have been created."
          columns={[
            { key: "name", label: "Plan", render: (r) => String(r.name) },
            {
              key: "graceHours",
              label: "Grace (hours)",
              render: (r) => String(r.graceHours),
            },
            {
              key: "scheduleName",
              label: "Schedule",
              render: (r) => String(r.scheduleName || "—"),
            },
            {
              key: "active",
              label: "Status",
              render: (r) => (r.active ? "Active" : "Disabled"),
            },
            {
              key: "transient",
              label: "Transient",
              render: (r) => (r.transient ? "Yes" : "No"),
            },
            {
              key: "disableAlerts",
              label: "Overdue alerts",
              render: (r) => (r.disableAlerts ? "Disabled" : "Enabled"),
            },
            { key: "actions", label: "Actions", render: actions },
          ]}
          renderCard={(row) => (
            <Card>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="font-semibold">{String(row.name)}</p>
                  <p className="mt-1 text-sm text-ink-600">
                    {String(row.graceHours)} hour grace ·{" "}
                    {String(row.scheduleName || "No schedule")}
                  </p>
                  <p className="mt-1 text-xs text-ink-500">
                    {row.active ? "Active" : "Disabled"} ·{" "}
                    {row.transient ? "Transient" : "Permanent"} · overdue alerts{" "}
                    {row.disableAlerts ? "disabled" : "enabled"}
                  </p>
                </div>
                {actions(row)}
              </div>
              {row.notes ? (
                <p className="mt-3 text-sm text-ink-600">{String(row.notes)}</p>
              ) : null}
            </Card>
          )}
        />
      )}
    </div>
  );
}

export function AdminSchedulesPage() {
  const { confirm, prompt, success: showSuccess, error: showError } = useDialogs();
  const token = accountSessionToken() || "";
  const [data, setData] = useState<ApiSchedulesResponse>({
    schedules: [],
    defaultScheduleId: "0",
    slas: [],
  });
  const [editing, setEditing] = useState<ApiSchedule | "new" | null>(null);
  const [entries, setEntries] = useState<ApiScheduleEntry[]>([]);
  const [entryDraft, setEntryDraft] = useState<ApiScheduleEntry | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [diagnostic, setDiagnostic] = useState<string | null>(null);
  const [diagnosticHours, setDiagnosticHours] = useState(24);

  async function refresh() {
    try {
      setData(await listApiSchedules(token));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not load schedules.");
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => {
    void refresh();
  }, [token]);
  function openSchedule(schedule: ApiSchedule | "new") {
    setEntries(
      schedule === "new" ? [] : schedule.entries.map((e) => ({ ...e })),
    );
    setEntryDraft(null);
    setEditing(schedule);
    setError("");
  }
  async function saveSchedule(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const payload: Partial<ApiSchedule> = {
      name: String(form.get("name") || "").trim(),
      description: String(form.get("description") || ""),
      timezone: String(form.get("timezone") || ""),
      type: String(form.get("type") || "bizhrs") as ApiSchedule["type"],
      entries,
      holidays: form.getAll("holidays").map(String),
    };
    setSaving(true);
    setError("");
    try {
      const isNew = editing === "new";
      if (isNew) await createApiSchedule(payload, token);
      else if (editing) await updateApiSchedule(editing.id, payload, token);
      setEditing(null);
      await refresh();
      void showSuccess({
        title: isNew ? "Schedule Created" : "Schedule Saved",
        description: `Schedule “${payload.name}” has been ${isNew ? "created" : "updated"}.`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Could not save the schedule.";
      setError(msg);
      void showError({ title: "Unable to Save Schedule", description: msg });
    } finally {
      setSaving(false);
    }
  }
  async function removeSchedule(id: string) {
    if (
      !(await confirm({
        title: "Delete schedule",
        description: "Delete this schedule and its entries?",
        confirmLabel: "Delete",
      }))
    )
      return;
    setSaving(true);
    setError("");
    try {
      await deleteApiSchedule(id, token);
      await refresh();
      void showSuccess({
        title: "Schedule Deleted",
        description: "Schedule has been deleted.",
      });
    } catch (e) {
      const msg =
        e instanceof Error ? e.message : "Could not delete the schedule.";
      setError(msg);
      void showError({ title: "Unable to Delete Schedule", description: msg });
    } finally {
      setSaving(false);
    }
  }
  async function cloneSchedule(schedule: ApiSchedule) {
    const name = await prompt({
      title: "Clone schedule",
      description: "Name for the cloned schedule",
      defaultValue: `${schedule.name} (copy)`,
      confirmLabel: "Clone",
    });
    if (!name?.trim()) return;
    setSaving(true);
    setError("");
    try {
      await cloneApiSchedule(schedule.id, { name: name.trim() }, token);
      await refresh();
    } catch (e) {
      setError(
        e instanceof Error ? e.message : "Could not clone the schedule.",
      );
    } finally {
      setSaving(false);
    }
  }
  async function changeDefault(id: string) {
    setSaving(true);
    setError("");
    try {
      await setApiDefaultSchedule(id, token);
      await refresh();
    } catch (e) {
      setError(
        e instanceof Error
          ? e.message
          : "Could not update the system schedule.",
      );
    } finally {
      setSaving(false);
    }
  }
  function entrySummary(entry: ApiScheduleEntry) {
    const day =
      entry.repeats === "weekdays"
        ? "Weekdays"
        : entry.repeats === "weekends"
          ? "Weekends"
          : entry.repeats === "weekly"
            ? [
                "Monday",
                "Tuesday",
                "Wednesday",
                "Thursday",
                "Friday",
                "Saturday",
                "Sunday",
              ][(entry.day || 1) - 1]
            : entry.repeats[0].toUpperCase() + entry.repeats.slice(1);
    return `${day}${entry.startsOn ? ` from ${entry.startsOn}` : ""} · ${entry.startsAt}–${entry.endsAt}${entry.stopsOn ? ` · until ${entry.stopsOn}` : ""}`;
  }
  function diagnosticRows(schedule: ApiSchedule) {
    const occurrences: Array<{
      date: string;
      start: string;
      end: string;
      hours: number;
    }> = [];
    if (schedule.type !== "bizhrs") return occurrences;
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const holidayDates = data.schedules
      .filter((s) => schedule.holidays.includes(s.id))
      .flatMap((s) => s.entries.map((e) => e.startsOn?.slice(5)));
    for (
      let offset = 0;
      offset < 366 &&
      occurrences.reduce((n, x) => n + x.hours, 0) < diagnosticHours;
      offset++
    ) {
      const date = new Date(start);
      date.setDate(start.getDate() + offset);
      const day = date.getDay() === 0 ? 7 : date.getDay();
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      if (holidayDates.includes(key.slice(5))) continue;
      for (const entry of schedule.entries) {
        const begins = entry.startsOn
          ? new Date(`${entry.startsOn}T00:00:00`)
          : null;
        const ends = entry.stopsOn
          ? new Date(`${entry.stopsOn}T23:59:59`)
          : null;
        if ((begins && date < begins) || (ends && date > ends)) continue;
        const applies =
          entry.repeats === "daily" ||
          (entry.repeats === "weekdays" && day <= 5) ||
          (entry.repeats === "weekends" && day >= 6) ||
          (entry.repeats === "weekly" && (entry.day || 1) === day) ||
          (entry.repeats === "never" && entry.startsOn === key) ||
          (entry.repeats === "yearly" &&
            date.getMonth() + 1 === (entry.month || 1) &&
            date.getDate() === (entry.day || 1)) ||
          (entry.repeats === "monthly" && date.getDate() === (entry.day || 1));
        if (!applies) continue;
        const [sh, sm] = entry.startsAt.split(":").map(Number);
        const [eh, em] = entry.endsAt.split(":").map(Number);
        const hours = Math.max(0, (eh * 60 + em - sh * 60 - sm) / 60);
        if (hours)
          occurrences.push({
            date: key,
            start: entry.startsAt,
            end: entry.endsAt,
            hours,
          });
      }
    }
    return occurrences;
  }
  const filtered = data.schedules.filter((s) =>
    `${s.name} ${s.description} ${s.timezone}`
      .toLowerCase()
      .includes(query.toLowerCase()),
  );
  const current = editing === "new" ? null : editing;
  const repeatOptions = [
    "never",
    "daily",
    "weekdays",
    "weekends",
    "weekly",
    "monthly",
    "yearly",
  ];

  return (
    <div className="min-w-0">
      <PageHeader
        title="Schedules"
        subtitle="Set business hours and holiday exceptions used to calculate SLA deadlines."
        actions={
          <div className="flex flex-wrap gap-2">
            <input
              aria-label="Search schedules"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search schedules"
              className={inputClass}
            />
            <Button variant="default"
              type="button"
              className={btnPrimary}
              onClick={() => openSchedule("new")}
            >
              Add new schedule
            </Button>
          </div>
        }
      />
      <Card className="mb-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">System default schedule</h2>
            <p className="mt-1 text-sm text-ink-500">
              Used when an SLA does not specify its own schedule.
            </p>
          </div>
          <Select
            disabled={saving}
            value={data.defaultScheduleId}
            onValueChange={(value) => void changeDefault(value)}
          >
            <SelectTrigger aria-label="System default schedule" className={`${inputClass} sm:max-w-sm`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="0">No default schedule</SelectItem>
              {data.schedules
                .filter((s) => s.type === "bizhrs")
                .map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>
      </Card>
      {error ? (
        <p
          role="alert"
          className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
        >
          {error}
        </p>
      ) : null}
      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open && !saving) setEditing(null);
        }}
        title={
          editing === "new"
            ? "Add schedule"
            : editing
              ? `Edit ${editing.name}`
              : "Schedule"
        }
        size="xl"
      >
        {editing ? (
          <form
            key={editing === "new" ? "new" : editing.id}
            onSubmit={(e) => void saveSchedule(e)}
            className="grid gap-4 sm:grid-cols-2"
          >
            {error ? (
              <p
                role="alert"
                className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800 sm:col-span-2"
              >
                {error}
              </p>
            ) : null}
            <Field label="Name">
              <input
                name="name"
                required
                maxLength={255}
                defaultValue={current?.name || ""}
                className={inputClass}
              />
            </Field>
            <Field label="Type">
              <Select
                name="type"
                disabled={editing !== "new"}
                defaultValue={current?.type || "bizhrs"}
              >
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="bizhrs">Business hours</SelectItem>
                  <SelectItem value="hdays">Holiday hours</SelectItem>
                </SelectContent>
              </Select>
              {editing !== "new" ? (
                <span className="text-xs text-ink-500">
                  Schedule type is fixed when created.
                </span>
              ) : null}
            </Field>
            <Field label="Timezone">
              <input
                name="timezone"
                defaultValue={current?.timezone || ""}
                placeholder="Use system timezone"
                className={inputClass}
              />
              <span className="text-xs text-ink-500">
                Leave blank to use the helpdesk timezone.
              </span>
            </Field>
            <Field label="Description">
              <input
                name="description"
                maxLength={255}
                defaultValue={current?.description || ""}
                className={inputClass}
              />
            </Field>
            {current?.type === "bizhrs" || editing === "new" ? (
              <Field
                label="Holiday schedules applied"
                className="sm:col-span-2"
              >
                <div className="flex flex-wrap gap-3 rounded-lg border border-line p-3">
                  {data.schedules
                    .filter((s) => s.type === "hdays" && s.id !== current?.id)
                    .map((s) => (
                      <label
                        key={s.id}
                        className="flex items-center gap-2 text-sm"
                      >
                        <input
                          type="checkbox"
                          name="holidays"
                          value={s.id}
                          defaultChecked={current?.holidays.includes(s.id)}
                        />
                        {s.name}
                      </label>
                    ))}
                  {data.schedules.every((s) => s.type !== "hdays") ? (
                    <span className="text-sm text-ink-500">
                      Create a Holiday Hours schedule to apply exceptions.
                    </span>
                  ) : null}
                </div>
              </Field>
            ) : null}
            <section className="sm:col-span-2">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-semibold">
                    {current?.type === "hdays"
                      ? "Holiday entries"
                      : "Business hours entries"}
                  </h3>
                  <p className="text-sm text-ink-500">
                    Add recurring weekly hours or date specific exceptions.
                  </p>
                </div>
                <Button variant="outline"
                  type="button"
                  className={btnGhost}
                  onClick={() =>
                    setEntryDraft({
                      name: "",
                      repeats: current?.type === "hdays" ? "never" : "weekdays",
                      startsOn: "",
                      startsAt: "09:00",
                      endsOn: "",
                      endsAt: "17:00",
                      stopsOn: "",
                      day: 1,
                    })
                  }
                >
                  Add entry
                </Button>
              </div>
              {entries.length ? (
                <ul className="divide-y divide-line rounded-lg border border-line">
                  {entries.map((entry, index) => (
                    <li
                      key={entry.id || index}
                      className="flex flex-wrap items-center justify-between gap-3 px-3 py-2"
                    >
                      <div>
                        <p className="text-sm font-medium">{entry.name}</p>
                        <p className="text-xs text-ink-500">
                          {entrySummary(entry)}
                        </p>
                      </div>
                      <div className="flex items-center gap-1">
                        <Button variant="ghost" size="icon"
                          type="button"
                          title="Edit schedule entry"
                          aria-label="Edit schedule entry"
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                          onClick={() => setEntryDraft({ ...entry })}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost"
                          type="button"
                          className="px-2 text-sm text-rose-600"
                          onClick={() =>
                            setEntries((rows) =>
                              rows.filter((_, i) => i !== index),
                            )
                          }
                        >
                          Remove
                        </Button>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="rounded-lg border border-dashed border-line p-4 text-sm text-ink-500">
                  No entries yet.
                </p>
              )}
            </section>
            {entryDraft ? (
              <div className="grid gap-3 rounded-lg bg-paper p-4 sm:col-span-2 sm:grid-cols-2">
                <Field label="Entry name">
                  <input
                    autoFocus
                    value={entryDraft.name}
                    onChange={(e) =>
                      setEntryDraft({ ...entryDraft, name: e.target.value })
                    }
                    className={inputClass}
                  />
                </Field>
                <Field label="Repeats">
                  <Select
                    value={entryDraft.repeats}
                    onValueChange={(value) =>
                      setEntryDraft({ ...entryDraft, repeats: value })
                    }
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {repeatOptions.map((x) => (
                        <SelectItem key={x} value={x}>
                          {x === "never"
                            ? "Once"
                            : x[0].toUpperCase() + x.slice(1)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Starts on">
                  <DatePicker
                    required
                    value={entryDraft.startsOn}
                    onChange={(value) =>
                      setEntryDraft({ ...entryDraft, startsOn: value })
                    }
                    className={inputClass}
                  />
                </Field>
                <Field label="Stops repeating on">
                  <DatePicker
                    value={entryDraft.stopsOn}
                    onChange={(value) =>
                      setEntryDraft({ ...entryDraft, stopsOn: value })
                    }
                    className={inputClass}
                  />
                </Field>
                <Field label="Starts at">
                  <input
                    required
                    type="time"
                    value={entryDraft.startsAt}
                    onChange={(e) =>
                      setEntryDraft({ ...entryDraft, startsAt: e.target.value })
                    }
                    className={inputClass}
                  />
                </Field>
                <Field label="Ends at">
                  <input
                    required
                    type="time"
                    value={entryDraft.endsAt}
                    onChange={(e) =>
                      setEntryDraft({ ...entryDraft, endsAt: e.target.value })
                    }
                    className={inputClass}
                  />
                </Field>
                {entryDraft.repeats === "weekly" ? (
                  <Field label="Day of week">
                    <Select
                      value={String(entryDraft.day || 1)}
                      onValueChange={(value) =>
                        setEntryDraft({
                          ...entryDraft,
                          day: Number(value),
                        })
                      }
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {[
                          "Monday",
                          "Tuesday",
                          "Wednesday",
                          "Thursday",
                          "Friday",
                          "Saturday",
                          "Sunday",
                        ].map((d, i) => (
                          <SelectItem key={d} value={String(i + 1)}>
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {entryDraft.repeats === "monthly" ? (
                  <Field label="Day of month">
                    <Select
                      value={String(entryDraft.day || 1)}
                      onValueChange={(value) =>
                        setEntryDraft({
                          ...entryDraft,
                          day: Number(value),
                        })
                      }
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                          <SelectItem key={d} value={String(d)}>
                            {d}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                ) : null}
                {entryDraft.repeats === "yearly" ? (
                  <>
                    <Field label="Month">
                      <Select
                        value={String(entryDraft.month || 1)}
                        onValueChange={(value) =>
                          setEntryDraft({
                            ...entryDraft,
                            month: Number(value),
                          })
                        }
                      >
                        <SelectTrigger className={inputClass}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {[
                            "January",
                            "February",
                            "March",
                            "April",
                            "May",
                            "June",
                            "July",
                            "August",
                            "September",
                            "October",
                            "November",
                            "December",
                          ].map((m, i) => (
                            <SelectItem key={m} value={String(i + 1)}>
                              {m}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </Field>
                    <Field label="Day of month">
                      <Select
                        value={String(entryDraft.day || 1)}
                        onValueChange={(value) =>
                          setEntryDraft({
                            ...entryDraft,
                            day: Number(value),
                          })
                        }
                      >
                        <SelectTrigger className={inputClass}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Array.from({ length: 31 }, (_, i) => i + 1).map(
                            (d) => (
                              <SelectItem key={d} value={String(d)}>
                                {d}
                              </SelectItem>
                            ),
                          )}
                        </SelectContent>
                      </Select>
                    </Field>
                  </>
                ) : null}
                <div className="flex items-end gap-2">
                  <Button variant="default"
                    type="button"
                    className={btnPrimary}
                    onClick={() => {
                      if (
                        !entryDraft.name.trim() ||
                        !entryDraft.startsOn ||
                        !entryDraft.startsAt ||
                        !entryDraft.endsAt
                      )
                        return;
                      setEntries((rows) =>
                        entryDraft.id
                          ? rows.map((e) =>
                              e.id === entryDraft.id ? entryDraft : e,
                            )
                          : [
                              ...rows,
                              { ...entryDraft, id: `draft-${Date.now()}` },
                            ],
                      );
                      setEntryDraft(null);
                    }}
                  >
                    Save entry
                  </Button>
                  <Button variant="outline"
                    type="button"
                    className={btnGhost}
                    onClick={() => setEntryDraft(null)}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            ) : null}
            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4 sm:col-span-2">
              <Button variant="outline"
                type="button"
                disabled={saving}
                className={btnGhost}
                onClick={() => setEditing(null)}
              >
                Cancel
              </Button>
              <Button variant="default"
                type="submit"
                disabled={saving || Boolean(entryDraft)}
                className={btnPrimary}
              >
                {saving ? "Saving…" : "Save schedule"}
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>
      {loading ? (
        <p className="text-sm text-ink-500">Loading schedules...</p>
      ) : (
        <>
          <DataTable
            rows={filtered as unknown as Record<string, unknown>[]}
            rowKey={(row) => String((row as unknown as ApiSchedule).id)}
            empty={
              data.schedules.length
                ? "No schedules match this search."
                : "No schedules have been created."
            }
            columns={[
              {
                key: "name",
                label: "Name",
                render: (row) => {
                  const s = row as unknown as ApiSchedule;
                  return (
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium">{s.name}</span>
                        <span className="rounded-full bg-paper px-2 py-0.5 text-xs text-ink-600">
                          {s.type === "bizhrs"
                            ? "Business hours"
                            : "Holiday hours"}
                        </span>
                        {s.isDefault ? (
                          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-700">
                            System default
                          </span>
                        ) : null}
                      </div>
                      {s.description ? (
                        <p className="mt-1 text-xs text-ink-500">
                          {s.description}
                        </p>
                      ) : null}
                    </div>
                  );
                },
              },
              {
                key: "timezone",
                label: "Timezone",
                render: (row) =>
                  String(
                    (row as unknown as ApiSchedule).timezone ||
                      "System timezone",
                  ),
              },
              {
                key: "entries",
                label: "Entries",
                render: (row) => {
                  const s = row as unknown as ApiSchedule;
                  return (
                    <div className="text-xs text-ink-600">
                      <p>
                        {s.entries.length} entr
                        {s.entries.length === 1 ? "y" : "ies"}
                        {s.type === "bizhrs"
                          ? ` · ${s.holidays.length} holidays applied`
                          : ""}
                      </p>
                      {s.entries.slice(0, 2).map((e) => (
                        <p key={e.id} className="mt-1 text-ink-500">
                          {e.name} · {entrySummary(e)}
                        </p>
                      ))}
                      {s.entries.length > 2 ? (
                        <p className="mt-1 text-ink-500">
                          and {s.entries.length - 2} more...
                        </p>
                      ) : null}
                    </div>
                  );
                },
              },
              {
                key: "usage",
                label: "Usage",
                render: (row) => {
                  const s = row as unknown as ApiSchedule;
                  return (
                    <span className="text-xs text-ink-600">
                      SLAs: {s.slaNames.join(", ") || "None"} · Depts:{" "}
                      {s.departments.join(", ") || "None"} · Tickets:{" "}
                      {s.ticketCount}
                    </span>
                  );
                },
              },
              {
                key: "actions",
                label: "Actions",
                render: (row) => {
                  const s = row as unknown as ApiSchedule;
                  return (
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Button variant="ghost" size="icon"
                        type="button"
                        title="Edit schedule"
                        aria-label={`Edit schedule ${s.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                        onClick={() => openSchedule(s)}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost"
                        type="button"
                        className="text-brand-700"
                        onClick={() => void cloneSchedule(s)}
                      >
                        Clone
                      </Button>
                      <Button variant="ghost"
                        type="button"
                        className="text-brand-700"
                        onClick={() =>
                          setDiagnostic(diagnostic === s.id ? null : s.id)
                        }
                      >
                        Diagnostics
                      </Button>
                      <Button variant="ghost" size="icon"
                        type="button"
                        disabled={saving}
                        title="Delete schedule"
                        aria-label={`Delete schedule ${s.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                        onClick={() => void removeSchedule(s.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  );
                },
              },
            ]}
            renderCard={(row) => {
              const s = row as unknown as ApiSchedule;
              return (
                <Card>
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h2 className="font-semibold">{s.name}</h2>
                        <span className="rounded-full bg-paper px-2 py-0.5 text-xs text-ink-600">
                          {s.type === "bizhrs"
                            ? "Business hours"
                            : "Holiday hours"}
                        </span>
                        {s.isDefault ? (
                          <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs text-brand-700">
                            System default
                          </span>
                        ) : null}
                      </div>
                      <p className="mt-1 text-sm text-ink-600">
                        {s.description || "No description"} ·{" "}
                        {s.timezone || "System timezone"}
                      </p>
                      <p className="mt-1 text-xs text-ink-500">
                        {s.entries.length} entries
                        {s.type === "bizhrs"
                          ? ` · ${s.holidays.length} holidays applied`
                          : ""}
                      </p>
                      <p className="mt-1 text-xs text-ink-500">
                        SLAs: {s.slaNames.join(", ") || "None"} · Departments:{" "}
                        {s.departments.join(", ") || "None"} · Tickets:{" "}
                        {s.ticketCount}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Button variant="ghost" size="icon"
                        type="button"
                        title="Edit schedule"
                        aria-label={`Edit schedule ${s.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                        onClick={() => openSchedule(s)}
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost"
                        type="button"
                        className="text-brand-700"
                        onClick={() => void cloneSchedule(s)}
                      >
                        Clone
                      </Button>
                      <Button variant="ghost"
                        type="button"
                        className="text-brand-700"
                        onClick={() =>
                          setDiagnostic(diagnostic === s.id ? null : s.id)
                        }
                      >
                        Diagnostics
                      </Button>
                      <Button variant="ghost" size="icon"
                        type="button"
                        disabled={saving}
                        title="Delete schedule"
                        aria-label={`Delete schedule ${s.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                        onClick={() => void removeSchedule(s.id)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                  {s.entries.slice(0, 4).map((e) => (
                    <p key={e.id} className="mt-2 text-xs text-ink-500">
                      {e.name} · {entrySummary(e)}
                    </p>
                  ))}
                  {s.entries.length > 4 ? (
                    <p className="mt-1 text-xs text-ink-500">
                      and {s.entries.length - 4} more...
                    </p>
                  ) : null}
                </Card>
              );
            }}
          />
          {diagnostic
            ? (() => {
                const s =
                  filtered.find((x) => x.id === diagnostic) ??
                  data.schedules.find((x) => x.id === diagnostic);
                if (!s) return null;
                return (
                  <Card className="mt-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="font-semibold">
                          Schedule diagnostics: {s.name}
                        </h3>
                        <p className="mt-1 text-sm text-ink-500">
                          Preview upcoming working hours for this schedule.
                        </p>
                      </div>
                      <Button variant="outline"
                        type="button"
                        className={btnGhost}
                        onClick={() => setDiagnostic(null)}
                      >
                        Close
                      </Button>
                    </div>
                    <label className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                      Preview next{" "}
                      <input
                        type="number"
                        min="1"
                        max="8760"
                        value={diagnosticHours}
                        onChange={(e) =>
                          setDiagnosticHours(
                            Math.max(1, Number(e.target.value) || 1),
                          )
                        }
                        className={`${inputClass} w-24`}
                      />{" "}
                      working hours
                    </label>
                    <ul className="mt-2 max-h-48 space-y-1 overflow-auto text-xs text-ink-600">
                      {diagnosticRows(s).map((r, i) => (
                        <li key={`${r.date}-${r.start}-${i}`}>
                          {r.date} · {r.start}-{r.end}
                        </li>
                      ))}
                      {diagnosticRows(s).length === 0 ? (
                        <li>No matching hours in the next year.</li>
                      ) : null}
                    </ul>
                  </Card>
                );
              })()
            : null}
        </>
      )}
    </div>
  );
}

export function AdminApiKeysPage() {
  const db = useDb();
  return (
    <EntityManager
      title="API keys"
      subtitle="HTTP API access (demo keys stored in this browser)."
      collection="apiKeys"
      rows={db.apiKeys}
      columns={[
        { key: "key", label: "Key" },
        { key: "ip", label: "IP" },
        { key: "notes", label: "Notes" },
        {
          key: "active",
          label: "Active",
          render: (r) => (r.active ? "Yes" : "No"),
        },
      ]}
      fields={[
        { name: "key", label: "Key", type: "text", required: true },
        { name: "ip", label: "Allowed IP", type: "text", required: true },
        { name: "notes", label: "Notes", type: "text" },
        { name: "active", label: "Active", type: "checkbox" },
      ]}
      defaults={{
        key: `OST-${newId().slice(0, 8)}`,
        ip: "127.0.0.1",
        notes: "",
        active: true,
      }}
    />
  );
}

export function AdminPagesPage() {
  const db = useDb();
  return (
    <EntityManager
      title="Site pages"
      subtitle="Landing, thank-you, offline, and registration copy."
      collection="pages"
      rows={db.pages}
      columns={[
        { key: "name", label: "Name" },
        { key: "type", label: "Type" },
        {
          key: "active",
          label: "Active",
          render: (r) => (r.active ? "Yes" : "No"),
        },
      ]}
      fields={[
        { name: "name", label: "Name", type: "text", required: true },
        {
          name: "type",
          label: "Type",
          type: "select",
          options: ["landing", "thank-you", "offline", "registration"].map(
            (v) => ({ value: v, label: v }),
          ),
        },
        { name: "body", label: "Body", type: "textarea", span2: true },
        { name: "active", label: "Active", type: "checkbox" },
      ]}
      defaults={{ name: "", type: "landing", body: "", active: true }}
    />
  );
}

export { AdminFormsPage } from "./AdminFormsPage";

export { AdminListsPage } from "./AdminListsPage";

export function AdminPluginsPage() {
  const db = useDb();
  return (
    <EntityManager
      title="Plugins"
      subtitle="Install and enable add-ons (demo flags only)."
      collection="plugins"
      rows={db.plugins}
      columns={[
        { key: "name", label: "Plugin" },
        { key: "version", label: "Version" },
        {
          key: "installed",
          label: "Installed",
          render: (r) => (r.installed ? "Yes" : "No"),
        },
        {
          key: "enabled",
          label: "Enabled",
          render: (r) => (r.enabled ? "Yes" : "No"),
        },
      ]}
      fields={[
        { name: "name", label: "Name", type: "text", required: true },
        { name: "version", label: "Version", type: "text", required: true },
        { name: "installed", label: "Installed", type: "checkbox" },
        { name: "enabled", label: "Enabled", type: "checkbox" },
      ]}
      defaults={{ name: "", version: "0.1", installed: true, enabled: false }}
    />
  );
}

export function AdminEmailsPage() {
  const db = useDb();
  return (
    <EntityManager
      title="Email addresses"
      subtitle="Mailboxes the help desk fetches and sends from."
      collection="emails"
      rows={db.emails}
      columns={[
        { key: "email", label: "Email" },
        { key: "name", label: "Name" },
        { key: "protocol", label: "Protocol" },
        { key: "host", label: "Host" },
        {
          key: "active",
          label: "Active",
          render: (r) => (r.active ? "Yes" : "No"),
        },
      ]}
      fields={[
        { name: "email", label: "Email", type: "email", required: true },
        { name: "name", label: "Name", type: "text", required: true },
        {
          name: "protocol",
          label: "Protocol",
          type: "select",
          options: ["IMAP", "POP", "SMTP"].map((v) => ({ value: v, label: v })),
        },
        { name: "host", label: "Host", type: "text", required: true },
        {
          name: "deptId",
          label: "Department",
          type: "select",
          options: [
            { value: "", label: "—" },
            ...db.departments.map((d) => ({ value: d.id, label: d.name })),
          ],
        },
        { name: "active", label: "Active", type: "checkbox" },
      ]}
      defaults={{
        email: "",
        name: "",
        protocol: "IMAP",
        host: "",
        active: true,
      }}
    />
  );
}

export function AdminBanlistPage() {
  const db = useDb();
  return (
    <EntityManager
      title="Banned emails"
      subtitle="Reject tickets from these addresses."
      collection="banlist"
      rows={db.banlist}
      columns={[
        { key: "email", label: "Email" },
        { key: "reason", label: "Reason" },
      ]}
      fields={[
        { name: "email", label: "Email", type: "email", required: true },
        { name: "reason", label: "Reason", type: "text", span2: true },
      ]}
      defaults={{ email: "", reason: "" }}
    />
  );
}

export function AdminTemplatesPage() {
  const db = useDb();
  return (
    <EntityManager
      title="Email templates"
      subtitle="Notice packs sent for new tickets, replies, and assignments. Available ticket recipient variable: %{ticket.recipients}."
      collection="templates"
      rows={db.templates}
      columns={[
        { key: "name", label: "Name" },
        { key: "language", label: "Language" },
        { key: "notes", label: "Notes" },
      ]}
      fields={[
        { name: "name", label: "Name", type: "text", required: true },
        { name: "language", label: "Language", type: "text", required: true },
        { name: "notes", label: "Notes", type: "textarea", span2: true },
      ]}
      defaults={{ name: "", language: "en_US", notes: "" }}
    />
  );
}

type AgentSortField =
  | "name"
  | "username"
  | "status"
  | "dept"
  | "created"
  | "login";
type AgentSortDir = "asc" | "desc";
type AgentTab = "account" | "access" | "permissions" | "teams";
type MassActionType =
  | "enable"
  | "disable"
  | "delete"
  | "change-department"
  | null;

function isElevatedAgent(agent: ApiAgent) {
  return Boolean(agent.isadmin || agent.role === "superadmin");
}

function SuperAdminAccountPanel({
  token,
  departments,
  roles,
  onChanged,
}: {
  token: string;
  departments: Array<{ id: string; name: string }>;
  roles: Array<{ id: string; name: string }>;
  onChanged?: () => void;
}) {
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const [staff, setStaff] = useState<ApiStaffAccount[]>([]);
  const [editing, setEditing] = useState<ApiStaffAccount | "new" | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [formError, setFormError] = useState("");
  const [primaryDeptId, setPrimaryDeptId] = useState("");
  const [primaryRoleId, setPrimaryRoleId] = useState("");

  async function load() {
    try {
      setLoading(true);
      const result = await listApiStaff(token);
      setStaff(result.staff.filter((person) => person.role !== "agent"));
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Could not load administrator accounts.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [token]);

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const isNew = editing === "new";
    const current = isNew ? null : (editing as ApiStaffAccount | null);
    const name = String(form.get("name") || "").trim();
    const email = String(form.get("email") || "")
      .trim()
      .toLowerCase();
    const phone = String(form.get("phone") || "").trim();
    const title = String(form.get("title") || "").trim();
    const password = String(form.get("password") || "");
    const deptId = primaryDeptId;
    const roleId = primaryRoleId;
    const missingFields = findMissingFields([
      { label: "Name", value: name },
      { label: "Email", value: email },
      { label: "Primary department", value: deptId },
      { label: "Primary role", value: roleId },
      ...(isNew ? [{ label: "Password", value: password }] : []),
    ]);
    const validationErrors: string[] = [];
    if (missingFields.length > 0) {
      validationErrors.push(`Missing required fields: ${missingFields.join(", ")}.`);
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      validationErrors.push("Enter a valid email address.");
    }
    if (password.length > 0 && password.length < 8) {
      validationErrors.push("Password must be at least 8 characters.");
    }
    if (validationErrors.length > 0) {
      setFormError(validationErrors.join(" "));
      return;
    }
    setSaving(true);
    setFormError("");
    try {
      await saveApiStaff(
        {
          ...(current ? { staffId: current.staffId || current.id } : {}),
          name,
          email,
          phone,
          title,
          ...(password ? { password } : {}),
          role: "admin",
          active: form.get("active") === "on",
          deptId,
          roleId,
        },
        token,
      );
      const msg = isNew ? "Administrator created." : "Administrator updated.";
      setEditing(null);
      setFormError("");
      await load();
      onChanged?.();
      void showSuccess({
        title: isNew ? "Administrator Created" : "Administrator Saved",
        description: msg,
      });
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : "Could not save administrator.";
      setFormError(msg);
      void showError({
        title: "Unable to Save Administrator",
        description: msg,
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="mb-6 border-purple-200 bg-purple-50/40 p-5 dark:border-purple-900/50 dark:bg-purple-950/10">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Administrator accounts</h2>
          <p className="mt-1 max-w-2xl text-sm text-ink-600">
            Super administrators are provisioned manually in PostgreSQL. This
            panel creates and manages regular administrators, who can then
            create agents.
          </p>
        </div>
        <Button variant="default"
          type="button"
          className={btnPrimary}
          onClick={() => {
            setEditing("new");
            setPrimaryDeptId("");
            setPrimaryRoleId("");
            setFormError("");
          }}
        >
          + Add administrator
        </Button>
      </div>

      {error && (
        <p className="mt-3 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">
          {error}
        </p>
      )}

      <Table className="mt-4 w-full min-w-[40rem] text-sm">
        <TableHeader className="border-b border-line bg-paper text-ink-600">
          <TableRow>
            <TableCell variant="header" className="px-3 py-2 text-left font-medium">Name</TableCell>
            <TableCell variant="header" className="px-3 py-2 text-left font-medium">Email</TableCell>
            <TableCell variant="header" className="px-3 py-2 text-left font-medium">Tier</TableCell>
            <TableCell variant="header" className="px-3 py-2 text-left font-medium">Department</TableCell>
            <TableCell variant="header" className="px-3 py-2 text-left font-medium">Status</TableCell>
            <TableCell variant="header" className="px-3 py-2" />
            <TableCell variant="header" className="px-3 py-2 text-right">Action</TableCell>
          </TableRow>
        </TableHeader>
        <TableBody>
          {loading ? (
            <TableRow>
              <TableCell colSpan={7} className="py-6 text-center text-ink-500">
                Loading administrator accounts…
              </TableCell>
            </TableRow>
          ) : staff.length === 0 ? (
            <TableRow>
              <TableCell colSpan={7} className="py-6 text-center text-ink-500">
                No administrator accounts found.
              </TableCell>
            </TableRow>
          ) : (
            staff.map((person) => (
              <TableRow key={person.id} className="border-t border-line">
                <TableCell className="px-3 py-2 font-medium">{person.name}</TableCell>
                <TableCell className="px-3 py-2 text-ink-600">{person.email}</TableCell>
                <TableCell className="px-3 py-2">
                  <span
                    className={`rounded-full px-2 py-0.5 text-xs font-semibold ${person.role === "superadmin" ? "bg-purple-100 text-purple-800" : "bg-indigo-100 text-indigo-800"}`}
                  >
                    {person.role === "superadmin"
                      ? "Super administrator"
                      : "Administrator"}
                  </span>
                </TableCell>
                <TableCell className="px-3 py-2 text-ink-600">
                  {person.deptName || "—"}
                </TableCell>
                <TableCell className="px-3 py-2">
                  {person.active ? "Active" : "Locked"}
                </TableCell>
                <TableCell className="px-3 py-2 text-right">
                  {person.role === "superadmin" ? (
                    <span className="text-xs text-ink-400">
                      Managed in PostgreSQL
                    </span>
                  ) : (
                    <Button variant="ghost" size="icon"
                      type="button"
                      title="Edit administrator"
                      aria-label={`Edit administrator ${person.name}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                      onClick={() => {
                        setEditing(person);
                        setPrimaryDeptId(person.deptId || "");
                        setPrimaryRoleId(person.roleId || "");
                        setFormError("");
                      }}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                </TableCell>
                <TableCell className="px-3 py-2 text-right">
                  {person.role === "superadmin" ? (
                    <span className="text-xs text-ink-400" title="Super administrator">
                      Managed in PostgreSQL
                    </span>
                  ) : (
                    (person.canDelete === false || person.inUse === true || (person.ticketCount || 0) > 0) ? (
                      <span
                        className="text-xs text-ink-400"
                        title={(person.ticketCount || 0) > 0
                          ? `In use by ${person.ticketCount} ticket(s)`
                          : "In use"}
                      >
                        In use
                      </span>
                    ) : (
                      <Button variant="ghost" size="icon"
                        type="button"
                        disabled={!token}
                        title="Delete administrator"
                        aria-label={`Delete administrator ${person.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-rose-600 transition-colors hover:bg-rose-50 hover:text-rose-700"
                        onClick={async () => {
                          if (!token) return;
                          if (
                            !(await confirm({
                              title: "Delete administrator",
                              description: `Delete administrator ${person.name}? This cannot be undone.`,
                              confirmLabel: "Delete",
                            }))
                          )
                            return;
                          try {
                            await deleteApiStaff(person.id, token);
                            setEditing(null);
                            setFormError("");
                            await load();
                            void showSuccess({
                              title: "Administrator Deleted",
                              description: `Administrator “${person.name}” has been deleted.`,
                            });
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : "Could not delete administrator.";
                            setError(msg);
                            void showError({ title: "Unable to Delete Administrator", description: msg });
                          }
                        }}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    )
                  )}
                </TableCell>
              </TableRow>
            ))
          )}
        </TableBody>
      </Table>

      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open && !saving) {
            setEditing(null);
            setFormError("");
          }
        }}
        title={
          editing === "new"
            ? "New administrator"
            : editing
              ? `Edit ${editing.name}`
              : "Administrator"
        }
        size="lg"
      >
        {editing ? (
          <form
            key={editing === "new" ? "new" : editing.staffId || editing.id}
            noValidate
            onSubmit={(e) => void onSave(e)}
          >
            {formError && (
              <div
                role="alert"
                className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800"
              >
                {formError}{" "}
                <Button
                  variant="ghost"
                  type="button"
                  className="ml-2 underline"
                  onClick={() => setFormError("")}
                >
                  dismiss
                </Button>
              </div>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Name *">
                <input
                  name="name"
                  required
                  defaultValue={editing === "new" ? "" : editing.name}
                  className={inputClass}
                />
              </Field>
              <Field label="Email *">
                <input
                  name="email"
                  type="email"
                  required
                  defaultValue={editing === "new" ? "" : editing.email}
                  className={inputClass}
                />
              </Field>
              <Field label="Phone">
                <input
                  name="phone"
                  defaultValue={editing === "new" ? "" : editing.phone}
                  className={inputClass}
                />
              </Field>
              <Field label="Title">
                <input
                  name="title"
                  defaultValue={editing === "new" ? "" : editing.title}
                  className={inputClass}
                />
              </Field>
              <Field
                label={
                  editing === "new"
                    ? "Password *"
                    : "New password (leave blank to keep current)"
                }
              >
                <input
                  name="password"
                  type="password"
                  required={editing === "new"}
                  minLength={8}
                  className={inputClass}
                />
              </Field>
              <Field label="Primary department *">
                <Select
                  value={primaryDeptId || "__none__"}
                  onValueChange={(value) =>
                    setPrimaryDeptId(value === "__none__" ? "" : value)
                  }
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue placeholder="— Select Department —" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— Select Department —</SelectItem>
                    {departments.map((dept) => (
                      <SelectItem key={dept.id} value={dept.id}>
                        {dept.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Primary role *">
                <Select
                  value={primaryRoleId || "__none__"}
                  onValueChange={(value) =>
                    setPrimaryRoleId(value === "__none__" ? "" : value)
                  }
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue placeholder="— Select Role —" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— Select Role —</SelectItem>
                    {roles.map((role) => (
                      <SelectItem key={role.id} value={role.id}>
                        {role.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
              <label className="flex items-end gap-2 pb-2 text-sm">
                <input
                  type="checkbox"
                  name="active"
                  defaultChecked={editing === "new" ? true : editing.active}
                  className="h-4 w-4 rounded border-line"
                />
                <span>Active</span>
              </label>
            </div>
            <input type="hidden" name="role" value="admin" />
            <div className="mt-5 flex justify-end gap-2 border-t border-line pt-4">
              <Button variant="outline"
                type="button"
                className={btnGhost}
                disabled={saving}
                onClick={() => {
                  setEditing(null);
                  setFormError("");
                }}
              >
                Cancel
              </Button>
              <Button variant="default" type="submit" className={btnPrimary} disabled={saving}>
                {saving ? "Saving…" : "Save administrator"}
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>
    </Card>
  );
}

export function AdminAgentsPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs();
  const { user } = useAuth();
  const isSuperAdmin = isSuperAdminRole(user?.role);
  const [agents, setAgents] = useState<ApiAgent[]>([]);
  const [options, setOptions] = useState<ApiAgentOptions>({
    departments: [],
    roles: [],
    teams: [],
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  // Filter
  const [filterDept, setFilterDept] = useState("");
  const [filterTeam, setFilterTeam] = useState("");

  // Sort
  const [sortField, setSortField] = useState<AgentSortField>("name");
  const [sortDir, setSortDir] = useState<AgentSortDir>("asc");

  // Pagination
  const [page, setPage] = useState(1);
  const PAGE_SIZE = 15;

  // Selection
  const [selected, setSelected] = useState<Set<string>>(new Set());

  // Mass action
  const [massAction, setMassAction] = useState<MassActionType>(null);
  const [massActionDept, setMassActionDept] = useState("");
  const [massActionRole, setMassActionRole] = useState("");
  const [showMoreMenu, setShowMoreMenu] = useState(false);

  // Edit form
  const [editing, setEditing] = useState<ApiAgent | "new" | null>(null);
  const [activeTab, setActiveTab] = useState<AgentTab>("account");
  const [formError, setFormError] = useState("");

  // Access/teams form state
  const [primaryDeptId, setPrimaryDeptId] = useState("");
  const [primaryRoleId, setPrimaryRoleId] = useState("");
  const [deptAccess, setDeptAccess] = useState<ApiDeptAccess[]>([]);
  const [teamMemberships, setTeamMemberships] = useState<ApiTeamMembership[]>(
    [],
  );
  const [addAccessDept, setAddAccessDept] = useState("");
  const [addAccessRole, setAddAccessRole] = useState("");
  const [addTeamId, setAddTeamId] = useState("");

  const token = accountSessionToken();

  async function load() {
    if (!token) {
      setError("Session expired.");
      setLoading(false);
      return;
    }
    try {
      const [agentsRes, optionsRes] = await Promise.all([
        listApiAgents(token),
        getApiAgentOptions(token),
      ]);
      setAgents(agentsRes.agents);
      setOptions(optionsRes);
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load agents.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  // Filtered + sorted agents
  const filtered = useMemo(() => {
    let list = [...agents];
    if (filterDept) list = list.filter((a) => a.deptId === filterDept);
    if (filterTeam)
      list = list.filter((a) => a.teams?.some((t) => t.teamId === filterTeam));
    list.sort((a, b) => {
      let av = "",
        bv = "";
      switch (sortField) {
        case "name":
          av = (a.name || "").toLowerCase();
          bv = (b.name || "").toLowerCase();
          break;
        case "username":
          av = (a.username || "").toLowerCase();
          bv = (b.username || "").toLowerCase();
          break;
        case "status":
          av = a.isactive ? "1" : "0";
          bv = b.isactive ? "1" : "0";
          break;
        case "dept":
          av = (a.deptName || "").toLowerCase();
          bv = (b.deptName || "").toLowerCase();
          break;
        case "created":
          av = a.created || "";
          bv = b.created || "";
          break;
        case "login":
          av = a.lastlogin || "";
          bv = b.lastlogin || "";
          break;
      }
      if (av < bv) return sortDir === "asc" ? -1 : 1;
      if (av > bv) return sortDir === "asc" ? 1 : -1;
      return 0;
    });
    return list;
  }, [agents, filterDept, filterTeam, sortField, sortDir]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const paginated = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  function toggleSort(field: AgentSortField) {
    if (sortField === field) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortField(field);
      setSortDir("asc");
    }
    setPage(1);
  }

  function sortIcon(field: AgentSortField) {
    if (sortField !== field) return " ↕";
    return sortDir === "asc" ? " ↑" : " ↓";
  }

  function toggleSelect(id: string) {
    setSelected((s) => {
      const n = new Set(s);
      n.has(id) ? n.delete(id) : n.add(id);
      return n;
    });
  }
  function selectAll() {
    setSelected(
      new Set(
        paginated
          .filter((a) => isSuperAdmin || !isElevatedAgent(a))
          .map((a) => a.id),
      ),
    );
  }
  function selectNone() {
    setSelected(new Set());
  }

  function openEdit(agent: ApiAgent) {
    setEditing(agent);
    setPrimaryDeptId(agent.deptId || "");
    setPrimaryRoleId(agent.roleId || "");
    setDeptAccess(agent.deptAccess ? [...agent.deptAccess] : []);
    setTeamMemberships(agent.teams ? [...agent.teams] : []);
    setActiveTab("account");
    setFormError("");
    setAddAccessDept("");
    setAddAccessRole("");
    setAddTeamId("");
  }

  function openNew() {
    setEditing("new");
    setPrimaryDeptId("");
    setPrimaryRoleId("");
    setDeptAccess([]);
    setTeamMemberships([]);
    setActiveTab("account");
    setFormError("");
    setAddAccessDept("");
    setAddAccessRole("");
    setAddTeamId("");
  }

  async function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!token) return;
    const form = new FormData(e.currentTarget);
    const isNew = editing === "new";
    const current = isNew ? null : (editing as ApiAgent);
    const pwVal = String(form.get("password") || "");
    const firstName = String(form.get("firstname") || "").trim();
    const lastName = String(form.get("lastname") || "").trim();
    const email = String(form.get("email") || "").trim();
    const username = String(form.get("username") || "").trim();
    const deptId = primaryDeptId;
    const roleId = primaryRoleId;
    const emailInvalid = Boolean(email) && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
    const passwordInvalid = pwVal.length > 0 && pwVal.length < 8;
    const missingFields = findMissingFields([
      { label: "First Name", value: firstName },
      { label: "Last Name", value: lastName },
      { label: "Email Address", value: email },
      { label: "Username", value: username },
      { label: "Primary Department", value: deptId },
      { label: "Primary Role", value: roleId },
    ]);
    const validationErrors: string[] = [];
    if (missingFields.length > 0) {
      validationErrors.push(`Missing required fields: ${missingFields.join(", ")}.`);
    }
    if (emailInvalid) {
      validationErrors.push("Enter a valid email address.");
    }
    if (passwordInvalid) {
      validationErrors.push(
        isNew
          ? "Custom password must be at least 8 characters (leave it blank to use the default)."
          : "New password must be at least 8 characters (leave it blank to keep the current password).",
      );
    }
    if (validationErrors.length > 0) {
      setFormError(validationErrors.join(" "));
      setActiveTab(
        !firstName ||
          !lastName ||
          !email ||
          emailInvalid ||
          !username ||
          passwordInvalid
          ? "account"
          : "access",
      );
      return;
    }
    const payload: Partial<ApiAgent> & {
      password?: string;
      deptAccess?: ApiDeptAccess[];
      teams?: ApiTeamMembership[];
    } = {
      firstname: firstName,
      lastname: lastName,
      email,
      phone: String(form.get("phone") || ""),
      phoneExt: String(form.get("phoneExt") || ""),
      mobile: String(form.get("mobile") || ""),
      username,
      ...(pwVal ? { password: pwVal } : {}),
      isactive: form.get("islocked") !== "on",
      isvisible: form.get("isvisible") === "on",
      onvacation: form.get("onvacation") === "on",
      assignedOnly: form.get("assignedOnly") === "on",
      changePasswd: form.get("changePasswd") === "on",
      notes: String(form.get("notes") || ""),
      deptId,
      roleId,
      usePrimaryRoleOnAssignment: form.get("usePrimaryRole") === "on",
      deptAccess: deptAccess.filter((access) => access.deptId !== deptId),
      teams: teamMemberships,
    };
    setSaving(true);
    setFormError("");
    try {
      if (isNew) {
        await createApiAgent(payload, token);
      } else {
        await updateApiAgent(current!.id, payload, token);
      }
      setEditing(null);
      setFormError("");
      await load();
      void showSuccess({
        title: isNew ? "Agent Created" : "Agent Saved",
        description: `Agent “${payload.name}” has been ${isNew ? "created" : "updated"}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not save agent.";
      setFormError(msg);
      void showError({ title: "Unable to Save Agent", description: msg });
    } finally {
      setSaving(false);
    }
  }

  async function onDelete(agent: ApiAgent) {
    if (!token) return;
    if (
      !(await confirm({
        title: "Delete agent",
        description: `Delete agent ${agent.name}? This cannot be undone.`,
        confirmLabel: "Delete",
      }))
    )
      return;
    try {
      await deleteApiAgent(agent.id, token);
      setEditing(null);
      setFormError("");
      await load();
      void showSuccess({
        title: "Agent Deleted",
        description: `Agent “${agent.name}” has been deleted.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not delete agent.";
      if (editing) setFormError(msg);
      else setError(msg);
      void showError({ title: "Unable to Delete Agent", description: msg });
    }
  }

  async function onMassAction() {
    if (!token || !massAction || selected.size === 0) return;
    const ids = Array.from(selected).filter((id) => {
      const agent = agents.find((item) => item.id === id);
      return isSuperAdmin || !agent || !isElevatedAgent(agent);
    });
    if (!ids.length) return;
    if (massAction === 'delete') {
      const inUse = agents.filter(a => ids.includes(a.id) && (a.canDelete === false || a.inUse === true || (a.ticketCount || 0) > 0))
      if (inUse.length) {
        setError(`Cannot delete ${inUse.map(a => a.name).join(', ')}: currently in use by ticket(s).`)
        return
      }
    }
    const opts =
      massAction === "change-department"
        ? { deptId: massActionDept, roleId: massActionRole }
        : undefined;
    try {
      const res = await massAgentAction(massAction, ids, opts, token);
      const msg = `${res.updated ?? res.deleted ?? ids.length} agent(s) ${massAction === "delete" ? "deleted" : "updated"}.`;
      setSelected(new Set());
      setMassAction(null);
      await load();
      void showSuccess({
        title: massAction === "delete" ? "Agents Deleted" : "Agents Updated",
        description: msg,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Mass action failed.";
      setError(msg);
      void showError({ title: "Unable to Update Agents", description: msg });
    }
  }

  function exportAgents() {
    const headers = [
      "Name",
      "Username",
      "Email",
      "Phone",
      "Department",
      "Role",
      "Status",
      "Admin",
      "Created",
      "Last Login",
    ];
    const rows = filtered.map((a) => [
      a.name,
      a.username,
      a.email,
      a.phone,
      a.deptName,
      a.roleName,
      a.isactive ? "Active" : "Locked",
      a.isadmin ? "Yes" : "No",
      a.created ? new Date(a.created).toLocaleDateString() : "",
      a.lastlogin ? new Date(a.lastlogin).toLocaleDateString() : "Never",
    ]);
    const csv = [headers, ...rows]
      .map((r) =>
        r.map((v) => '"' + String(v ?? "").replace(/"/g, '""') + '"').join(","),
      )
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "agents.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  const currentAgent = editing === "new" ? null : (editing as ApiAgent | null);

  const availableAccessDepts = options.departments.filter(
    (d) => !deptAccess.some((da) => da.deptId === d.id),
  );
  const availableTeams = options.teams.filter(
    (t) => !teamMemberships.some((tm) => tm.teamId === t.id),
  );

  function addDeptAccess() {
    if (!addAccessDept || !addAccessRole) return;
    const dept = options.departments.find((d) => d.id === addAccessDept);
    const role = options.roles.find((r) => r.id === addAccessRole);
    if (!dept || !role) return;
    setDeptAccess((prev) => [
      ...prev,
      {
        deptId: dept.id,
        deptName: dept.name,
        roleId: role.id,
        roleName: role.name,
        alerts: false,
      },
    ]);
    setAddAccessDept("");
    setAddAccessRole("");
  }

  function removeDeptAccess(deptId: string) {
    setDeptAccess((prev) => prev.filter((da) => da.deptId !== deptId));
  }

  function addTeam() {
    if (!addTeamId) return;
    const team = options.teams.find((t) => t.id === addTeamId);
    if (!team) return;
    setTeamMemberships((prev) => [
      ...prev,
      { teamId: team.id, teamName: team.name, alerts: false },
    ]);
    setAddTeamId("");
  }

  function removeTeam(teamId: string) {
    setTeamMemberships((prev) => prev.filter((tm) => tm.teamId !== teamId));
  }

  const tabBtn = (tab: AgentTab) =>
    `px-4 py-2 text-sm font-medium border-b-2 transition-colors ${activeTab === tab ? "border-brand-600 text-brand-700" : "border-transparent text-ink-600 hover:text-ink-800"}`;

  const colHeader = (field: AgentSortField, label: string) => (
    <Button variant="ghost"
      type="button"
      onClick={() => toggleSort(field)}
      className="flex items-center gap-1 whitespace-nowrap text-left font-medium hover:text-brand-700"
    >
      {label}
      {sortIcon(field)}
    </Button>
  );

  return (
    <div className="min-w-0">
      <PageHeader
        title="Agents"
        subtitle={`${filtered.length} agent${filtered.length !== 1 ? "s" : ""} — Staff accounts with access to the help desk.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="default" type="button" className={btnPrimary} onClick={openNew}>
              + Add New Agent
            </Button>
            <div className="relative">
              <Button variant="outline"
                type="button"
                className={btnGhost}
                onClick={() => setShowMoreMenu((v) => !v)}
              >
                ⚙ More ▾
              </Button>
              {showMoreMenu && (
                <div
                  className="absolute right-0 top-full z-20 mt-1 w-52 rounded-xl border border-line bg-surface shadow-lg"
                  onMouseLeave={() => setShowMoreMenu(false)}
                >
                  <Button variant="ghost"
                    type="button"
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-sm hover:bg-paper"
                    onClick={() => {
                      setMassAction("enable");
                      setShowMoreMenu(false);
                    }}
                  >
                    ✓ Enable
                  </Button>
                  <Button variant="ghost"
                    type="button"
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-sm hover:bg-paper"
                    onClick={() => {
                      setMassAction("disable");
                      setShowMoreMenu(false);
                    }}
                  >
                    ⊘ Disable
                  </Button>
                  <Button variant="ghost"
                    type="button"
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-sm hover:bg-paper"
                    onClick={() => {
                      setMassAction("change-department");
                      setShowMoreMenu(false);
                    }}
                  >
                    ⇄ Change Department
                  </Button>
                  <Button variant="ghost"
                    type="button"
                    title="Delete selected agents"
                    aria-label="Delete selected agents"
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-sm text-rose-600 hover:bg-rose-50"
                    onClick={() => {
                      setMassAction("delete");
                      setShowMoreMenu(false);
                    }}
                  >
                    <Trash2 className="h-4 w-4" />
                    <span className="sr-only">Delete selected agents</span>
                  </Button>
                  <hr className="border-line" />
                  <Button variant="ghost"
                    type="button"
                    className="flex w-full items-center gap-2 px-4 py-2.5 text-sm hover:bg-paper"
                    onClick={() => {
                      exportAgents();
                      setShowMoreMenu(false);
                    }}
                  >
                    ↓ Export Agents
                  </Button>
                </div>
              )}
            </div>
          </div>
        }
      />

      {isSuperAdmin && token ? (
        <SuperAdminAccountPanel
          token={token}
          departments={options.departments}
          roles={options.roles}
          onChanged={() => {
            void load();
          }}
        />
      ) : null}

      {/* Alerts */}
      {error && (
        <div className="mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}{" "}
          <Button variant="ghost" className="ml-2 underline" onClick={() => setError("")}>
            dismiss
          </Button>
        </div>
      )}

      {/* Mass action confirmation */}
      {massAction && (
        <Card className="mb-4 border-amber-200 bg-amber-50">
          <div className="flex flex-col gap-3">
            {massAction === "enable" && (
              <p className="text-sm">
                Enable (unlock) <strong>{selected.size}</strong> selected
                agent(s)?
              </p>
            )}
            {massAction === "disable" && (
              <p className="text-sm text-rose-700">
                Disable (lock) <strong>{selected.size}</strong> selected
                agent(s)? Locked agents cannot log in.
              </p>
            )}
            {massAction === "delete" && (
              <p className="text-sm font-semibold text-rose-700">
                ⚠ Permanently DELETE <strong>{selected.size}</strong> selected
                agent(s)? This cannot be undone.
              </p>
            )}
            {massAction === "change-department" && (
              <div className="flex flex-wrap items-end gap-3">
                <Field label="New Department">
                  <Select
                    value={massActionDept || "__none__"}
                    onValueChange={(value) => setMassActionDept(value === "__none__" ? "" : value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue placeholder="— Select Department —" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">— Select Department —</SelectItem>
                      {options.departments.map((d) => (
                        <SelectItem key={d.id} value={d.id}>
                          {d.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
                <Field label="Role">
                  <Select
                    value={massActionRole || "__none__"}
                    onValueChange={(value) => setMassActionRole(value === "__none__" ? "" : value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue placeholder="— Select Role —" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">— Select Role —</SelectItem>
                      {options.roles.map((r) => (
                        <SelectItem key={r.id} value={r.id}>
                          {r.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </div>
            )}
            <div className="flex gap-2">
              {selected.size === 0 && (
                <span className="text-xs text-ink-500">
                  Select at least one agent below.
                </span>
              )}
              <Button variant="ghost"
                type="button"
                className={
                  selected.size > 0
                    ? btnPrimary
                    : `${btnPrimary} opacity-50 cursor-not-allowed`
                }
                onClick={() => void onMassAction()}
                disabled={selected.size === 0}
              >
                Confirm
              </Button>
              <Button variant="outline"
                type="button"
                className={btnGhost}
                onClick={() => setMassAction(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        </Card>
      )}

      {/* Filters */}
      <Card className="mb-4">
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Department">
            <Select
              value={filterDept || "__all__"}
              onValueChange={(value) => {
                setFilterDept(value === "__all__" ? "" : value);
                setPage(1);
              }}
            >
              <SelectTrigger className={inputClass + " w-48"}>
                <SelectValue placeholder="— All Departments —" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">— All Departments —</SelectItem>
                {options.departments.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Team">
            <Select
              value={filterTeam || "__all__"}
              onValueChange={(value) => {
                setFilterTeam(value === "__all__" ? "" : value);
                setPage(1);
              }}
            >
              <SelectTrigger className={inputClass + " w-48"}>
                <SelectValue placeholder="— All Teams —" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">— All Teams —</SelectItem>
                {options.teams.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Button variant="outline"
            type="button"
            className={btnGhost}
            onClick={() => {
              setFilterDept("");
              setFilterTeam("");
              setPage(1);
            }}
          >
            Clear
          </Button>
        </div>
      </Card>

      {/* Modal edit / create form */}
      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => {
          if (!open && !saving) {
            setEditing(null);
            setFormError("");
          }
        }}
        title={
          editing === "new"
            ? "Add New Agent"
            : `Manage Agent — ${currentAgent?.name ?? ""}`
        }
        size="xl"
      >
        {editing && (
          <form
            key={editing === "new" ? "new" : currentAgent?.id}
            noValidate
            onSubmit={(e) => void onSave(e)}
          >
            {formError && (
              <div
                role="alert"
                className="mb-4 rounded-xl bg-rose-50 px-4 py-3 text-sm text-rose-800"
              >
                {formError}{" "}
                <Button variant="ghost"
                  type="button"
                  className="ml-2 underline"
                  onClick={() => setFormError("")}
                >
                  dismiss
                </Button>
              </div>
            )}
            {/* Tab navigation */}
            <div className="mb-4 flex border-b border-line">
              <Button variant="ghost"
                type="button"
                className={tabBtn("account")}
                onClick={() => setActiveTab("account")}
              >
                Account
              </Button>
              <Button variant="ghost"
                type="button"
                className={tabBtn("access")}
                onClick={() => setActiveTab("access")}
              >
                Access
              </Button>
              <Button variant="ghost"
                type="button"
                className={tabBtn("permissions")}
                onClick={() => setActiveTab("permissions")}
              >
                Permissions
              </Button>
              <Button variant="ghost"
                type="button"
                className={tabBtn("teams")}
                onClick={() => setActiveTab("teams")}
              >
                Teams
              </Button>
            </div>

            {/* ── Account Tab ── */}
            <div className={activeTab === "account" ? "space-y-4" : "hidden"}>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="First Name *">
                  <input
                    name="firstname"
                    required
                    defaultValue={currentAgent?.firstname}
                    className={inputClass}
                    placeholder="First name"
                  />
                </Field>
                <Field label="Last Name *">
                  <input
                    name="lastname"
                    required
                    defaultValue={currentAgent?.lastname}
                    className={inputClass}
                    placeholder="Last name"
                  />
                </Field>
                <Field label="Email Address *">
                  <input
                    name="email"
                    type="email"
                    required
                    defaultValue={currentAgent?.email}
                    className={inputClass}
                    placeholder="agent@company.com"
                  />
                </Field>
                <Field label="Username *">
                  <input
                    name="username"
                    required
                    defaultValue={currentAgent?.username}
                    className={inputClass}
                    placeholder="Username for login"
                  />
                </Field>
                <Field label="Phone Number">
                  <div className="flex gap-2">
                    <input
                      name="phone"
                      defaultValue={currentAgent?.phone}
                      className={inputClass}
                      placeholder="Phone"
                    />
                    <input
                      name="phoneExt"
                      defaultValue={currentAgent?.phoneExt}
                      className={`${inputClass} w-20`}
                      placeholder="Ext"
                    />
                  </div>
                </Field>
                <Field label="Mobile Number">
                  <input
                    name="mobile"
                    defaultValue={currentAgent?.mobile}
                    className={inputClass}
                    placeholder="Mobile"
                  />
                </Field>
              </div>

              <div className="border-t border-line pt-4">
                <h3 className="mb-3 text-sm font-semibold text-ink-700">
                  Authentication
                </h3>
                <Field
                  label={
                    editing === "new"
                      ? "Custom password (optional)"
                      : "New Password (leave blank to keep current)"
                  }
                >
                  <input
                    name="password"
                    type="password"
                    minLength={8}
                    autoComplete="new-password"
                    className={inputClass}
                    placeholder={
                      editing === "new"
                        ? `Leave blank to use default: ${DEFAULT_AGENT_PASSWORD}`
                        : "Leave blank to keep current"
                    }
                  />
                  {editing === "new" ? (
                    <p className="mt-1 text-xs text-ink-500">
                      Default password:{" "}
                      <code className="rounded bg-paper px-1 py-0.5">
                        {DEFAULT_AGENT_PASSWORD}
                      </code>
                      . The agent can change it later.
                    </p>
                  ) : null}
                </Field>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="changePasswd"
                    defaultChecked={
                      editing === "new" ? true : currentAgent?.changePasswd
                    }
                    className="h-4 w-4 rounded border-line"
                  />
                  <span>Require password change on next login</span>
                </label>
              </div>

              <div className="border-t border-line pt-4">
                <h3 className="mb-3 text-sm font-semibold text-ink-700">
                  Status &amp; Settings
                </h3>
                <div className="space-y-2">
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="islocked"
                      defaultChecked={
                        currentAgent ? !currentAgent.isactive : false
                      }
                      className="h-4 w-4 rounded border-line"
                    />
                    <span>
                      <strong>Locked</strong> — Agent cannot log in; hidden from
                      assignments and email alerts
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="isvisible"
                      defaultChecked={currentAgent?.isvisible ?? true}
                      className="h-4 w-4 rounded border-line"
                    />
                    <span>
                      <strong>Visible to other agents</strong> — Agent can be
                      seen in the staff directory
                    </span>
                  </label>
                  {currentAgent && isElevatedAgent(currentAgent) && (
                    <div className="rounded-lg border border-purple-200 bg-purple-50 px-3 py-2 text-xs text-purple-800 dark:border-purple-900/50 dark:bg-purple-950/30 dark:text-purple-300">
                      This administrator account can only be managed by a super
                      administrator.
                    </div>
                  )}
                  <p className="text-xs text-ink-500">
                    Agent accounts are created here. Administrator accounts are
                    managed by a super administrator.
                  </p>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="assignedOnly"
                      defaultChecked={currentAgent?.assignedOnly}
                      className="h-4 w-4 rounded border-line"
                    />
                    <span>
                      <strong>
                        Limit ticket access to ONLY assigned tickets
                      </strong>
                    </span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      name="onvacation"
                      defaultChecked={currentAgent?.onvacation}
                      className="h-4 w-4 rounded border-line"
                    />
                    <span>
                      <strong>Vacation Mode</strong> — Agent is temporarily on
                      vacation
                    </span>
                  </label>
                </div>
              </div>

              <div className="border-t border-line pt-4">
                <h3 className="mb-2 text-sm font-semibold text-ink-700">
                  Internal Notes
                </h3>
                <p className="mb-2 text-xs text-ink-500">
                  Be liberal — these notes are internal only.
                </p>
                <textarea
                  name="notes"
                  defaultValue={currentAgent?.notes}
                  rows={4}
                  className={inputClass}
                  placeholder="Internal notes about this agent…"
                />
              </div>
            </div>

            {/* ── Access Tab ── */}
            <div className={activeTab === "access" ? "space-y-6" : "hidden"}>
              <div>
                <h3 className="mb-1 text-sm font-semibold text-ink-700">
                  Primary Department
                </h3>
                <p className="mb-3 text-xs text-ink-500">
                  The department the agent belongs to and their effective role
                  within it.
                </p>
                <div className="flex flex-wrap gap-3">
                  <Field label="Primary Department *">
                    <Select
                      value={primaryDeptId || "__none__"}
                      onValueChange={(value) =>
                        setPrimaryDeptId(value === "__none__" ? "" : value)
                      }
                    >
                      <SelectTrigger className={`${inputClass} w-56`}>
                        <SelectValue placeholder="— Select Department —" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Select Department —</SelectItem>
                        {options.departments.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Primary Role *">
                    <Select
                      value={primaryRoleId || "__none__"}
                      onValueChange={(value) =>
                        setPrimaryRoleId(value === "__none__" ? "" : value)
                      }
                    >
                      <SelectTrigger className={`${inputClass} w-48`}>
                        <SelectValue placeholder="— Select Role —" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Select Role —</SelectItem>
                        {options.roles.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                </div>
                <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="usePrimaryRole"
                    defaultChecked={currentAgent?.usePrimaryRoleOnAssignment}
                    className="h-4 w-4 rounded border-line"
                  />
                  <span>Fall back to primary role on ticket assignments</span>
                </label>
              </div>

              <div>
                <h3 className="mb-1 text-sm font-semibold text-ink-700">
                  Extended Access
                </h3>
                <p className="mb-3 text-xs text-ink-500">
                  Grant the agent access to additional departments with specific
                  roles.
                </p>

                {deptAccess.length > 0 && (
                  <Table className="mb-3 w-full text-sm">
                    <TableHeader className="bg-paper">
                      <TableRow>
                        <TableCell variant="header" className="px-3 py-2 text-left font-medium text-ink-600">
                          Department
                        </TableCell>
                        <TableCell variant="header" className="px-3 py-2 text-left font-medium text-ink-600">
                          Role
                        </TableCell>
                        <TableCell variant="header" className="px-3 py-2 text-left font-medium text-ink-600">
                          Alerts
                        </TableCell>
                        <TableCell variant="header" className="px-3 py-2" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {deptAccess.map((da) => (
                        <TableRow key={da.deptId} className="border-t border-line">
                          <TableCell className="px-3 py-2">{da.deptName}</TableCell>
                          <TableCell className="px-3 py-2">
                            <Select
                              value={da.roleId}
                              onValueChange={(value) =>
                                setDeptAccess((prev) =>
                                  prev.map((x) =>
                                    x.deptId === da.deptId
                                      ? {
                                          ...x,
                                          roleId: value,
                                          roleName:
                                            options.roles.find(
                                              (r) => r.id === value,
                                            )?.name || "",
                                        }
                                      : x,
                                  ),
                                )
                              }
                            >
                              <SelectTrigger className="rounded-lg border border-line px-2 py-1 text-sm">
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                {options.roles.map((r) => (
                                  <SelectItem key={r.id} value={r.id}>
                                    {r.name}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          </TableCell>
                          <TableCell className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={da.alerts}
                              onChange={(e) =>
                                setDeptAccess((prev) =>
                                  prev.map((x) =>
                                    x.deptId === da.deptId
                                      ? { ...x, alerts: e.target.checked }
                                      : x,
                                  ),
                                )
                              }
                              className="h-4 w-4 rounded border-line"
                            />
                          </TableCell>
                          <TableCell className="px-3 py-2">
                            <Button variant="ghost"
                              type="button"
                              onClick={() => removeDeptAccess(da.deptId)}
                              className="text-rose-600 hover:text-rose-800"
                            >
                              ✕
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                <div className="flex flex-wrap items-end gap-2">
                  <Field label="Add Department">
                    <Select
                      value={addAccessDept || "__none__"}
                      onValueChange={(value) => setAddAccessDept(value === "__none__" ? "" : value)}
                    >
                      <SelectTrigger className={`${inputClass} w-48`}>
                        <SelectValue placeholder="— Select Department —" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Select Department —</SelectItem>
                        {availableAccessDepts.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Field label="Role">
                    <Select
                      value={addAccessRole || "__none__"}
                      onValueChange={(value) => setAddAccessRole(value === "__none__" ? "" : value)}
                    >
                      <SelectTrigger className={`${inputClass} w-40`}>
                        <SelectValue placeholder="— Select Role —" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Select Role —</SelectItem>
                        {options.roles.map((r) => (
                          <SelectItem key={r.id} value={r.id}>
                            {r.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Button variant="outline"
                    type="button"
                    className={btnGhost}
                    onClick={addDeptAccess}
                    disabled={!addAccessDept || !addAccessRole}
                  >
                    + Add
                  </Button>
                </div>
              </div>
            </div>

            {/* ── Permissions Tab ── */}
            <div
              className={activeTab === "permissions" ? "space-y-4" : "hidden"}
            >
              <div className="rounded-xl border border-line bg-paper px-4 py-3 text-sm text-ink-700">
                Permissions are granted by the agent’s primary role and any
                department specific roles. Change those assignments in the
                Access tab.
              </div>
              <div className="rounded-xl border border-line p-4">
                <p className="text-sm text-ink-500">Primary role</p>
                <p className="mt-1 font-semibold">
                  {currentAgent?.roleName || "Select a primary role in Access"}
                </p>
                <Link
                  to="/scp/admin/roles"
                  className="mt-3 inline-block text-sm font-medium text-brand-700 hover:underline"
                >
                  Manage roles and permissions →
                </Link>
              </div>
              {deptAccess.length > 0 && (
                <div className="rounded-xl border border-line p-4">
                  <h3 className="mb-2 text-sm font-semibold">
                    Department roles
                  </h3>
                  <ul className="space-y-1 text-sm">
                    {deptAccess.map((access) => (
                      <li key={access.deptId}>
                        {access.deptName}:{" "}
                        <span className="font-medium">{access.roleName}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>

            {/* ── Teams Tab ── */}
            <div className={activeTab === "teams" ? "space-y-4" : "hidden"}>
              <div>
                <h3 className="mb-1 text-sm font-semibold text-ink-700">
                  Assigned Teams
                </h3>
                <p className="mb-3 text-xs text-ink-500">
                  Agent has access to tickets assigned to any team they belong
                  to regardless of the ticket's department.
                </p>

                {teamMemberships.length > 0 && (
                  <Table className="mb-3 w-full text-sm">
                    <TableHeader className="bg-paper">
                      <TableRow>
                        <TableCell variant="header" className="px-3 py-2 text-left font-medium text-ink-600">
                          Team
                        </TableCell>
                        <TableCell variant="header" className="px-3 py-2 text-left font-medium text-ink-600">
                          Alerts
                        </TableCell>
                        <TableCell variant="header" className="px-3 py-2" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {teamMemberships.map((tm) => (
                        <TableRow key={tm.teamId} className="border-t border-line">
                          <TableCell className="px-3 py-2">{tm.teamName}</TableCell>
                          <TableCell className="px-3 py-2">
                            <input
                              type="checkbox"
                              checked={tm.alerts}
                              onChange={(e) =>
                                setTeamMemberships((prev) =>
                                  prev.map((x) =>
                                    x.teamId === tm.teamId
                                      ? { ...x, alerts: e.target.checked }
                                      : x,
                                  ),
                                )
                              }
                              className="h-4 w-4 rounded border-line"
                            />
                          </TableCell>
                          <TableCell className="px-3 py-2">
                            <Button variant="ghost"
                              type="button"
                              onClick={() => removeTeam(tm.teamId)}
                              className="text-rose-600 hover:text-rose-800"
                            >
                              ✕
                            </Button>
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}

                <div className="flex items-end gap-2">
                  <Field label="Add Team">
                    <Select
                      value={addTeamId || "__none__"}
                      onValueChange={(value) => setAddTeamId(value === "__none__" ? "" : value)}
                    >
                      <SelectTrigger className={`${inputClass} w-48`}>
                        <SelectValue placeholder="— Select Team —" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Select Team —</SelectItem>
                        {availableTeams.map((t) => (
                          <SelectItem key={t.id} value={t.id}>
                            {t.name}
                            {!t.active ? " (inactive)" : ""}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                  <Button variant="outline"
                    type="button"
                    className={btnGhost}
                    onClick={addTeam}
                    disabled={!addTeamId}
                  >
                    + Add
                  </Button>
                </div>

                {options.teams.length === 0 && (
                  <p className="mt-2 text-sm text-ink-400">
                    No teams exist yet. Create a team first.
                  </p>
                )}
              </div>
            </div>

            {/* Form actions */}
            <div className="mt-6 flex flex-wrap items-center gap-3 border-t border-line pt-4">
              {currentAgent ? (
                currentAgent.canDelete === false || currentAgent.inUse === true ? (
                  <span
                    className="mr-auto px-2 text-xs text-ink-400"
                    title={(currentAgent.ticketCount || 0) > 0 ? `In use by ${currentAgent.ticketCount} ticket(s)` : 'In use'}
                  >
                    In use
                  </span>
                ) : (
                  <Button variant="ghost" size="icon"
                    type="button"
                    title="Delete agent"
                    aria-label={`Delete agent ${currentAgent.name}`}
                    className="mr-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-rose-600 transition-colors hover:bg-rose-50 hover:text-rose-800"
                    onClick={() => void onDelete(currentAgent)}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )
              ) : null}
              <Button variant="outline"
                type="button"
                className={btnGhost}
                disabled={saving}
                onClick={() => {
                  setEditing(null);
                  setFormError("");
                }}
              >
                Cancel
              </Button>
              <Button variant="default" type="submit" className={btnPrimary} disabled={saving}>
                {saving
                  ? "Saving…"
                  : editing === "new"
                    ? "Create Agent"
                    : "Save Changes"}
              </Button>
            </div>
          </form>
        )}
      </FormModal>

      {/* Loading state */}
      {loading && (
        <Card>
          <p className="py-4 text-center text-sm text-ink-500">
            Loading agents…
          </p>
        </Card>
      )}

      {/* Agents table */}
      {!loading && (
        <Card className="overflow-hidden p-0">
          <Table className="w-full min-w-[50rem] text-sm">
            <TableHeader className="border-b border-line bg-paper text-ink-600">
              <TableRow>
                <TableCell variant="header" className="w-10 px-4 py-3 text-center">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-line"
                    checked={
                      paginated.length > 0 &&
                      paginated.every((a) => selected.has(a.id))
                    }
                    onChange={(e) =>
                      e.target.checked ? selectAll() : selectNone()
                    }
                  />
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  {colHeader("name", "Name")}
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  {colHeader("username", "Username")}
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  {colHeader("status", "Status")}
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  {colHeader("dept", "Department")}
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  {colHeader("created", "Created")}
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  {colHeader("login", "Last Login")}
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-left">
                  Action
                </TableCell>
              </TableRow>
            </TableHeader>
            <TableBody>
              {paginated.length === 0 && (
                <TableRow>
                  <TableCell colSpan={8} className="py-8 text-center text-ink-400">
                    No agents found.
                  </TableCell>
                </TableRow>
              )}
              {paginated.map((agent) => {
                const canManage = isSuperAdmin || !isElevatedAgent(agent);
                return (
                  <TableRow
                    key={agent.id}
                    className={`border-t border-line hover:bg-paper/50 ${selected.has(agent.id) ? "bg-brand-50" : ""}`}
                  >
                    <TableCell className="px-4 py-3 text-center">
                      <input
                        type="checkbox"
                        className="h-4 w-4 rounded border-line"
                        disabled={!canManage}
                        checked={selected.has(agent.id)}
                        onChange={() => toggleSelect(agent.id)}
                        title={
                          canManage
                            ? undefined
                            : "Only a super administrator can manage administrator accounts"
                        }
                      />
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      <Button variant="ghost"
                        type="button"
                        className={`font-medium ${canManage ? "text-brand-700 hover:underline" : "cursor-default text-ink-700"}`}
                        onClick={() => {
                          if (canManage) openEdit(agent);
                        }}
                      >
                        {agent.name}
                      </Button>
                      {isElevatedAgent(agent) && (
                        <span className="ml-1 rounded bg-purple-100 px-1.5 py-0.5 text-xs text-purple-700">
                          {agent.role === "superadmin"
                            ? "super admin"
                            : "admin"}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-ink-600">
                      {agent.username}
                    </TableCell>
                    <TableCell className="px-4 py-3">
                      {agent.isactive ? (
                        <span className="text-green-700">
                          Active
                          {agent.onvacation && (
                            <em className="ml-1 text-ink-400">(vacation)</em>
                          )}
                        </span>
                      ) : (
                        <span className="font-semibold text-rose-700">
                          Locked
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-ink-600">
                      {agent.deptName || (
                        <span className="text-ink-400">—</span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-ink-500">
                      {agent.created
                        ? new Date(agent.created).toLocaleDateString()
                        : "—"}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-ink-500">
                      {agent.lastlogin ? (
                        new Date(agent.lastlogin).toLocaleDateString()
                      ) : (
                        <span className="text-ink-400">Never</span>
                      )}
                    </TableCell>
                    <TableCell className="px-4 py-3 text-left">
                      {agent.canDelete === false || agent.inUse === true ? (
                        <span
                          className="text-xs text-ink-400"
                          title={(agent.ticketCount || 0) > 0
                            ? `In use by ${agent.ticketCount} ticket(s)`
                            : "In use"}
                        >
                          In use
                        </span>
                      ) : (
                        <Button
                          variant="ghost"
                          size="icon"
                          type="button"
                          disabled={saving || !canManage}
                          title="Delete agent"
                          aria-label={`Delete agent ${agent.name}`}
                          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-rose-600 transition-colors hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                          onClick={() => void onDelete(agent)}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>

          {/* Pagination */}
          {totalPages > 1 && (
            <div className="flex items-center justify-between border-t border-line px-4 py-3 text-sm text-ink-600">
              <span>
                {filtered.length} agents · Page {page} of {totalPages}
              </span>
              <div className="flex gap-2">
                <Button variant="outline"
                  type="button"
                  className={btnGhost}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page === 1}
                >
                  ← Prev
                </Button>
                {Array.from({ length: totalPages }, (_, i) => i + 1).map(
                  (p) => (
                    <Button variant="ghost"
                      key={p}
                      type="button"
                      onClick={() => setPage(p)}
                      className={`rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${p === page ? "bg-brand-600 text-white" : "hover:bg-paper"}`}
                    >
                      {p}
                    </Button>
                  ),
                )}
                <Button variant="outline"
                  type="button"
                  className={btnGhost}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page === totalPages}
                >
                  Next →
                </Button>
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

export function AdminStaffPage() {
  return <AdminAgentsPage />;
}

const settingTabs: {
  id: keyof Pick<SystemSettings, never> | string;
  label: string;
  keys: (keyof SystemSettings)[];
}[] = [
  {
    id: "company",
    label: "Company",
    keys: ["companyName", "website", "phone", "address"],
  },
  {
    id: "system",
    label: "System",
    keys: ["helpdeskName", "defaultDeptId", "timezone", "language", "logLevel"],
  },
  {
    id: "tickets",
    label: "Tickets",
    keys: [
      "defaultPriority",
      "maxOpenTickets",
      "autolock",
      "allowClientReopen",
      "hideCollaboratorTickets",
    ],
  },
  { id: "tasks", label: "Tasks", keys: ["tasksEnabled"] },
  { id: "agents", label: "Agents", keys: ["agentPwReset", "twoFactor"] },
  { id: "users", label: "Users", keys: ["registrationMode", "verifyEmail"] },
  { id: "kb", label: "Knowledgebase", keys: ["kbEnabled", "kbPublishedOnly"] },
  {
    id: "alerts",
    label: "Alerts",
    keys: ["alertNewTicket", "alertMessageActivity", "alertAssignment"],
  },
  {
    id: "autoresp",
    label: "Autoresponder",
    keys: ["autorespNewTicket", "autorespMessageActivity"],
  },
];

const labels: Record<string, string> = {
  companyName: "Company name",
  website: "Website",
  phone: "Phone",
  address: "Address",
  helpdeskName: "Helpdesk name",
  defaultDeptId: "Default department",
  timezone: "Default timezone",
  language: "Default language",
  logLevel: "Default log level",
  defaultPriority: "Default priority",
  maxOpenTickets: "Max open tickets per user",
  autolock: "Auto-lock tickets on view",
  tasksEnabled: "Enable tasks",
  agentPwReset: "Allow agent password reset",
  twoFactor: "Require two-factor (demo flag)",
  registrationMode: "Registration mode",
  verifyEmail: "Require email verification",
  kbEnabled: "Enable knowledgebase",
  kbPublishedOnly: "Clients see published FAQs only",
  allowClientReopen: "Allow clients to reopen closed tickets",
  hideCollaboratorTickets: "Hide tickets where the user is only a collaborator",
  alertNewTicket: "Alert staff on new tickets",
  alertMessageActivity: "Alert staff on message activity",
  alertAssignment: "Alert staff on assignment",
  autorespNewTicket: "Autorespond when a ticket is created",
  autorespMessageActivity: "Autorespond on message activity",
};

export function AdminSettingsPage() {
  const { success, error: showError } = useDialogs();
  const db = useDb();
  const [params, setParams] = useSearchParams();
  const tab = params.get("t") || "company";
  const current = settingTabs.find((t) => t.id === tab) ?? settingTabs[0];

  function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const patch: Partial<SystemSettings> = {};
    for (const key of current.keys) {
      const value = db.settings[key];
      if (typeof value === "boolean")
        (patch as Record<string, unknown>)[key] = form.get(key) === "on";
      else if (typeof value === "number")
        (patch as Record<string, unknown>)[key] = Number(form.get(key));
      else (patch as Record<string, unknown>)[key] = String(form.get(key) ?? "");
    }
    saveSettings(patch);
    if (typeof patch.hideCollaboratorTickets === "boolean") {
      void saveApiTicketVisibility(patch.hideCollaboratorTickets)
        .then(() => {
          void success({
            title: `${current.label} Settings Saved`,
            description: `Your ${current.label.toLowerCase()} settings have been saved successfully.`,
          });
        })
        .catch(async (error) => {
          await showError({
            title: `Unable to Save ${current.label} Settings`,
            description:
              error instanceof Error
                ? error.message
                : "Could not save collaborator visibility.",
          });
        });
      return;
    }
    void success({
      title: `${current.label} Settings Saved`,
      description: `Your ${current.label.toLowerCase()} settings have been saved successfully.`,
    });
  }

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Company, system, ticket, agent, user, and knowledgebase options"
      />
      <div className="mb-4 grid gap-2 sm:hidden">
        <Select
          value={current.id}
          onValueChange={(value) => setParams({ t: value })}
        >
          <SelectTrigger className={inputClass}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {settingTabs.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="mb-4 hidden gap-2 overflow-x-auto pb-1 sm:flex">
        {settingTabs.map((t) => (
          <Button variant="ghost"
            key={t.id}
            type="button"
            onClick={() => setParams({ t: t.id })}
            className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${current.id === t.id ? "bg-brand-600 text-white" : "bg-surface ring-1 ring-line"}`}
          >
            {t.label}
          </Button>
        ))}
      </div>
      {current.id === "company" ? (
        <AdminCompanySettings />
      ) : current.id === "system" ? (
        <AdminSystemSettings />
      ) : current.id === "tickets" ? (
        <AdminTicketSettings />
      ) : (
        <Card>
          <form
            key={current.id}
            onSubmit={onSave}
            className="grid gap-4 sm:grid-cols-2"
          >
            {current.keys.map((key) => {
              const value = db.settings[key];
              if (typeof value === "boolean") {
                return (
                  <Field
                    key={key}
                    label={labels[key]}
                    className="sm:col-span-2"
                  >
                    <input
                      name={key}
                      type="checkbox"
                      defaultChecked={value}
                      key={`${tab}-${key}-${String(value)}`}
                    />
                  </Field>
                );
              }
              if (key === "defaultDeptId") {
                return (
                  <Field key={key} label={labels[key]}>
                    <Select name={key} defaultValue={String(value)}>
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {db.departments.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                );
              }
              if (key === "logLevel") {
                return (
                  <Field key={key} label={labels[key]}>
                    <Select name={key} defaultValue={String(value)}>
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(
                          ["debug", "info", "warning", "error"] as LogLevel[]
                        ).map((l) => (
                          <SelectItem key={l} value={l}>
                            {l}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                );
              }
              if (key === "defaultPriority") {
                return (
                  <Field key={key} label={labels[key]}>
                    <Select name={key} defaultValue={String(value)}>
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {["low", "normal", "high", "emergency"].map((l) => (
                          <SelectItem key={l} value={l}>
                            {l}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </Field>
                );
              }
              if (key === "registrationMode") {
                return (
                  <Field key={key} label={labels[key]}>
                    <Select name={key} defaultValue={String(value)}>
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="public">Public</SelectItem>
                        <SelectItem value="closed">Closed (invite)</SelectItem>
                        <SelectItem value="disabled">Disabled</SelectItem>
                      </SelectContent>
                    </Select>
                  </Field>
                );
              }
              return (
                <Field
                  key={key}
                  label={labels[key]}
                  className={key === "address" ? "sm:col-span-2" : ""}
                >
                  <input
                    name={key}
                    type={typeof value === "number" ? "number" : "text"}
                    defaultValue={String(value)}
                    className={inputClass}
                  />
                </Field>
              );
            })}
            <div className="sm:col-span-2">
              <Button variant="default" className={btnPrimary}>Save changes</Button>
            </div>
          </form>
        </Card>
      )}
    </div>
  );
}

export function AdminEmailSettingsPage() {
  const db = useDb();
  const { success, error: showError } = useDialogs();
  function onSave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const defaultFromEmail = String(form.get("defaultFromEmail") || "").trim();
    const missingFields = findMissingFields([
      { label: "Default system email", value: defaultFromEmail },
    ]);
    if (missingFields.length > 0) {
      void showError({
        title: "Missing Mandatory Fields",
        description:
          "Please complete the following mandatory fields before saving email settings:",
        missingFields,
      });
      return;
    }
    saveSettings({
      defaultFromEmail,
      stripQuotedReply: form.get("stripQuotedReply") === "on",
      acceptAllEmails: form.get("acceptAllEmails") === "on",
    });
    void success({
      title: "Email Settings Saved",
      description: "Your email settings have been saved successfully.",
    });
  }
  return (
    <div>
      <PageHeader
        title="Email settings"
        subtitle="Defaults for outbound mail and inbound fetching."
      />
      <Card>
        <form onSubmit={onSave} noValidate className="grid gap-4">
          <Field label="Default system email">
            <input
              name="defaultFromEmail"
              defaultValue={db.settings.defaultFromEmail}
              className={inputClass}
            />
          </Field>
          <Field label="Strip quoted replies">
            <input
              name="stripQuotedReply"
              type="checkbox"
              defaultChecked={db.settings.stripQuotedReply}
            />
          </Field>
          <Field label="Accept email on unknown users">
            <input
              name="acceptAllEmails"
              type="checkbox"
              defaultChecked={db.settings.acceptAllEmails}
            />
          </Field>
          <Button variant="default" className={btnPrimary}>Save</Button>
        </form>
      </Card>
    </div>
  );
}

export function AdminAuditsPage() {
  const db = useDb();
  return (
    <div>
      <PageHeader
        title="Audit logs"
        subtitle="Who changed tickets, users, and settings."
      />
      <DataTable
        rows={db.audits as unknown as Record<string, unknown>[]}
        rowKey={(row) => String((row as unknown as Audit).id)}
        empty="No audit events yet."
        columns={[
          {
            key: "createdAt",
            label: "Time",
            render: (row) => (
              <span className="whitespace-nowrap text-sm text-ink-600">
                {formatDate((row as unknown as Audit).createdAt)}
              </span>
            ),
          },
          {
            key: "actor",
            label: "Actor",
            render: (row) => (
              <span className="font-medium">
                {(row as unknown as Audit).actorName}
              </span>
            ),
          },
          {
            key: "action",
            label: "Action",
            render: (row) => (
              <span className="text-sm text-ink-700">
                {(row as unknown as Audit).action}
              </span>
            ),
          },
          {
            key: "object",
            label: "Object",
            render: (row) => {
              const audit = row as unknown as Audit;
              return (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="rounded-full bg-paper px-2 py-0.5 text-xs uppercase text-ink-600">
                    {audit.objectType}
                  </span>
                  {audit.objectId ? (
                    <span className="text-xs text-ink-400">
                      #{audit.objectId}
                    </span>
                  ) : null}
                </div>
              );
            },
          },
          {
            key: "details",
            label: "Details",
            render: (row) => (
              <span className="text-sm text-ink-600">
                {(row as unknown as Audit).details}
              </span>
            ),
          },
        ]}
        renderCard={(row) => {
          const audit = row as unknown as Audit;
          return (
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-medium">
                  {audit.actorName} · {audit.action}
                </p>
                <span className="rounded-full bg-paper px-2 py-0.5 text-xs uppercase text-ink-600">
                  {audit.objectType}
                </span>
              </div>
              <p className="mt-1 text-sm text-ink-600">{audit.details}</p>
              <p className="mt-2 text-xs text-ink-400">
                {formatDate(audit.createdAt)}
              </p>
            </Card>
          );
        }}
      />
    </div>
  );
}

// System logs handled by AdminSystemLogsPage (ost_syslog / ost_config)
// System information handled by AdminInformationPage (ost_config / information_schema.TABLES / ost_file_chunk)

export function AdminDiagnosticPage() {
  const db = useDb();
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [sending, setSending] = useState(false);
  async function onSend(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const to = String(form.get("to"));
    setSending(true);
    setError("");
    setResult("");
    try {
      const sent = await sendMailTest(to);
      addLog({
        type: "info",
        title: "Email diagnostic",
        body: "SMTP test delivered to " + sent.to,
      });
      setResult("SMTP test email sent to " + sent.to + ".");
    } catch (err) {
      setError(err instanceof Error ? err.message : "SMTP test failed.");
    } finally {
      setSending(false);
    }
  }
  return (
    <div>
      <PageHeader
        title="Email diagnostic"
        subtitle="Send a real SMTP test message using the API server configuration."
      />
      <Card>
        <form onSubmit={onSend} className="grid gap-4">
          <Field label="Recipient">
            <input
              name="to"
              type="email"
              required
              placeholder="you@example.com"
              className={inputClass}
            />
          </Field>
          <Field label="Configured sender">
            <input
              readOnly
              value={db.settings.defaultFromEmail}
              className={inputClass}
            />
          </Field>
          <Button variant="default" disabled={sending} className={btnPrimary}>
            {sending ? "Sending…" : "Send test email"}
          </Button>
        </form>
        {result ? (
          <p className="mt-4 rounded-xl bg-brand-50 px-3 py-2 text-sm text-brand-700">
            {result}
          </p>
        ) : null}
        {error ? (
          <p className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">
            {error}
          </p>
        ) : null}
      </Card>
    </div>
  );
}

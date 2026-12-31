import { FormEvent, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Card } from "../../components/ui";
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from "../../components/ui/table";
import { useAuth } from "../../context/AuthContext";
import {
  checkApiSystemLogsAuth,
  getApiSystemLogs,
  type ApiSystemLog,
  type ApiSystemLogsAuthResponse,
  type ApiSystemLogsResponse,
} from "../../lib/api";
import { formatDate } from "../../lib/format";
import { isStaffRole, isSuperAdminRole, roleLabel } from "../../lib/roles";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Button } from "../../components/ui/button";
import { DatePicker } from "../../components/ui/date-picker";

type ActivityFilter =
  | "all"
  | "recently_viewed"
  | "viewed"
  | "edited"
  | "transfer"
  | "refer"
  | "link"
  | "merge"
  | "overdue"
  | "staff"
  | "reply"
  | "status"
  | "created"
  | "deleted"
  | "auth"
  | "admin";

type ActorFilter = "all" | "me" | "admin" | "agent";

const ACTIVITY_FILTER_OPTIONS: Array<{ value: ActivityFilter; label: string }> =
  [
    { value: "all", label: "All activities" },
    { value: "recently_viewed", label: "Recently viewed (7d)" },
    { value: "viewed", label: "Viewed" },
    { value: "edited", label: "Edited" },
    { value: "transfer", label: "Transfer" },
    { value: "refer", label: "Refer" },
    { value: "link", label: "Link / Unlink" },
    { value: "merge", label: "Merge / Unmerge" },
    { value: "overdue", label: "Overdue / Due Date / SLA" },
    { value: "staff", label: "Staff / Assignment" },
    { value: "reply", label: "Replies & Notes" },
    { value: "status", label: "Status Changes" },
    { value: "created", label: "Created" },
    { value: "deleted", label: "Deleted" },
    { value: "auth", label: "Sign-in & Security" },
    { value: "admin", label: "Admin & Settings" },
  ];

const QUICK_ACTIVITY_CHIPS: Array<{ value: ActivityFilter; label: string }> = [
  { value: "all", label: "All" },
  { value: "recently_viewed", label: "Recently Viewed" },
  { value: "viewed", label: "Viewed" },
  { value: "edited", label: "Edited" },
  { value: "transfer", label: "Transfer" },
  { value: "refer", label: "Refer" },
  { value: "link", label: "Link" },
  { value: "overdue", label: "Overdue" },
  { value: "staff", label: "Staff" },
  { value: "reply", label: "Replies & Notes" },
  { value: "status", label: "Status" },
  { value: "deleted", label: "Deleted" },
  { value: "auth", label: "Sign-in & Security" },
];

type SortColumn = "id" | "title" | "type" | "date" | "ip" | "logger";
type SortOrder = "asc" | "desc";

const LOGGER_LABELS: Record<string, string> = {
  "api.auth.login": "Sign-in",
  "api.security.rate_limit": "Security limit",
  "api.request.error": "System error",
  "api.admin.action": "Admin action",
  "audit.admin.action": "Staff activity",
  "audit.ticket.delete": "Ticket deleted",
  "audit.task.delete": "Task deleted",
  "api.ticket": "Ticket",
  "api.task": "Task",
};

function friendlyLogger(logger: string) {
  if (!logger) return "System";
  if (LOGGER_LABELS[logger]) return LOGGER_LABELS[logger];
  return logger
    .replace(/^api\./, "")
    .replace(/^audit\./, "")
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function parseLogDetails(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const text = raw.trim();
  // Format 1: pure JSON
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return parsed as Record<string, unknown>;
  } catch {
    /* not pure JSON */
  }
  // Format 2: header lines + blank line + JSON (audit.admin.action)
  const jsonStart = text.indexOf("\n{");
  if (jsonStart >= 0) {
    const header = text.slice(0, jsonStart).trim();
    const jsonText = text.slice(jsonStart + 1).trim();
    const out: Record<string, unknown> = {};
    for (const line of header.split(/\r?\n/)) {
      const m = line.match(/^([^:]+):\s*(.*)$/);
      if (m) out[m[1].trim().toLowerCase().replace(/\s+/g, "_")] = m[2].trim();
    }
    try {
      const parsed = JSON.parse(jsonText);
      if (parsed && typeof parsed === "object") Object.assign(out, parsed);
    } catch {
      /* keep header */
    }
    return Object.keys(out).length ? out : null;
  }
  // Format 3: plain header lines (e.g. audit.ticket.delete)
  const headerOut: Record<string, unknown> = {};
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^([^:]+):\s*(.*)$/);
    if (m)
      headerOut[m[1].trim().toLowerCase().replace(/\s+/g, "_")] = m[2].trim();
  }
  if (headerOut.deleted_by || headerOut.staff || headerOut.actor) {
    return headerOut;
  }
  return null;
}

function humanValue(value: unknown): string {
  if (value == null || value === "") return "—";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (Array.isArray(value))
    return value.length ? value.map(humanValue).join(", ") : "—";
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function parseAuditBody(path: string, rawBody: any): any {
  if (!rawBody || typeof rawBody !== "object") return rawBody;
  const p = (path || "").toLowerCase();
  if (
    /tickets\/[^/]+\/replies?$/.test(p) &&
    typeof rawBody.reply === "string"
  ) {
    try {
      const parsed = JSON.parse(rawBody.reply);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* keep raw body */
    }
  }
  if (/^\/?tickets$/.test(p) && typeof rawBody.ticket === "string") {
    try {
      const parsed = JSON.parse(rawBody.ticket);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* keep raw body */
    }
  }
  if ((/^\/?tasks$/.test(p) || /^\/?tasks\/[^/]+$/.test(p)) && typeof rawBody.task === "string") {
    try {
      const parsed = JSON.parse(rawBody.task);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* keep raw body */
    }
  }
  if (/tasks\/[^/]+\/messages$/.test(p) && typeof rawBody.message === "string") {
    try {
      const parsed = JSON.parse(rawBody.message);
      if (parsed && typeof parsed === "object") return parsed;
    } catch {
      /* keep raw body */
    }
  }
  return rawBody;
}

type AssignmentInfo = {
  action: "claimed" | "assigned" | "released";
  claimed: boolean;
  assignedTo: string;
  assignedToEmail: string;
  assignedBy: string;
};

function parseActorField(raw: unknown): { name: string; email: string } {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (!text) return { name: "", email: "" };
  const parenMatch = text.match(/^(.*?)\s*\(([^)]+)\)\s*$/);
  if (parenMatch) {
    const email = parenMatch[2].trim();
    return {
      name: parenMatch[1].trim(),
      email: email.includes("@") ? email : "",
    };
  }
  const angleMatch = text.match(/^(.*?)\s*<([^>]+)>\s*$/);
  if (angleMatch) {
    const email = angleMatch[2].trim();
    return {
      name: angleMatch[1].trim(),
      email: email.includes("@") ? email : "",
    };
  }
  return { name: text, email: text.includes("@") ? text : "" };
}

function isSameUserByEmail(email: string, currentUserEmail: string): boolean {
  const a = email.trim().toLowerCase();
  const b = currentUserEmail.trim().toLowerCase();
  return Boolean(a && b && a === b);
}

function formatPersonDisplay(
  name: string,
  email: string,
  currentUserEmail: string,
  options?: { capitalize?: boolean },
): string {
  const cleanName = name.trim();
  const cleanEmail = email.trim();
  if (isSameUserByEmail(cleanEmail, currentUserEmail)) {
    return options?.capitalize ? "You" : "you";
  }
  if (cleanName && cleanEmail) {
    return cleanName.toLowerCase() === cleanEmail.toLowerCase()
      ? cleanEmail
      : `${cleanName} (${cleanEmail})`;
  }
  return cleanName || cleanEmail || "";
}

function formatDetailValue(
  key: string,
  value: unknown,
  details: Record<string, unknown>,
  currentUserEmail: string,
): string {
  if (key === "claimed") return value === true ? "Yes (self-assigned)" : "No";
  if (key === "staff" || key === "actor" || key === "deleted_by") {
    const parsed = parseActorField(value);
    return (
      formatPersonDisplay(parsed.name, parsed.email, currentUserEmail, {
        capitalize: true,
      }) || humanValue(value)
    );
  }
  if (key === "assignedBy") {
    const actor = parseActorField(details.staff || details.actor || "");
    const raw = typeof value === "string" ? value.trim() : "";
    const parsed = parseActorField(raw);
    const email = parsed.email || actor.email;
    return (
      formatPersonDisplay(parsed.name || actor.name, email, currentUserEmail, {
        capitalize: true,
      }) || humanValue(value)
    );
  }
  if (key === "assignedTo") {
    const raw = typeof value === "string" ? value.trim() : "";
    const parsed = parseActorField(raw);
    const email =
      parsed.email ||
      (typeof details.assignedToEmail === "string"
        ? details.assignedToEmail.trim()
        : "");
    return (
      formatPersonDisplay(parsed.name, email, currentUserEmail, {
        capitalize: true,
      }) || humanValue(value)
    );
  }
  if (key === "referralTarget" && value && typeof value === "object") {
    const ref = value as Record<string, unknown>;
    const tType = String(ref.targetType || "").toLowerCase();
    const tName = String(ref.targetName || "");
    const tEmail = String(ref.targetEmail || "");
    if (tType === "staff") {
      return (
        formatPersonDisplay(tName, tEmail, currentUserEmail, {
          capitalize: true,
        }) || humanValue(value)
      );
    }
    return tName ? `${tName}${tType ? ` (${tType})` : ""}` : humanValue(value);
  }
  return humanValue(value);
}

function extractAssignmentInfo(
  details: Record<string, unknown>,
  body: any,
): AssignmentInfo | null {
  const actorRaw = details.staff || details.actor || details.username || "";
  const actor = parseActorField(actorRaw);
  const explicitAction = String(details.assignmentAction || "").toLowerCase();
  if (
    explicitAction === "claimed" ||
    explicitAction === "assigned" ||
    explicitAction === "released"
  ) {
    const claimed = explicitAction === "claimed" || details.claimed === true;
    return {
      action: explicitAction,
      claimed,
      assignedTo: String(
        details.assignedTo || (claimed ? actor.name : "") || "",
      ).trim(),
      assignedToEmail: String(
        details.assignedToEmail || (claimed ? actor.email : "") || "",
      ).trim(),
      assignedBy: String(
        details.assignedBy || actor.name || actor.email || "",
      ).trim(),
    };
  }
  if (body && typeof body === "object") {
    const reqEmail =
      typeof body.assigneeEmail === "string" ? body.assigneeEmail.trim() : "";
    const hasDeptTransfer = Boolean(body.department || body.deptId);
    if (reqEmail) {
      const claimed = Boolean(
        actor.email && actor.email.toLowerCase() === reqEmail.toLowerCase(),
      );
      return {
        action: claimed ? "claimed" : "assigned",
        claimed,
        assignedTo: claimed ? actor.name || reqEmail : reqEmail,
        assignedToEmail: reqEmail,
        assignedBy: actor.name || actor.email,
      };
    }
    if ("assigneeEmail" in body && reqEmail === "" && !hasDeptTransfer) {
      return {
        action: "released",
        claimed: false,
        assignedTo: "",
        assignedToEmail: "",
        assignedBy: actor.name || actor.email,
      };
    }
  }
  return null;
}

function actionFromMethodPath(
  method: string,
  path: string,
  body: any,
  assignment?: AssignmentInfo | null,
) {
  const m = (method || "").toUpperCase();
  const p = (path || "").toLowerCase().replace(/^\/+/, "");
  const b = parseAuditBody(p, body);
  const has = (k: string) =>
    b && typeof b === "object" && b[k] != null && b[k] !== "";
  if (p.includes("/login"))
    return {
      what: "Signed in / tried to sign in",
      reason: "A user submitted the sign-in form.",
    };
  if (p.includes("/logout"))
    return { what: "Signed out", reason: "The user chose to sign out." };
  if (p.includes("/password"))
    return {
      what: "Changed a password",
      reason: "A password change was requested.",
    };

  // Ticket reads & actions
  if (m === "GET" && /^tickets\/[^/]+\/staff$/.test(p))
    return {
      what: "Viewed ticket",
      reason:
        "A staff member viewed this ticket (no edits made by this action). Any edits appear as separate entries.",
    };
  if (m === "GET" && /^tickets\/[^/]+$/.test(p) && !/^tickets\/queues$/.test(p))
    return {
      what: "Viewed ticket",
      reason: "A user viewed this ticket (no edits made by this action).",
    };
  if (m === "POST" && /^tickets\/queues\/[^/]+\/tickets$/.test(p))
    return {
      what: "Viewed a ticket queue",
      reason: "A staff member opened a ticket list/queue to review tickets.",
    };
  if (
    m === "POST" &&
    (p === "tickets/search" || p === "tickets/advanced-search")
  )
    return {
      what: "Searched tickets",
      reason: "A staff member ran a ticket search.",
    };
  if (m === "POST" && p === "tickets/search/saved")
    return {
      what: "Saved a ticket search",
      reason: "A staff member saved a ticket search filter.",
    };
  if (
    (m === "PUT" || m === "PATCH") &&
    /^tickets\/search\/saved\/[^/]+$/.test(p)
  )
    return {
      what: "Updated a saved ticket search",
      reason: "A staff member edited a saved ticket search.",
    };
  if (m === "DELETE" && /^tickets\/search\/saved\/[^/]+$/.test(p))
    return {
      what: "Deleted a saved ticket search",
      reason: "A staff member removed a saved ticket search.",
    };
  if ((m === "PUT" || m === "PATCH") && p === "tickets/search/settings")
    return {
      what: "Updated ticket search settings",
      reason: "A staff member changed ticket search preferences.",
    };
  if (m === "POST" && p === "tickets") {
    if (assignment?.action === "claimed")
      return {
        what: "Created & claimed a ticket",
        reason:
          "A staff member created a ticket and claimed (self-assigned) it.",
      };
    if (assignment?.action === "assigned")
      return {
        what: "Created & assigned a ticket",
        reason: "A staff member created a ticket and assigned it to an agent.",
      };
    return {
      what: "Created a ticket",
      reason: "A new support ticket was submitted/created.",
    };
  }
  if (m === "POST" && /^tickets\/[^/]+\/lock$/.test(p))
    return {
      what: "Viewed ticket",
      reason:
        "A staff member opened this ticket to view it (no edits made by this action). Any edits appear as separate entries.",
    };
  if (m === "DELETE" && /^tickets\/[^/]+\/lock$/.test(p))
    return {
      what: "Left ticket",
      reason:
        "A staff member left this ticket page (no edits made by this action).",
    };
  if (m === "POST" && /^tickets\/[^/]+\/replies?$/.test(p)) {
    const isNote =
      b?.internal === true ||
      b?.kind === "note" ||
      b?.type === "note" ||
      b?.isNote === true;
    if (isNote)
      return {
        what: "Added an internal note",
        reason: "A staff member added an internal note to a ticket.",
      };
    return {
      what: "Replied to a ticket",
      reason: "A staff member or user posted a reply on a ticket.",
    };
  }
  if (m === "POST" && /^tickets\/[^/]+\/notes?$/.test(p))
    return {
      what: "Added an internal note",
      reason: "A staff member added an internal note to a ticket.",
    };
  if (m === "POST" && /^tickets\/[^/]+\/merge$/.test(p))
    return {
      what: "Merged a ticket",
      reason: "A staff member merged another ticket into this ticket.",
    };
  if (m === "POST" && /^tickets\/[^/]+\/unmerge$/.test(p))
    return {
      what: "Unmerged a ticket",
      reason: "A staff member unmerged a previously merged ticket.",
    };
  if (m === "POST" && /^tickets\/[^/]+\/link$/.test(p))
    return {
      what: "Linked tickets",
      reason: "A staff member linked another ticket to this ticket.",
    };
  if (m === "POST" && /^tickets\/[^/]+\/unlink$/.test(p))
    return {
      what: "Unlinked tickets",
      reason: "A staff member unlinked a ticket from this ticket.",
    };
  if (m === "POST" && /^tickets\/[^/]+\/refer$/.test(p))
    return {
      what: "Referred a ticket",
      reason:
        "A staff member referred this ticket to another staff member, team, or department.",
    };
  if (
    (m === "PATCH" || m === "PUT") &&
    /^tickets\/[^/]+\/messages\/[^/]+$/.test(p)
  )
    return {
      what: "Edited a ticket message",
      reason: "A staff member edited a thread message on a ticket.",
    };
  if (m === "POST" && /^tickets\/[^/]+\/ban-email$/.test(p))
    return {
      what: "Banned requester email",
      reason: "A staff member banned the email address on a ticket.",
    };
  if (
    (m === "PUT" || m === "PATCH") &&
    /^tickets\/[^/]+\/collaborators$/.test(p)
  )
    return {
      what: "Updated ticket collaborators",
      reason: "A staff member changed the collaborators on a ticket.",
    };
  if ((m === "PATCH" || m === "PUT") && /^tickets\/[^/]+\/branch$/.test(p))
    return {
      what: "Updated ticket branch",
      reason: "A staff member changed the branch assigned to a ticket.",
    };
  if (
    (m === "PATCH" || m === "PUT") &&
    /tickets\//.test(p) &&
    p.includes("/assign")
  )
    return {
      what: "Assigned a ticket",
      reason: "A staff member assigned the ticket to an agent/team.",
    };
  if ((m === "PATCH" || m === "PUT") && /^tickets\/[^/]+$/.test(p)) {
    const hasOverdue = b && typeof b === "object" && "overdue" in b;
    if (hasOverdue) {
      return b.overdue
        ? {
            what: "Marked ticket as overdue",
            reason: "A staff member manually marked this ticket as overdue.",
          }
        : {
            what: "Cleared ticket overdue status",
            reason: "A staff member cleared the overdue flag on this ticket.",
          };
    }
    if (has("department") || has("deptId"))
      return {
        what: "Transferred a ticket",
        reason: "A staff member transferred the ticket to another department.",
      };
    if (assignment?.action === "claimed")
      return {
        what: "Claimed a ticket",
        reason: "A staff member claimed (self-assigned) this ticket.",
      };
    if (assignment?.action === "assigned")
      return {
        what: "Assigned a ticket",
        reason: "A staff member assigned this ticket to an agent.",
      };
    if (
      has("assigneeEmail") ||
      has("assigneeId") ||
      has("staffId") ||
      has("teamId")
    )
      return {
        what: "Assigned/updated a ticket",
        reason: "A staff member changed who the ticket is assigned to.",
      };
    if (assignment?.action === "released")
      return {
        what: "Released (unassigned) a ticket",
        reason: "A staff member removed the assignee from this ticket.",
      };
    if (has("status") || has("statusId"))
      return {
        what: "Updated ticket status",
        reason: "A staff member changed the ticket status.",
      };
    if (has("priority"))
      return {
        what: "Updated ticket priority",
        reason: "A staff member changed the ticket priority.",
      };
    if (has("slaId"))
      return {
        what: "Updated ticket SLA plan",
        reason: "A staff member changed the SLA plan on a ticket.",
      };
    if (has("dueAt") || has("duedate"))
      return {
        what: "Updated ticket due date",
        reason: "A staff member changed the due date on a ticket.",
      };
    if (has("topicId") || has("topic"))
      return {
        what: "Updated ticket help topic",
        reason: "A staff member changed the help topic on a ticket.",
      };
    return {
      what: "Updated a ticket",
      reason: "A staff member edited ticket details.",
    };
  }
  if (m === "DELETE" && /^tickets\/[^/]+$/.test(p))
    return {
      what: "Deleted a ticket",
      reason: "A staff member deleted a ticket.",
    };

  // Admin routes
  if (p.includes("admin/organizations")) {
    if (m === "POST")
      return {
        what: "Created an organization",
        reason: "A staff member added a new organization.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated an organization",
        reason: "A staff member edited organization details.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted an organization",
        reason: "A staff member removed an organization.",
      };
  }
  if (p.includes("admin/agents")) {
    if (p.includes("/set-password"))
      return {
        what: "Reset an agent password",
        reason: "An administrator changed an agent account password.",
      };
    if (p.includes("/mass-action"))
      return {
        what: "Ran bulk action on agents",
        reason: "An administrator updated multiple agent accounts at once.",
      };
    if (m === "POST")
      return {
        what: "Created an agent account",
        reason: "An administrator created a new agent/staff account.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated an agent account",
        reason: "An administrator changed an agent/staff account.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted an agent account",
        reason: "An administrator removed an agent/staff account.",
      };
  }
  if (p.includes("admin/departments")) {
    if (m === "POST")
      return {
        what: "Created a department",
        reason: "An administrator added a new department.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a department",
        reason: "An administrator edited department settings.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a department",
        reason: "An administrator removed a department.",
      };
  }
  if (p.includes("admin/sla-plans")) {
    if (m === "POST")
      return {
        what: "Created an SLA plan",
        reason: "An administrator added a new SLA plan.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated an SLA plan",
        reason: "An administrator edited an SLA plan.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted an SLA plan",
        reason: "An administrator removed an SLA plan.",
      };
  }
  if (p.includes("admin/schedules")) {
    if (p.includes("/clone"))
      return {
        what: "Cloned a schedule",
        reason: "An administrator duplicated a business schedule.",
      };
    if (p.includes("/default/"))
      return {
        what: "Changed default schedule",
        reason: "An administrator changed the default schedule.",
      };
    if (m === "POST")
      return {
        what: "Created a schedule",
        reason: "An administrator added a new business schedule.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a schedule",
        reason: "An administrator edited a business schedule.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a schedule",
        reason: "An administrator removed a business schedule.",
      };
  }
  if (p.includes("admin/directory-users")) {
    if (p.includes("/mass-action"))
      return {
        what: "Ran bulk action on users",
        reason: "An administrator updated multiple client accounts.",
      };
    if (m === "POST")
      return {
        what: "Created a user account",
        reason: "An administrator created a new user account.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a user account",
        reason: "An administrator edited a user account.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a user account",
        reason: "An administrator removed a user account.",
      };
  }
  if (p.includes("admin/users/verification"))
    return {
      what: "Updated user verification status",
      reason: "An administrator approved or rejected a user registration.",
    };
  if (p.includes("admin/roles")) {
    if (m === "POST")
      return {
        what: "Created/updated a role",
        reason: "An administrator modified roles.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a role",
        reason: "An administrator edited a role.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a role",
        reason: "An administrator removed a role.",
      };
  }
  if (p.includes("admin/teams")) {
    if (m === "POST")
      return {
        what: "Created/updated a team",
        reason: "An administrator modified teams.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a team",
        reason: "An administrator edited a team.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a team",
        reason: "An administrator removed a team.",
      };
  }
  if (p.includes("admin/ticket-statuses")) {
    if (m === "POST")
      return {
        what: "Created a ticket status",
        reason: "An administrator modified ticket statuses.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a ticket status",
        reason: "An administrator edited a ticket status.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a ticket status",
        reason: "An administrator removed a ticket status.",
      };
  }
  if (p.includes("admin/filters")) {
    if (m === "POST")
      return {
        what: "Created a ticket filter",
        reason: "An administrator modified ticket filters.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a ticket filter",
        reason: "An administrator edited a ticket filter.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a ticket filter",
        reason: "An administrator removed a ticket filter.",
      };
  }
  if (p.includes("admin/forms")) {
    if (m === "POST")
      return {
        what: "Created a custom form",
        reason: "An administrator modified custom forms.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a custom form",
        reason: "An administrator edited a custom form.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a custom form",
        reason: "An administrator removed a custom form.",
      };
  }
  if (p.includes("admin/lists")) {
    if (m === "POST")
      return {
        what: "Updated a custom list",
        reason: "An administrator added or modified list items.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a custom list",
        reason: "An administrator edited a custom list.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a custom list item",
        reason: "An administrator removed a custom list or item.",
      };
  }
  if (p.includes("admin/faq-categories") || p.includes("admin/faq-articles")) {
    const item = p.includes("categories")
      ? "an FAQ category"
      : "an FAQ article";
    if (m === "POST")
      return {
        what: `Created ${item}`,
        reason: `A staff member added ${item}.`,
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: `Updated ${item}`,
        reason: `A staff member edited ${item}.`,
      };
    if (m === "DELETE")
      return {
        what: `Deleted ${item}`,
        reason: `A staff member removed ${item}.`,
      };
  }
  if (
    p.includes("admin/system-settings") ||
    p.includes("admin/ticket-settings") ||
    p.includes("admin/company") ||
    p === "app-state"
  ) {
    return {
      what: "Updated system settings",
      reason: "An administrator changed help desk configuration.",
    };
  }
  if (p.includes("admin/mail-test"))
    return {
      what: "Sent a test email",
      reason: "An administrator triggered an SMTP test email.",
    };

  // Task routes
  if (p.startsWith("tasks")) {
    if (m === "GET" && /^tasks\/[^/]+$/.test(p) && p !== "tasks/options")
      return {
        what: "Viewed a task",
        reason: "A staff member opened this task to view it (no edits made).",
      };
    if (p.endsWith("/close"))
      return {
        what: "Closed a task",
        reason: "A staff member marked a task as closed.",
      };
    if (p.endsWith("/reopen"))
      return {
        what: "Reopened a task",
        reason: "A staff member reopened a task.",
      };
    if (p.endsWith("/messages")) {
      const isNote =
        body?.internal === true ||
        body?.kind === "note" ||
        body?.type === "note" ||
        body?.isNote === true;
      return {
        what: isNote ? "Added an internal task note" : "Posted a task update",
        reason: isNote
          ? "A staff member added an internal note to a task."
          : "A staff member posted an update on a task.",
      };
    }
    if (p.endsWith("/collaborators"))
      return {
        what: "Updated task collaborators",
        reason: "A staff member changed collaborators on a task.",
      };
    if (m === "POST") {
      if (assignment?.action === "claimed")
        return {
          what: "Created & claimed a task",
          reason: "A staff member created a new task and claimed it.",
        };
      if (assignment?.action === "assigned")
        return {
          what: "Created & assigned a task",
          reason: "A staff member created a new task and assigned it.",
        };
      return {
        what: "Created a task",
        reason: "A staff member created a new task.",
      };
    }
    if (m === "PUT" || m === "PATCH") {
      if (body?.deptId || body?.departmentId)
        return {
          what: "Transferred a task",
          reason: "A staff member transferred a task to another department.",
        };
      if (assignment?.action === "claimed")
        return {
          what: "Claimed a task",
          reason: "A staff member claimed (self-assigned) a task.",
        };
      if (assignment?.action === "assigned")
        return {
          what: "Assigned a task",
          reason: "A staff member assigned a task to an agent or team.",
        };
      if (assignment?.action === "released")
        return {
          what: "Released a task",
          reason: "A staff member unassigned a task.",
        };
      if (body?.status === "closed")
        return {
          what: "Closed a task",
          reason: "A staff member closed a task.",
        };
      if (body?.status === "open")
        return {
          what: "Reopened a task",
          reason: "A staff member reopened a task.",
        };
      return {
        what: "Updated a task",
        reason: "A staff member changed task details.",
      };
    }
    if (m === "DELETE")
      return {
        what: "Deleted a task",
        reason: "A staff member deleted a task.",
      };
  }

  // Canned responses
  if (p.startsWith("canned-responses")) {
    if (m === "POST")
      return {
        what: "Created a canned response",
        reason: "A staff member created a new canned response.",
      };
    if (m === "PUT" || m === "PATCH")
      return {
        what: "Updated a canned response",
        reason: "A staff member edited a canned response.",
      };
    if (m === "DELETE")
      return {
        what: "Deleted a canned response",
        reason: "A staff member deleted a canned response.",
      };
  }

  // Staff / Auth actions
  if (m === "POST" && p === "staff/login")
    return { what: "Signed in", reason: "A staff member signed in to the help desk." };
  if (m === "POST" && (p === "staff/logout" || p === "auth/logout"))
    return { what: "Signed out", reason: "A staff member signed out." };
  if (m === "POST" && p === "auth/logout-all")
    return {
      what: "Signed out of all sessions",
      reason: "A staff member revoked all active sessions.",
    };
  if (m === "DELETE" && /^auth\/sessions\/[^/]+$/.test(p))
    return {
      what: "Revoked a session",
      reason: "A staff member revoked an active sign-in session.",
    };
  if (m === "PATCH" && p === "staff/profile")
    return {
      what: "Updated profile",
      reason: "A staff member updated their profile information.",
    };
  if (m === "PATCH" && p === "staff/password")
    return {
      what: "Changed password",
      reason: "A staff member changed their account password.",
    };

  if (m === "GET")
    return {
      what: "Viewed information",
      reason: "A staff member opened/viewed this page or record.",
    };
  if (m === "POST")
    return {
      what: "Submitted an action",
      reason: "A staff member submitted a new item or action.",
    };
  if (m === "PUT" || m === "PATCH")
    return {
      what: "Updated a record",
      reason: "A staff member changed existing information.",
    };
  if (m === "DELETE")
    return {
      what: "Deleted a record",
      reason: "A staff member removed an item.",
    };
  return {
    what: "System activity",
    reason: "An action was recorded by the system.",
  };
}

function friendlyTitle(log: ApiSystemLog, currentUserEmail = "") {
  const details = parseLogDetails(log.log) || {};
  const msg = typeof details.message === "string" ? details.message : "";
  const title = log.title || "";
  const method = String(details.method || "");
  const path = String(details.path || "");
  const body: any = parseAuditBody(path, details.body);
  const params =
    details.params && typeof details.params === "object"
      ? (details.params as Record<string, any>)
      : {};
  const p = path.toLowerCase().replace(/^\/+/, "");

  if (log.logger === "audit.task.delete") {
    const actor = parseActorField(
      details.deleted_by || details.staff || details.actor || "",
    );
    const who = formatPersonDisplay(actor.name, actor.email, currentUserEmail, {
      capitalize: true,
    });
    const taskNum = String(details.task_number || details.task || "")
      .replace(/^#/, "")
      .trim();
    const taskTitle = String(details.title || details.taskTitle || "").trim();
    const target = taskTitle
      ? `"${taskTitle}"`
      : taskNum
        ? `task #${taskNum}`
        : "a task";
    return who ? `${who} — Deleted ${target}` : `Deleted ${target}`;
  }

  if (log.logger === "audit.ticket.delete" || details.deleted_by) {
    const actor = parseActorField(
      details.deleted_by || details.staff || details.actor || "",
    );
    const who = formatPersonDisplay(actor.name, actor.email, currentUserEmail, {
      capitalize: true,
    });
    const ticketNum = String(details.ticket_number || details.ticket || "")
      .replace(/^#/, "")
      .trim();
    const target = ticketNum ? `ticket #${ticketNum}` : "a ticket";
    return who ? `${who} — Deleted ${target}` : `Deleted ${target}`;
  }

  if (
    /excessive login attempts|exceeded .*login attempts/i.test(title) ||
    /excessive login attempts|exceeded .*login attempts/i.test(msg)
  ) {
    const email = String(
      details.email ||
        (String(details.username || "").includes("@")
          ? details.username
          : "") ||
        "",
    );
    const who =
      formatPersonDisplay(
        String(details.name || details.username || ""),
        email,
        currentUserEmail,
      ) || "a user";
    return `Too many failed sign-in attempts for ${who}`;
  }
  if (
    /invalid login|failed login|incorrect credentials|incorrect password|password mismatch|wrong password/i.test(
      msg + " " + title,
    )
  ) {
    const email = String(
      details.email ||
        (String(details.username || "").includes("@")
          ? details.username
          : "") ||
        "",
    );
    const who =
      formatPersonDisplay(
        String(details.name || details.username || ""),
        email,
        currentUserEmail,
      ) || "a user";
    return `Failed sign-in attempt for ${who} (incorrect credentials)`;
  }
  if (
    /unknown .*user|no .*account|not found/i.test(msg) &&
    /login|sign/i.test(title + " " + path)
  ) {
    const email = String(
      details.email ||
        (String(details.username || "").includes("@")
          ? details.username
          : "") ||
        "",
    );
    const who =
      formatPersonDisplay(
        String(details.name || details.username || ""),
        email,
        currentUserEmail,
      ) || "a user";
    return `Failed sign-in attempt for ${who} (account not found)`;
  }

  if (log.logger === "audit.admin.action" || method || path) {
    const actor = parseActorField(
      details.staff || details.actor || details.username || "",
    );
    const assignment = extractAssignmentInfo(details, body);
    const a = actionFromMethodPath(method, path, body, assignment);
    if (
      (method.toUpperCase() === "PUT" || method.toUpperCase() === "PATCH") &&
      /^tickets\/[^/]+\/collaborators$/.test(p)
    ) {
      const collabChanges =
        details.collaboratorChanges &&
        typeof details.collaboratorChanges === "object"
          ? (details.collaboratorChanges as Record<string, unknown>)
          : null;
      const fmtList = (arr: unknown) =>
        Array.isArray(arr)
          ? arr
              .map((c: any) =>
                c?.name && c?.email && c.name !== c.email
                  ? `${c.name} (${c.email})`
                  : String(c?.email || c?.name || "").trim(),
              )
              .filter(Boolean)
              .join(", ")
          : "";
      if (collabChanges) {
        const added = fmtList(collabChanges.added);
        const removed = fmtList(collabChanges.removed);
        const enabled = fmtList(collabChanges.enabled);
        const disabled = fmtList(collabChanges.disabled);
        const parts: string[] = [];
        if (added) {
          const count = Array.isArray(collabChanges.added) ? collabChanges.added.length : 1;
          parts.push(`Added collaborator${count === 1 ? "" : "s"} ${added}`);
        }
        if (removed) {
          const count = Array.isArray(collabChanges.removed) ? collabChanges.removed.length : 1;
          parts.push(`Removed collaborator${count === 1 ? "" : "s"} ${removed}`);
        }
        if (enabled) {
          const count = Array.isArray(collabChanges.enabled) ? collabChanges.enabled.length : 1;
          parts.push(`Enabled collaborator${count === 1 ? "" : "s"} ${enabled}`);
        }
        if (disabled) {
          const count = Array.isArray(collabChanges.disabled) ? collabChanges.disabled.length : 1;
          parts.push(`Disabled collaborator${count === 1 ? "" : "s"} ${disabled}`);
        }
        if (parts.length) {
          a.what = parts.join("; ");
        }
      } else {
        const fallbackList = fmtList(body?.collaborators);
        if (fallbackList) {
          a.what = `Updated collaborators: ${fallbackList}`;
        }
      }
    }
    const ticketNum =
      (details.ticketNumber as string) || (params.number as string) || "";
    const isQueuePath = /^tickets\/queues\//.test(p);
    const isTaskPath = /^tasks(\/|$)/.test(p);
    const taskNum = isTaskPath
      ? String(details.taskNumber || params.id || details.taskId || "")
          .replace(/^#/, "")
          .trim()
      : "";
    const taskTitle = isTaskPath
      ? String(details.taskTitle || body?.title || "").trim()
      : "";
    const taskDisplay = taskTitle
      ? `"${taskTitle}"`
      : taskNum
        ? `task #${taskNum}`
        : "";
    const secondary =
      body?.secondaryNumber ||
      body?.mergeNumber ||
      body?.ticketNumber ||
      body?.otherNumber ||
      "";
    const referralTarget =
      details.referralTarget && typeof details.referralTarget === "object"
        ? (details.referralTarget as Record<string, unknown>)
        : null;
    // Add a useful target hint
    let target = "";
    if (isQueuePath && params.id) {
      target = `queue "${params.id}"`;
    } else if (/^tickets\/[^/]+\/merge$/.test(p) && ticketNum && secondary) {
      target = `ticket #${secondary} → ticket #${ticketNum}`;
    } else if (/^tickets\/[^/]+\/unmerge$/.test(p) && ticketNum && secondary) {
      target = `ticket #${secondary} from ticket #${ticketNum}`;
    } else if (/^tickets\/[^/]+\/link$/.test(p) && ticketNum && secondary) {
      target = `ticket #${secondary} → ticket #${ticketNum}`;
    } else if (/^tickets\/[^/]+\/unlink$/.test(p) && ticketNum && secondary) {
      target = `ticket #${secondary} from ticket #${ticketNum}`;
    } else if (/^tickets\/[^/]+\/refer$/.test(p) && ticketNum) {
      const refName = String(referralTarget?.targetName || "");
      const refEmail = String(referralTarget?.targetEmail || "");
      const refType = String(referralTarget?.targetType || "").toLowerCase();
      const refLabel =
        refType === "staff"
          ? formatPersonDisplay(refName, refEmail, currentUserEmail, {
              capitalize: false,
            })
          : refName ||
            (body?.targetType
              ? `${body.targetType} #${body.targetId || ""}`
              : "");
      target = refLabel
        ? `ticket #${ticketNum} → ${refLabel}`
        : `ticket #${ticketNum}`;
    } else if (
      ticketNum &&
      assignment?.action === "assigned" &&
      (assignment.assignedTo || assignment.assignedToEmail)
    ) {
      const assigneeDisplay = formatPersonDisplay(
        assignment.assignedTo,
        assignment.assignedToEmail,
        currentUserEmail,
        { capitalize: false },
      );
      target = `ticket #${ticketNum} → ${assigneeDisplay}`;
    } else if (ticketNum && !isTaskPath) {
      target = `ticket #${ticketNum}`;
    } else if (
      isTaskPath &&
      taskDisplay &&
      assignment?.action === "assigned" &&
      (assignment.assignedTo || assignment.assignedToEmail)
    ) {
      const assigneeDisplay = formatPersonDisplay(
        assignment.assignedTo,
        assignment.assignedToEmail,
        currentUserEmail,
        { capitalize: false },
      );
      target = `${taskDisplay} → ${assigneeDisplay}`;
    } else if (isTaskPath && taskDisplay) {
      target = taskDisplay;
    } else if (params.id && isTaskPath) {
      target = `task #${params.id}`;
    } else if (params.id && /^tickets\//.test(p)) {
      target = `ticket #${params.id}`;
    } else if (body && typeof body === "object" && (body.name || body.title)) {
      target = String(body.name || body.title);
    } else if (
      p.includes("admin/system-settings") ||
      p.includes("admin/ticket-settings") ||
      p.includes("admin/company") ||
      p === "app-state"
    ) {
      const diffFields =
        details.diff && typeof details.diff === "object" && (details.diff as any).fieldsChanged
          ? Object.keys((details.diff as any).fieldsChanged)
          : [];
      const keys = diffFields.length ? diffFields : collectChangedSettingKeys(body);
      if (keys.length > 0 && keys.length <= 3) {
        target = keys.map(formatSettingKeyLabel).join(", ");
      } else if (keys.length > 3) {
        target = `${keys.slice(0, 2).map(formatSettingKeyLabel).join(", ")} +${keys.length - 2} more`;
      }
    }
    const who = formatPersonDisplay(actor.name, actor.email, currentUserEmail, {
      capitalize: true,
    });
    return target
      ? `${who ? who + " — " : ""}${a.what} (${target})`
      : `${who ? who + " — " : ""}${a.what}`;
  }

  return title || "System event";
}

function summarizeTicketChanges(body: any): string {
  if (!body || typeof body !== "object") return "";
  const fieldLabels: Record<string, string> = {
    status: "status",
    statusId: "status ID",
    assignee: "assignee",
    assigneeEmail: "assignee",
    assigneeId: "assignee",
    staffId: "staff",
    teamId: "team",
    department: "department",
    deptId: "department",
    priority: "priority",
    slaId: "SLA plan",
    dueAt: "due date",
    duedate: "due date",
    topicId: "help topic",
    branchId: "branch",
    subject: "subject",
    overdue: "overdue",
  };
  const changes: string[] = [];
  for (const [key, label] of Object.entries(fieldLabels)) {
    if (key in body && body[key] !== undefined) {
      const value =
        body[key] === null || body[key] === ""
          ? "cleared"
          : humanValue(body[key]);
      changes.push(`${label} → ${value}`);
    }
  }
  return changes.length ? `Changes: ${changes.join(", ")}.` : "";
}

const SETTING_KEY_LABELS: Record<string, string> = {
  isactive: "Active",
  isActive: "Active",
  ispublic: "Public",
  isPublic: "Public",
  isadmin: "Admin",
  issuperadmin: "Super Admin",
  deptId: "Department",
  dept_id: "Department",
  departmentId: "Department",
  slaId: "SLA plan",
  sla_id: "SLA plan",
  topicId: "Help topic",
  topic_id: "Help topic",
  scheduleId: "Schedule",
  schedule_id: "Schedule",
  roleId: "Role",
  role_id: "Role",
  staffId: "Staff",
  teamId: "Team",
  log_level: "Log level",
  log_graceperiod: "Log retention (months)",
  max_page_size: "Max page size",
  helpdesk_title: "Helpdesk title",
  helpdesk_url: "Helpdesk URL",
  default_email: "Default email",
  assigned_only: "Assigned tickets only",
  assignedOnly: "Assigned tickets only",
};

function formatSettingKeyLabel(key: string): string {
  if (SETTING_KEY_LABELS[key]) return SETTING_KEY_LABELS[key];
  const spaced = key
    .replace(/_/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function collectChangedSettingKeys(rawBody: any): string[] {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) return [];
  const entries = Object.entries(rawBody).filter(([, v]) => v !== undefined);
  if (
    entries.length === 1 &&
    entries[0][1] &&
    typeof entries[0][1] === "object" &&
    !Array.isArray(entries[0][1]) &&
    ["settings", "config", "company", "data", "payload"].includes(entries[0][0].toLowerCase())
  ) {
    return Object.keys(entries[0][1] as Record<string, unknown>);
  }
  return entries.map(([k]) => k);
}

function formatSettingValue(key: string, val: unknown): string {
  if (val === "[REDACTED]") return "[REDACTED]";
  if (val === null || val === undefined || val === "") return "cleared";
  if (typeof val === "boolean") return val ? "Enabled" : "Disabled";
  const lowerKey = key.toLowerCase();
  if (lowerKey === "permissions") {
    if (Array.isArray(val)) {
      const items = val.map((item) => String(item)).filter(Boolean);
      if (!items.length) return "none";
      const shown = items.slice(0, 8).join(", ");
      return items.length > 8 ? `${shown} (+${items.length - 8} more)` : shown;
    }
    if (typeof val === "object") {
      const enabled = Object.entries(val as Record<string, unknown>)
        .filter(([, on]) => Boolean(on))
        .map(([perm]) => perm);
      if (!enabled.length) return "none";
      const shown = enabled.slice(0, 8).join(", ");
      return enabled.length > 8 ? `${shown} (+${enabled.length - 8} more)` : shown;
    }
  }
  if (Array.isArray(val)) {
    if (!val.length) return "none";
    const labels = val.slice(0, 5).map((item) => {
      if (item && typeof item === "object") {
        const obj = item as Record<string, unknown>;
        return String(obj.name || obj.title || obj.email || obj.label || obj.id || "[item]");
      }
      return String(item);
    });
    return val.length > 5 ? `${labels.join(", ")} (+${val.length - 5} more)` : labels.join(", ");
  }
  if (typeof val === "object") {
    const sub = Object.entries(val as Record<string, unknown>)
      .filter(([, v]) => v !== undefined && v !== null && v !== "")
      .slice(0, 4)
      .map(([k, v]) => `${formatSettingKeyLabel(k)}: ${humanValue(v)}`);
    return sub.length ? `{ ${sub.join(", ")} }` : "{ }";
  }
  const text = String(val);
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}

function formatDiffSummary(diff: any): string {
  if (!diff || typeof diff !== "object") return "";
  const parts: string[] = [];
  if (Array.isArray(diff.permissionsAdded) && diff.permissionsAdded.length) {
    parts.push(`Added permissions: ${diff.permissionsAdded.join(", ")}.`);
  }
  if (Array.isArray(diff.permissionsRemoved) && diff.permissionsRemoved.length) {
    parts.push(`Removed permissions: ${diff.permissionsRemoved.join(", ")}.`);
  }
  if (diff.fieldsChanged && typeof diff.fieldsChanged === "object") {
    const entries = Object.entries(diff.fieldsChanged as Record<string, { from?: unknown; to?: unknown }>);
    if (entries.length) {
      const formatted = entries.slice(0, 10).map(([key, change]) => {
        const fromVal = change?.from === undefined || change?.from === "" ? "empty" : String(change.from);
        const toVal = change?.to === undefined || change?.to === "" ? "cleared" : String(change.to);
        const fromShort = fromVal.length > 50 ? `${fromVal.slice(0, 50)}…` : fromVal;
        const toShort = toVal.length > 50 ? `${toVal.slice(0, 50)}…` : toVal;
        return `${formatSettingKeyLabel(key)}: ${fromShort} → ${toShort}`;
      });
      const extra = entries.length > 10 ? ` (+${entries.length - 10} more)` : "";
      parts.push(`Changed: ${formatted.join(", ")}${extra}.`);
    }
  }
  return parts.length ? parts.join(" ") : "No fields changed since the previous version.";
}

function summarizeBodyChanges(rawBody: any): string {
  if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody)) return "";
  let obj = rawBody as Record<string, unknown>;
  const topEntries = Object.entries(obj).filter(([, v]) => v !== undefined);
  if (
    topEntries.length === 1 &&
    topEntries[0][1] &&
    typeof topEntries[0][1] === "object" &&
    !Array.isArray(topEntries[0][1]) &&
    ["settings", "config", "company", "data", "payload", "role", "agent", "department", "team"].includes(
      topEntries[0][0].toLowerCase(),
    )
  ) {
    obj = topEntries[0][1] as Record<string, unknown>;
  }
  const parts: string[] = [];
  const entries = Object.entries(obj).filter(([, v]) => v !== undefined);
  for (const [key, val] of entries.slice(0, 10)) {
    parts.push(`${formatSettingKeyLabel(key)} → ${formatSettingValue(key, val)}`);
  }
  if (!parts.length) return "";
  const extra = entries.length > 10 ? ` (+${entries.length - 10} more)` : "";
  return `Changes: ${parts.join(", ")}${extra}.`;
}

function ticketActivityKind(
  log: ApiSystemLog,
):
  | "view"
  | "transfer"
  | "refer"
  | "link"
  | "overdue"
  | "staff"
  | "auth"
  | "edit"
  | null {
  const details = parseLogDetails(log.log) || {};
  const m = String(details.method || "").toUpperCase();
  const p = String(details.path || "")
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  const body =
    details.body && typeof details.body === "object"
      ? (details.body as Record<string, unknown>)
      : {};

  if (
    log.logger === "api.auth.login" ||
    log.logger === "api.security.rate_limit" ||
    p.includes("/login") ||
    p.includes("/logout") ||
    p.includes("/password") ||
    p.startsWith("auth/")
  ) {
    return "auth";
  }
  if (
    (m === "GET" && /^tickets\/[^/]+(\/staff)?$/.test(p)) ||
    (m === "GET" && /^tasks\/[^/]+$/.test(p) && p !== "tasks/options") ||
    (m === "POST" && /^tickets\/[^/]+\/lock$/.test(p))
  ) {
    return "view";
  }
  if (m === "POST" && /^tickets\/[^/]+\/refer$/.test(p)) return "refer";
  if (m === "POST" && /^tickets\/[^/]+\/(link|unlink)$/.test(p)) return "link";
  if ((m === "PATCH" || m === "PUT") && /^tickets\/[^/]+$/.test(p)) {
    if ("overdue" in body) return "overdue";
    if (body.department || body.deptId) return "transfer";
    if (
      details.assignmentAction ||
      "assigneeEmail" in body ||
      "assignee" in body ||
      "assigneeId" in body ||
      "staffId" in body ||
      "teamId" in body
    ) {
      return "staff";
    }
  }
  if ((m === "PATCH" || m === "PUT") && /^tasks\/[^/]+$/.test(p)) {
    if ("overdue" in body) return "overdue";
    if (body.department || body.deptId || body.departmentId) return "transfer";
    if (
      details.assignmentAction ||
      "assigneeId" in body ||
      "staffId" in body ||
      "teamId" in body
    ) {
      return "staff";
    }
  }
  if (p.startsWith("admin/agents")) return "staff";
  if (
    ((m === "PATCH" || m === "PUT") &&
      /^tickets\/[^/]+(\/(branch|collaborators|assign|messages\/[^/]+))?$/.test(
        p,
      )) ||
    (m === "POST" &&
      /^tickets\/[^/]+\/(replies?|notes?|merge|unmerge|ban-email)$/.test(p)) ||
    (m === "DELETE" && /^tickets\/[^/]+$/.test(p)) ||
    ((m === "PATCH" || m === "PUT") &&
      /^tasks\/[^/]+(\/collaborators)?$/.test(p)) ||
    (m === "POST" && /^tasks\/[^/]+\/(close|reopen|messages)$/.test(p)) ||
    (m === "DELETE" && /^tasks\/[^/]+$/.test(p))
  ) {
    return "edit";
  }
  return null;
}

function reasonForLog(log: ApiSystemLog, currentUserEmail = "") {
  const details = parseLogDetails(log.log) || {};
  const msg = String(details.message || "");
  const title = log.title || "";
  const method = String(details.method || "");
  const path = String(details.path || "");
  const body: any = parseAuditBody(path, details.body);
  const params =
    details.params && typeof details.params === "object"
      ? (details.params as Record<string, any>)
      : {};
  const ticketNum = String(
    details.ticketNumber || details.ticket_number || params.number || "",
  )
    .replace(/^#/, "")
    .trim();
  const ticketSubject =
    typeof details.ticketSubject === "string"
      ? details.ticketSubject.trim()
      : "";
  const ticketLabel = ticketNum
    ? ticketSubject
      ? `ticket #${ticketNum} ("${ticketSubject}")`
      : `ticket #${ticketNum}`
    : "a ticket";
  const taskNum = String(
    details.taskNumber || details.task_number || "",
  )
    .replace(/^#/, "")
    .trim();
  const taskTitle =
    typeof details.taskTitle === "string"
      ? details.taskTitle.trim()
      : typeof details.title === "string"
        ? details.title.trim()
        : "";
  const taskFallback = taskNum || (params.id ? String(params.id) : "");
  const taskLabel = taskFallback
    ? taskTitle
      ? `task #${taskFallback} ("${taskTitle}")`
      : `task #${taskFallback}`
    : "a task";

  if (log.logger === "audit.task.delete") {
    const actor = parseActorField(
      details.deleted_by || details.staff || details.actor || "",
    );
    const actorSubject =
      formatPersonDisplay(actor.name, actor.email, currentUserEmail, {
        capitalize: true,
      }) || "A staff member";
    return `${actorSubject} deleted ${taskLabel}.`;
  }

  if (log.logger === "audit.ticket.delete" || details.deleted_by) {
    const actor = parseActorField(
      details.deleted_by || details.staff || details.actor || "",
    );
    const actorSubject =
      formatPersonDisplay(actor.name, actor.email, currentUserEmail, {
        capitalize: true,
      }) || "A staff member";
    return `${actorSubject} deleted ${ticketLabel}.`;
  }

  if (
    /excessive login attempts|exceeded .*login attempts/i.test(title) ||
    /excessive login attempts|exceeded .*login attempts/i.test(msg)
  ) {
    const email = String(
      details.email ||
        (String(details.username || "").includes("@")
          ? details.username
          : "") ||
        "",
    );
    const who =
      formatPersonDisplay(
        String(details.name || details.username || ""),
        email,
        currentUserEmail,
        { capitalize: true },
      ) || "A user";
    return `${who} exceeded the allowed number of failed sign-in attempts with incorrect credentials and was temporarily locked out.`;
  }
  if (
    /invalid login|failed login|incorrect credentials|incorrect password|password mismatch|wrong password/i.test(
      msg + " " + title,
    )
  ) {
    const email = String(
      details.email ||
        (String(details.username || "").includes("@")
          ? details.username
          : "") ||
        "",
    );
    const who =
      formatPersonDisplay(
        String(details.name || details.username || ""),
        email,
        currentUserEmail,
        { capitalize: true },
      ) || "A user";
    const detailReason =
      typeof details.reason === "string" && details.reason
        ? ` (${details.reason})`
        : "";
    return `${who} tried to log in with incorrect credentials${detailReason}.`;
  }
  if (
    /unknown .*user|no .*account|not found/i.test(msg) &&
    /login|sign/i.test(title + " " + String(details.path || ""))
  ) {
    return "Someone tried to sign in, but the email/username does not match an account.";
  }
  if (log.logger === "audit.admin.action" || method || path) {
    const assignment = extractAssignmentInfo(details, body);
    const actor = parseActorField(
      details.staff || details.actor || details.username,
    );
    const actorSubject =
      formatPersonDisplay(actor.name, actor.email, currentUserEmail, {
        capitalize: true,
      }) || "A staff member";
    const a = actionFromMethodPath(method, path, body, assignment);
    const m = method.toUpperCase();
    const p = path.toLowerCase().replace(/^\/+/, "");
    if (m === "GET" && /^tickets\/[^/]+(\/staff)?$/.test(p))
      return `${actorSubject} viewed ${ticketLabel} (no edits made by this action). Any edits appear as separate entries.`;
    if (m === "POST" && /^tickets\/[^/]+\/replies?$/.test(p)) {
      const isNote =
        body?.internal === true ||
        body?.kind === "note" ||
        body?.type === "note" ||
        body?.isNote === true;
      return isNote
        ? `${actorSubject} added an internal note to ${ticketLabel}.`
        : `${actorSubject} posted a reply/message on ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/[^/]+\/notes?$/.test(p))
      return `${actorSubject} added an internal note to ${ticketLabel}.`;
    if (m === "POST" && /^tickets\/[^/]+\/lock$/.test(p))
      return `${actorSubject} opened ${ticketLabel} to view it (no edits made by this action). Any edits appear as separate entries.`;
    if (m === "DELETE" && /^tickets\/[^/]+\/lock$/.test(p))
      return `${actorSubject} left ${ticketLabel} (no edits made by this action).`;
    if (m === "POST" && /^tickets\/[^/]+\/merge$/.test(p)) {
      const secondary = body?.secondaryNumber || body?.mergeNumber || "";
      return secondary
        ? `${actorSubject} merged ticket #${secondary} into ${ticketLabel}.`
        : `${actorSubject} merged another ticket into ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/[^/]+\/unmerge$/.test(p)) {
      const secondary =
        body?.secondaryNumber || body?.ticketNumber || body?.otherNumber || "";
      return secondary
        ? `${actorSubject} unmerged ticket #${secondary} from ${ticketLabel}.`
        : `${actorSubject} unmerged a ticket from ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/[^/]+\/link$/.test(p)) {
      const secondary =
        body?.secondaryNumber || body?.ticketNumber || body?.otherNumber || "";
      return secondary
        ? `${actorSubject} linked ticket #${secondary} to ${ticketLabel}.`
        : `${actorSubject} linked another ticket to ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/[^/]+\/unlink$/.test(p)) {
      const secondary =
        body?.secondaryNumber || body?.ticketNumber || body?.otherNumber || "";
      return secondary
        ? `${actorSubject} unlinked ticket #${secondary} from ${ticketLabel}.`
        : `${actorSubject} unlinked a ticket from ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/[^/]+\/refer$/.test(p)) {
      const ref =
        details.referralTarget && typeof details.referralTarget === "object"
          ? (details.referralTarget as Record<string, unknown>)
          : null;
      const refType = String(
        ref?.targetType || body?.targetType || "",
      ).toLowerCase();
      const refName = String(ref?.targetName || "");
      const refEmail = String(ref?.targetEmail || "");
      const refDisplay =
        refType === "staff"
          ? formatPersonDisplay(refName, refEmail, currentUserEmail, {
              capitalize: false,
            }) || "a staff member"
          : refName ||
            (refType
              ? `${refType} #${ref?.targetId || body?.targetId || ""}`
              : "another target");
      return `${actorSubject} referred ${ticketLabel} to ${refDisplay}.`;
    }
    if (
      (m === "PATCH" || m === "PUT") &&
      /^tickets\/[^/]+\/messages\/[^/]+$/.test(p)
    ) {
      return `${actorSubject} edited a message on ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/[^/]+\/ban-email$/.test(p))
      return `${actorSubject} banned the requester email address on ${ticketLabel}.`;
    if (
      (m === "PUT" || m === "PATCH") &&
      /^tickets\/[^/]+\/collaborators$/.test(p)
    ) {
      const collabChanges =
        details.collaboratorChanges &&
        typeof details.collaboratorChanges === "object"
          ? (details.collaboratorChanges as Record<string, unknown>)
          : null;
      const fmtList = (arr: unknown) =>
        Array.isArray(arr)
          ? arr
              .map((c: any) =>
                c?.name && c?.email && c.name !== c.email
                  ? `${c.name} (${c.email})`
                  : String(c?.email || c?.name || "").trim(),
              )
              .filter(Boolean)
              .join(", ")
          : "";
      if (collabChanges) {
        const added = fmtList(collabChanges.added);
        const removed = fmtList(collabChanges.removed);
        const enabled = fmtList(collabChanges.enabled);
        const disabled = fmtList(collabChanges.disabled);
        const clauses: string[] = [];
        if (added) {
          clauses.push(
            `added ${added} as ${Array.isArray(collabChanges.added) && collabChanges.added.length === 1 ? "a collaborator" : "collaborators"} on ${ticketLabel}`,
          );
        }
        if (removed) {
          clauses.push(
            `removed ${removed} from collaborators on ${ticketLabel}`,
          );
        }
        if (enabled) {
          clauses.push(
            `enabled ${enabled} as ${Array.isArray(collabChanges.enabled) && collabChanges.enabled.length === 1 ? "a collaborator" : "collaborators"} on ${ticketLabel}`,
          );
        }
        if (disabled) {
          clauses.push(
            `disabled ${disabled} as ${Array.isArray(collabChanges.disabled) && collabChanges.disabled.length === 1 ? "a collaborator" : "collaborators"} on ${ticketLabel}`,
          );
        }
        if (clauses.length) {
          return `${actorSubject} ${clauses.join(" and ")}.`;
        }
      }
      const fallbackList = fmtList(body?.collaborators);
      return fallbackList
        ? `${actorSubject} updated collaborators on ${ticketLabel}: ${fallbackList}.`
        : `${actorSubject} edited collaborators on ${ticketLabel}.`;
    }
    if ((m === "PATCH" || m === "PUT") && /^tickets\/[^/]+\/branch$/.test(p)) {
      const changeText = summarizeTicketChanges(body);
      return changeText
        ? `${actorSubject} edited the branch on ${ticketLabel}. ${changeText}`
        : `${actorSubject} edited the branch on ${ticketLabel}.`;
    }
    if ((m === "PATCH" || m === "PUT") && /^tickets\/[^/]+$/.test(p)) {
      const changeText = summarizeTicketChanges(body);
      if (body && typeof body === "object" && "overdue" in body) {
        return body.overdue
          ? `${actorSubject} marked ${ticketLabel} as overdue.${changeText ? ` ${changeText}` : ""}`
          : `${actorSubject} cleared the overdue status on ${ticketLabel}.${changeText ? ` ${changeText}` : ""}`;
      }
      if (body?.department || body?.deptId) {
        const assigneePart =
          assignment?.action === "assigned"
            ? ` and assigned it to ${formatPersonDisplay(assignment.assignedTo, assignment.assignedToEmail, currentUserEmail, { capitalize: false }) || "an agent"}`
            : assignment?.action === "claimed"
              ? " and claimed it"
              : "";
        return changeText
          ? `${actorSubject} transferred ${ticketLabel} to another department${assigneePart}. ${changeText}`
          : `${actorSubject} transferred ${ticketLabel} to another department${assigneePart}.`;
      }
      if (assignment?.action === "claimed")
        return `${actorSubject} claimed (self-assigned) ${ticketLabel}.`;
      if (assignment?.action === "assigned") {
        const assigneeDisplay =
          formatPersonDisplay(
            assignment.assignedTo,
            assignment.assignedToEmail,
            currentUserEmail,
            { capitalize: false },
          ) || "an agent";
        return `${actorSubject} assigned ${ticketLabel} to ${assigneeDisplay}.`;
      }
      if (assignment?.action === "released")
        return `${actorSubject} released (unassigned) ${ticketLabel}.`;
      if (body?.status || body?.statusId)
        return changeText
          ? `${actorSubject} changed the status of ${ticketLabel}. ${changeText}`
          : `${actorSubject} changed the status of ${ticketLabel}.`;
      if (
        body?.assigneeEmail ||
        body?.assigneeId ||
        body?.staffId ||
        body?.teamId
      )
        return changeText
          ? `${actorSubject} assigned or reassigned ${ticketLabel}. ${changeText}`
          : `${actorSubject} assigned or reassigned ${ticketLabel}.`;
      return changeText
        ? `${actorSubject} edited details of ${ticketLabel}. ${changeText}`
        : `${actorSubject} edited details of ${ticketLabel}.`;
    }
    if (m === "POST" && p === "tickets") {
      if (assignment?.action === "claimed")
        return `${actorSubject} created and claimed (self-assigned) ${ticketLabel}.`;
      if (assignment?.action === "assigned") {
        const assigneeDisplay =
          formatPersonDisplay(
            assignment.assignedTo,
            assignment.assignedToEmail,
            currentUserEmail,
            { capitalize: false },
          ) || "an agent";
        return `${actorSubject} created ${ticketLabel} and assigned it to ${assigneeDisplay}.`;
      }
      return `${actorSubject} created ${ticketLabel}.`;
    }
    if (m === "POST" && /^tickets\/queues\/[^/]+\/tickets$/.test(p))
      return `${actorSubject} opened the "${params.id || "ticket"}" queue/list to view tickets.`;
    if (m === "DELETE" && /^tickets\/[^/]+$/.test(p))
      return `${actorSubject} deleted ${ticketLabel}.`;

    if (m === "GET" && /^tasks\/[^/]+$/.test(p) && p !== "tasks/options")
      return `${actorSubject} viewed ${taskLabel} (no edits made by this action). Any edits appear as separate entries.`;
    if (m === "POST" && p === "tasks") {
      if (assignment?.action === "claimed")
        return `${actorSubject} created and claimed (self-assigned) ${taskLabel}.`;
      if (assignment?.action === "assigned") {
        const assigneeDisplay =
          formatPersonDisplay(
            assignment.assignedTo,
            assignment.assignedToEmail,
            currentUserEmail,
            { capitalize: false },
          ) || "an agent";
        return `${actorSubject} created ${taskLabel} and assigned it to ${assigneeDisplay}.`;
      }
      return `${actorSubject} created ${taskLabel}.`;
    }
    if (m === "POST" && /^tasks\/[^/]+\/close$/.test(p))
      return `${actorSubject} closed ${taskLabel}.`;
    if (m === "POST" && /^tasks\/[^/]+\/reopen$/.test(p))
      return `${actorSubject} reopened ${taskLabel}.`;
    if (m === "POST" && /^tasks\/[^/]+\/messages$/.test(p)) {
      const isNote =
        body?.internal === true ||
        body?.kind === "note" ||
        body?.type === "note" ||
        body?.isNote === true;
      return isNote
        ? `${actorSubject} added an internal note to ${taskLabel}.`
        : `${actorSubject} posted an update on ${taskLabel}.`;
    }
    if (m === "PUT" && /^tasks\/[^/]+\/collaborators$/.test(p))
      return `${actorSubject} updated collaborators on ${taskLabel}.`;
    if ((m === "PATCH" || m === "PUT") && /^tasks\/[^/]+$/.test(p)) {
      const changeText = summarizeTicketChanges(body);
      if (body?.deptId || body?.departmentId)
        return changeText
          ? `${actorSubject} transferred ${taskLabel} to another department. ${changeText}`
          : `${actorSubject} transferred ${taskLabel} to another department.`;
      if (assignment?.action === "claimed")
        return `${actorSubject} claimed (self-assigned) ${taskLabel}.`;
      if (assignment?.action === "assigned") {
        const assigneeDisplay =
          formatPersonDisplay(
            assignment.assignedTo,
            assignment.assignedToEmail,
            currentUserEmail,
            { capitalize: false },
          ) || "an agent";
        return `${actorSubject} assigned ${taskLabel} to ${assigneeDisplay}.`;
      }
      if (assignment?.action === "released")
        return `${actorSubject} released (unassigned) ${taskLabel}.`;
      return changeText
        ? `${actorSubject} edited details of ${taskLabel}. ${changeText}`
        : `${actorSubject} edited details of ${taskLabel}.`;
    }
    if (m === "DELETE" && /^tasks\/[^/]+$/.test(p))
      return `${actorSubject} deleted ${taskLabel}.`;

    const whatLower = a.what
      ? a.what.charAt(0).toLowerCase() + a.what.slice(1)
      : "performed an action";
    const targetName =
      body && typeof body === "object"
        ? String(
            body.name ||
              body.title ||
              body.question ||
              body.email ||
              body.subject ||
              "",
          ).trim()
        : "";
    const targetHint = targetName
      ? `"${targetName}"`
      : params.id
        ? `#${params.id}`
        : "";
    const changeSummary =
      m === "GET" || m === "DELETE"
        ? ""
        : details.diff && typeof details.diff === "object"
          ? formatDiffSummary(details.diff)
          : summarizeBodyChanges(body);
    const baseSentence = targetHint
      ? `${actorSubject} ${whatLower} (${targetHint}).`
      : `${actorSubject} ${whatLower}.`;
    return changeSummary ? `${baseSentence} ${changeSummary}` : baseSentence;
  }
  if (msg) return msg;
  return "The system recorded this activity for transparency.";
}

function describeDetails(details: Record<string, unknown>) {
  const skip = new Set(["summary"]);
  const preferred = [
    "staff",
    "staff_id",
    "role",
    "assignmentAction",
    "claimed",
    "assignedBy",
    "assignedTo",
    "assignedToEmail",
    "referralTarget",
    "ticketNumber",
    "ticketSubject",
    "taskNumber",
    "taskTitle",
    "taskId",
    "reason",
    "message",
    "scope",
    "attempts",
    "maxAttempts",
    "locked",
    "method",
    "path",
    "params",
    "query",
    "body",
    "ip_address",
    "username",
    "email",
    "status",
    "ip",
    "target",
    "userAgent",
    "result",
  ];
  const entries = Object.entries(details).filter(
    ([k, v]) => !skip.has(k) && v != null && v !== "",
  );
  entries.sort((a, b) => {
    const ai = preferred.indexOf(a[0]);
    const bi = preferred.indexOf(b[0]);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  });
  return entries;
}

function labelForKey(key: string) {
  const map: Record<string, string> = {
    actor: "Who",
    staff: "Who",
    staff_id: "Staff ID",
    username: "Username/email entered",
    email: "Email",
    role: "Role",
    assignmentAction: "Assignment action",
    claimed: "Claimed",
    assignedBy: "Assigned by",
    assignedTo: "Assigned to",
    assignedToEmail: "Assignee email",
    referralTarget: "Referred to",
    ticketNumber: "Ticket number",
    ticketSubject: "Ticket subject",
    taskNumber: "Task number",
    taskTitle: "Task title",
    taskId: "Task ID",
    scope: "Account type",
    locked: "Temporarily locked",
    maxAttempts: "Max attempts allowed",
    method: "Action type",
    path: "Page / action",
    params: "Which item",
    query: "Filters",
    body: "Details submitted",
    status: "Status",
    ip: "IP address",
    ip_address: "IP address",
    target: "Target",
    reason: "Reason",
    attempts: "Attempts",
    userAgent: "Device / browser",
    summary: "Summary",
    message: "System message",
    result: "Result",
  };
  return (
    map[key] ||
    key
      .replace(/([a-z])([A-Z])/g, "$1 $2")
      .replace(/[._-]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

export function AdminSystemLogsPage() {
  const { user } = useAuth();
  const currentUserEmail = String(user?.email || "")
    .trim()
    .toLowerCase();

  const [authChecking, setAuthChecking] = useState(true);
  const [authData, setAuthData] = useState<ApiSystemLogsAuthResponse | null>(
    null,
  );
  const [data, setData] = useState<ApiSystemLogsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [typeFilter, setTypeFilter] = useState<
    "all" | "Error" | "Warning" | "Debug"
  >("all");
  const [activityFilter, setActivityFilter] = useState<ActivityFilter>("all");
  const [actorFilter, setActorFilter] = useState<ActorFilter>("all");
  const [startDate, setStartDate] = useState("");
  const [endDate, setEndDate] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [appliedTypeFilter, setAppliedTypeFilter] = useState<"all" | "Error" | "Warning" | "Debug">("all");
  const [appliedActivityFilter, setAppliedActivityFilter] = useState<ActivityFilter>("all");
  const [appliedActorFilter, setAppliedActorFilter] = useState<ActorFilter>("all");
  const [appliedStartDate, setAppliedStartDate] = useState("");
  const [appliedEndDate, setAppliedEndDate] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");

  const [sortColumn, setSortColumn] = useState<SortColumn>("date");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [activeLog, setActiveLog] = useState<ApiSystemLog | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const hasVerifiedAuthRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    async function verifyAuth() {
      try {
        // Only show the full-page "Verifying..." state on the initial check.
        // Background re-checks (e.g. session refresh) must not blank the page.
        if (!hasVerifiedAuthRef.current) setAuthChecking(true);
        const res = await checkApiSystemLogsAuth();
        if (!cancelled) {
          setAuthData(res);
          hasVerifiedAuthRef.current = true;
        }
      } catch (err) {
        if (!cancelled) {
          setAuthData({
            authorized: false,
            role: user?.role || "agent",
            isAdmin: false,
            username: user?.name || "",
            email: user?.email || "",
            deptId: "",
            canView: false,
            canDelete: false,
            canPurge: false,
            canConfigure: false,
            reason:
              err instanceof Error
                ? err.message
                : "Staff authorization required.",
          });
          hasVerifiedAuthRef.current = true;
        }
      } finally {
        if (!cancelled) setAuthChecking(false);
      }
    }

    void verifyAuth();
    return () => {
      cancelled = true;
    };
    // Depend on stable identity fields, not the whole user object reference.
    // AuthContext recreates the user object on session refresh/store updates,
    // which would otherwise re-trigger this effect and make the page flicker.
  }, [user?.id, user?.role]);

  async function fetchLogs() {
    try {
      setLoading(true);
      setError("");
      const res = await getApiSystemLogs({
        type: appliedTypeFilter !== "all" ? appliedTypeFilter : undefined,
        activity: appliedActivityFilter !== "all" ? appliedActivityFilter : undefined,
        actor: appliedActorFilter !== "all" ? appliedActorFilter : undefined,
        startDate: appliedStartDate || undefined,
        endDate: appliedEndDate || undefined,
        search: appliedSearch || undefined,
        sort: sortColumn,
        order: sortOrder,
        page,
        limit: pageSize,
      });
      setData(res);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load system logs.",
      );
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (authData?.authorized) void fetchLogs();
  }, [
    authData?.authorized,
    appliedTypeFilter,
    appliedActivityFilter,
    appliedActorFilter,
    appliedStartDate,
    appliedEndDate,
    appliedSearch,
    sortColumn,
    sortOrder,
    page,
    pageSize,
  ]);

  function handleSearchSubmit(e: FormEvent) {
    e.preventDefault();
    const nextSearch = searchQuery.trim();
    const unchanged =
      appliedTypeFilter === typeFilter &&
      appliedActivityFilter === activityFilter &&
      appliedActorFilter === actorFilter &&
      appliedStartDate === startDate &&
      appliedEndDate === endDate &&
      appliedSearch === nextSearch &&
      page === 1;
    setAppliedTypeFilter(typeFilter);
    setAppliedActivityFilter(activityFilter);
    setAppliedActorFilter(actorFilter);
    setAppliedStartDate(startDate);
    setAppliedEndDate(endDate);
    setAppliedSearch(nextSearch);
    setPage(1);
    if (unchanged && authData?.authorized) {
      void fetchLogs();
    }
  }

  function handleResetFilters() {
    setTypeFilter("all");
    setActivityFilter("all");
    setActorFilter("all");
    setStartDate("");
    setEndDate("");
    setSearchQuery("");
    setAppliedTypeFilter("all");
    setAppliedActivityFilter("all");
    setAppliedActorFilter("all");
    setAppliedStartDate("");
    setAppliedEndDate("");
    setAppliedSearch("");
    setPage(1);
  }

  function handleSort(col: SortColumn) {
    if (sortColumn === col)
      setSortOrder((prev) => (prev === "asc" ? "desc" : "asc"));
    else {
      setSortColumn(col);
      setSortOrder("desc");
    }
    setPage(1);
  }

  function copyLogToClipboard(log: ApiSystemLog) {
    const details = parseLogDetails(log.log);
    const lines = [
      `What happened: ${friendlyTitle(log, currentUserEmail)}`,
      `Type: ${log.type}`,
      `When: ${formatDate(log.createdAt)}`,
      `Source: ${friendlyLogger(log.logger)}${log.logger ? ` (${log.logger})` : ""}`,
      `IP address: ${log.ipAddress || "—"}`,
    ];
    if (details) {
      for (const [k, v] of describeDetails(details))
        lines.push(`${labelForKey(k)}: ${humanValue(v)}`);
    } else if (log.log) {
      lines.push(`Details: ${log.log}`);
    }
    void navigator.clipboard.writeText(lines.join("\n"));
    setCopiedId(log.id);
    setTimeout(() => setCopiedId(null), 2000);
  }

  function sortHeader(label: string, column: SortColumn, className = "") {
    return (
      <th
        onClick={() => handleSort(column)}
        className={`cursor-pointer select-none px-4 py-3 font-semibold hover:text-ink-900 ${className}`}
      >
        <div className="flex items-center gap-1">
          <span>{label}</span>
          {sortColumn === column ? (
            <span className="text-brand-600">
              {sortOrder === "asc" ? "▲" : "▼"}
            </span>
          ) : null}
        </div>
      </th>
    );
  }

  if (authChecking) {
    return (
      <div className="flex min-h-[50vh] flex-col items-center justify-center p-8 text-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-500 border-t-transparent" />
        <p className="mt-3 text-sm font-medium text-ink-600">
          Verifying staff authorization…
        </p>
      </div>
    );
  }

  if (!authData?.authorized || !isStaffRole(user?.role)) {
    return (
      <div className="mx-auto max-w-2xl py-12">
        <Card className="border-rose-300 bg-rose-50/50 p-6 text-center shadow-md dark:border-rose-900/60 dark:bg-rose-950/20">
          <h2 className="text-xl font-bold text-rose-900 dark:text-rose-200">
            System Logs unavailable
          </h2>
          <p className="mt-2 text-sm text-rose-800 dark:text-rose-300">
            An active staff session is required to view System Logs.
          </p>
          {authData?.reason ? (
            <p className="mt-2 text-xs text-rose-700">{authData.reason}</p>
          ) : null}
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-xs font-medium uppercase tracking-wider text-ink-400">
              <span>Admin Panel</span>
              <span>&gt;</span>
              <span>Dashboard</span>
              <span>&gt;</span>
              <span className="text-brand-600">System Logs</span>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h1 className="text-2xl font-bold text-ink-900 sm:text-3xl">
                System Logs
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full border border-brand-200 bg-brand-50 px-2.5 py-1 text-xs font-semibold text-brand-700 dark:border-brand-900 dark:bg-brand-950/40 dark:text-brand-300">
                Read-only
              </span>
              <a
                href="https://docs.osticket.com/en/latest/Admin/Dashboard/System%20Logs.html"
                target="_blank"
                rel="noreferrer"
                title="View osTicket System Logs official documentation"
                className="inline-flex items-center gap-1 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-600 hover:border-brand-500 hover:text-brand-600"
              >
                <svg
                  className="h-3.5 w-3.5"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z"
                  />
                </svg>
                <span>Docs</span>
              </a>
            </div>
            <p className="mt-1 text-sm text-ink-500">
              Transparent record of help desk activity. Entries cannot be
              created, edited, deleted, or purged from this page.
            </p>
          </div>

          <Button
            variant="ghost"
            type="button"
            onClick={() => void fetchLogs()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-surface px-3 py-2 text-xs font-semibold text-ink-800 hover:bg-paper disabled:opacity-50"
            title="Reload logs"
          >
            <svg
              className={`h-4 w-4 ${loading ? "animate-spin" : ""}`}
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
              />
            </svg>
            <span>Refresh</span>
          </Button>
        </div>
      </div>

      {error ? (
        <div className="flex items-center justify-between rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm text-rose-900 shadow-sm dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
          <span>{error}</span>
          <Button
            variant="ghost"
            type="button"
            onClick={() => setError("")}
            className="text-rose-700 hover:text-rose-900"
          >
            &times;
          </Button>
        </div>
      ) : null}

      <div className="rounded-2xl border border-line bg-gradient-to-r from-paper to-surface p-4 shadow-sm">
        <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-center">
          <div className="flex items-start gap-3">
            <div className="mt-0.5 rounded-lg bg-brand-50 p-2 text-brand-600 dark:bg-brand-950/40 dark:text-brand-400">
              <svg
                className="h-5 w-5"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z"
                />
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                />
              </svg>
            </div>
            <div>
              <h2 className="text-sm font-semibold text-ink-900">
                System Logging Settings
              </h2>
              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-ink-600">
                <span>
                  Default Log Level:{" "}
                  <span className="font-semibold capitalize text-brand-600">
                    {data?.config.logLevel || "warning"}
                  </span>
                </span>
                <span>•</span>
                <span>
                  Retention:{" "}
                  <span className="font-semibold text-ink-800">
                    {data?.config.logGracePeriodMonths
                      ? `After ${data.config.logGracePeriodMonths} months`
                      : "Logs are never purged"}
                  </span>
                </span>
                <span>•</span>
                <span>
                  Authorization:{" "}
                  <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300">
                    {roleLabel(authData.role)}
                  </span>
                </span>
              </div>
            </div>
          </div>

          {isSuperAdminRole(user?.role) ? (
            <Link
              to="/scp/admin/settings?t=system"
              className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-xl border border-line bg-surface px-3 py-1.5 text-xs font-medium text-ink-700 shadow-sm hover:border-brand-500 hover:text-brand-600"
            >
              <span>Change in Settings &gt; System</span>
              <svg
                className="h-3 w-3"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M9 5l7 7-7 7"
                />
              </svg>
            </Link>
          ) : null}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 sm:gap-4">
        <Card className="p-4">
          <p className="text-xs font-medium uppercase tracking-wider text-ink-400">
            Total Logs
          </p>
          <p className="mt-1 text-2xl font-bold text-ink-900 sm:text-3xl">
            {data?.counts.total ?? 0}
          </p>
          <p className="mt-0.5 text-xs text-ink-500">Stored in ost_syslog</p>
        </Card>
        <Card className="border-rose-200 bg-rose-50/40 p-4 dark:border-rose-900/40 dark:bg-rose-950/10">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-rose-700 dark:text-rose-400">
              Errors
            </p>
            <span className="inline-block h-2 w-2 rounded-full bg-rose-500" />
          </div>
          <p className="mt-1 text-2xl font-bold text-rose-800 dark:text-rose-200 sm:text-3xl">
            {data?.counts.error ?? 0}
          </p>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              setTypeFilter("Error");
              setAppliedTypeFilter("Error");
              setPage(1);
            }}
            className="mt-0.5 text-xs font-medium text-rose-700 hover:underline dark:text-rose-400"
          >
            Filter by errors &rarr;
          </Button>
        </Card>
        <Card className="border-amber-200 bg-amber-50/40 p-4 dark:border-amber-900/40 dark:bg-amber-950/10">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-amber-700 dark:text-amber-400">
              Warnings
            </p>
            <span className="inline-block h-2 w-2 rounded-full bg-amber-500" />
          </div>
          <p className="mt-1 text-2xl font-bold text-amber-800 dark:text-amber-200 sm:text-3xl">
            {data?.counts.warning ?? 0}
          </p>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              setTypeFilter("Warning");
              setAppliedTypeFilter("Warning");
              setPage(1);
            }}
            className="mt-0.5 text-xs font-medium text-amber-700 hover:underline dark:text-amber-400"
          >
            Filter by warnings &rarr;
          </Button>
        </Card>
        <Card className="border-blue-200 bg-blue-50/40 p-4 dark:border-blue-900/40 dark:bg-blue-950/10">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wider text-blue-700 dark:text-blue-400">
              Debug
            </p>
            <span className="inline-block h-2 w-2 rounded-full bg-blue-500" />
          </div>
          <p className="mt-1 text-2xl font-bold text-blue-800 dark:text-blue-200 sm:text-3xl">
            {data?.counts.debug ?? 0}
          </p>
          <Button
            variant="ghost"
            type="button"
            onClick={() => {
              setTypeFilter("Debug");
              setAppliedTypeFilter("Debug");
              setPage(1);
            }}
            className="mt-0.5 text-xs font-medium text-blue-700 hover:underline dark:text-blue-400"
          >
            Filter by debug &rarr;
          </Button>
        </Card>
      </div>

      <Card className="p-4 sm:p-5">
        <form onSubmit={handleSearchSubmit} className="flex flex-col gap-4">
          <div className="flex flex-wrap items-end gap-3 sm:gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-ink-600">Between:</span>
              <DatePicker
                value={startDate}
                max={endDate || undefined}
                onChange={(value) => {
                  setStartDate(value);
                }}
                placeholder="Start date"
                className="min-h-0 w-40 rounded-xl border border-line bg-paper px-2.5 py-1.5 text-xs text-ink-800 shadow-none sm:py-1.5"
                title="Start date"
              />
              <span className="text-xs text-ink-400">to</span>
              <DatePicker
                value={endDate}
                min={startDate || undefined}
                onChange={(value) => {
                  setEndDate(value);
                }}
                placeholder="End date"
                className="min-h-0 w-40 rounded-xl border border-line bg-paper px-2.5 py-1.5 text-xs text-ink-800 shadow-none sm:py-1.5"
                title="End date"
              />
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="log-level-select"
                className="text-xs font-medium text-ink-600"
              >
                Log Level:
              </label>
              <Select
                value={typeFilter}
                onValueChange={(value) => {
                  setTypeFilter(value as "all" | "Error" | "Warning" | "Debug");
                }}
              >
                <SelectTrigger
                  id="log-level-select"
                  className="rounded-xl border border-line bg-paper px-3 py-1.5 text-xs text-ink-800 outline-none focus:ring-2 focus:ring-brand-500"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All</SelectItem>
                  <SelectItem value="Error">ERROR</SelectItem>
                  <SelectItem value="Warning">WARN</SelectItem>
                  <SelectItem value="Debug">DEBUG</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="activity-filter-select"
                className="text-xs font-medium text-ink-600"
              >
                Activity:
              </label>
              <Select
                value={activityFilter}
                onValueChange={(value) => {
                  setActivityFilter(value as ActivityFilter);
                }}
              >
                <SelectTrigger
                  id="activity-filter-select"
                  className="rounded-xl border border-line bg-paper px-3 py-1.5 text-xs text-ink-800 outline-none focus:ring-2 focus:ring-brand-500"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ACTIVITY_FILTER_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="flex items-center gap-2">
              <label
                htmlFor="actor-filter-select"
                className="text-xs font-medium text-ink-600"
              >
                Who:
              </label>
              <Select
                value={actorFilter}
                onValueChange={(value) => {
                  setActorFilter(value as ActorFilter);
                }}
              >
                <SelectTrigger
                  id="actor-filter-select"
                  className="rounded-xl border border-line bg-paper px-3 py-1.5 text-xs text-ink-800 outline-none focus:ring-2 focus:ring-brand-500"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All staff</SelectItem>
                  <SelectItem value="me">My actions (You)</SelectItem>
                  <SelectItem value="admin">Admin</SelectItem>
                  <SelectItem value="agent">Agent</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="relative min-w-[14rem] flex-1">
              <input
                type="text"
                placeholder="Search title, log text, IP, logger…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full rounded-xl border border-line bg-paper py-1.5 pl-8 pr-3 text-xs text-ink-800 outline-none focus:ring-2 focus:ring-brand-500"
              />
              <svg
                className="absolute left-2.5 top-2 h-3.5 w-3.5 text-ink-400"
                fill="none"
                viewBox="0 0 24 24"
                stroke="currentColor"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"
                />
              </svg>
            </div>

            <Button
              variant="ghost"
              type="submit"
              className="inline-flex items-center justify-center rounded-xl bg-slate-800 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-slate-900"
            >
              Go!
            </Button>

            {typeFilter !== "all" ||
            activityFilter !== "all" ||
            actorFilter !== "all" ||
            startDate ||
            endDate ||
            searchQuery ||
            appliedTypeFilter !== "all" ||
            appliedActivityFilter !== "all" ||
            appliedActorFilter !== "all" ||
            appliedStartDate ||
            appliedEndDate ||
            appliedSearch ? (
              <Button
                variant="ghost"
                type="button"
                onClick={handleResetFilters}
                className="inline-flex items-center justify-center rounded-xl border border-line bg-paper px-3 py-1.5 text-xs font-medium text-ink-600 hover:text-ink-900"
              >
                Clear Filters
              </Button>
            ) : null}
          </div>
        </form>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-3 sm:px-4">
        <p className="text-xs text-ink-600">
          Showing{" "}
          <span className="font-semibold text-ink-800">
            {data?.logs.length ?? 0}
          </span>{" "}
          of{" "}
          <span className="font-semibold text-ink-800">{data?.total ?? 0}</span>{" "}
          logs
        </p>
        <div className="flex items-center gap-1.5 text-xs text-ink-500">
          <label htmlFor="page-size-select">Per page:</label>
          <Select
            value={String(pageSize)}
            onValueChange={(value) => {
              setPageSize(Number(value));
              setPage(1);
            }}
          >
            <SelectTrigger
              id="page-size-select"
              className="rounded-lg border border-line bg-paper px-2 py-1 text-xs text-ink-800"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="10">10</SelectItem>
              <SelectItem value="25">25</SelectItem>
              <SelectItem value="50">50</SelectItem>
              <SelectItem value="100">100</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-line bg-surface shadow-sm">
        <Table className="w-full min-w-[52rem] text-left text-xs">
          <TableHeader className="border-b border-line bg-paper text-ink-600">
            <TableRow>
              {sortHeader("What happened", "title")}
              {sortHeader("Type", "type", "w-28")}
              {sortHeader("When", "date", "w-44")}
              {sortHeader("IP address", "ip", "w-36")}
              {sortHeader("Source", "logger", "w-40")}
              <TableCell
                variant="header"
                className="w-24 px-4 py-3 text-right font-semibold"
              >
                Details
              </TableCell>
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-line">
            {loading ? (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="py-12 text-center text-ink-500"
                >
                  Loading logs…
                </TableCell>
              </TableRow>
            ) : (data?.logs.length ?? 0) === 0 ? (
              <TableRow>
                <TableCell
                  colSpan={6}
                  className="py-12 text-center text-ink-500"
                >
                  <p className="font-medium">No logs found</p>
                  <p className="mt-1 text-xs text-ink-400">
                    Try adjusting the date span or log level filter above.
                  </p>
                </TableCell>
              </TableRow>
            ) : (
              data?.logs.map((log) => (
                <TableRow
                  key={log.id}
                  className="transition-colors hover:bg-paper/60"
                >
                  <TableCell className="px-4 py-3">
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => setActiveLog(log)}
                      className="font-medium text-brand-600 hover:text-brand-700 hover:underline text-left line-clamp-2"
                      title="View log details"
                    >
                      {friendlyTitle(log, currentUserEmail)}
                    </Button>
                    <p className="mt-0.5 line-clamp-2 text-[11px] text-ink-500">
                      {reasonForLog(log, currentUserEmail)}
                    </p>
                    {(() => {
                      const kind = ticketActivityKind(log);
                      const badges: Record<
                        NonNullable<typeof kind>,
                        { label: string; cls: string }
                      > = {
                        view: {
                          label: "View only",
                          cls: "bg-slate-100 text-slate-600 dark:bg-zinc-800 dark:text-zinc-300",
                        },
                        transfer: {
                          label: "Transfer",
                          cls: "bg-indigo-100 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300",
                        },
                        refer: {
                          label: "Referred",
                          cls: "bg-purple-100 text-purple-700 dark:bg-purple-950/60 dark:text-purple-300",
                        },
                        link: {
                          label: "Linked",
                          cls: "bg-cyan-100 text-cyan-700 dark:bg-cyan-950/60 dark:text-cyan-300",
                        },
                        overdue: {
                          label: "Overdue",
                          cls: "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300",
                        },
                        staff: {
                          label: "Staff",
                          cls: "bg-sky-100 text-sky-700 dark:bg-sky-950/60 dark:text-sky-300",
                        },
                        auth: {
                          label: "Sign-in & Security",
                          cls: "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
                        },
                        edit: {
                          label: "Edited",
                          cls: "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
                        },
                      };
                      if (!kind) return null;
                      const badge = badges[kind];
                      return (
                        <span
                          className={`mt-1 mr-1 inline-flex items-center rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${badge.cls}`}
                        >
                          {badge.label}
                        </span>
                      );
                    })()}
                    {log.immutable ? (
                      <span
                        className="mt-0.5 inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-700 dark:bg-zinc-800 dark:text-zinc-300"
                        title="Protected audit record"
                      >
                        Protected audit record
                      </span>
                    ) : null}
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <span
                      className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-semibold ${
                        log.type === "Error"
                          ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                          : log.type === "Warning"
                            ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                            : "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                      }`}
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          log.type === "Error"
                            ? "bg-rose-500"
                            : log.type === "Warning"
                              ? "bg-amber-500"
                              : "bg-blue-500"
                        }`}
                      />
                      {log.type === "Warning" ? "WARN" : log.type.toUpperCase()}
                    </span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap px-4 py-3 text-ink-600">
                    {formatDate(log.createdAt)}
                  </TableCell>
                  <TableCell className="whitespace-nowrap px-4 py-3">
                    <span className="font-mono text-xs text-ink-700">
                      {log.ipAddress || "—"}
                    </span>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <span className="text-[11px] font-medium text-ink-700">
                      {friendlyLogger(log.logger)}
                    </span>
                    {log.logger ? (
                      <p className="break-all text-[10px] text-ink-400">
                        {log.logger}
                      </p>
                    ) : null}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-right">
                    <Button
                      variant="ghost"
                      type="button"
                      onClick={() => setActiveLog(log)}
                      className="rounded-lg p-1 text-ink-500 hover:bg-paper hover:text-ink-900"
                      title="View log details"
                    >
                      <svg
                        className="h-4 w-4"
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                      >
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"
                        />
                        <path
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          strokeWidth={2}
                          d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z"
                        />
                      </svg>
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>

        <div className="flex flex-col items-center justify-between gap-3 border-t border-line bg-paper/50 px-4 py-3 sm:flex-row">
          <p className="text-xs text-ink-500">
            {data && data.total > 0 ? (
              <>
                Showing{" "}
                <span className="font-semibold text-ink-800">
                  {Math.min((page - 1) * pageSize + 1, data.total)}
                </span>{" "}
                to{" "}
                <span className="font-semibold text-ink-800">
                  {Math.min(page * pageSize, data.total)}
                </span>{" "}
                of{" "}
                <span className="font-semibold text-ink-800">{data.total}</span>{" "}
                entries
              </>
            ) : (
              "0 entries"
            )}
          </p>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(1)}
              className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-700 disabled:opacity-40"
              title="First page"
            >
              &laquo;
            </Button>
            <Button
              variant="ghost"
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-700 disabled:opacity-40"
              title="Previous page"
            >
              Prev
            </Button>
            <span className="px-2 text-xs font-semibold text-ink-800">
              Page {page} of {data?.totalPages || 1}
            </span>
            <Button
              variant="ghost"
              type="button"
              disabled={!data || page >= data.totalPages}
              onClick={() => setPage((p) => p + 1)}
              className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-700 disabled:opacity-40"
              title="Next page"
            >
              Next
            </Button>
            <Button
              variant="ghost"
              type="button"
              disabled={!data || page >= data.totalPages}
              onClick={() => setPage(data?.totalPages || 1)}
              className="rounded-lg border border-line bg-surface px-2.5 py-1 text-xs text-ink-700 disabled:opacity-40"
              title="Last page"
            >
              &raquo;
            </Button>
          </div>
        </div>
      </div>

      {activeLog ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="flex max-h-[90vh] w-full max-w-2xl flex-col rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-start justify-between border-b border-line p-4 sm:p-5">
              <div className="min-w-0 pr-4">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-2 py-0.5 text-xs font-bold ${
                      activeLog.type === "Error"
                        ? "bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300"
                        : activeLog.type === "Warning"
                          ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                          : "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300"
                    }`}
                  >
                    {activeLog.type === "Warning" ? "Warning" : activeLog.type}
                  </span>
                  <span className="text-xs text-ink-400">
                    Log #{activeLog.id}
                  </span>
                </div>
                <h3 className="mt-1.5 break-words text-lg font-bold text-ink-900">
                  {friendlyTitle(activeLog, currentUserEmail)}
                </h3>
                {(() => {
                  const message = parseLogDetails(activeLog.log)?.message;
                  if (typeof message === "string" && message.trim()) {
                    return (
                      <p className="mt-1 text-sm text-ink-600">{message}</p>
                    );
                  }
                  if (
                    activeLog.logger === "audit.admin.action" ||
                    activeLog.logger === "audit.ticket.delete"
                  ) {
                    return null;
                  }
                  return (
                    <p className="mt-1 text-sm text-ink-600">
                      {activeLog.title}
                    </p>
                  );
                })()}
              </div>
              <Button
                variant="ghost"
                type="button"
                onClick={() => setActiveLog(null)}
                className="rounded-lg p-1.5 text-ink-400 hover:bg-paper hover:text-ink-800"
              >
                &times;
              </Button>
            </div>

            <div className="flex-1 space-y-4 overflow-y-auto p-4 sm:p-5">
              {(() => {
                const details = parseLogDetails(activeLog.log);
                const entries = details ? describeDetails(details) : [];
                return (
                  <>
                    <div className="rounded-xl border border-brand-200 bg-brand-50/40 px-3 py-2 text-sm text-ink-800 dark:border-brand-900/40 dark:bg-brand-950/10">
                      <span className="text-xs font-semibold uppercase tracking-wider text-brand-700 dark:text-brand-300">
                        Reason / why this happened
                      </span>
                      <p className="mt-1">
                        {reasonForLog(activeLog, currentUserEmail)}
                      </p>
                    </div>
                    <div className="grid grid-cols-1 gap-3 rounded-xl border border-line bg-paper/60 p-3 text-sm sm:grid-cols-2">
                      <div>
                        <span className="text-xs text-ink-400">When</span>
                        <p className="mt-0.5 font-medium text-ink-800">
                          {formatDate(activeLog.createdAt)}
                        </p>
                      </div>
                      <div>
                        <span className="text-xs text-ink-400">Source</span>
                        <p className="mt-0.5 font-medium text-ink-800">
                          {friendlyLogger(activeLog.logger)}
                        </p>
                        <p className="text-[11px] text-ink-400 break-all">
                          {activeLog.logger || "system"}
                        </p>
                      </div>
                      <div>
                        <span className="text-xs text-ink-400">IP address</span>
                        <p className="mt-0.5 font-mono font-medium text-ink-800">
                          {activeLog.ipAddress || "—"}
                        </p>
                      </div>
                      <div>
                        <span className="text-xs text-ink-400">Type</span>
                        <p className="mt-0.5 font-medium text-ink-800">
                          {activeLog.type === "Error"
                            ? "Error (something failed)"
                            : activeLog.type === "Warning"
                              ? "Warning (needs attention)"
                              : "Debug (technical detail)"}
                        </p>
                      </div>
                    </div>

                    {entries.length > 0 ? (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-500">
                          What happened
                        </p>
                        <div className="rounded-xl border border-line bg-surface">
                          {entries.map(([key, value]) => (
                            <div
                              key={key}
                              className="grid grid-cols-1 gap-1 border-b border-line px-3 py-2 text-sm last:border-b-0 sm:grid-cols-[10rem_1fr]"
                            >
                              <span className="text-ink-500">
                                {labelForKey(key)}
                              </span>
                              <span className="break-words font-medium text-ink-800">
                                {formatDetailValue(
                                  key,
                                  value,
                                  details || {},
                                  currentUserEmail,
                                )}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div>
                        <p className="mb-1.5 text-xs font-semibold uppercase tracking-wider text-ink-500">
                          Details
                        </p>
                        <div className="rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink-800 whitespace-pre-wrap break-words">
                          {activeLog.log || "No details recorded."}
                        </div>
                      </div>
                    )}

                    {activeLog.immutable ? (
                      <div className="flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                        <svg
                          className="mt-0.5 h-4 w-4 shrink-0"
                          fill="none"
                          viewBox="0 0 24 24"
                          stroke="currentColor"
                        >
                          <path
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            strokeWidth={2}
                            d="M12 11c1.657 0 3 1.343 3 3v3H9v-3c0-1.657 1.343-3 3-3zm6 9H6a1 1 0 01-1-1v-5a1 1 0 011-1h12a1 1 0 011 1v5a1 1 0 01-1 1zm-9-9V7a3 3 0 116 0v4"
                          />
                        </svg>
                        <span>
                          This is a protected audit record. It remains view-only
                          for every role.
                        </span>
                      </div>
                    ) : null}

                    <details className="rounded-xl border border-line bg-paper/40">
                      <summary className="cursor-pointer px-3 py-2 text-xs font-semibold uppercase tracking-wider text-ink-500">
                        Technical details (raw)
                      </summary>
                      <div className="border-t border-line p-3">
                        <div className="mb-2 flex items-center justify-end">
                          <Button
                            variant="ghost"
                            type="button"
                            onClick={() => copyLogToClipboard(activeLog)}
                            className="inline-flex items-center gap-1 text-xs text-brand-600 hover:underline"
                          >
                            <span>
                              {copiedId === activeLog.id
                                ? "Copied!"
                                : "Copy technical details"}
                            </span>
                          </Button>
                        </div>
                        <div className="max-h-72 overflow-y-auto rounded-xl border border-line bg-slate-900 p-4 text-xs font-mono text-emerald-400 select-text">
                          <pre className="whitespace-pre-wrap break-all">
                            {activeLog.log || "No details recorded."}
                          </pre>
                        </div>
                      </div>
                    </details>
                  </>
                );
              })()}
            </div>
            <div className="flex items-center justify-between border-t border-line bg-paper/40 p-4 sm:p-5">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink-500">
                <svg
                  className="h-4 w-4"
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                >
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M12 11c1.657 0 3 1.343 3 3v3H9v-3c0-1.657 1.343-3 3-3zm6 9H6a1 1 0 01-1-1v-5a1 1 0 011-1h12a1 1 0 011 1v5a1 1 0 01-1 1zm-9-9V7a3 3 0 116 0v4"
                  />
                </svg>
                Read-only record
              </span>
              <Button
                variant="ghost"
                type="button"
                onClick={() => setActiveLog(null)}
                className="rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-900"
              >
                Close
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

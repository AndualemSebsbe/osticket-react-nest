import {
  Ban,
  BookOpen,
  Building,
  CalendarClock,
  ClipboardList,
  Clock,
  FileCode,
  FileText,
  Filter,
  FolderOpen,
  Gauge,
  GitBranch,
  Info,
  KeyRound,
  LayoutDashboard,
  List,
  ListChecks,
  Mail,
  MessageSquareText,
  Puzzle,
  ScrollText,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Stethoscope,
  Tags,
  Ticket,
  UserCheck,
  UserCog,
  Users,
  UsersRound,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { isAdminRole, isStaffRole, isSuperAdminOnlyPath } from "../lib/roles";
import type { UserRole } from "../types";

export type NavItem = {
  to: string;
  label: string;
  end?: boolean;
  icon?: LucideIcon;
};

export type NavGroup = {
  id: string;
  label: string;
  icon: LucideIcon;
  items: NavItem[];
};

export const agentGroups: NavGroup[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: Gauge,
    items: [
      { to: "/scp", label: "Dashboard", end: true, icon: LayoutDashboard },
      { to: "/scp/directory", label: "Agent Directory", icon: UserCog },
    ],
  },
  {
    id: "system",
    label: "System",
    icon: ScrollText,
    items: [{ to: "/scp/admin/logs", label: "System Logs", icon: ScrollText }],
  },
  {
    id: "users",
    label: "Users",
    icon: Users,
    items: [
      { to: "/scp/users", label: "User Directory", icon: Users },
    ],
  },
  {
    id: "tasks",
    label: "Tasks",
    icon: ListChecks,
    items: [{ to: "/scp/tasks", label: "Tasks", icon: ListChecks }],
  },
  {
    id: "tickets",
    label: "Tickets",
    icon: Ticket,
    items: [{ to: "/scp/tickets", label: "Tickets", icon: Ticket }],
  },
  {
    id: "knowledgebase",
    label: "Knowledgebase",
    icon: BookOpen,
    items: [
      { to: "/scp/kb", label: "FAQs", icon: BookOpen },
      { to: "/scp/kb?tab=categories", label: "Categories", icon: FolderOpen },
      { to: "/scp/canned", label: "Canned Responses", icon: MessageSquareText },
    ],
  },
];

const agentOnlyGroups: NavGroup[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: Gauge,
    items: [{ to: "/scp", label: "Dashboard", end: true, icon: LayoutDashboard }],
  },
  {
    id: "system",
    label: "System",
    icon: ScrollText,
    items: [{ to: "/scp/admin/logs", label: "System Logs", icon: ScrollText }],
  },
  {
    id: "workspace",
    label: "Workspace",
    icon: Ticket,
    items: [
      { to: "/scp/tickets", label: "Tickets", icon: Ticket },
      { to: "/scp/tasks", label: "Tasks", icon: ListChecks },
      { to: "/scp/canned", label: "Canned Responses", icon: MessageSquareText },
    ],
  },
];

/** Flat list for places that still need it (command palette, etc.) */
export const agentNav: NavItem[] = agentGroups.flatMap((g) => g.items);

export const agentTabs: { id: string; label: string; to: string }[] = [
  { id: "dashboard", label: "Dashboard", to: "/scp" },
  { id: "users", label: "Users", to: "/scp/users" },
  { id: "tasks", label: "Tasks", to: "/scp/tasks" },
  { id: "tickets", label: "Tickets", to: "/scp/tickets" },
  { id: "kb", label: "Knowledgebase", to: "/scp/kb" },
];

export const agentOnlyTabs: { id: string; label: string; to: string }[] = [
  { id: "dashboard", label: "Dashboard", to: "/scp" },
  { id: "system", label: "System Log", to: "/scp/admin/logs" },
  { id: "tasks", label: "Tasks", to: "/scp/tasks" },
  { id: "tickets", label: "Tickets", to: "/scp/tickets" },
  { id: "canned", label: "Canned Responses", to: "/scp/canned" },
];

export const ticketQueues = [
  { id: "open", label: "Open" },
  { id: "answered", label: "Answered" },
  { id: "mine", label: "My Tickets" },
  { id: "overdue", label: "Overdue" },
  { id: "closed", label: "Closed" },
  { id: "reopened", label: "Reopened" },
  { id: "assigned", label: "Assigned" },
  { id: "unassigned", label: "Unassigned" },
  { id: "pending", label: "Pending" },
  { id: "all", label: "All Tickets" },
] as const;

export const adminGroups: NavGroup[] = [
  {
    id: "dashboard",
    label: "Dashboard",
    icon: Gauge,
    items: [
      {
        to: "/scp/admin",
        label: "Dashboard",
        end: true,
        icon: LayoutDashboard,
      },
      { to: "/scp/admin/logs", label: "System Logs", icon: ScrollText },
      { to: "/scp/admin/info", label: "Information", icon: Info },
    ],
  },
  {
    id: "workspace",
    label: "Workspace",
    icon: Ticket,
    items: [
      { to: "/scp/tickets", label: "Tickets", icon: Ticket },
      { to: "/scp/tasks", label: "Tasks", icon: ListChecks },
      { to: "/scp/canned", label: "Canned Responses", icon: MessageSquareText },
    ],
  },
  {
    id: "settings",
    label: "Settings",
    icon: Settings2,
    items: [
      { to: "/scp/admin/settings?t=company", label: "Company", icon: Building },
      { to: "/scp/admin/settings?t=system", label: "System", icon: Settings2 },
      { to: "/scp/admin/settings?t=tickets", label: "Tickets", icon: Ticket },
      { to: "/scp/admin/settings?t=tasks", label: "Task", icon: ListChecks },
      { to: "/scp/admin/settings?t=agents", label: "Agents", icon: UserCog },
      { to: "/scp/admin/settings?t=users", label: "User", icon: Users },
      {
        to: "/scp/admin/settings?t=kb",
        label: "Knowledgebase",
        icon: BookOpen,
      },
    ],
  },
  {
    id: "manage",
    label: "Manage",
    icon: SlidersHorizontal,
    items: [
      { to: "/scp/admin/topics", label: "Help topics", icon: Tags },
      { to: "/scp/admin/filters", label: "Ticket Filters", icon: Filter },
      { to: "/scp/admin/slas", label: "SLA plans", icon: Clock },
      { to: "/scp/admin/schedules", label: "Schedules", icon: CalendarClock },
      { to: "/scp/admin/apikeys", label: "API keys", icon: KeyRound },
      { to: "/scp/admin/pages", label: "Pages", icon: FileText },
      { to: "/scp/admin/forms", label: "Forms", icon: ClipboardList },
      { to: "/scp/admin/lists", label: "Lists", icon: List },
      { to: "/scp/admin/plugins", label: "Plugins", icon: Puzzle },
    ],
  },
  {
    id: "emails",
    label: "Emails",
    icon: Mail,
    items: [
      { to: "/scp/admin/emails", label: "Email", icon: Mail },
      { to: "/scp/admin/email-settings", label: "Settings", icon: Settings2 },
      { to: "/scp/admin/banlist", label: "Ban List", icon: Ban },
      { to: "/scp/admin/templates", label: "Templates", icon: FileCode },
      { to: "/scp/admin/diagnostic", label: "Diagnostics", icon: Stethoscope },
    ],
  },
  {
    id: "staff",
    label: "Agents",
    icon: UsersRound,
    items: [
      { to: "/scp/admin/staff", label: "Agents", icon: UserCog },
      { to: "/scp/admin/teams", label: "Teams", icon: UsersRound },
      { to: "/scp/admin/roles", label: "Roles", icon: ShieldCheck },
      { to: "/scp/admin/departments", label: "Departments", icon: Building },
    ],
  },
  {
    id: "users",
    label: "Users",
    icon: Users,
    items: [
      { to: "/scp/admin/users", label: "Users verification", icon: UserCheck },
      { to: "/scp/admin/branches", label: "Branches", icon: GitBranch },
    ],
  },
  {
    id: "knowledgebase",
    label: "Knowledgebase",
    icon: BookOpen,
    items: [
      { to: "/scp/admin/kb/faqs", label: "FAQs", icon: BookOpen },
      { to: "/scp/admin/kb/categories", label: "Categories", icon: FolderOpen },
      { to: "/scp/admin/kb/canned", label: "Canned Responses", icon: MessageSquareText },
    ],
  },
];

export const adminNavItems = adminGroups.flatMap((g) => g.items);

/** Admin-only navigation with superadmin-only sections removed. */
export function adminGroupsForRole(role?: UserRole | null): NavGroup[] {
  if (!isAdminRole(role)) return [];
  return adminGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (role === "superadmin") {
          // Superadmin manages canned responses under Knowledgebase -> Canned Responses.
          return !(group.id === "workspace" && item.to === "/scp/canned");
        }
        return !isSuperAdminOnlyPath(item.to);
      }),
    }))
    .filter((group) => group.items.length > 0);
}

/** Staff navigation for agents and administrators alike. */
export function agentGroupsForRole(role?: UserRole | null): NavGroup[] {
  if (!isStaffRole(role)) return [];
  if (role === 'agent') {
    return agentOnlyGroups;
  }
  return agentGroups;
}

function toPath(to: string) {
  return to.split("?")[0];
}

function matchesPath(pathname: string, item: NavItem) {
  const base = toPath(item.to);
  // Advanced search is part of the ticket workspace.
  if ((pathname === '/scp/search' || pathname.startsWith('/scp/search/')) && base === '/scp/tickets') return true;
  return item.end
    ? pathname === base
    : pathname === base || pathname.startsWith(`${base}/`);
}

export function agentGroupForPath(pathname: string, role?: UserRole | null) {
  const list = role === 'agent' ? agentOnlyGroups : agentGroups;
  return (
    list.find((g) =>
      g.items.some((item) => matchesPath(pathname, item)),
    ) ?? list[0]
  );
}

export function adminGroupForPath(pathname: string) {
  return (
    adminGroups.find((g) =>
      g.items.some((item) => matchesPath(pathname, item)),
    ) ?? adminGroups[0]
  );
}

export function adminItemForPath(pathname: string) {
  const group = adminGroupForPath(pathname);
  return (
    group.items.find((item) => matchesPath(pathname, item)) ?? group.items[0]
  );
}

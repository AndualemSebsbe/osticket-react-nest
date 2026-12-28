import { useEffect, type ReactNode } from 'react'
import { Navigate, Outlet, Route, Routes, useLocation } from 'react-router-dom'
import { CommandPalette } from './components/CommandPalette'
import { AuthProvider, useAuth } from './context/AuthContext'
import { DialogProvider } from './context/DialogContext'
import { ThemeProvider } from './context/ThemeContext'
import { hydratePublicAppStateFromApi, hydratePublicBrandingFromApi } from './lib/store'
import { isAdminRole, isAdminWorkspacePath, isSharedStaffPath, isStaffRole } from './lib/roles'
import { ClientLayout } from './layouts/ClientLayout'
import { StaffLayout } from './layouts/StaffLayout'
import { CheckStatusPage } from './pages/CheckStatusPage'
import { FaqPage } from './pages/FaqPage'
import { ForgotPasswordPage } from './pages/ForgotPasswordPage'
import { HomePage } from './pages/HomePage'
import { KnowledgeBasePage } from './pages/KnowledgeBasePage'
import { LoginPage } from './pages/LoginPage'
import { OpenTicketPage } from './pages/OpenTicketPage'
import { ProfilePage } from './pages/ProfilePage'
import { RegisterPage } from './pages/RegisterPage'
import { ThanksPage } from './pages/ThanksPage'
import {
  AdminApiKeysPage,
  AdminAuditsPage,
  AdminBanlistPage,
  AdminBranchesPage,
  AdminCategoriesPage,
  AdminDashboardPage,
  AdminDepartmentsPage,
  AdminDiagnosticPage,
  AdminEmailSettingsPage,
  AdminEmailsPage,
  AdminFiltersPage,
  AdminInfoPage,
  AdminListsPage,
  AdminLogsPage,
  AdminPagesPage,
  AdminPluginsPage,
  AdminRolesPage,
  AdminSchedulesPage,
  AdminSettingsPage,
  AdminSlasPage,
  AdminStaffPage,
  AdminTeamsPage,
  AdminTemplatesPage,
  AdminUserVerificationPage,
  RequireAdmin,
  RequireStaff,
  RequireSuperAdmin,
} from './pages/admin/AdminPages'
import { AdminHelpTopicsPage } from './pages/admin/AdminHelpTopicsPage'
import { AdminFormsPage } from './pages/admin/AdminFormsPage'
import {
  AdminKbCannedPage,
  AdminKbCategoriesPage,
  AdminKbFaqsPage,
} from './pages/admin/AdminKnowledgebasePages'
import { StaffDashboardPage } from './pages/staff/StaffDashboardPage'
import { AdminQueuesPage } from './pages/admin/AdminQueuesPage'
import {
  StaffCannedPage,
  StaffKbManagePage,
  StaffOrgPage,
  StaffOrgsPage,
  StaffProfilePage,
  StaffTaskPage,
  StaffTasksPage,
  StaffUserPage,
  StaffUsersPage,
} from './pages/staff/StaffExtraPages'
import { StaffLoginPage } from './pages/staff/StaffLoginPage'
import { StaffOpenTicketPage } from './pages/staff/StaffOpenTicketPage'
import { StaffQueuePage } from './pages/staff/StaffQueuePage'
import { StaffSearchPage } from './pages/staff/StaffSearchPage'
import { StaffTicketPage } from './pages/staff/StaffTicketPage'
import { EditTicketPage } from './pages/EditTicketPage'
import { TicketsPage } from './pages/TicketsPage'
import { TicketViewPage } from './pages/TicketViewPage'

function ClientShell() {
  return (
    <ClientLayout>
      <Outlet />
    </ClientLayout>
  )
}

function StaffShell() {
  const { user, ready } = useAuth()
  const location = useLocation()
  if (!ready) return <div className="grid min-h-dvh place-items-center text-sm text-ink-500">Checking your session…</div>
  const role = user?.role
  if (!isStaffRole(role)) {
    return <Navigate to="/scp/login" replace />
  }

  // Each tier has one fixed panel. Admin/superadmin accounts normally use the
  // admin panel; they are also allowed the ticket/task workspace so they can
  // create tasks and assign tickets to their agents. The profile is the only
  // other shared staff page. System Logs is the only admin-panel page agents
  // may open (read-only, scoped to their own activity by the backend).
  const path = location.pathname
  const inAdminPanel = path === '/scp/admin' || path.startsWith('/scp/admin/')
  const sharedStaffPath = isSharedStaffPath(path)
  const adminTicketTaskPath = isAdminWorkspacePath(path)
  const agentAllowedAdminPath = path === '/scp/admin/logs' || path.startsWith('/scp/admin/logs/')
  if (inAdminPanel && !isAdminRole(role) && !agentAllowedAdminPath) {
    return <Navigate to="/scp" replace />
  }
  if (!inAdminPanel && !sharedStaffPath && isAdminRole(role) && !adminTicketTaskPath) {
    return <Navigate to="/scp/admin" replace />
  }
  return <StaffLayout />
}

function RequireClient({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth()
  if (!ready) return <div className="grid min-h-dvh place-items-center text-sm text-ink-500">Checking your session…</div>
  if (!user) return <Navigate to="/login" replace />
  return children
}

function AdminShell() {
  return (
    <RequireStaff>
      <Outlet />
    </RequireStaff>
  )
}

export default function App() {
  useEffect(() => {
    void hydratePublicAppStateFromApi().catch((error) => console.warn('[public postgres data]', error instanceof Error ? error.message : error))
    void hydratePublicBrandingFromApi().catch(() => {})
  }, [])
  return (
    <ThemeProvider>
      <AuthProvider>
        <DialogProvider>
          <CommandPalette />
          <Routes>
            <Route element={<ClientShell />}>
              <Route path="/" element={<HomePage />} />
              <Route path="/open" element={<RequireClient><OpenTicketPage /></RequireClient>} />
              <Route path="/status" element={<RequireClient><CheckStatusPage /></RequireClient>} />
              <Route path="/kb" element={<KnowledgeBasePage />} />
              <Route path="/kb/:id" element={<FaqPage />} />
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot" element={<ForgotPasswordPage />} />
              <Route path="/thanks" element={<ThanksPage />} />
              <Route path="/tickets" element={<TicketsPage />} />
              <Route path="/tickets/:id/edit" element={<EditTicketPage />} />
              <Route path="/tickets/:id" element={<TicketViewPage />} />
              <Route path="/profile" element={<ProfilePage />} />
            </Route>
            <Route path="/scp/login" element={<StaffLoginPage />} />
            <Route path="/scp/login/pwreset" element={<ForgotPasswordPage staff />} />
            <Route path="/scp" element={<StaffShell />}>
              <Route index element={<StaffDashboardPage />} />
              <Route path="directory" element={<RequireAdmin><StaffUsersPage /></RequireAdmin>} />
              <Route path="tickets" element={<StaffQueuePage />} />
              <Route path="tickets/new" element={<StaffOpenTicketPage />} />
              <Route path="tickets/:id" element={<StaffTicketPage />} />
              <Route path="search" element={<StaffSearchPage />} />
              <Route path="tasks" element={<StaffTasksPage />} />
              <Route path="tasks/:id" element={<StaffTaskPage />} />
              <Route path="users" element={<StaffUsersPage />} />
              <Route path="users/:id" element={<StaffUserPage />} />
              <Route path="orgs" element={<RequireSuperAdmin><StaffOrgsPage /></RequireSuperAdmin>} />
              <Route path="orgs/:id" element={<RequireSuperAdmin><StaffOrgPage /></RequireSuperAdmin>} />
              <Route path="kb" element={<StaffKbManagePage />} />
              <Route path="canned" element={<StaffCannedPage />} />
              <Route path="profile" element={<StaffProfilePage />} />
              <Route path="admin" element={<AdminShell />}>
                <Route index element={<RequireAdmin><AdminDashboardPage /></RequireAdmin>} />
                <Route path="logs" element={<AdminLogsPage />} />
                <Route path="staff" element={<RequireAdmin><AdminStaffPage /></RequireAdmin>} />
                <Route path="audits" element={<RequireSuperAdmin><AdminAuditsPage /></RequireSuperAdmin>} />
                <Route path="info" element={<RequireSuperAdmin><AdminInfoPage /></RequireSuperAdmin>} />
                <Route path="settings" element={<RequireSuperAdmin><AdminSettingsPage /></RequireSuperAdmin>} />
                <Route path="topics" element={<RequireSuperAdmin><AdminHelpTopicsPage /></RequireSuperAdmin>} />
                <Route path="filters" element={<RequireSuperAdmin><AdminFiltersPage /></RequireSuperAdmin>} />
                <Route path="queues" element={<RequireSuperAdmin><AdminQueuesPage /></RequireSuperAdmin>} />
                <Route path="slas" element={<RequireSuperAdmin><AdminSlasPage /></RequireSuperAdmin>} />
                <Route path="schedules" element={<RequireSuperAdmin><AdminSchedulesPage /></RequireSuperAdmin>} />
                <Route path="apikeys" element={<RequireSuperAdmin><AdminApiKeysPage /></RequireSuperAdmin>} />
                <Route path="pages" element={<RequireSuperAdmin><AdminPagesPage /></RequireSuperAdmin>} />
                <Route path="forms" element={<RequireSuperAdmin><AdminFormsPage /></RequireSuperAdmin>} />
                <Route path="lists" element={<RequireSuperAdmin><AdminListsPage /></RequireSuperAdmin>} />
                <Route path="categories" element={<RequireSuperAdmin><AdminCategoriesPage /></RequireSuperAdmin>} />
                <Route path="plugins" element={<RequireSuperAdmin><AdminPluginsPage /></RequireSuperAdmin>} />
                <Route path="emails" element={<RequireSuperAdmin><AdminEmailsPage /></RequireSuperAdmin>} />
                <Route path="email-settings" element={<RequireSuperAdmin><AdminEmailSettingsPage /></RequireSuperAdmin>} />
                <Route path="banlist" element={<RequireSuperAdmin><AdminBanlistPage /></RequireSuperAdmin>} />
                <Route path="templates" element={<RequireSuperAdmin><AdminTemplatesPage /></RequireSuperAdmin>} />
                <Route path="diagnostic" element={<RequireSuperAdmin><AdminDiagnosticPage /></RequireSuperAdmin>} />
                <Route path="users" element={<RequireSuperAdmin><AdminUserVerificationPage /></RequireSuperAdmin>} />
                <Route path="branches" element={<RequireSuperAdmin><AdminBranchesPage /></RequireSuperAdmin>} />
                <Route path="teams" element={<RequireSuperAdmin><AdminTeamsPage /></RequireSuperAdmin>} />
                <Route path="roles" element={<RequireSuperAdmin><AdminRolesPage /></RequireSuperAdmin>} />
                <Route path="departments" element={<RequireSuperAdmin><AdminDepartmentsPage /></RequireSuperAdmin>} />
                <Route path="kb" element={<Navigate to="/scp/admin/kb/faqs" replace />} />
                <Route path="kb/faqs" element={<RequireSuperAdmin><AdminKbFaqsPage /></RequireSuperAdmin>} />
                <Route path="kb/categories" element={<RequireSuperAdmin><AdminKbCategoriesPage /></RequireSuperAdmin>} />
                <Route path="kb/canned" element={<RequireSuperAdmin><AdminKbCannedPage /></RequireSuperAdmin>} />
              </Route>
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </DialogProvider>
      </AuthProvider>
    </ThemeProvider>
  )
}

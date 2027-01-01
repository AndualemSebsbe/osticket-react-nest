import type {
  CannedResponse,
  CmsPage,
  CustomForm,
  Database,
  Department,
  EmailAccount,
  EmailTemplate,
  Faq,
  FaqCategory,
  HelpTopic,
  Message,
  SystemSettings,
  Task,
  Ticket,
  TicketQueue,
  TicketStatus,
  TicketStatusOption,
  User,
} from '../types'
import { seed } from './seed'
import { isAdminRole, isStaffRole, isSuperAdminRole, type StaffRole } from './roles'
import {
  ApiRequestError,
  banApiTicketEmail,
  createApiTask,
  deleteApiTicket,
  getApiAppState,
  getApiPublicAppState,
  getApiPublicBranding,
  getApiStaffTicket,
  listApiAccountTickets,
  listApiDepartments,
  listApiDirectoryUsers,
  listApiForms,
  listApiHelpTopics,
  listApiLists,
  listApiOrganizations,
  listApiPublicHelpTopics,
  listApiRoles,
  listApiSchedules,
  listApiSlaPlans,
  listApiStaffDepartments,
  listApiTasks,
  listApiTeams,
  listApiTickets,
  listApiAssignableStaff,
  listApiCannedResponses,
  lockApiTicket,
  reopenApiClientTicket,
  mergeApiTicket,
  unmergeApiTicket,
  linkApiTicket,
  unlinkApiTicket,
  referApiTicket,
  setApiTicketAnswered,
  updateApiTicketMessage,
  mirrorReply,
  mirrorTicket,
  registerApiUser,
  saveApiAppState,
  saveApiTicketCollaborators,
  unlockApiTicket,
  updateApiTask,
  updateApiTicket,
  updateApiUserVerification,
  type ApiClientUser,
  type ApiPersistedMessage,
  type ApiPersistedTicket,
} from './api'

const KEY = 'ctms-react-db-v4'
const SESSION = 'ctms-react-session'

const now = () => new Date().toISOString()
const id = () => crypto.randomUUID()
const ticketNumber = () => String(Math.floor(100000 + Math.random() * 900000))
const taskNumber = () => String(1000 + Math.floor(Math.random() * 8000))
const ticketAttachmentExtensions = new Set(['pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'zip'])
const postgresStateKeys: Array<keyof Database> = ['faqs','categories','teams','roles','slas','filters','emails','banlist','templates','logs','apiKeys','pages','forms','lists','plugins','schedules','queues','audits','settings']

function migrate(raw: Partial<Database>): Database {
  const base = seed()
  const db: Database = {
    ...base,
    ...raw,
    users: raw.users?.length ? raw.users : base.users,
    departments: raw.departments?.length ? raw.departments : base.departments,
    topics: (raw.topics ?? base.topics).map((t) => ({ ...t, active: t.active ?? true })),
    tickets: raw.tickets ?? base.tickets,
    messages: raw.messages ?? base.messages,
    faqs: (raw.faqs ?? base.faqs).map((f) => ({ ...f, published: f.published ?? true })),
    categories: (raw.categories ?? base.categories).map((c) => ({ ...c, published: c.published ?? true })),
    organizations: raw.organizations ?? base.organizations,
    teams: raw.teams ?? base.teams,
    roles: raw.roles ?? base.roles,
    slas: raw.slas ?? base.slas,
    filters: raw.filters ?? base.filters,
    emails: raw.emails ?? base.emails,
    banlist: raw.banlist ?? base.banlist,
    templates: raw.templates ?? base.templates,
    canned: raw.canned ?? base.canned,
    tasks: raw.tasks ?? base.tasks,
    logs: raw.logs ?? base.logs,
    apiKeys: raw.apiKeys ?? base.apiKeys,
    pages: raw.pages ?? base.pages,
    forms: raw.forms ?? base.forms,
    lists: raw.lists ?? base.lists,
    plugins: raw.plugins ?? base.plugins,
    schedules: raw.schedules ?? base.schedules,
    queues: raw.queues?.length ? raw.queues : base.queues,
    audits: raw.audits ?? base.audits,
    settings: { ...base.settings, ...raw.settings },
  }
  cleanupPollutedState(db)
  return db
}

function normalizePages(rows: any[]): CmsPage[] {
  return rows.map((row) => {
    const rawType = String(row?.type || 'landing').toLowerCase().replace(/_/g, '-')
    const type: CmsPage['type'] =
      rawType === 'thank-you' || rawType === 'thankyou'
        ? 'thank-you'
        : rawType === 'offline'
          ? 'offline'
          : rawType === 'registration'
            ? 'registration'
            : 'landing'
    return {
      id: String(row?.id ?? ''),
      name: String(row?.name ?? row?.title ?? ''),
      type,
      body: String(row?.body ?? row?.content ?? ''),
      active: row?.active !== undefined ? Boolean(row.active) : Number(row?.isactive ?? row?.is_active ?? 1) !== 0,
    }
  })
}

function normalizeFaqs(rows: any[]): Faq[] {
  return rows.map((row) => ({
    id: String(row?.id ?? ''),
    categoryId: String(row?.categoryId ?? row?.category_id ?? ''),
    question: String(row?.question ?? ''),
    answer: String(row?.answer ?? ''),
    published: row?.published !== undefined ? Boolean(row.published) : Number(row?.ispublished ?? 1) !== 0,
  }))
}

function normalizeCategories(rows: any[]): FaqCategory[] {
  return rows.map((row) => ({
    id: String(row?.id ?? ''),
    name: String(row?.name ?? ''),
    description: String(row?.description ?? ''),
    published: row?.published !== undefined ? Boolean(row.published) : Number(row?.ispublic ?? 1) !== 0,
  }))
}

function normalizeBanlist(rows: any[]): Database['banlist'] {
  return rows.map((row) => ({
    id: String(row?.id ?? ''),
    email: String(row?.email ?? ''),
    reason: String(row?.reason ?? ''),
  }))
}

const LEGACY_USER_IDS = new Set(['u-maria', 'u-jordan', 'u-alex', 'u-priya'])
const LEGACY_USER_EMAILS = new Set([
  'maria@acme.com',
  'jordan@acme.com',
  'alex@support.local',
  'priya@support.local',
])
const LEGACY_DEPARTMENT_IDS = new Set(['d-support', 'd-billing', 'd-sales'])
const LEGACY_TOPIC_IDS = new Set(['t-general', 't-access', 't-billing', 't-bug', 't-feature'])
const LEGACY_TICKET_IDS = new Set(['tk-1', 'tk-2', 'tk-3', 'tk-4'])
const LEGACY_TICKET_NUMBERS = new Set(['481204', '481188', '480991', '479550'])
const LEGACY_MESSAGE_IDS = new Set(['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7', 'm8', 'm9'])
const LEGACY_CATEGORY_IDS = new Set(['c-start', 'c-tickets', 'c-billing'])
const LEGACY_FAQ_IDS = new Set(['f1', 'f2', 'f3', 'f4', 'f5'])
const LEGACY_ORG_IDS = new Set(['o-acme', 'o-north'])
const LEGACY_TEAM_IDS = new Set(['tm-front', 'tm-leads'])
const LEGACY_ROLE_IDS = new Set(['r-admin', 'r-agent', 'r-expanded'])
const LEGACY_SLA_IDS = new Set(['sla-default', 'sla-billing'])
const LEGACY_FILTER_IDS = new Set(['flt-vip', 'flt-spam'])
const LEGACY_EMAIL_IDS = new Set(['em-support', 'em-alerts'])
const LEGACY_TEMPLATE_IDS = new Set(['tpl-en', 'tpl-es'])
const LEGACY_CANNED_IDS = new Set(['can-1', 'can-2', 'can-3'])
const LEGACY_TASK_IDS = new Set(['task-1', 'task-2'])
const LEGACY_LOG_IDS = new Set(['log-1', 'log-2', 'log-3'])
const LEGACY_API_KEY_IDS = new Set(['api-1'])
const LEGACY_PAGE_IDS = new Set(['pg-land', 'pg-thanks', 'pg-off'])
const LEGACY_FORM_IDS = new Set(['frm-ticket', 'frm-user'])
const LEGACY_LIST_IDS = new Set(['lst-src', 'lst-pri'])
const LEGACY_PLUGIN_IDS = new Set(['pl-auth', 'pl-audit'])
const LEGACY_SCHEDULE_IDS = new Set(['sch-biz', 'sch-24'])
const LEGACY_AUDIT_IDS = new Set(['aud-1', 'aud-2'])

function purgeLegacyRecords(db: Database) {
  const has = (set: Set<string>, value: unknown) => set.has(String(value ?? ''))
  db.users = db.users.filter((user) =>
    !has(LEGACY_USER_IDS, user.id) && !LEGACY_USER_EMAILS.has(String(user.email || '').trim().toLowerCase())
  )
  db.departments = db.departments.filter((department) => !has(LEGACY_DEPARTMENT_IDS, department.id))
  db.topics = db.topics.filter((topic) => !has(LEGACY_TOPIC_IDS, topic.id))
  db.tickets = db.tickets.filter((ticket) =>
    !has(LEGACY_TICKET_IDS, ticket.id) && !has(LEGACY_TICKET_NUMBERS, ticket.number)
  )
  db.messages = db.messages.filter((message) =>
    !has(LEGACY_MESSAGE_IDS, message.id) && !has(LEGACY_TICKET_IDS, message.ticketId)
  )
  db.categories = db.categories.filter((category) => !has(LEGACY_CATEGORY_IDS, category.id))
  db.faqs = db.faqs.filter((faq) => !has(LEGACY_FAQ_IDS, faq.id))
  db.organizations = db.organizations.filter((organization) => !has(LEGACY_ORG_IDS, organization.id))
  db.teams = db.teams.filter((team) => !has(LEGACY_TEAM_IDS, team.id))
  db.roles = db.roles.filter((role) => !has(LEGACY_ROLE_IDS, role.id))
  db.slas = db.slas.filter((sla) => !has(LEGACY_SLA_IDS, sla.id))
  db.filters = db.filters.filter((filter) => !has(LEGACY_FILTER_IDS, filter.id))
  db.emails = db.emails.filter((email) => !has(LEGACY_EMAIL_IDS, email.id))
  db.banlist = db.banlist.filter((entry) => !has(new Set(['ban-1']), entry.id) && String(entry.email || '').toLowerCase() !== 'spam@example.com')
  db.templates = db.templates.filter((template) => !has(LEGACY_TEMPLATE_IDS, template.id))
  db.canned = db.canned.filter((canned) => !has(LEGACY_CANNED_IDS, canned.id))
  db.tasks = db.tasks.filter((task) => !has(LEGACY_TASK_IDS, task.id))
  db.logs = db.logs.filter((log) => !has(LEGACY_LOG_IDS, log.id))
  db.apiKeys = db.apiKeys.filter((apiKey) => !has(LEGACY_API_KEY_IDS, apiKey.id))
  db.pages = db.pages.filter((page) => !has(LEGACY_PAGE_IDS, page.id))
  db.forms = db.forms.filter((form) => !has(LEGACY_FORM_IDS, form.id))
  db.lists = db.lists.filter((list) => !has(LEGACY_LIST_IDS, list.id))
  db.plugins = db.plugins.filter((plugin) => !has(LEGACY_PLUGIN_IDS, plugin.id))
  db.schedules = db.schedules.filter((schedule) => !has(LEGACY_SCHEDULE_IDS, schedule.id))
  db.audits = db.audits.filter((audit) => !has(LEGACY_AUDIT_IDS, audit.id))

  const settings = db.settings
  if (settings) {
    const legacyValues: Partial<Record<keyof SystemSettings, string[]>> = {
      companyName: ['support local'],
      website: ['https://support.local', 'support.local'],
      phone: ['+1 800 555 0199'],
      address: ['100 help desk way, san francisco, ca'],
      helpdeskName: ['ctms support center'],
      defaultDeptId: ['d-support'],
    }
    for (const [field, values] of Object.entries(legacyValues) as Array<[keyof SystemSettings, string[]]>) {
      const current = String(settings[field] ?? '').trim()
      if (values.includes(current.toLowerCase())) (settings as any)[field] = ''
    }
    if (String(settings.defaultFromEmail || '').toLowerCase().includes('support.local')) {
      settings.defaultFromEmail = ''
    }
  }
}

/**
 * Older API snapshots could synthesize client/staff records with blank emails
 * and placeholder help topics/departments from legacy seed ids. Remove those
 * unreferenced placeholders so dropdowns and ticket validation only see real
 * directory records.
 */
function cleanupPollutedState(db: Database) {
  purgeLegacyRecords(db)
  const placeholderUsers = db.users.filter((u) =>
    !String(u.email || '').trim() && (u.id.startsWith('api-staff-') || u.id.startsWith('api-user-'))
  )
  if (placeholderUsers.length) {
    const replacements = new Map<string, string>()
    for (const person of placeholderUsers) {
      const name = String(person.name || '').trim().toLowerCase()
      const match = name
        ? db.users.find((u) => !placeholderUsers.includes(u) && u.role === person.role && String(u.email || '').trim() && String(u.name || '').trim().toLowerCase() === name)
        : undefined
      replacements.set(person.id, match?.id || 'system')
    }
    const removed = new Set(placeholderUsers.map((u) => u.id))
    for (const ticket of db.tickets) {
      if (removed.has(ticket.userId)) ticket.userId = replacements.get(ticket.userId) || ticket.userId
      if (ticket.collaboratorIds) ticket.collaboratorIds = ticket.collaboratorIds.map((id) => removed.has(id) ? replacements.get(id) || id : id)
      if (ticket.assigneeId && removed.has(ticket.assigneeId)) ticket.assigneeId = undefined
    }
    for (const message of db.messages) {
      if (removed.has(message.authorId)) message.authorId = replacements.get(message.authorId) || 'system'
    }
    db.users = db.users.filter((u) => !removed.has(u.id))
  }
  const referencedTopicIds = new Set(db.tickets.map((t) => t.topicId))
  db.topics = db.topics.filter((t) => !(t.id.startsWith('api-topic-') && !referencedTopicIds.has(t.id)))
  const referencedDeptIds = new Set(db.tickets.map((t) => t.deptId).filter(Boolean))
  db.departments = db.departments.filter((d) =>
    !(((!d.name || !d.name.trim()) || d.id.startsWith('api-dept-')) && !referencedDeptIds.has(d.id))
  )
}

let cache: Database | null = null
/** Bumped on every persist so subscribers can detect changes even though the cached database object is mutated in place. */
let revision = 0
let appStateHydrated = false
let hydratingAppState = false
let workspaceHydratedKey = ''
let appStateSaveTimer: number | undefined
let appStateSaveQueue = Promise.resolve()
let lastPostgresStateSnapshot: Partial<Database> | null = null

function postgresStateSnapshot(data: Database): Partial<Database> {
  return Object.fromEntries(postgresStateKeys.map((key) => [key,data[key]])) as Partial<Database>
}

function queuePostgresStateSave(data: Database) {
  const token = clientSessionToken()
  const user = currentUser()
  if (!token || !user || !isStaffRole(user.role) || !appStateHydrated || hydratingAppState) return
  if (appStateSaveTimer) window.clearTimeout(appStateSaveTimer)
  const fullSnapshot = postgresStateSnapshot(data)
  const snapshot = lastPostgresStateSnapshot
    ? Object.fromEntries(postgresStateKeys.filter((key) => JSON.stringify(fullSnapshot[key]) !== JSON.stringify(lastPostgresStateSnapshot?.[key])).map((key) => [key,fullSnapshot[key]])) as Partial<Database>
    : fullSnapshot
  if (!Object.keys(snapshot).length) return
  appStateSaveTimer = window.setTimeout(() => {
    appStateSaveQueue = appStateSaveQueue
      .then(() => saveApiAppState(snapshot, token))
      .then(() => { lastPostgresStateSnapshot = { ...(lastPostgresStateSnapshot || {}), ...snapshot } })
      .catch((error) => console.error('[postgres app state save]', error))
  }, 250)
}

function load(): Database {
  if (cache) return cache
  try {
    const raw =
      localStorage.getItem(KEY) ??
      localStorage.getItem('ctms-react-db-v3') ??
      localStorage.getItem('ctms-react-db-v2') ??
      localStorage.getItem('ctms-react-db-v1')
    if (raw) {
      cache = migrate(JSON.parse(raw) as Partial<Database>)
      persist(cache)
      return cache
    }
  } catch {
    /* ignore */
  }
  cache = seed()
  persist(cache)
  return cache
}

// Cross-tab synchronization: settings (notably the default page size) changed
// in another tab/window are picked up immediately, so open lists re-render with
// the new value instead of holding a stale in-memory copy. The `storage` event
// only fires in other documents, so this never loops with local saves.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('storage', (event) => {
    if (event.key !== KEY || !event.newValue) return
    try {
      cache = migrate(JSON.parse(event.newValue) as Partial<Database>)
      revision += 1
      emit()
    } catch {
      // Ignore malformed cross-tab payloads; the next local save repairs state.
    }
  })
}

function persist(data: Database) {
  cache = data
  revision++
  localStorage.setItem(KEY, JSON.stringify(data))
  queuePostgresStateSave(data)
}

function save(data: Database) {
  persist(data)
}

const listeners = new Set<() => void>()

function emit() {
  listeners.forEach((fn) => fn())
}

export function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getDb(): Database {
  return load()
}

/** Snapshot value for useSyncExternalStore: changes on every store mutation. */
export function getRevision(): number {
  return revision
}

export function resetDemo() {
  cache = seed()
  persist(cache)
  emit()
}

function applySavedAppState(db: Database, state: Record<string, any> | null | undefined) {
  if (!state) return
  for (const key of postgresStateKeys) {
    if (!Object.hasOwn(state, key)) continue
    if (key === 'settings') {
      const prev = db.settings
      db.settings = {
        ...seed().settings,
        ...prev,
        ...(state.settings || {}),
        clientLogoId: state.settings?.clientLogoId || prev.clientLogoId || '0',
        staffLogoId: state.settings?.staffLogoId || prev.staffLogoId || '0',
        staffBackdropId: state.settings?.staffBackdropId || prev.staffBackdropId || '0',
      }
    } else if (key === 'faqs') {
      db.faqs = normalizeFaqs(Array.isArray(state.faqs) ? state.faqs : [])
    } else if (key === 'categories') {
      db.categories = normalizeCategories(Array.isArray(state.categories) ? state.categories : [])
    } else if (key === 'pages') {
      db.pages = normalizePages(Array.isArray(state.pages) ? state.pages : [])
    } else if (key === 'banlist') {
      db.banlist = normalizeBanlist(Array.isArray(state.banlist) ? state.banlist : [])
    } else {
      Object.assign(db, { [key]: state[key] })
    }
  }
  cleanupPollutedState(db)
}

export async function hydrateAppStateFromApi(token: string, _role: User['role']) {
  if (appStateHydrated) return
  const { state: savedState } = await getApiAppState(token)
  const db = load()
  if (savedState) {
    applySavedAppState(db, savedState)
    lastPostgresStateSnapshot = postgresStateSnapshot(db)
    hydratingAppState = true
    try {
      persist(db)
    } finally {
      hydratingAppState = false
    }
    emit()
  } else {
    lastPostgresStateSnapshot = postgresStateSnapshot(db)
  }
  appStateHydrated = true
  void hydratePublicBrandingFromApi()
}

function staffSessionActive() {
  return isStaffRole(currentUser()?.role)
}

export async function hydratePublicAppStateFromApi() {
  if (staffSessionActive()) return
  const [{ state }, publicTopics] = await Promise.all([
    getApiPublicAppState(),
    listApiPublicHelpTopics(),
  ])
  const db = load()
  if (state) {
    if (state.faqs) db.faqs = normalizeFaqs(state.faqs)
    if (state.categories) db.categories = normalizeCategories(state.categories)
    if (state.pages) db.pages = normalizePages(state.pages)
    if (state.banlist) db.banlist = normalizeBanlist(state.banlist)
    if (state.settings) {
      const prev = db.settings
      db.settings = {
        ...seed().settings,
        ...prev,
        ...state.settings,
        clientLogoId: state.settings.clientLogoId || prev.clientLogoId || '0',
        staffLogoId: state.settings.staffLogoId || prev.staffLogoId || '0',
        staffBackdropId: state.settings.staffBackdropId || prev.staffBackdropId || '0',
      }
    }
  }
  db.topics = (publicTopics.topics || []).filter((topic) => topic.active !== false).map((topic) => ({
    id: topic.id,
    name: topic.name,
    deptId: topic.deptId || '',
    hint: topic.hint || '',
    priority: (topic.priority as HelpTopic['priority']) || 'normal',
    slaId: topic.slaId || undefined,
    active: true,
  }))
  db.departments = (publicTopics.departments || []).map((department) => ({
    id: department.id,
    name: department.name,
    active: true,
  }))
  cleanupPollutedState(db)
  hydratingAppState = true
  try {
    persist(db)
  } finally {
    hydratingAppState = false
  }
  emit()
}

/** Fetch logo/backdrop IDs from the backend and store them in settings so all portals can display them. */
export async function hydratePublicBrandingFromApi() {
  try {
    const branding = await getApiPublicBranding()
    const db = load()
    db.settings = {
      ...db.settings,
      clientLogoId: branding.clientLogoId || '0',
      staffLogoId: branding.staffLogoId || '0',
      staffBackdropId: branding.staffBackdropId || '0',
    }
    hydratingAppState = true
    try {
      persist(db)
    } finally {
      hydratingAppState = false
    }
    emit()
  } catch {
    // non-critical – logos simply fall back to the default icon
  }
}

let publicSettingsPromise: Promise<number | undefined> | undefined

/**
 * Loads the public core settings (currently the configured default page size)
 * once per session and merges them into the local store. `/public-state` is
 * reachable by every role, so admin/agent accounts that do not hydrate the
 * full `/app-state` still receive the system "Default Page Size". Only the
 * page-size key is merged to avoid downgrading staff collections with the
 * public payload.
 */
export function hydratePublicSettingsFromApi(): Promise<number | undefined> {
  if (publicSettingsPromise) return publicSettingsPromise
  publicSettingsPromise = (async () => {
    try {
      const { state } = await getApiPublicAppState()
      const raw = Number(state?.settings?.maxPageSize)
      const size =
        Number.isFinite(raw) && raw >= 1
          ? Math.min(Math.floor(raw), 200)
          : undefined
      if (size === undefined) return undefined
      const db = load()
      if (Number(db.settings?.maxPageSize) !== size) {
        db.settings = { ...db.settings, maxPageSize: size }
        hydratingAppState = true
        try {
          persist(db)
        } finally {
          hydratingAppState = false
        }
        emit()
      }
      return size
    } catch {
      return undefined
    }
  })()
  return publicSettingsPromise
}

function mergeClientRecord(db: Database, fromId: string, toId: string) {
  if (!fromId || fromId === toId) return
  for (const ticket of db.tickets) {
    if (ticket.userId === fromId) ticket.userId = toId
    if (ticket.collaboratorIds?.includes(fromId)) ticket.collaboratorIds = ticket.collaboratorIds.map((value) => value === fromId ? toId : value)
  }
  for (const message of db.messages) {
    if (message.authorId === fromId) message.authorId = toId
  }
  db.users = db.users.filter((user) => !(user.role === 'client' && user.id === fromId))
}

function applyDirectoryUsers(db: Database, rows: any[]) {
  const rowsById = new Map<string, any>()
  for (const row of rows || []) {
    const rawId = String(row?.id ?? row?.userId ?? '').trim()
    if (!rawId) continue
    const localId = /^\d+$/.test(rawId) ? clientRecordId(rawId) : rawId
    if (!rowsById.has(localId)) rowsById.set(localId, row)
  }
  const keepIds = new Set<string>()
  for (const [localId, row] of rowsById) {
    // Staff accounts are managed separately from the client user directory;
    // never turn an admin/agent/superadmin into a selectable client record.
    const rowRole = String(row?.role || 'client').toLowerCase()
    if (rowRole !== 'client') continue
    const rawId = String(row?.id ?? row?.userId ?? '').trim()
    const email = String(row?.email || '').trim().toLowerCase()
    const matches = db.users.filter((user) => user.role === 'client' && (
      user.id === localId ||
      user.id === rawId ||
      (email && String(user.email || '').trim().toLowerCase() === email)
    ))
    let target = matches.find((user) => user.id === localId)
      ?? matches.find((user) => email && String(user.email || '').trim().toLowerCase() === email)
      ?? matches.find((user) => user.id === rawId)
      ?? matches[0]
    if (target && target.id !== localId) {
      const occupied = db.users.find((user) => user.role === 'client' && user.id === localId)
      if (occupied && occupied !== target) {
        mergeClientRecord(db, target.id, occupied.id)
        target = occupied
      } else {
        rekeyClientRecord(db, target.id, localId)
      }
    }
    for (const duplicate of matches) {
      if (!duplicate || duplicate === target) continue
      if (db.users.includes(duplicate)) mergeClientRecord(db, duplicate.id, localId)
    }
    const next: User = {
      id: localId,
      name: String(row?.name || target?.name || '').trim() || target?.name || '',
      email: String(row?.email || target?.email || '').trim(),
      phone: row?.phone !== undefined ? String(row.phone || '') : target?.phone,
      employeeId: row?.employeeId ? String(row.employeeId) : target?.employeeId,
      branchId: row?.branchId ? String(row.branchId) : target?.branchId,
      branchName: row?.branchName ? String(row.branchName) : target?.branchName,
      org: row?.org !== undefined ? String(row.org || '') : target?.org,
      orgId: row?.orgId !== undefined ? String(row.orgId || '') : target?.orgId,
      avatar: target?.avatar,
      password: '',
      role: 'client',
      active: row?.active !== undefined ? Boolean(row.active) : (target?.active ?? true),
      verificationStatus: (row?.verificationStatus as User['verificationStatus']) || target?.verificationStatus || 'approved',
    }
    if (target) Object.assign(target, next)
    else db.users.push(next)
    keepIds.add(localId)
  }
  // Locally registered accounts (random UUID ids) are kept; stale API-backed
  // `client-<n>` records that disappeared from the directory are dropped.
  db.users = db.users.filter((user) =>
    user.role !== 'client' ||
    keepIds.has(user.id) ||
    (!/^\d+$/.test(user.id) && !user.id.startsWith('client-'))
  )
}

export async function syncDirectoryUsersFromApi(token: string) {
  const result = await listApiDirectoryUsers(token)
  const db = load()
  applyDirectoryUsers(db, result.users || [])
  cleanupPollutedState(db)
  hydratingAppState = true
  try {
    persist(db)
  } finally {
    hydratingAppState = false
  }
  emit()
  return (result.users || []).map((row) => {
    const rawId = String(row.id ?? '')
    const localId = /^\d+$/.test(rawId) ? clientRecordId(rawId) : rawId
    return db.users.find((user) => user.role === 'client' && user.id === localId)
  }).filter((user): user is User => Boolean(user))
}

function mapOrganizations(rows: any[]): Database['organizations'] {
  return (rows || []).map((row) => ({
    id: String(row?.id ?? ''),
    name: String(row?.name ?? ''),
    address: row?.address ? String(row.address) : undefined,
    domain: row?.domain ? String(row.domain) : undefined,
    phone: row?.phone ? String(row.phone) : undefined,
    website: row?.website ? String(row.website) : undefined,
    notes: row?.notes ? String(row.notes) : undefined,
  }))
}

function parseEmailLookup(item: { id: string; name?: string }): EmailAccount {
  const raw = String(item?.name || '').trim()
  const match = raw.match(/^\s*(.*?)\s*<([^<>]+)>\s*$/)
  const name = match ? match[1].trim() : raw.includes('@') ? '' : raw
  const email = match ? match[2].trim() : raw.includes('@') ? raw : ''
  return {
    id: String(item?.id ?? ''),
    name: name || email,
    email,
    deptId: '',
    protocol: 'IMAP',
    host: '',
    active: true,
  }
}

function mapAdminDepartments(options: any): { departments: Department[]; emails: EmailAccount[]; templates: EmailTemplate[] } {
  const emailLookups = Array.isArray(options?.emails) ? options.emails : []
  const emails = emailLookups.map(parseEmailLookup)
  const templates: EmailTemplate[] = (Array.isArray(options?.templates) ? options.templates : []).map((item: any) => ({
    id: String(item?.id ?? ''),
    name: String(item?.name ?? ''),
    language: 'en_US',
    notes: '',
  }))
  const departments: Department[] = (Array.isArray(options?.departments) ? options.departments : []).map((dept: any) => {
    const emailName = String(dept?.emailName || '').trim()
    const parsed = emailName ? parseEmailLookup({ id: String(dept?.emailId ?? ''), name: emailName }).email : ''
    return {
      id: String(dept?.id ?? ''),
      name: String(dept?.name ?? ''),
      email: parsed || undefined,
      managerId: dept?.managerId && String(dept.managerId) !== '0' ? String(dept.managerId) : undefined,
      slaId: dept?.slaId && String(dept.slaId) !== '0' ? String(dept.slaId) : undefined,
      active: dept?.status ? dept.status === 'active' : dept?.active !== false,
    }
  })
  return { departments, emails, templates }
}

function mapAdminTopics(rows: any[]): HelpTopic[] {
  return (rows || []).map((topic) => {
    const status = topic?.status ? String(topic.status) : ''
    const active = topic?.active !== undefined
      ? Boolean(topic.active)
      : status
        ? status === 'active'
        : true
    return {
      id: String(topic?.id ?? topic?.topicId ?? ''),
      name: String(topic?.name ?? topic?.topic ?? ''),
      deptId: String(topic?.deptId ?? topic?.departmentId ?? ''),
      hint: String(topic?.hint ?? topic?.notes ?? ''),
      priority: ((String(topic?.priority || 'normal').toLowerCase()) as HelpTopic['priority']) || 'normal',
      slaId: topic?.slaId && String(topic.slaId) !== '0' ? String(topic.slaId) : undefined,
      active: active && status !== 'disabled' && status !== 'archived',
    }
  })
}

function mapPublicTopics(rows: any[]): HelpTopic[] {
  return (rows || []).filter((topic) => topic?.active !== false).map((topic) => ({
    id: String(topic?.id ?? ''),
    name: String(topic?.name ?? topic?.topic ?? ''),
    deptId: String(topic?.deptId ?? topic?.departmentId ?? ''),
    hint: String(topic?.hint ?? ''),
    priority: ((String(topic?.priority || 'normal').toLowerCase()) as HelpTopic['priority']) || 'normal',
    slaId: topic?.slaId && String(topic.slaId) !== '0' ? String(topic.slaId) : undefined,
    active: true,
  }))
}

function firstRejected(results: PromiseSettledResult<unknown>[]) {
  return results.find((result): result is PromiseRejectedResult => result.status === 'rejected')?.reason
}

/**
 * Load the staff/admin workspace collections from the real API. Agents may
 * only call the directory/organization endpoints plus the staff/public ones;
 * administrators load the full admin set (including /app-state).
 */
export async function hydrateStaffWorkspaceFromApi(token: string, _role: User['role'], force = false) {
  const user = currentUser()
  if (!token || !user || !isStaffRole(user.role)) return
  const effectiveRole = user.role
  const cacheKey = `${effectiveRole}:${user.id}`
  if (!force && workspaceHydratedKey === cacheKey) return

  if (isSuperAdminRole(effectiveRole)) {
    const settled = await Promise.allSettled([
      getApiAppState(token),
      listApiDirectoryUsers(token),
      listApiOrganizations(token),
      listApiDepartments(token),
      listApiRoles(token),
      listApiTeams(token),
      listApiSlaPlans(token),
      listApiSchedules(token),
      listApiForms(token),
      listApiLists(token),
      listApiHelpTopics(token),
      listApiCannedResponses(token),
    ])
    const failure = firstRejected(settled)
    if (failure) throw failure
    const [appStateRes, usersRes, orgsRes, deptRes, rolesRes, teamsRes, slasRes, schedulesRes, formsRes, listsRes, topicsRes, cannedRes] = settled as Array<PromiseFulfilledResult<any>>
    const db = load()
    hydratingAppState = true
    try {
      applySavedAppState(db, appStateRes.value?.state)
      applyDirectoryUsers(db, usersRes.value?.users || [])
      db.organizations = mapOrganizations(orgsRes.value?.organizations || [])
      const mappedDepartments = mapAdminDepartments(deptRes.value)
      db.departments = mappedDepartments.departments
      db.emails = mappedDepartments.emails
      db.templates = mappedDepartments.templates
      db.roles = (rolesRes.value?.roles || []).map((role: any) => ({
        id: String(role?.id ?? ''),
        name: String(role?.name ?? ''),
        permissions: Array.isArray(role?.permissions) ? role.permissions.map(String) : [],
      }))
      db.teams = (teamsRes.value?.teams || []).map((team: any) => ({
        id: String(team?.id ?? team?.teamId ?? team?.team_id ?? ''),
        name: String(team?.name ?? ''),
        leadId: team?.leadId && String(team.leadId) !== '0' ? String(team.leadId) : undefined,
        memberIds: (Array.isArray(team?.members) ? team.members : []).map((member: any) => String(member?.staffId ?? member?.id ?? '')).filter(Boolean),
        notes: String(team?.notes ?? ''),
        enabled: team?.enabled !== undefined ? Boolean(team.enabled) : Boolean(team?.active ?? true),
      }))
      db.slas = (slasRes.value?.slas || []).map((sla: any) => ({
        id: String(sla?.id ?? ''),
        name: String(sla?.name ?? ''),
        graceHours: Number(sla?.graceHours || 0),
        transient: Boolean(sla?.transient),
        notes: String(sla?.notes ?? ''),
      }))
      db.schedules = (schedulesRes.value?.schedules || []).map((schedule: any) => ({
        id: String(schedule?.id ?? ''),
        name: String(schedule?.name ?? ''),
        timezone: String(schedule?.timezone ?? ''),
        hours: (Array.isArray(schedule?.entries) ? schedule.entries : [])
          .map((entry: any) => `${entry?.startsAt || ''}-${entry?.endsAt || ''}`)
          .filter((value: string) => value !== '-')
          .join(', '),
      }))
      db.forms = (formsRes.value?.forms || []).map((form: any) => {
        const code = String(form?.type || '').toUpperCase()
        const mappedType: CustomForm['type'] = code === 'U' ? 'user' : code === 'O' ? 'org' : code === 'A' ? 'task' : 'ticket'
        return {
          id: String(form?.id ?? ''),
          name: String(form?.title || form?.name || ''),
          type: mappedType,
          fields: (Array.isArray(form?.fieldsSummary) ? form.fieldsSummary : []).map(String).join(', '),
        }
      })
      db.lists = (listsRes.value?.lists || []).map((list: any) => ({
        id: String(list?.id ?? ''),
        name: String(list?.name ?? ''),
        items: String(list?.itemCount ?? 0),
      }))
      db.topics = mapAdminTopics(topicsRes.value?.topics || [])
      db.canned = Array.isArray(cannedRes.value?.canned) ? cannedRes.value.canned : []
      cleanupPollutedState(db)
      lastPostgresStateSnapshot = postgresStateSnapshot(db)
      appStateHydrated = true
      persist(db)
    } finally {
      hydratingAppState = false
    }
    emit()
  } else if (isAdminRole(effectiveRole)) {
    // Non-superadmin administrators cannot read organizations or the rest of
    // the superadmin workspace API. Load only the endpoints they can access.
    const settled = await Promise.allSettled([
      listApiDirectoryUsers(token),
      listApiStaffDepartments(token),
      listApiPublicHelpTopics(),
      listApiCannedResponses(token),
    ])
    const failure = firstRejected(settled)
    if (failure) throw failure
    const [usersRes, deptRes, topicsRes, cannedRes] = settled as Array<PromiseFulfilledResult<any>>
    const db = load()
    hydratingAppState = true
    try {
      applyDirectoryUsers(db, usersRes.value?.users || [])
      db.departments = (deptRes.value?.departments || []).map((dept: any) => ({
        id: String(dept?.id ?? ''),
        name: String(dept?.name ?? ''),
        active: dept?.active !== undefined ? Boolean(dept.active) : dept?.status ? dept.status === 'active' : true,
      }))
      db.topics = mapPublicTopics(topicsRes.value?.topics || [])
      db.canned = Array.isArray(cannedRes.value?.canned) ? cannedRes.value.canned : []
      cleanupPollutedState(db)
      persist(db)
    } finally {
      hydratingAppState = false
    }
    emit()
  } else {
    const settled = await Promise.allSettled([
      listApiDirectoryUsers(token),
      listApiStaffDepartments(token),
      listApiPublicHelpTopics(),
      listApiCannedResponses(token),
    ])
    const failure = firstRejected(settled)
    if (failure) throw failure
    const [usersRes, deptRes, topicsRes, cannedRes] = settled as Array<PromiseFulfilledResult<any>>
    const db = load()
    hydratingAppState = true
    try {
      applyDirectoryUsers(db, usersRes.value?.users || [])
      db.departments = (deptRes.value?.departments || []).map((dept: any) => ({
        id: String(dept?.id ?? ''),
        name: String(dept?.name ?? ''),
        active: dept?.active !== undefined ? Boolean(dept.active) : dept?.status ? dept.status === 'active' : true,
      }))
      db.topics = mapPublicTopics(topicsRes.value?.topics || [])
      db.canned = Array.isArray(cannedRes.value?.canned) ? cannedRes.value.canned : []
      cleanupPollutedState(db)
      persist(db)
    } finally {
      hydratingAppState = false
    }
    emit()
  }
  workspaceHydratedKey = cacheKey
}

export function findUserByEmail(email: string) {
  return load().users.find((u) => u.email.toLowerCase() === email.toLowerCase())
}

export function getUser(idValue: string) {
  return load().users.find((u) => u.id === idValue)
}

export function login(email: string, password: string) {
  const user = findUserByEmail(email)
  if (!user || user.password !== password) return null
  if (user.active === false) return null
  if (user.role === 'client' && user.verificationStatus && user.verificationStatus !== 'approved') return null
  localStorage.setItem(SESSION, JSON.stringify({ userId: user.id }))
  const db = load()
  db.logs.unshift({
    id: id(),
    createdAt: now(),
    type: 'info',
    title: 'Login',
    body: `${user.name} signed in.`,
    ip: '127.0.0.1',
  })
  save(db)
  emit()
  return user
}

export function logout() {
  if (appStateSaveTimer) window.clearTimeout(appStateSaveTimer)
  appStateSaveTimer = undefined
  appStateHydrated = false
  workspaceHydratedKey = ''
  lastPostgresStateSnapshot = null
  localStorage.removeItem(SESSION)
}

/**
 * Client accounts and staff accounts come from separate database sequences, so
 * their numeric ids can collide. Prefix API client ids so a client can never
 * share a local id with an agent/administrator.
 */
export function clientRecordId(apiId: string) {
  return /^\d+$/.test(apiId) ? `client-${apiId}` : apiId
}

function rekeyClientRecord(db: Database, fromId: string, toId: string) {
  if (!fromId || fromId === toId) return
  const clients = db.users.filter((user) => user.role === 'client' && user.id === fromId)
  if (!clients.length) return
  for (const client of clients) client.id = toId
  for (const ticket of db.tickets) {
    if (ticket.userId === fromId) ticket.userId = toId
    if (ticket.collaboratorIds?.includes(fromId)) ticket.collaboratorIds = ticket.collaboratorIds.map((value) => value === fromId ? toId : value)
  }
  for (const message of db.messages) {
    if (message.authorId === fromId) message.authorId = toId
  }
}

export function currentUser(): User | null {
  try {
    const raw = localStorage.getItem(SESSION)
    if (!raw) return null
    const { userId, role } = JSON.parse(raw) as { userId: string; role?: User['role'] }
    const db = load()
    // Prefer an exact role match so a stale duplicate id can never turn a staff
    // session into a client session (or the other way around).
    let user = role ? db.users.find((u) => u.id === userId && u.role === role) : undefined
    if (!user) user = db.users.find((u) => u.id === userId)
    if (!user) user = getUser(userId) ?? undefined
    if (user?.role === 'client' && user.verificationStatus && user.verificationStatus !== 'approved') {
      localStorage.removeItem(SESSION)
      return null
    }
    return user ? { ...user } : null
  } catch {
    return null
  }
}

export async function register(input: { name: string; email: string; password: string; phone?: string; employeeId?: string; branchId?: string }) {
  const db = load()
  if (db.settings.registrationMode === 'disabled') {
    throw new Error('New registrations are disabled.')
  }
  if (db.settings.registrationMode === 'closed') {
    throw new Error('Registration is closed. Ask an agent to create your account.')
  }
  const user: User = {
    id: id(),
    name: input.name,
    email: input.email,
    password: '',
    phone: input.phone,
    employeeId: input.employeeId?.trim() || undefined,
    branchId: input.branchId || undefined,
    role: 'client',
    active: true,
    verificationStatus: 'pending',
  }
  await registerApiUser(input)
  db.users.push(user)
  db.audits.unshift({ id: id(), createdAt: now(), actorId: 'system', actorName: 'System', objectType: 'user', objectId: user.id, action: 'registration_pending', details: 'New client account submitted for administrator verification.' })
  save(db)
  emit()
  return user
}

export function accountVerificationStatus(email: string, password: string) {
  const user = findUserByEmail(email)
  return user?.active !== false && user?.password === password && user?.role === 'client'
    ? user.verificationStatus
    : undefined
}

export async function setUserVerificationStatus(userId: string, status: 'approved' | 'rejected', actor: User) {
  if (!isAdminRole(actor.role)) throw new Error('Only an administrator can verify client accounts.')
  const db = load()
  const user = db.users.find((item) => item.id === userId && item.role === 'client')
  if (!user) throw new Error('Client account not found.')
  const token = accountSessionToken()
  if (!token) throw new Error('Administrator session has expired. Sign in again.')
  await updateApiUserVerification(user, status, actor.name, token)
  user.verificationStatus = status
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'user', objectId: user.id, action: `verification_${status}`, details: `${user.email} was ${status} by an administrator.` })
  save(db)
  emit()
  return user
}

export function syncUserVerification(email: string, status: 'approved' | 'rejected', actor: User) {
  const db = load()
  const user = db.users.find((item) => item.email.toLowerCase() === email.toLowerCase() && item.role === 'client')
  if (!user) return
  user.verificationStatus = status
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'user', objectId: user.id, action: `verification_${status}`, details: `${user.email} was ${status} by an administrator.` })
  save(db)
  emit()
}

export function establishApiClientSession(account: ApiClientUser, _accessToken?: string) {
  const localId = clientRecordId(String(account.id))
  const existing = currentUser()
  const sameAccount = existing?.role === 'client' && existing.id === localId
  if (!sameAccount) {
    if (appStateSaveTimer) window.clearTimeout(appStateSaveTimer)
    lastPostgresStateSnapshot = null
    appStateHydrated = false
    workspaceHydratedKey = ''
  }
  const db = load()
  const email = account.email.toLowerCase()
  let user = db.users.find((item) => item.role === 'client' && item.email.toLowerCase() === email)
  if (user) {
    if (user.id !== localId) rekeyClientRecord(db, user.id, localId)
    Object.assign(user, { name: account.name, email: account.email, phone: account.phone || user.phone, employeeId: account.employeeId || '', branchId: account.branchId || '', branchName: account.branchName || '', org: account.org || '', avatar: account.avatar || user.avatar, role: 'client' as const, active: true, verificationStatus: 'approved' as const, password: '', id: localId })
  } else {
    user = { id: localId, name: account.name, email: account.email, phone: account.phone, employeeId: account.employeeId, branchId: account.branchId, branchName: account.branchName, org: account.org, avatar: account.avatar, password: '', role: 'client', active: true, verificationStatus: 'approved' }
    db.users.push(user)
  }
  save(db)
  // The API session lives in an HTTP-only cookie; only the local profile id and
  // role are kept in storage so the UI restores the exact account after reload.
  localStorage.setItem(SESSION, JSON.stringify({ userId: user.id, role: 'client' }))
  emit()
  return user
}

export function establishApiStaffSession(account: ApiClientUser & { role: StaffRole }, _accessToken?: string) {
  const staffId = String(account.id)
  const existing = currentUser()
  const sameAccount = isStaffRole(existing?.role) && existing.id === staffId && existing.role === account.role
  if (!sameAccount) {
    if (appStateSaveTimer) window.clearTimeout(appStateSaveTimer)
    lastPostgresStateSnapshot = null
    appStateHydrated = false
    workspaceHydratedKey = ''
  }
  const db = load()
  const email = account.email.toLowerCase()
  let user = db.users.find((item) => isStaffRole(item.role) && item.email.toLowerCase() === email)
  const value: User = { id: staffId, name: account.name, email: account.email, phone: account.phone, title: account.title, deptId: account.deptId, roleId: account.roleId, avatar: account.avatar, password: '', role: account.role, active: true }
  // A client record may already use this numeric id; move it aside first.
  rekeyClientRecord(db, value.id, clientRecordId(value.id))
  if (user) Object.assign(user, value)
  else { user = value; db.users.push(user) }
  save(db)
  localStorage.setItem(SESSION, JSON.stringify({ userId: user.id, role: user.role }))
  emit()
  return user
}

/**
 * Resolve the role for an API account payload.
 *
 * Older session responses omitted `role` from the embedded user object. Falling
 * back to "client" there silently demoted a signed-in agent/administrator on
 * every revalidation, which looked like an automatic sign-out. Prefer the
 * server-provided role, then an existing directory match (staff before client
 * because the two database sequences can share numeric ids), then the current
 * local session, and only then the client default.
 */
function resolveApiAccountRole(account: ApiClientUser & { role?: User['role'] }) {
  if (account.role === 'client' || isStaffRole(account.role)) return account.role
  const email = String(account.email || '').trim().toLowerCase()
  const db = load()
  if (email) {
    const staff = db.users.find((user) => isStaffRole(user.role) && user.email.toLowerCase() === email)
    if (staff) return staff.role
    const client = db.users.find((user) => user.role === 'client' && user.email.toLowerCase() === email)
    if (client) return client.role
  }
  const existing = currentUser()
  if (existing && (existing.email.toLowerCase() === email || existing.id === String(account.id))) return existing.role
  return 'client'
}

export function establishApiSession(account: ApiClientUser & { role?: User['role'] }, accessToken?: string) {
  const role = resolveApiAccountRole(account)
  if (isStaffRole(role)) return establishApiStaffSession({ ...account, role }, accessToken)
  return establishApiClientSession(account, accessToken)
}

/**
 * Compatibility helper for call sites that only need to know whether a local
 * session exists. The real credential is the HTTP-only cookie and is never
 * exposed to JavaScript; API helpers strip this placeholder before sending.
 */
export function clientSessionToken() {
  try { return localStorage.getItem(SESSION) ? 'cookie' : null } catch { return null }
}
export const accountSessionToken = clientSessionToken

export function updateProfile(userId: string, patch: Partial<Pick<User, 'name' | 'phone' | 'org' | 'title' | 'password' | 'avatar'>>, email?: string) {
  const db = load()
  let user = db.users.find((u) => u.id === userId || (email && u.email && u.email.toLowerCase() === email.toLowerCase()))
  if (!user && patch.name) {
    user = db.users.find((u) => u.name.toLowerCase() === patch.name!.toLowerCase())
  }
  if (!user) return
  Object.assign(user, patch)
  save(db)
  emit()
}

export function upsertUser(input: Partial<User> & { name: string; email: string; role: User['role'] }) {
  const db = load()
  const email = String(input.email || '').trim().toLowerCase()
  const isClient = input.role === 'client'
  const localId = input.id ? (isClient ? clientRecordId(String(input.id)) : String(input.id)) : undefined

  if (isClient) {
    // Directory/client syncs must never overwrite an agent or administrator
    // account, even when both database sequences produced the same numeric id.
    let existing = email ? db.users.find((u) => u.role === 'client' && u.email.toLowerCase() === email) : undefined
    if (!existing && localId) existing = db.users.find((u) => u.role === 'client' && u.id === localId)
    if (existing) {
      if (localId && existing.id !== localId) rekeyClientRecord(db, existing.id, localId)
      Object.assign(existing, input, { id: localId || existing.id, role: 'client' as const })
      save(db)
      emit()
      return existing
    }
    const user: User = {
      password: input.password || '',
      active: true,
      ...input,
      id: localId || id(),
      role: 'client',
    }
    db.users.push(user)
    save(db)
    emit()
    return user
  }

  let existing = input.id ? db.users.find((u) => u.id === input.id && u.role !== 'client') : undefined
  if (existing) {
    Object.assign(existing, input)
    save(db)
    emit()
    return existing
  }
  // A staff record with this id replaces any colliding client record.
  if (localId) rekeyClientRecord(db, localId, clientRecordId(localId))
  const user: User = {
    password: input.password || '',
    active: true,
    ...input,
    id: localId || id(),
  }
  db.users.push(user)
  save(db)
  emit()
  return user
}

export function removeUser(userId: string) {
  const db = load()
  db.users = db.users.filter((u) => u.id !== userId)
  save(db)
  emit()
}

export async function createTicket(input: {
  userId: string
  name?: string
  email?: string
  phone?: string
  employeeId?: string
  branchId?: string
  branchName?: string
  topicId: string
  subject: string
  body: string
  priority: Ticket['priority']
  source?: Ticket['source']
  assigneeId?: string
  slaId?: string
  dueAt?: string
  collaborators?: Array<{ name: string; email: string; active: boolean }>
  fromEmail?: string
  collaboratorNotice?: 'all' | 'user' | 'none'
  attachments?: File[]
  formValues?: Record<string, Record<string, string>>
}) {
  const db = load()
  const attachments = input.attachments ?? []
  const maxFileSize = db.settings.maxFileSize || 8 * 1024 * 1024
  if (attachments.length > 5) throw new Error('You can attach up to 5 files.')
  for (const file of attachments) {
    if (file.size > maxFileSize) {
      const sizeLabel = maxFileSize >= 1024 * 1024
        ? `${Math.round((maxFileSize / (1024 * 1024)) * 10) / 10} MB`
        : `${Math.max(1, Math.round(maxFileSize / 1024))} KB`
      throw new Error(`Each attachment must be ${sizeLabel} or smaller.`)
    }
    const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
    if (!ticketAttachmentExtensions.has(extension)) throw new Error('Choose PDF, image, text, CSV, Office document, or ZIP files only.')
  }
  let user = db.users.find((u) => u.id === input.userId)
  const overrideName = String(input.name || '').trim()
  const overrideEmail = String(input.email || '').trim().toLowerCase()
  const selectedEmail = String(user?.email || '').trim().toLowerCase()
  const effectiveEmailEarly = overrideEmail || selectedEmail
  if (!user && effectiveEmailEarly) {
    user = db.users.find((u) => u.email && u.email.toLowerCase() === effectiveEmailEarly)
  }
  if (user && overrideEmail && overrideEmail !== selectedEmail) {
    const match = db.users.find((u) => u.email && u.email.toLowerCase() === overrideEmail)
    if (match) {
      user = match
    } else {
      const created: User = {
        id: id(),
        name: overrideName || user.name || 'Guest',
        email: overrideEmail,
        password: '',
        phone: input.phone,
        role: 'client',
        active: true,
      }
      db.users.push(created)
      user = created
    }
  }
  if (!user && effectiveEmailEarly) {
    const created: User = {
      id: id(),
      name: overrideName || 'Guest',
      email: effectiveEmailEarly,
      password: '',
      phone: input.phone,
      role: 'client',
      active: true,
    }
    db.users.push(created)
    user = created
  }
  if (!user) throw new Error('Select a client or enter a contact name and email.')
  const requesterEmail = overrideEmail || String(user.email || '').trim().toLowerCase()
  if (!requesterEmail) throw new Error('Enter a contact email.')
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requesterEmail)) throw new Error('Enter a valid contact email.')
  // Keep overrides local to this ticket instead of renaming a shared client account.
  const requesterName = overrideName || String(user.name || '').trim() || 'Guest'
  const requester: User = { ...user, name: requesterName, email: requesterEmail }
  if (db.banlist.some((b) => b.email.toLowerCase() === requesterEmail)) {
    throw new Error('This email is on the ban list. The ticket was not created.')
  }
  // The maximum open ticket limit and the overlimit notice are enforced by the
  // backend from ticket settings (max_open_tickets / overlimit_notice_active).
  // When the limit is exceeded the backend rejects the creation and sends the
  // requesting user an in-app notification and an email notice, so let the API
  // be the single source of truth rather than short-circuiting here.
  const topic = db.topics.find((t) => t.id === input.topicId)
  if (!topic || topic.active === false) throw new Error('Select a help topic.')
  let priority = input.priority || topic.priority || db.settings.defaultPriority
  let deptId = topic.deptId
  const hay = `${requesterEmail} ${input.subject} ${input.body}`.toLowerCase()
  for (const filter of db.filters.filter((f) => f.active)) {
    if (filter.match.toLowerCase().includes('out of office') && hay.includes('out of office')) {
      throw new Error('This message was rejected by a ticket filter.')
    }
  }
  const ticket: Ticket = {
    id: id(),
    number: ticketNumber(),
    subject: input.subject,
    status: 'open',
    priority,
    source: input.source ?? 'web',
    topicId: topic.id,
    deptId,
    employeeId: input.employeeId?.trim() || undefined,
    branchId: input.branchId || undefined,
    branchName: input.branchName || undefined,
    slaId: input.slaId || topic.slaId,
    dueAt: input.dueAt,
    userId: user.id,
    assigneeId: input.assigneeId,
    collaborators: input.collaborators || [],
    collaboratorIds: (input.collaborators || []).filter((c) => c.active).map((c) => db.users.find((u) => u.email.toLowerCase() === c.email.toLowerCase())?.id).filter((id): id is string => Boolean(id)),
    fromEmail: input.fromEmail,
    collaboratorNotice: input.collaboratorNotice,
    createdAt: now(),
    updatedAt: now(),
  }
  db.tickets.unshift(ticket)
  const initialMessage: Message = {
    id: id(),
    ticketId: ticket.id,
    authorId: user.id,
    authorName: requesterName,
    kind: 'client',
    body: input.body,
    attachments: input.attachments?.map((file) => file.name),
    createdAt: now(),
  }
  db.messages.push(initialMessage)
  save(db)
  emit()
  let thankYouPage: { id: string; name: string; body: string } | null = null
  try {
    const mirrored = await mirrorTicket(ticket, requester, input.body, db, input.attachments, input.formValues)
    thankYouPage = mirrored.thankYouPage ?? null
    const serverId = mirrored.ticket?.id ? String(mirrored.ticket.id) : ''
    const serverNumber = mirrored.ticket?.number
    let changed = false
    if (serverId && serverId !== ticket.id) {
      ticket.id = serverId
      initialMessage.ticketId = serverId
      changed = true
    }
    if (serverNumber && serverNumber !== ticket.number) {
      ticket.number = serverNumber
      changed = true
    }
    if (changed) {
      save(db)
      emit()
    }
  } catch (error) {
    db.tickets = db.tickets.filter((item) => item.id !== ticket.id)
    db.messages = db.messages.filter((item) => item.id !== initialMessage.id)
    save(db)
    emit()
    throw error
  }
  return { ticket, thankYouPage }
}

export async function hydrateTicketsFromApi(token: string) {
  const role = currentUser()?.role
  if (isStaffRole(role)) {
    const result = await listApiTickets(token)
    const messages = result.tickets.flatMap((ticket) => (ticket.messages || []).map((message: Record<string, any>) => ({
      ...message,
      ticketNumber: String(ticket.number),
      kind: message.kind === 'note' ? 'system' : message.kind,
    })))
    replaceTicketSnapshot(result.tickets as unknown as ApiPersistedTicket[], messages as ApiPersistedMessage[])
    return
  }
  const result = await listApiAccountTickets(token)
  replaceTicketSnapshot(result.tickets, result.messages)
}

export async function hydrateTicketDetailFromApi(ticketId: string, options?: { isOpen?: boolean }) {
  const detail = await getApiStaffTicket(ticketId, { refresh: !options?.isOpen })
  const ticket = detail.ticket as unknown as ApiPersistedTicket
  const messages = (detail.messages || []).map((message) => ({ ...message, ticketNumber: ticket.number, kind: (message.kind as string) === 'note' ? 'system' : message.kind }))
  return hydrateSingleApiTicket(ticket, messages as ApiPersistedMessage[])
}

export async function hydrateTasksFromApi(_token: string) {
  const result = await listApiTasks({ queue: 'all', perPage: 100, page: 1 })
  const db = load()
  const localOnly = db.tasks.filter((task) => !/^\d+$/.test(task.id))
  db.tasks = [...(result.tasks || []).map((row) => mapApiTaskForDb(row, db)), ...localOnly]
  save(db)
  emit()
}

function mapApiTask(row: Record<string, any>): Task {
  return {
    id: String(row.id),
    number: String(row.number || ''),
    title: String(row.title || '(untitled task)'),
    description: row.description ? String(row.description) : undefined,
    deptId: String(row.deptId || ''),
    departmentName: row.departmentName ? String(row.departmentName) : undefined,
    assigneeId: row.assigneeId ? String(row.assigneeId) : undefined,
    assigneeName: row.assigneeName ? String(row.assigneeName) : undefined,
    teamId: row.teamId ? String(row.teamId) : undefined,
    teamName: row.teamName ? String(row.teamName) : undefined,
    ticketId: row.ticketId ? String(row.ticketId) : undefined,
    ticketNumber: row.ticketNumber ? String(row.ticketNumber) : undefined,
    dueAt: row.dueAt ? String(row.dueAt) : undefined,
    status: row.status === 'closed' ? 'closed' : 'open',
    overdue: Boolean(row.overdue),
    createdAt: String(row.createdAt || now()),
    updatedAt: row.updatedAt ? String(row.updatedAt) : undefined,
    closedAt: row.closedAt ? String(row.closedAt) : undefined,
  }
}

function mapApiTaskForDb(row: Record<string, any>, db: Database): Task {
  const task = mapApiTask(row)
  const departmentName = String(row.departmentName || '').trim()
  if (departmentName) {
    let department = db.departments.find((item) => item.name.toLowerCase() === departmentName.toLowerCase() || (row.deptId && item.id === String(row.deptId)))
    if (!department) {
      department = { id: row.deptId ? String(row.deptId) : `api-dept-${departmentName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`, name: departmentName, active: true }
      db.departments.push(department)
    }
    task.deptId = department.id
  }
  return task
}

function staffTaskSession() {
  return Boolean(accountSessionToken()) && isStaffRole(currentUser()?.role)
}

export async function hydrateAssignableStaffFromApi(token: string, signedIn?: { id?: string; email?: string; role?: User['role'] }) {
  const result = await listApiAssignableStaff(token)
  const db = load()
  let session: { userId?: string; accessToken?: string; role?: string } | null = null
  try { session = JSON.parse(localStorage.getItem(SESSION) || 'null') } catch {}
  let sessionUserIdChanged = false
  const normalizedEmail = (email: string | null | undefined) => String(email || '').trim().toLowerCase()
  const assignableEmails = new Set(result.staff.map((person) => normalizedEmail(person.email)).filter(Boolean))
  const sessionUserId = session?.userId
  // Keep every client and every assignable staff member, and never drop the
  // account that is currently signed in (even if the API omits it).
  db.users = db.users.filter((person) =>
    person.role === 'client' ||
    !person.email ||
    assignableEmails.has(normalizedEmail(person.email)) ||
    person.id === sessionUserId
  )
  for (const person of result.staff) {
    const email = normalizedEmail(person.email)
    const account = db.users.find((user) => isStaffRole(user.role) && email && normalizedEmail(user.email) === email)
      ?? db.users.find((user) => isStaffRole(user.role) && user.id === person.id)
    const value: User = { id: person.id, name: person.name, email: person.email, phone: person.phone, title: person.title, deptId: person.deptId, roleId: person.roleId, avatar: (person as any).avatar || account?.avatar || '', password: '', role: person.role, active: person.active }
    if (account) {
      const previousId = account.id
      // Move any client that happens to share this staff id out of the way.
      rekeyClientRecord(db, value.id, clientRecordId(value.id))
      Object.assign(account, value)
      if (session?.userId === previousId && previousId !== value.id) {
        session.userId = value.id
        sessionUserIdChanged = true
      }
    }
    else {
      rekeyClientRecord(db, value.id, clientRecordId(value.id))
      db.users.push(value)
    }
  }
  if (signedIn?.email) {
    const signedInStaff = db.users.find((user) => isStaffRole(user.role) && normalizedEmail(user.email) === normalizedEmail(signedIn.email))
    if (signedInStaff && session) {
      if (session.userId !== signedInStaff.id) {
        session.userId = signedInStaff.id
        sessionUserIdChanged = true
      }
      if (signedIn.role && session.role !== signedIn.role) {
        session.role = signedIn.role
        sessionUserIdChanged = true
      }
    }
  }
  save(db)
  if (sessionUserIdChanged && session) localStorage.setItem(SESSION, JSON.stringify(session))
  emit()
}

export function hydrateSingleApiTicket(ticket: ApiPersistedTicket, messages: ApiPersistedMessage[]) {
  load()
  replaceTicketSnapshot([ticket], messages, false)
  const refreshed = load().tickets.find((item) => item.number === ticket.number)
  return refreshed
}

function replaceTicketSnapshot(tickets: ApiPersistedTicket[], messages: ApiPersistedMessage[], replaceAll = true) {
  const db = load()
  const existingByNumber = new Map(db.tickets.map((ticket) => [ticket.number, ticket]))
  const idByNumber = new Map<string, string>()
  const ownerByNumber = new Map<string, User>()
  const mappedTickets: Ticket[] = tickets.map((row) => {
    const old = existingByNumber.get(row.number)
    const requesterEmail = String(row.requesterEmail || '').trim()
    const requesterUserId = /^\d+$/.test(String(row.requesterUserId || '')) ? clientRecordId(String(row.requesterUserId)) : ''
    let owner = requesterEmail
      ? db.users.find((person) => person.email && person.email.toLowerCase() === requesterEmail.toLowerCase())
      : undefined
    if (!owner && old) owner = db.users.find((person) => person.id === old.userId)
    if (!owner && requesterUserId) owner = db.users.find((person) => person.id === requesterUserId)
    if (!owner && !requesterEmail && row.requesterName) {
      owner = db.users.find((person) => person.role === 'client' && person.name && person.name.toLowerCase() === row.requesterName.toLowerCase())
    }
    if (!owner) {
      const fallbackId = requesterUserId || (requesterEmail ? `api-user-${requesterEmail.toLowerCase()}` : `api-user-ticket-${row.id}`)
      owner = db.users.find((person) => person.id === fallbackId)
        ?? { id: fallbackId, name: row.requesterName || 'Guest', email: requesterEmail, password: '', role: 'client', active: true }
      if (!db.users.some((person) => person.id === owner!.id)) db.users.push(owner)
    }
    if (requesterEmail && row.requesterName) owner.name = row.requesterName

    const departmentName = String(row.department || '').trim()
    const departmentIdRaw = String(row.departmentId || '').trim()
    let department = departmentIdRaw && departmentIdRaw !== '0'
      ? db.departments.find((item) => item.id === departmentIdRaw)
      : undefined
    if (!department && departmentName) {
      department = db.departments.find((item) =>
        item.name && item.name.toLowerCase() === departmentName.toLowerCase() &&
        (!departmentIdRaw || departmentIdRaw === '0' || item.id === departmentIdRaw)
      )
      if (!department) {
        department = {
          id: departmentIdRaw && departmentIdRaw !== '0' ? departmentIdRaw : `api-dept-${departmentName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          name: departmentName,
          active: true,
        }
        db.departments.push(department)
      }
    }

    const topicName = String(row.topic || '').trim()
    const topicIdRaw = String(row.topicId || '').trim()
    let topic = topicIdRaw && topicIdRaw !== '0'
      ? db.topics.find((item) => item.id === topicIdRaw)
      : undefined
    if (!topic && topicIdRaw && topicIdRaw !== '0') {
      // API help topics use their numeric database id; never substitute a
      // same-named legacy seed topic whose id the backend rejects.
      topic = {
        id: topicIdRaw,
        name: topicName || `Topic ${topicIdRaw}`,
        deptId: department?.id || '',
        hint: '',
        active: true,
      }
      db.topics.push(topic)
    } else if (!topic && topicName) {
      topic = db.topics.find((item) => item.name && item.name.toLowerCase() === topicName.toLowerCase())
      if (!topic) {
        topic = {
          id: `api-topic-${topicName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          name: topicName,
          deptId: department?.id || '',
          hint: '',
          active: true,
        }
        db.topics.push(topic)
      }
    } else if (topic && topicName && topic.name !== topicName) {
      topic.name = topicName
    }

    const assignee = row.assigneeEmail
      ? db.users.find((person) => person.role !== 'client' && person.email && person.email.toLowerCase() === row.assigneeEmail!.toLowerCase())
      : row.assignee ? db.users.find((person) => person.role !== 'client' && person.name && person.name.toLowerCase() === row.assignee!.toLowerCase()) : undefined
    const collaboratorIds = (row.collaborators || []).filter((person) => person.active).map((person) => {
      const email = String(person.email || '').trim().toLowerCase()
      const localCollabId = person.userId && /^\d+$/.test(String(person.userId))
        ? clientRecordId(String(person.userId))
        : `api-user-${email || String(person.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-')}`
      let collaborator = email
        ? db.users.find((item) => item.email && item.email.toLowerCase() === email)
        : db.users.find((item) => item.id === localCollabId)
      if (!collaborator) {
        collaborator = { id: localCollabId, name: person.name, email, password: '', role: 'client', active: true }
        db.users.push(collaborator)
      }
      return collaborator.id
    })
    const mapped: Ticket = {
      id: row.id,
      number: row.number,
      subject: row.subject,
      status: row.status,
      statusId: row.statusId ? String(row.statusId) : old?.statusId,
      statusName: row.statusName || old?.statusName,
      priority: row.priority,
      source: (['web', 'email', 'phone'].includes(String(row.source || 'web').toLowerCase()) ? String(row.source || 'web').toLowerCase() : 'web') as Ticket['source'],
      topicId: topic?.id || topicIdRaw,
      deptId: department?.id || (departmentIdRaw && departmentIdRaw !== '0' ? departmentIdRaw : ''),
      userId: owner.id,
      employeeId: row.employeeId,
      branchId: row.branchId,
      branchName: row.branchName,
      assigneeId: assignee?.id,
      teamId: (row as any).teamId ? String((row as any).teamId) : undefined,
      teamName: (row as any).teamName ? String((row as any).teamName) : undefined,
      collaboratorIds,
      collaborators: row.collaborators || old?.collaborators || [],
      fromEmail: row.fromEmail,
      collaboratorNotice: row.collaboratorNotice,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      overdue: row.overdue,
      overdueAt: row.overdueAt,
      answered: row.answered,
      parentTicketId: row.parentTicketId,
      parentTicket: (row as any).parentTicket,
      mergedTicketIds: row.mergedTicketIds,
      mergedTickets: (row as any).mergedTickets,
      linkedTicketIds: (row as any).linkedTicketIds,
      linkedTickets: (row as any).linkedTickets,
      referrals: (row as any).referrals,
      dueAt: row.dueAt,
      duedate: row.duedate,
      estDueAt: row.estDueAt,
      slaStartedAt: row.slaStartedAt ?? old?.slaStartedAt,
      slaId: row.slaId ? String(row.slaId) : old?.slaId,
      slaName: row.slaName || old?.slaName,
      lockedBy: row.lockedBy,
      lockMode: row.lockMode,
      autolockMinutes: row.autolockMinutes,
      allowClientReopen: row.allowClientReopen,
    }
    idByNumber.set(row.number, mapped.id)
    ownerByNumber.set(row.number, owner)
    return mapped
  })
  const ticketByNumber = new Map(tickets.map((ticket) => [ticket.number, ticket]))
  const mappedMessages: Message[] = messages.flatMap((row) => {
    const ticketId = idByNumber.get(row.ticketNumber)
    const ticket = ticketByNumber.get(row.ticketNumber)
    if (!ticketId || !ticket) return []
    const authorEmail = String(row.authorEmail || '').trim().toLowerCase()
    let author = authorEmail
      ? db.users.find((person) => person.email && person.email.toLowerCase() === authorEmail)
      : undefined
    if (!author && row.kind === 'agent') {
      author = db.users.find((person) => person.role !== 'client' && person.name && person.name.toLowerCase() === String(row.author || '').toLowerCase())
    }
    if (!author && row.kind === 'client') {
      const owner = ownerByNumber.get(row.ticketNumber)
      if (owner && (!authorEmail || !owner.email || owner.email.toLowerCase() === authorEmail)) author = owner
    }
    if (!author && row.kind !== 'system' && authorEmail) {
      author = {
        id: `api-user-${authorEmail}`,
        name: row.author,
        email: authorEmail,
        password: '',
        role: row.kind === 'agent' ? 'agent' : 'client',
        active: true,
      }
      if (!db.users.some((person) => person.id === author!.id)) db.users.push(author)
    }
    return [{
      id: row.id,
      ticketId,
      authorId: author?.id || 'system',
      authorName: row.author,
      kind: row.kind,
      internal: row.internal,
      body: row.body,
      attachments: row.attachments,
      attachmentFiles: row.attachmentFiles,
      recipients: row.recipients || [],
      createdAt: row.createdAt,
      updatedAt: (row as any).updatedAt,
      editorId: (row as any).editorId,
      editorType: (row as any).editorType,
      edited: (row as any).edited,
      mergedTicketNumber: (row as any).mergedTicketNumber,
      mergedTicketId: (row as any).mergedTicketId,
      mergedFromChild: (row as any).mergedFromChild,
    }]
  })
  if (replaceAll) {
    db.tickets = mappedTickets
    db.messages = mappedMessages
  } else {
    const numbers = new Set(tickets.map((ticket) => ticket.number))
    db.tickets = [...mappedTickets, ...db.tickets.filter((ticket) => !numbers.has(ticket.number))]
    const ticketIds = new Set(mappedTickets.map((ticket) => ticket.id))
    db.messages = [...db.messages.filter((message) => !ticketIds.has(message.ticketId)), ...mappedMessages]
  }
  cleanupPollutedState(db)
  save(db)
  emit()
}

export function ticketsForUser(userId: string) {
  const db = load()
  const user = db.users.find((u) => u.id === userId)
  const orgPeerIds = user?.orgId ? db.users.filter((u) => u.orgId === user.orgId).map((u) => u.id) : []
  return db.tickets
    .filter(
      (t) =>
        t.userId === userId ||
        (!db.settings.hideCollaboratorTickets && t.collaboratorIds?.includes(userId)) ||
        (user?.orgId && orgPeerIds.includes(t.userId)),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function canAccessTicket(ticketId: string, user: User | null | undefined, guestEmail?: string) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return false
  if (guestEmail) {
    const normalizedGuest = guestEmail.toLowerCase()
    const owner = db.users.find((u) => u.id === ticket.userId)
    if (owner?.email.toLowerCase() === normalizedGuest) return true
    return Boolean(
      ticket.collaborators?.some(
        (person) => person.active && person.email.toLowerCase() === normalizedGuest,
      ),
    )
  }
  if (!user) return false
  if (isStaffRole(user.role)) return true
  if (ticket.userId === user.id || ticket.collaboratorIds?.includes(user.id)) return true
  if (user.orgId) {
    const owner = db.users.find((u) => u.id === ticket.userId)
    if (owner?.orgId === user.orgId) return true
  }
  return false
}

export function lookupTicket(email: string, number: string) {
  const db = load()
  const user = db.users.find((u) => u.email.toLowerCase() === email.toLowerCase())
  if (!user) return null
  return db.tickets.find((t) => t.number === number && t.userId === user.id) ?? null
}

export function getTicket(ticketId: string) {
  return load().tickets.find((t) => t.id === ticketId)
}

export function messagesFor(ticketId: string, includeInternal: boolean) {
  return load()
    .messages.filter((m) => m.ticketId === ticketId && (includeInternal || !m.internal))
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export async function addReply(input: {
  ticketId: string
  author: User
  body: string
  internal?: boolean
  close?: boolean
  pending?: boolean
  attachments?: string[]
  files?: File[]
  recipients?: string[]
  fromEmail?: string
  collaboratorResponse?: boolean
}) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === input.ticketId)
  if (!ticket) throw new Error('Ticket not found.')
  const files = input.files ?? []
  const maxFileSize = db.settings.maxFileSize || 8 * 1024 * 1024
  if (files.length > 5 || files.some((file) => file.size > maxFileSize)) {
    const sizeLabel = maxFileSize >= 1024 * 1024
      ? `${Math.round((maxFileSize / (1024 * 1024)) * 10) / 10} MB`
      : `${Math.max(1, Math.round(maxFileSize / 1024))} KB`
    throw new Error(`You can attach up to five files of ${sizeLabel} each.`)
  }
  for (const file of files) {
    const extension = file.name.split('.').pop()?.toLowerCase() ?? ''
    if (!ticketAttachmentExtensions.has(extension)) {
      throw new Error('Choose PDF, image, text, CSV, Office document, or ZIP files only.')
    }
  }
  const kind: Message['kind'] = input.author.role === 'client' ? (ticket.userId === input.author.id ? 'client' : 'collaborator') : 'agent'
  const prevUpdatedAt = ticket.updatedAt
  const prevStatus = ticket.status
  const prevStatusId = ticket.statusId
  const prevStatusName = ticket.statusName
  const addedMessageIds: string[] = []
  const replyMessageId = id()
  addedMessageIds.push(replyMessageId)
  db.messages.push({
    id: replyMessageId,
    ticketId: ticket.id,
    authorId: input.author.id,
    authorName: input.author.name,
    kind,
    body: input.body,
    internal: input.internal,
    attachments: input.attachments,
    recipients: input.recipients,
    createdAt: now(),
  })
  ticket.updatedAt = now()
  if (ticket.status === 'closed' && kind === 'client' && (ticket.allowClientReopen ?? db.settings.allowClientReopen)) {
    ticket.status = 'open'
    ticket.statusId = undefined
    ticket.statusName = undefined
    const reopenMsgId = id()
    addedMessageIds.push(reopenMsgId)
    db.messages.push({
      id: reopenMsgId,
      ticketId: ticket.id,
      authorId: 'system',
      authorName: 'System',
      kind: 'system',
      body: 'Ticket reopened by client reply.',
      createdAt: now(),
    })
  }
  if (input.close) {
    ticket.status = 'closed'
    ticket.statusId = undefined
    ticket.statusName = undefined
    const closeMsgId = id()
    addedMessageIds.push(closeMsgId)
    db.messages.push({
      id: closeMsgId,
      ticketId: ticket.id,
      authorId: 'system',
      authorName: 'System',
      kind: 'system',
      body: `Ticket closed by ${input.author.name}.`,
      createdAt: now(),
    })
  } else if (input.pending) {
    ticket.status = 'pending'
    ticket.statusId = undefined
    ticket.statusName = undefined
  }
  save(db)
  emit()
  const owner = db.users.find((u) => u.id === ticket.userId)
  if (owner) {
    const pending = mirrorReply({ ticket, owner, author: input.author, body: input.body, initialMessage: db.messages.find((m) => m.ticketId === ticket.id && !m.internal)?.body ?? '', db, internal: input.internal, status: input.close ? 'closed' : input.pending ? 'pending' : undefined, recipients: input.recipients, fromEmail: input.fromEmail, collaboratorResponse: input.collaboratorResponse, files: input.files })
    if (/^\d+$/.test(ticket.id)) {
      try {
        await pending
      } catch (error) {
        const latestDb = load()
        const addedSet = new Set(addedMessageIds)
        latestDb.messages = latestDb.messages.filter((m) => !addedSet.has(m.id))
        const latestTicket = latestDb.tickets.find((t) => t.id === ticket.id)
        if (latestTicket) {
          latestTicket.updatedAt = prevUpdatedAt
          latestTicket.status = prevStatus
          latestTicket.statusId = prevStatusId
          latestTicket.statusName = prevStatusName
        }
        save(latestDb)
        emit()
        throw error
      }
      await hydrateTicketDetailFromApi(ticket.id).catch((error: unknown) => console.warn('[helpdesk reply]', error instanceof Error ? error.message : error))
    } else {
      void pending.catch((error: unknown) => console.warn('[helpdesk reply]', error instanceof Error ? error.message : error))
    }
  }
}

export function setTicketAssignee(ticketId: string, assigneeId: string | undefined, assigneeName: string | undefined, actor: User) {
  const db = load()
  const current = db.tickets.find((item) => item.id === ticketId)
  if (!current) return
  const name = assigneeId ? assigneeName || db.users.find((u) => u.id === assigneeId)?.name || assigneeId : undefined
  const previous = current.assigneeId ? db.users.find((u) => u.id === current.assigneeId)?.name ?? current.assigneeId : 'Unassigned'
  current.assigneeId = assigneeId || undefined
  current.updatedAt = now()
  db.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: name ? `Assigned to ${name} by ${actor.name}.` : `Released by ${actor.name}.`,
    createdAt: now(),
  })
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'ticket', objectId: ticketId, action: 'assign', details: `${previous} → ${name ?? 'Unassigned'}` })
  save(db)
  emit()
}

export function setTicketTeam(ticketId: string, teamId: string | undefined, teamName: string | undefined, actor: User) {
  const db = load()
  const current = db.tickets.find((item) => item.id === ticketId)
  if (!current) return
  const previous = current.teamName || current.teamId || 'Unassigned'
  current.teamId = teamId || undefined
  current.teamName = teamId ? (teamName || `Team #${teamId}`) : undefined
  current.updatedAt = now()
  db.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: current.teamName ? `Assigned to team ${current.teamName} by ${actor.name}.` : `Released from team by ${actor.name}.`,
    createdAt: now(),
  })
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'ticket', objectId: ticketId, action: 'assign', details: `Team: ${previous} → ${current.teamName ?? 'Unassigned'}` })
  save(db)
  emit()
}

export async function assignTicket(ticketId: string, assigneeId: string | undefined, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  const assignee = assigneeId ? db.users.find((u) => u.id === assigneeId) : undefined
  if (/^\d+$/.test(ticket.id)) await updateApiTicket(ticket.number, { assigneeEmail: assignee?.email ?? '' })
  setTicketAssignee(ticketId, assigneeId, assignee?.name, actor)
}

export function setTicketStatus(ticketId: string, status: TicketStatusOption, actor: User) {
  const db = load()
  const ticket = db.tickets.find((item) => item.id === ticketId)
  if (!ticket) return
  const state = String(status.state || status.name || '').toLowerCase()
  const nextStatus: Ticket['status'] = state === 'closed' ? 'closed' : state === 'pending' ? 'pending' : 'open'
  const previousName = ticket.statusName || ticket.status
  ticket.status = nextStatus
  ticket.statusId = status.id || undefined
  ticket.statusName = status.name
  ticket.updatedAt = now()
  db.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: `Status set to ${status.name} by ${actor.name}.`,
    createdAt: now(),
  })
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'ticket', objectId: ticketId, action: 'status', details: `${previousName} → ${status.name}` })
  save(db)
  emit()
}

export async function setStatus(ticketId: string, status: Ticket['status'] | TicketStatusOption, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  const change: TicketStatusOption = typeof status === 'string' ? { id: '', name: status, state: status } : status
  if (/^\d+$/.test(ticket.id)) {
    await updateApiTicket(ticket.number, change.id && /^\d+$/.test(change.id) ? { statusId: change.id } : { status: change.name })
  }
  setTicketStatus(ticketId, change, actor)
}

export function searchFaqs(q: string) {
  const db = load()
  const query = q.trim().toLowerCase()
  const published = db.faqs.filter((f) => f.published !== false)
  if (!query) return published
  return published.filter(
    (f) => f.question.toLowerCase().includes(query) || f.answer.toLowerCase().includes(query),
  )
}

export function saveSettings(patch: Partial<SystemSettings>) {
  const db = load()
  db.settings = { ...db.settings, ...patch }
  save(db)
  emit()
}

export function addLog(entry: { type: Database['logs'][number]['type']; title: string; body: string }) {
  const db = load()
  db.logs.unshift({ id: id(), createdAt: now(), ip: '127.0.0.1', ...entry })
  save(db)
  emit()
}

export async function createTask(input: Omit<Task, 'id' | 'number' | 'createdAt' | 'status'> & { status?: Task['status']; description?: string }) {
  const db = load()
  const localEntity = [input.ticketId, input.assigneeId].some((value) => Boolean(value) && !/^\d+$/.test(String(value)))
  if (!localEntity && staffTaskSession()) {
    const result = await createApiTask({
      title: input.title,
      description: input.description || input.title,
      deptId: input.deptId && /^\d+$/.test(input.deptId) ? input.deptId : undefined,
      assigneeId: input.assigneeId && /^\d+$/.test(input.assigneeId) ? input.assigneeId : undefined,
      teamId: input.teamId && /^\d+$/.test(input.teamId) ? input.teamId : undefined,
      ticketId: input.ticketId && /^\d+$/.test(input.ticketId) ? input.ticketId : undefined,
      dueAt: input.dueAt,
    })
    const currentDb = load()
    const task = mapApiTaskForDb(result.task, currentDb)
    currentDb.tasks.unshift(task)
    save(currentDb)
    emit()
    return task
  }
  const task: Task = {
    id: id(),
    number: taskNumber(),
    createdAt: now(),
    status: input.status ?? 'open',
    ...input,
  }
  db.tasks.unshift(task)
  save(db)
  emit()
  return task
}

export async function updateTask(taskId: string, patch: Partial<Task>) {
  const db = load()
  const task = db.tasks.find((t) => t.id === taskId)
  if (!task) return
  if (/^\d+$/.test(taskId) && staffTaskSession()) {
    const payload: Record<string, unknown> = {}
    if ('title' in patch) payload.title = patch.title
    if ('description' in patch) payload.description = patch.description
    if ('status' in patch) payload.status = patch.status
    if ('dueAt' in patch) payload.dueAt = patch.dueAt ?? null
    if ('deptId' in patch) {
      if (patch.deptId) {
        if (/^\d+$/.test(patch.deptId)) payload.deptId = patch.deptId
        else payload.deptId = undefined
      } else payload.deptId = ''
    }
    if ('assigneeId' in patch) payload.assigneeId = patch.assigneeId && /^\d+$/.test(patch.assigneeId) ? patch.assigneeId : ''
    if ('teamId' in patch) payload.teamId = patch.teamId && /^\d+$/.test(patch.teamId) ? patch.teamId : ''
    if ('ticketId' in patch) payload.ticketId = patch.ticketId && /^\d+$/.test(patch.ticketId) ? patch.ticketId : ''
    const result = await updateApiTask(taskId, payload)
    const currentDb = load()
    const updated = mapApiTaskForDb(result.task, currentDb)
    const current = currentDb.tasks.find((item) => item.id === taskId)
    if (current) Object.assign(current, updated)
    save(currentDb)
    emit()
    return current
  }
  Object.assign(task, patch)
  save(db)
  emit()
  return task
}

export function upsertFaq(input: Partial<Faq> & { question: string; answer: string; categoryId: string }) {
  const db = load()
  if (input.id) {
    const existing = db.faqs.find((f) => f.id === input.id)
    if (existing) {
      Object.assign(existing, input)
      save(db)
      emit()
      return existing
    }
  }
  const faq: Faq = { id: id(), published: true, ...input }
  db.faqs.push(faq)
  save(db)
  emit()
  return faq
}

export function removeFaq(faqId: string) {
  const db = load()
  db.faqs = db.faqs.filter((f) => f.id !== faqId)
  save(db)
  emit()
}

export function replaceFaqs(faqs: Faq[]) {
  const db = load()
  db.faqs = faqs.map((faq) => ({ ...faq, published: faq.published !== false }))
  save(db)
  emit()
}

export function upsertTopic(input: Partial<HelpTopic> & { name: string; deptId: string; hint: string }) {
  const db = load()
  if (input.id) {
    const existing = db.topics.find((t) => t.id === input.id)
    if (existing) {
      Object.assign(existing, input)
      save(db)
      emit()
      return existing
    }
  }
  const topic: HelpTopic = { id: id(), active: true, ...input }
  db.topics.push(topic)
  save(db)
  emit()
  return topic
}

export function removeTopic(topicId: string) {
  const db = load()
  db.topics = db.topics.filter((t) => t.id !== topicId)
  save(db)
  emit()
}

export function upsertCanned(input: Partial<CannedResponse> & { title: string; body: string }) {
  const db = load()
  if (input.id) {
    const existing = db.canned.find((c) => c.id === input.id)
    if (existing) {
      Object.assign(existing, input)
      save(db)
      emit()
      return existing
    }
  }
  const item: CannedResponse = { id: id(), ...input }
  db.canned.push(item)
  save(db)
  emit()
  return item
}

export function removeCanned(cannedId: string) {
  const db = load()
  db.canned = db.canned.filter((c) => c.id !== cannedId)
  save(db)
  emit()
}

export function replaceCanned(items: CannedResponse[]) {
  const db = load()
  db.canned = items
  persist(db)
  emit()
}

export function isCannedVisibleToUser(canned: CannedResponse, user?: { id?: string; role?: User['role'] } | null): boolean {
  const ownerIsSuperAdmin = !canned.createdByStaffId || canned.createdByRole === 'superadmin'
  if (ownerIsSuperAdmin && canned.sharedWithAll !== false) return true
  if (ownerIsSuperAdmin && user?.role === 'superadmin') return true
  return Boolean(user?.id && canned.createdByStaffId) && String(canned.createdByStaffId) === String(user!.id)
}

type Identified = { id: string }

export function upsertRecord<K extends keyof Database>(collection: K, item: Database[K] extends (infer T)[] ? T : never) {
  const db = load()
  const list = db[collection]
  if (!Array.isArray(list)) return item
  const row = item as Identified
  const idx = (list as Identified[]).findIndex((x) => x.id === row.id)
  if (idx >= 0) (list as Identified[])[idx] = { ...(list as Identified[])[idx], ...row }
  else (list as Identified[]).push(row.id ? row : { ...row, id: id() })
  save(db)
  emit()
  return item
}

export function addRecord<K extends keyof Database>(collection: K, item: Database[K] extends (infer T)[] ? Omit<T, 'id'> & { id?: string } : never) {
  const db = load()
  const list = db[collection]
  if (!Array.isArray(list)) return
  const row = { ...(item as object), id: (item as Identified).id || id() }
  ;(list as object[]).push(row)
  save(db)
  emit()
  return row
}

export function removeRecord<K extends keyof Database>(collection: K, recordId: string) {
  const db = load()
  const list = db[collection]
  if (!Array.isArray(list)) return
  ;(db as unknown as Record<string, Identified[]>)[collection as string] = (list as Identified[]).filter((x) => x.id !== recordId)
  save(db)
  emit()
}

export function newId() {
  return id()
}

export function setTicketPriority(ticketId: string, priority: Ticket['priority'], actor: User) {
  const db = load()
  const current = db.tickets.find((item) => item.id === ticketId)
  if (!current) return
  const previous = current.priority
  current.priority = priority
  current.updatedAt = now()
  db.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: `${actor.name} changed the ticket priority: ${previous} → ${priority}.`,
    createdAt: now(),
  })
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'ticket', objectId: ticketId, action: 'priority', details: `${previous} → ${priority}` })
  save(db)
  emit()
}

export async function updateTicket(
  ticketId: string,
  patch: Partial<Pick<Ticket, 'priority' | 'deptId' | 'topicId' | 'source' | 'dueAt' | 'slaId' | 'subject'>> & { topicName?: string },
  actor: User,
) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  const { topicName, ...ticketPatch } = patch
  const department = ticketPatch.deptId ? db.departments.find((d) => d.id === ticketPatch.deptId)?.name : undefined
  const topic = topicName || (ticketPatch.topicId ? db.topics.find((t) => t.id === ticketPatch.topicId)?.name : undefined)
  if (/^\d+$/.test(ticket.id)) {
    const mirror: Parameters<typeof updateApiTicket>[1] = {}
    if (ticketPatch.priority) mirror.priority = ticketPatch.priority
    if (ticketPatch.subject) mirror.subject = ticketPatch.subject
    if (department) mirror.department = department
    if (topic) mirror.topic = topic
    if (Object.keys(mirror).length) await updateApiTicket(ticket.number, mirror)
  }
  const currentDb = load()
  const current = currentDb.tickets.find((item) => item.id === ticketId)
  if (!current) return
  const before = { ...current }
  Object.assign(current, ticketPatch)
  current.updatedAt = now()
  const changes = Object.keys(ticketPatch)
    .map((key) => `${key}: ${(before as unknown as Record<string, unknown>)[key] ?? '—'} → ${(current as unknown as Record<string, unknown>)[key] ?? '—'}`)
    .join('; ')
  currentDb.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: `${actor.name} updated ticket (${changes}).`,
    createdAt: now(),
  })
  currentDb.audits.unshift({
    id: id(),
    createdAt: now(),
    actorId: actor.id,
    actorName: actor.name,
    objectType: 'ticket',
    objectId: ticketId,
    action: 'update',
    details: changes,
  })
  save(currentDb)
  emit()
}

export function setTicketBranch(ticketId: string, branchId: string, branchName: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((item) => item.id === ticketId)
  if (!ticket) return
  const previousName = ticket.branchName || '—'
  ticket.branchId = branchId || undefined
  ticket.branchName = branchName || undefined
  ticket.updatedAt = now()
  const nextName = branchName || '—'
  db.messages.push({
    id: id(), ticketId, authorId: 'system', authorName: 'System', kind: 'system',
    body: `${actor.name} changed the ticket branch: ${previousName} → ${nextName}.`, createdAt: now(),
  })
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'ticket', objectId: ticketId, action: 'branch', details: `${previousName} → ${nextName}` })
  save(db)
  emit()
}

export function addCollaborator(ticketId: string, userId: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  const person = db.users.find((u) => u.id === userId)
  if (!ticket || !person) return
  ticket.collaboratorIds = [...new Set([...(ticket.collaboratorIds ?? []), userId])]
  ticket.collaborators = [...(ticket.collaborators || []), { name: person.name, email: person.email, active: true }]
  ticket.updatedAt = now()
  db.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: `${actor.name} added collaborator ${person.name}.`,
    createdAt: now(),
  })
  save(db)
  emit()
  void saveApiTicketCollaborators(ticket.number, ticket.collaborators)
}

export function removeCollaborator(ticketId: string, userId: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  ticket.collaboratorIds = (ticket.collaboratorIds ?? []).filter((idValue) => idValue !== userId)
  ticket.collaborators = (ticket.collaborators || []).filter((person) => person.email.toLowerCase() !== db.users.find((u) => u.id === userId)?.email.toLowerCase())
  ticket.updatedAt = now()
  db.messages.push({
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system',
    body: `${actor.name} removed a collaborator.`,
    createdAt: now(),
  })
  save(db)
  emit()
  void saveApiTicketCollaborators(ticket.number, ticket.collaborators)
}

export async function setTicketCollaborators(ticketId: string, collaborators: Array<{ userId?: string; name: string; email: string; active: boolean }>, actor: User) {
  const db = load()
  const ticket = db.tickets.find((item) => item.id === ticketId)
  if (!ticket) throw new Error('Ticket could not be found.')
  const normalized = collaborators.map((item) => ({ ...item, email: item.email.trim().toLowerCase() }))
  const result = await saveApiTicketCollaborators(ticket.number, normalized)
  const savedCollaborators = result?.collaborators ?? normalized
  const latestDb = load()
  const latestTicket = latestDb.tickets.find((item) => item.id === ticketId)
  if (latestTicket) {
    latestTicket.collaborators = savedCollaborators
    latestTicket.collaboratorIds = savedCollaborators
      .filter((item) => item.active)
      .map((item) => {
        if (item.userId && /^\d+$/.test(String(item.userId))) {
          const clientId = clientRecordId(String(item.userId))
          if (latestDb.users.some((person) => person.id === clientId)) return clientId
        }
        return latestDb.users.find((person) => person.email.toLowerCase() === item.email.toLowerCase())?.id
      })
      .filter((value): value is string => Boolean(value))
    latestTicket.updatedAt = now()
    latestDb.messages.push({
      id: id(),
      ticketId,
      authorId: 'system',
      authorName: 'System',
      kind: 'system',
      body: `Collaborators updated by ${actor.name}.`,
      createdAt: now(),
    })
    save(latestDb)
    emit()
  }
}

export async function bulkTickets(ids: string[], patch: { status?: TicketStatus; assigneeId?: string | null }, actor: User) {
  const db = load()
  const targets = ids.map((ticketId) => db.tickets.find((t) => t.id === ticketId)).filter((t): t is Ticket => Boolean(t))
  if (targets.length === 0) return

  // Apply API updates first so permission failures don't mutate local state.
  const results = await Promise.allSettled(targets.map((ticket) => {
    const assignee = patch.assigneeId !== undefined
      ? (patch.assigneeId ? db.users.find((person) => person.id === patch.assigneeId) : undefined)
      : undefined
    return updateApiTicket(ticket.number, {
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.assigneeId !== undefined ? { assignee: assignee?.name ?? '', assigneeEmail: assignee?.email ?? '' } : {}),
    })
  }))
  const failures = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failures.length > 0) {
    // Surface the first failure (e.g. 403) to caller.
    throw failures[0].reason
  }

  // Re-load to avoid stale state and apply local mutation for updated tickets.
  const db2 = load()
  for (const ticketId of ids) {
    const ticket = db2.tickets.find((t) => t.id === ticketId)
    if (!ticket) continue
    if (patch.status) {
      ticket.status = patch.status
      ticket.statusId = undefined
      ticket.statusName = undefined
    }
    if (patch.assigneeId !== undefined) ticket.assigneeId = patch.assigneeId || undefined
    ticket.updatedAt = now()
  }
  db2.audits.unshift({
    id: id(),
    createdAt: now(),
    actorId: actor.id,
    actorName: actor.name,
    objectType: 'ticket',
    objectId: ids.join(','),
    action: 'bulk',
    details: `Updated ${ids.length} ticket(s): ${JSON.stringify(patch)}`,
  })
  save(db2)
  emit()
}

export function searchHelpdesk(query: string) {
  const db = load()
  const q = query.trim().toLowerCase()
  if (!q) return { tickets: [] as Ticket[], users: [] as User[], faqs: [] as Faq[] }
  return {
    tickets: db.tickets.filter((t) => `${t.number} ${t.subject}`.toLowerCase().includes(q)).slice(0, 25),
    users: db.users.filter((u) => `${u.name} ${u.email}`.toLowerCase().includes(q)).slice(0, 15),
    faqs: db.faqs.filter((f) => f.question.toLowerCase().includes(q) || f.answer.toLowerCase().includes(q)).slice(0, 15),
  }
}

export function resetPassword(email: string, nextPassword: string, staff?: boolean) {
  const db = load()
  const user = db.users.find((u) => u.email.toLowerCase() === email.toLowerCase())
  if (!user) throw new Error('No account uses that email.')
  if (staff && user.role === 'client') throw new Error('Use the client portal to reset an end-user password.')
  if (!staff && user.role !== 'client') throw new Error('Use the staff sign-in page to reset an agent password.')
  if (staff && !db.settings.agentPwReset) throw new Error('Agent password reset is disabled.')
  user.password = nextPassword
  db.logs.unshift({
    id: id(),
    createdAt: now(),
    type: 'info',
    title: 'Password reset',
    body: `Password reset for ${user.email}.`,
    ip: '127.0.0.1',
  })
  save(db)
  emit()
  return user
}

export function ticketsToCsv(tickets: Ticket[]) {
  const db = load()
  const header = ['Number', 'Subject', 'Status', 'Priority', 'Department', 'User', 'Updated']
  const rows = tickets.map((t) => [
    t.number,
    `"${t.subject.replaceAll('"', '""')}"`,
    t.status,
    t.priority,
    db.departments.find((d) => d.id === t.deptId)?.name ?? '',
    db.users.find((u) => u.id === t.userId)?.email ?? '',
    t.updatedAt,
  ])
  return [header.join(','), ...rows.map((r) => r.join(','))].join('\n')
}

export function matchQueue(tickets: Ticket[], queue: string, agentId?: string, definitions: TicketQueue[] = []) {
  const custom = definitions.find((q) => q.id === queue && q.enabled)
  if (custom) {
    const filtered = tickets.filter((ticket) => custom.criteria.every((criterion) => {
      const expected = criterion.value ?? ''
      let value: unknown
      if (criterion.field === 'assignee') {
        if (expected === 'mine') return ticket.assigneeId === agentId
        if (expected === 'assigned') return Boolean(ticket.assigneeId)
        if (expected === 'unassigned') return !ticket.assigneeId
        return criterion.op === 'eq' ? ticket.assigneeId === expected : ticket.assigneeId !== expected
      }
      if (criterion.field === 'overdue') value = Boolean(ticket.overdue)
      else value = (ticket as unknown as Record<string, unknown>)[criterion.field]
      if (criterion.op === 'empty') return value === undefined || value === '' || value === false
      if (criterion.op === 'notempty') return value !== undefined && value !== '' && value !== false
      if (criterion.op === 'in') return expected.split(',').map((v) => v.trim()).includes(String(value ?? ''))
      if (criterion.field === 'overdue') return criterion.op === 'eq' ? Boolean(ticket.overdue) === (expected === 'true') : Boolean(ticket.overdue) !== (expected === 'true')
      return criterion.op === 'eq' ? String(value ?? '') === expected : String(value ?? '') !== expected
    }))
    return filtered.sort((a,b) => {
      switch (custom.sortBy) {
        case 'updatedAsc': return a.updatedAt.localeCompare(b.updatedAt)
        case 'createdDesc': return b.createdAt.localeCompare(a.createdAt)
        case 'priorityDesc': return ['low','normal','high','emergency'].indexOf(b.priority)-['low','normal','high','emergency'].indexOf(a.priority)
        case 'numberAsc': return a.number.localeCompare(b.number)
        default: return b.updatedAt.localeCompare(a.updatedAt)
      }
    })
  }
  const list = [...tickets].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  switch (queue) {
    case 'mine': return list.filter((t) => t.assigneeId === agentId && t.status !== 'closed')
    case 'assigned': return list.filter((t) => Boolean(t.assigneeId) && t.status === 'open')
    case 'unassigned': return list.filter((t) => !t.assigneeId && t.status !== 'closed')
    case 'overdue': return list.filter((t) => t.overdue && t.status !== 'closed')
    case 'closed': return list.filter((t) => t.status === 'closed')
    case 'pending': return list.filter((t) => t.status === 'pending')
    case 'all': return list
    default: return list.filter((t) => t.status === 'open')
  }
}

function ticketEvent(ticketId: string, body: string) {
  return {
    id: id(),
    ticketId,
    authorId: 'system',
    authorName: 'System',
    kind: 'system' as const,
    body,
    createdAt: now(),
  }
}

export async function acquireTicketLock(
  ticketId: string,
  actor: User,
  options?: { reason?: 'view' | 'activity' },
) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  if (ticket.lockedBy && ticket.lockedBy !== actor.id) return

  const effectiveMode =
    typeof ticket.autolockMinutes === 'number' && ticket.autolockMinutes <= 0
      ? 0
      : typeof ticket.lockMode === 'number'
        ? ticket.lockMode
        : db.settings.autolock
          ? 2
          : 0

  if (effectiveMode === 0) return
  if (options?.reason === 'view' && effectiveMode !== 1) return

  let acquired = true
  if (/^\d+$/.test(ticketId)) {
    try {
      const response = (await lockApiTicket(ticket.number)) as {
        acquired?: boolean
        disabled?: boolean
      }
      if (response?.disabled || response?.acquired === false) {
        acquired = false
      }
    } catch (error) {
      if (error instanceof ApiRequestError) {
        await hydrateTicketDetailFromApi(ticketId).catch(() => undefined)
        throw error
      }
    }
  }
  if (!acquired) return
  const currentDb = load()
  const current = currentDb.tickets.find((t) => t.id === ticketId)
  if (!current || (current.lockedBy && current.lockedBy !== actor.id)) return
  if (current.lockedBy === actor.id) return
  current.lockedBy = actor.id
  currentDb.messages.push(ticketEvent(ticketId, `Ticket locked by ${actor.name}.`))
  save(currentDb)
  emit()
}

export async function releaseTicketLock(ticketId: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket?.lockedBy || ticket.lockedBy !== actor.id) return
  if (/^\d+$/.test(ticketId)) {
    try {
      await unlockApiTicket(ticket.number)
    } catch {
      // The local snapshot lock is still cleared below so leaving the page is never blocked.
    }
  }
  const currentDb = load()
  const current = currentDb.tickets.find((t) => t.id === ticketId)
  if (!current || current.lockedBy !== actor.id) return
  current.lockedBy = undefined
  currentDb.messages.push(ticketEvent(ticketId, `Lock released by ${actor.name}.`))
  save(currentDb)
  emit()
}

export async function releaseTicket(ticketId: string, actor: User) {
  await assignTicket(ticketId, undefined, actor)
}

export async function markOverdue(ticketId: string, actor: User, overdue = true) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  await updateApiTicket(ticket.number, { overdue })
  if (/^\d+$/.test(ticket.id)) {
    await hydrateTicketDetailFromApi(ticket.number)
  } else {
    ticket.overdue = overdue
    ticket.updatedAt = now()
  }
  const latest = load()
  latest.messages.push(ticketEvent(ticketId, `${actor.name} marked ticket ${overdue ? 'overdue' : 'not overdue'}.`))
  save(latest)
  emit()
}

export function setTicketDepartment(ticketId: string, deptId: string, deptName: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((item) => item.id === ticketId)
  const name = deptName || db.departments.find((d) => d.id === deptId)?.name || deptId
  if (!ticket) return
  const previous = db.departments.find((d) => d.id === ticket.deptId)?.name ?? ticket.deptId
  ticket.deptId = deptId
  ticket.assigneeId = undefined
  ticket.updatedAt = now()
  db.messages.push(ticketEvent(ticketId, `${actor.name} transferred ticket from ${previous} to ${name}.`))
  db.audits.unshift({ id: id(), createdAt: now(), actorId: actor.id, actorName: actor.name, objectType: 'ticket', objectId: ticketId, action: 'transfer', details: `${previous} → ${name}` })
  save(db)
  emit()
}

export async function transferTicket(ticketId: string, deptId: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  const dept = db.departments.find((d) => d.id === deptId)
  if (!ticket || !dept) return
  if (/^\d+$/.test(ticket.id)) await updateApiTicket(ticket.number, { department: dept.name, assigneeEmail: '' })
  setTicketDepartment(ticketId, deptId, dept.name, actor)
}

export async function deleteTicket(ticketId: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) return
  await deleteApiTicket(ticket.number)
  db.tickets = db.tickets.filter((t) => t.id !== ticketId)
  db.messages = db.messages.filter((m) => m.ticketId !== ticketId)
  db.tasks = db.tasks.map((t) => (t.ticketId === ticketId ? { ...t, ticketId: undefined } : t))
  db.audits.unshift({
    id: id(),
    createdAt: now(),
    actorId: actor.id,
    actorName: actor.name,
    objectType: 'ticket',
    objectId: ticketId,
    action: 'delete',
    details: `Deleted ticket #${ticket.number}`,
  })
  save(db)
  emit()
}

export async function banEmailFromTicket(ticketId: string, actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  const owner = ticket ? db.users.find((u) => u.id === ticket.userId) : undefined
  if (!owner) return
  const result = await banApiTicketEmail(ticket!.number)
  if (!db.banlist.some((b) => b.email.toLowerCase() === owner.email.toLowerCase())) {
    db.banlist.push({ id: id(), email: result.email, reason: result.reason })
  }
  db.messages.push(ticketEvent(ticketId, `${actor.name} banned ${owner.email}.`))
  save(db)
  emit()
}

export interface MergeTicketsOptions {
  participants?: 'all' | 'user'
  mergeType?: 'combine' | 'separate'
  deleteChild?: boolean
  moveTasks?: boolean
}

export async function unmergeTickets(primaryId: string, secondaryNumber: string, _actor: User) {
  const db = load()
  const primary = db.tickets.find((t) => t.id === primaryId)
  const secondary = db.tickets.find((t) => t.number === secondaryNumber.trim())
  if (!primary || !secondary) throw new Error('Ticket not found.')
  if (/^\d+$/.test(primary.id) && /^\d+$/.test(secondary.id)) {
    await unmergeApiTicket(primary.number, secondary.number)
    await hydrateTicketDetailFromApi(primary.id)
    await hydrateTicketDetailFromApi(secondary.id).catch(() => undefined)
    return
  }
  throw new Error('Unmerge is only supported for server-backed tickets.')
}

export async function mergeTickets(primaryId: string, secondaryNumber: string, actor: User, options: MergeTicketsOptions = {}) {
  const db = load()
  const primary = db.tickets.find((t) => t.id === primaryId)
  const secondary = db.tickets.find((t) => t.number === secondaryNumber.trim())
  if (!primary || !secondary || primary.id === secondary.id) throw new Error('Select a different ticket number to merge.')
  if (/^\d+$/.test(primary.id) && /^\d+$/.test(secondary.id)) {
    await mergeApiTicket(primary.number, secondary.number, options)
    await hydrateTicketDetailFromApi(primary.id)
    if (!options.deleteChild) await hydrateTicketDetailFromApi(secondary.id).catch(() => undefined)
    return
  }
  const moved = db.messages.filter((m) => m.ticketId === secondary.id)
  for (const msg of moved) msg.ticketId = primary.id
  primary.mergedTicketIds = [...(primary.mergedTicketIds ?? []), secondary.id]
  secondary.parentTicketId = primary.id
  secondary.status = 'closed'
  secondary.updatedAt = now()
  primary.updatedAt = now()
  db.messages.push(
    ticketEvent(primary.id, `${actor.name} merged ticket #${secondary.number} into this ticket.`),
    ticketEvent(secondary.id, `Merged into ticket #${primary.number} by ${actor.name}.`),
  )
  save(db)
  emit()
}

export async function linkTickets(primaryId: string, secondaryNumber: string, _actor: User) {
  const db = load()
  const primary = db.tickets.find((t) => t.id === primaryId)
  const secondary = db.tickets.find((t) => t.number === secondaryNumber.trim())
  if (!primary || !secondary || primary.id === secondary.id) throw new Error('Select a different ticket number to link.')
  await linkApiTicket(primary.number, secondary.number)
  await hydrateTicketDetailFromApi(primary.id)
  await hydrateTicketDetailFromApi(secondary.id)
}

export async function unlinkTicket(ticketId: string, secondaryNumber: string | undefined, _actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) throw new Error('Ticket not found.')
  await unlinkApiTicket(ticket.number, secondaryNumber)
  await hydrateTicketDetailFromApi(ticket.id)
}

export async function referTicket(ticketId: string, input: { targetType: 'staff' | 'team' | 'department'; targetId: string }, _actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) throw new Error('Ticket not found.')
  await referApiTicket(ticket.number, input)
  await hydrateTicketDetailFromApi(ticket.id)
}

export async function setTicketAnswered(ticketId: string, answered: boolean, _actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) throw new Error('Ticket not found.')
  await setApiTicketAnswered(ticket.number, answered)
  await hydrateTicketDetailFromApi(ticket.id)
}

export async function editTicketMessage(ticketId: string, messageId: string, body: string, _actor: User) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  if (!ticket) throw new Error('Ticket not found.')
  await updateApiTicketMessage(ticket.number, messageId, body)
  await hydrateTicketDetailFromApi(ticket.id)
}

export async function reopenTicket(ticketId: string, actor: User) {
  if (actor.role === 'client') {
    const db = load()
    const ticket = db.tickets.find((t) => t.id === ticketId)
    if (!ticket) return
    if (/^\d+$/.test(ticket.id)) {
      const res = await reopenApiClientTicket(ticket.number)
      setTicketStatus(
        ticketId,
        {
          id: res.ticket.statusId || '',
          name: res.ticket.statusName || 'Reopened',
          state: (res.ticket.status as TicketStatus) || 'open',
        },
        actor,
      )
      return
    }
    setTicketStatus(ticketId, { id: '', name: 'open', state: 'open' }, actor)
    return
  }
  await setStatus(ticketId, 'open', actor)
}

export function editClientTicket(ticketId: string, userId: string, patch: { subject?: string; topicId?: string; branchId?: string; branchName?: string }) {
  const db = load()
  const ticket = db.tickets.find((t) => t.id === ticketId)
  const user = db.users.find((u) => u.id === userId)
  if (!ticket || !user || ticket.userId !== userId) throw new Error('You can only edit your own tickets.')
  if (ticket.status === 'closed') throw new Error('Closed tickets cannot be edited.')
  if (patch.subject) ticket.subject = patch.subject.trim()
  if (patch.topicId) {
    const topic = db.topics.find((t) => t.id === patch.topicId)
    if (!topic?.active) throw new Error('Invalid help topic.')
    ticket.topicId = patch.topicId
    ticket.deptId = topic.deptId
  }
  if (patch.branchId !== undefined) {
    ticket.branchId = patch.branchId || undefined
    ticket.branchName = patch.branchName || undefined
  }
  ticket.updatedAt = now()
  db.messages.push(ticketEvent(ticketId, `${user.name} updated ticket details.`))
  save(db)
  emit()
}

export function tasksForTicket(ticketId: string) {
  return load().tasks.filter((t) => t.ticketId === ticketId)
}

import { ChangeEvent, DragEvent, FormEvent, useEffect, useRef, useState } from 'react'
import { Clock, Paperclip, Trash2, Upload, X } from 'lucide-react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { PriorityBadge, StatusBadge } from '../../components/Badges'
import { EmptyState, TicketThread } from '../../components/TicketThread'
import { CollaboratorModal } from '../../components/CollaboratorModal'
import { btnGhost, btnPrimary, inputClass} from '../../components/ui'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { useAuth } from '../../context/AuthContext'
import { useDialogs } from '../../context/DialogContext'
import { useAgents } from '../../hooks/useAgents'
import { useStaffDepartments } from '../../hooks/useStaffDepartments'
import { useStaffTicketOptions } from '../../hooks/useStaffTicketOptions'
import { useDb } from '../../hooks/useDb'
import { listApiBranches, listApiCannedResponses, updateApiTicket, updateApiTicketBranch } from '../../lib/api'
import { formatDate } from '../../lib/format'
import { isAdminRole } from '../../lib/roles'
import { printTicket } from '../../lib/printTicket'
import {
  acquireTicketLock,
  addReply,
  banEmailFromTicket,
  createTask,
  deleteTicket,
  getTicket,
  hydrateTicketDetailFromApi,
  isCannedVisibleToUser,
  replaceCanned,
  markOverdue,
  mergeTickets,
  messagesFor,
  releaseTicket,
  releaseTicketLock,
  setTicketAssignee,
  setTicketBranch,
  setTicketCollaborators,
  setTicketDepartment,
  setTicketPriority,
  reopenTicket,
  setTicketStatus,
  tasksForTicket,
  updateTicket,
} from '../../lib/store'

const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'txt', 'csv', 'doc', 'docx', 'xls', 'xlsx', 'zip',
])
const ATTACHMENT_ACCEPT = '.pdf,.png,.jpg,.jpeg,.gif,.webp,.txt,.csv,.doc,.docx,.xls,.xlsx,.zip'
const MAX_FILES = 5
const MAX_FILE_SIZE = 8 * 1024 * 1024

function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function toDateTimeLocal(value?: string) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function formatSlaCountdown(deadlineMs: number, nowMs: number, createdMs?: number) {
  const diffMs = deadlineMs - nowMs
  const overdue = diffMs < 0
  const totalMinutes = overdue
    ? Math.floor(Math.abs(diffMs) / 60000)
    : Math.ceil(diffMs / 60000)
  const days = Math.floor(totalMinutes / (60 * 24))
  const hours = Math.floor((totalMinutes % (60 * 24)) / 60)
  const minutes = totalMinutes % 60
  const parts: string[] = []
  if (days > 0) parts.push(`${days}d`)
  if (hours > 0) parts.push(`${hours}h`)
  parts.push(`${String(minutes).padStart(2, '0')}m`)
  const formatted = parts.join(' ')
  const totalWindowMs = createdMs !== undefined && !Number.isNaN(createdMs) && deadlineMs > createdMs
    ? deadlineMs - createdMs
    : 0
  return {
    text: overdue && totalMinutes > 0 ? `-${formatted}` : formatted,
    overdue,
    soon: !overdue && (diffMs <= 60 * 60 * 1000 || (totalWindowMs > 0 && diffMs <= totalWindowMs * 0.25)),
  }
}

function SlaCountdown({ deadline, createdAt, label }: { deadline: string; createdAt?: string; label: string }) {
  const deadlineMs = new Date(deadline).getTime()
  const createdMs = createdAt ? new Date(createdAt).getTime() : undefined
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    setNowMs(Date.now())
    if (Number.isNaN(deadlineMs)) return
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [deadlineMs])

  if (Number.isNaN(deadlineMs)) return null

  const { text, overdue, soon } = formatSlaCountdown(deadlineMs, nowMs, createdMs)
  const toneClass = overdue
    ? 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-800/70 dark:bg-rose-950/50 dark:text-rose-200'
    : soon
      ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700/60 dark:bg-amber-950/50 dark:text-amber-200'
      : 'border-line bg-surface text-ink-700'
  const tooltip = `${label}: ${formatDate(deadline)}${overdue ? ' (overdue)' : ''}`

  return (
    <span
      className={`inline-flex min-h-11 items-center gap-1.5 rounded-xl border px-3 py-2 text-sm font-semibold tabular-nums sm:min-h-0 ${toneClass}`}
      title={tooltip}
      aria-label={`${label} countdown ${text}${overdue ? ' overdue' : ''}`}
    >
      <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
      {text}
    </span>
  )
}

export function StaffTicketPage() {
  const { confirm } = useDialogs()
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const db = useDb()
  const agents = useAgents()
  const departments = useStaffDepartments()
  const ticketOptions = useStaffTicketOptions()
  const ticket = id ? getTicket(id) : undefined
  const [body, setBody] = useState('')
  const [attachments, setAttachments] = useState<File[]>([])
  const [attachmentError, setAttachmentError] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const [isOverdue, setIsOverdue] = useState(Boolean(ticket?.overdue))
  const [mergeNumber, setMergeNumber] = useState('')
  const [showMerge, setShowMerge] = useState(false)
  const [showCollaborators, setShowCollaborators] = useState(false)
  const [toast, setToast] = useState('')

  useEffect(() => {
    let active = true
    void listApiCannedResponses()
      .then((res) => { if (active && Array.isArray(res?.canned)) replaceCanned(res.canned) })
      .catch(() => {})
    return () => { active = false }
  }, [user?.id, user?.role])
  const [taskTitle, setTaskTitle] = useState('')
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([])
  const [branchSaving, setBranchSaving] = useState(false)
  const [statusSaving, setStatusSaving] = useState(false)
  const [deptSaving, setDeptSaving] = useState(false)
  const [assigneeSaving, setAssigneeSaving] = useState(false)
  const [prioritySaving, setPrioritySaving] = useState(false)
  const [slaSaving, setSlaSaving] = useState(false)
  const [dueSaving, setDueSaving] = useState(false)
  const [dueInput, setDueInput] = useState('')

  useEffect(() => {
    setIsOverdue(Boolean(ticket?.overdue))
  }, [ticket?.id, ticket?.overdue])

  useEffect(() => {
    setDueInput(toDateTimeLocal(ticket?.duedate))
  }, [ticket?.id, ticket?.duedate])

  useEffect(() => {
    if (!id || !user) return
    let active = true
    const prepare = async () => {
      if (/^\d+$/.test(id)) {
        try {
          await hydrateTicketDetailFromApi(id, { isOpen: true })
        } catch (error) {
          if (active) setToast(error instanceof Error ? error.message : 'Could not refresh the ticket.')
        }
      }
      if (!active) return
      try {
        await acquireTicketLock(id, user)
        if (!active) void releaseTicketLock(id, user)
      } catch (error) {
        if (active) setToast(error instanceof Error ? error.message : 'Could not lock the ticket.')
      }
    }
    void prepare()
    return () => {
      active = false
      void releaseTicketLock(id, user)
    }
  }, [id, user?.id])

  useEffect(() => {
    let active = true
    void listApiBranches().then(({ branches: items }) => {
      if (active) setBranches(items)
    }).catch((error: unknown) => {
      if (active) setToast(error instanceof Error ? error.message : 'Could not load branches.')
    })
    return () => { active = false }
  }, [])

  useEffect(() => {
    if (!toast) return
    const timeout = window.setTimeout(() => setToast(''), 3000)
    return () => window.clearTimeout(timeout)
  }, [toast])

  if (!ticket || !user) return <EmptyState title="Ticket not found" body="This ticket may have been deleted or is no longer available." to="/scp/tickets" cta="Back to queue" />

  const current = ticket
  const actor = user
  const currentAssignee = current.assigneeId ? db.users.find((person) => person.id === current.assigneeId) : undefined
  const currentDepartment = db.departments.find((department) => department.id === current.deptId)
  const currentTopicName = db.topics.find((topic) => topic.id === current.topicId)?.name
  const selectedTopic = ticketOptions.topics.find((topic) =>
    topic.id === current.topicId || topic.name.toLowerCase() === currentTopicName?.toLowerCase(),
  )
  const statusChoicesBase = ticketOptions.statuses.length
    ? ticketOptions.statuses
    : (['open', 'pending', 'closed'] as const).map((state) => ({ id: state, name: state[0].toUpperCase() + state.slice(1), state, sort: 0 }))
  const allowedNames = current.status === 'closed' ? ['resolved', 'reopened'] : ['open', 'pending', 'resolved']
  const statusChoices = allowedNames.map((wanted) => {
    const fromBase = statusChoicesBase.find((status) => status.name.trim().toLowerCase() === wanted)
      || statusChoicesBase.find((status) => String(status.state || '').trim().toLowerCase() === wanted)
    if (fromBase) return { ...fromBase, name: fromBase.name || (wanted.charAt(0).toUpperCase() + wanted.slice(1)) }
    return {
      id: wanted,
      name: wanted.charAt(0).toUpperCase() + wanted.slice(1),
      state: wanted === 'resolved' ? 'closed' : wanted === 'reopened' ? 'open' : wanted,
      sort: 0,
    }
  })
  const selectedStatus = statusChoices.find((status) => status.id === current.statusId)
    ?? statusChoices.find((status) => status.name.toLowerCase() === (current.statusName || '').toLowerCase())
    ?? statusChoices.find((status) => status.state.toLowerCase() === current.status)
  const currentStatusValue = selectedStatus?.id ?? current.statusId ?? current.status
  const reopenedStatusOption = statusChoices.find((status) => status.name.trim().toLowerCase() === 'reopened')
  const owner = db.users.find((u) => u.id === current.userId)
  const collaboratorEntries = current.collaborators || (current.collaboratorIds || []).map((cid) => db.users.find((u) => u.id === cid)).filter((person) => Boolean(person)).map((person) => ({ userId: person!.id, name: person!.name, email: person!.email, active: true }))
  const thread = messagesFor(current.id, true)
  const linkedTasks = tasksForTicket(current.id)
  const locker = current.lockedBy ? db.users.find((u) => u.id === current.lockedBy) : undefined
  const lockedByOther = current.lockedBy && current.lockedBy !== actor.id
  const assignedSla = current.slaId && current.slaId !== '0'
    ? ticketOptions.slas.find((sla) => sla.id === current.slaId) ?? db.slas.find((sla) => sla.id === current.slaId)
    : undefined
  const currentSlaName = current.slaId && current.slaId !== '0'
    ? assignedSla?.name || current.slaName || `SLA #${current.slaId}`
    : 'No SLA'
  const createdMs = new Date(current.createdAt).getTime()
  const gracePeriodDeadline = assignedSla && assignedSla.graceHours > 0 && !Number.isNaN(createdMs)
    ? new Date(createdMs + assignedSla.graceHours * 60 * 60 * 1000).toISOString()
    : undefined
  const underlyingSlaDeadline = gracePeriodDeadline || current.estDueAt
  const underlyingMs = underlyingSlaDeadline ? new Date(underlyingSlaDeadline).getTime() : NaN
  const explicitMs = current.duedate ? new Date(current.duedate).getTime() : NaN
  const usingExplicitDue = !Number.isNaN(explicitMs) && (Number.isNaN(underlyingMs) || explicitMs > underlyingMs)
  const effectiveSlaDeadline = usingExplicitDue
    ? current.duedate
    : !Number.isNaN(underlyingMs)
      ? underlyingSlaDeadline
      : current.duedate
  const slaDeadline = current.status !== 'closed' ? effectiveSlaDeadline : undefined
  const canOverrideDeadline = user?.role === 'admin' || user?.role === 'superadmin'
  const systemFromEmail = db.settings.defaultFromEmail
  const fromEmailOptions = [
    { email: systemFromEmail, label: `${systemFromEmail} (default)` },
    ...(actor.email && actor.email.toLowerCase() !== systemFromEmail.toLowerCase()
      ? [{ email: actor.email, label: `${actor.email} (your login)` }]
      : []),
  ]
  const currentFromEmail = current.fromEmail?.toLowerCase()
  const fromEmailDefault = fromEmailOptions.find((option) => option.email.toLowerCase() === currentFromEmail)?.email || systemFromEmail

  function addAttachments(files: FileList | File[]) {
    setAttachmentError('')
    const incoming = Array.from(files)
    if (!incoming.length) return
    if (attachments.length + incoming.length > MAX_FILES) {
      setAttachmentError(`You can attach up to ${MAX_FILES} files in total.`)
      return
    }
    const accepted: File[] = []
    for (const file of incoming) {
      if (file.size > MAX_FILE_SIZE) {
        setAttachmentError(`File "${file.name}" exceeds the maximum limit of 8 MB.`)
        return
      }
      const ext = file.name.split('.').pop()?.toLowerCase() || ''
      if (!ALLOWED_EXTENSIONS.has(ext)) {
        setAttachmentError(`File "${file.name}" has an unsupported extension.`)
        return
      }
      accepted.push(file)
    }
    setAttachments((prev) => [...prev, ...accepted])
  }

  function handleAttachmentInput(event: ChangeEvent<HTMLInputElement>) {
    if (event.target.files) addAttachments(event.target.files)
    event.target.value = ''
  }

  function handleAttachmentDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(true)
  }

  function handleAttachmentDragLeave(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
  }

  function handleAttachmentDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault()
    event.stopPropagation()
    setIsDragging(false)
    if (event.dataTransfer.files?.length) addAttachments(event.dataTransfer.files)
  }

  async function onReply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const data = new FormData(form)
    try {
      await addReply({
        ticketId: current.id,
        author: actor,
        body: String(data.get('body')),
        internal: data.get('internal') === 'on',
        close: data.get('action') === 'close',
        pending: data.get('action') === 'pending',
        attachments: attachments.map((file) => file.name),
        files: attachments,
        recipients: data.getAll('toRecipients').map(String),
        fromEmail: String(data.get('fromEmail') || db.settings.defaultFromEmail),
      })
      form.reset()
      setBody('')
      setAttachments([])
      setAttachmentError('')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not post the reply.')
    }
  }

  async function onBranchChange(branchId: string) {
    setBranchSaving(true)
    try {
      const updated = await updateApiTicketBranch(current.number, branchId)
      setTicketBranch(current.id, updated.ticket.branchId || '', updated.ticket.branchName || '', actor)
      setToast('Ticket branch updated.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not update the ticket branch.')
    } finally { setBranchSaving(false) }
  }

  async function onStatusChange(statusId: string) {
    const status = statusChoices.find((item) => item.id === statusId)
    if (!status) return
    setStatusSaving(true)
    try {
      const updated = /^\d+$/.test(current.id)
        ? await updateApiTicket(current.number, status.id && /^\d+$/.test(status.id) ? { statusId: status.id } : { status: status.name })
        : undefined
      setTicketStatus(current.id, {
        ...status,
        id: updated?.ticket?.statusId || status.id,
        name: updated?.ticket?.statusName || status.name,
        state: updated?.ticket?.status || status.state,
      }, actor)
      setToast('Ticket status updated.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not update the ticket status.')
    } finally { setStatusSaving(false) }
  }

  async function onDepartmentChange(deptId: string) {
    const dept = departments.find((item) => item.id === deptId) ?? db.departments.find((item) => item.id === deptId)
    if (!dept) return
    setDeptSaving(true)
    try {
      if (/^\d+$/.test(current.id)) await updateApiTicket(current.number, { department: dept.name, assigneeEmail: '' })
      setTicketDepartment(current.id, dept.id, dept.name, actor)
      setToast('Ticket transferred.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not transfer the ticket.')
    } finally { setDeptSaving(false) }
  }

  async function onAssigneeChange(assigneeId: string) {
    const assignee = assigneeId
      ? agents.find((person) => person.id === assigneeId) ?? db.users.find((person) => person.id === assigneeId)
      : undefined
    setAssigneeSaving(true)
    try {
      if (/^\d+$/.test(current.id)) await updateApiTicket(current.number, { assigneeEmail: assignee?.email ?? '' })
      setTicketAssignee(current.id, assigneeId || undefined, assignee?.name, actor)
      if (assignee && isAdminRole(actor.role)) {
        setShowCollaborators(true)
        setToast('Ticket assigned. Add collaborators for this agent now.')
      } else {
        setToast(assignee ? 'Ticket assigned.' : 'Ticket released.')
      }
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not assign the ticket.')
    } finally { setAssigneeSaving(false) }
  }

  async function onPriorityChange(priority: typeof current.priority) {
    setPrioritySaving(true)
    try {
      if (/^\d+$/.test(current.id)) await updateApiTicket(current.number, { priority })
      setTicketPriority(current.id, priority, actor)
      setToast('Ticket priority updated.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not update the ticket priority.')
    } finally { setPrioritySaving(false) }
  }

  async function onSlaChange(slaId: string) {
    setSlaSaving(true)
    try {
      await updateApiTicket(current.number, { slaId: slaId || '0' })
      await hydrateTicketDetailFromApi(current.number)
      setToast(slaId ? 'SLA plan updated and the deadline recalculated.' : 'SLA plan removed.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not update the SLA plan.')
    } finally { setSlaSaving(false) }
  }

  async function onDueChange(value: string) {
    if (!canOverrideDeadline) return
    setDueSaving(true)
    try {
      const iso = value ? new Date(value).toISOString() : null
      await updateApiTicket(current.number, { dueAt: iso })
      await hydrateTicketDetailFromApi(current.number)
      setToast(value ? 'Due date updated.' : 'Explicit due date cleared; the SLA deadline applies.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not update the due date.')
    } finally { setDueSaving(false) }
  }

  async function onMerge() {
    try {
      await mergeTickets(current.id, mergeNumber, actor)
      setMergeNumber('')
      setShowMerge(false)
      setToast('Ticket merged successfully.')
    } catch (err) {
      setToast(err instanceof Error ? err.message : 'Merge failed.')
    }
  }

  async function onAddTask(e: FormEvent) {
    e.preventDefault()
    if (!taskTitle.trim() || !db.settings.tasksEnabled) return
    try {
      await createTask({ title: taskTitle.trim(), deptId: current.deptId, ticketId: current.id, assigneeId: actor.id })
      setTaskTitle('')
      setToast('Task created.')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not create the task.')
    }
  }

  async function runAction(action: () => Promise<unknown>, fallback: string) {
    try {
      await action()
    } catch (error) {
      setToast(error instanceof Error ? error.message : fallback)
    }
  }

  async function onDelete() {
    if (!(await confirm({
      title: 'Delete ticket',
      description: `Delete ticket #${current.number} from the database? This cannot be undone.`,
      confirmLabel: 'Delete',
    }))) return
    try {
      await deleteTicket(current.id, actor)
      navigate('/scp/tickets')
    } catch (error) {
      setToast(error instanceof Error ? error.message : 'Could not delete ticket.')
    }
  }

  async function onToggleOverdue() {
    const nextOverdue = !isOverdue
    setIsOverdue(nextOverdue)
    try {
      await markOverdue(current.id, actor, nextOverdue)
    } catch (error) {
      setIsOverdue(!nextOverdue)
      setToast(error instanceof Error ? error.message : 'Could not update overdue status.')
    }
  }

  return (
    <div className="space-y-6">
      <Link to="/scp/tickets" className="text-sm text-brand-600">
        ← Queue
      </Link>
      <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
        <h1 className="text-2xl font-semibold">
          {current.subject} <span className="text-ink-400">#{current.number}</span>
        </h1>
        <div className="flex flex-wrap gap-2">
          <StatusBadge status={current.status} label={current.statusName} />
          <PriorityBadge priority={current.priority} />
          {isOverdue ? <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-xs font-semibold text-rose-800">Overdue</span> : null}
          {locker ? (
            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-semibold text-amber-900">
              Locked{locker.id === actor.id ? ' by you' : ` by ${locker.name}`}
            </span>
          ) : null}
        </div>
      </div>
      {lockedByOther ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This ticket is locked by {locker?.name}. You can still view it, but be careful editing concurrently.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnGhost} onClick={() => printTicket(current, thread, db)}>
          Print
        </button>
        {current.assigneeId ? (
          <button type="button" className={btnGhost} onClick={() => { void runAction(() => releaseTicket(current.id, actor), 'Could not release the ticket.') }}>
            Release
          </button>
        ) : null}
        {current.status === 'closed' ? (
          <button type="button" className={btnGhost} onClick={() => {
            if (reopenedStatusOption) void onStatusChange(reopenedStatusOption.id)
            else void runAction(() => reopenTicket(current.id, actor), 'Could not reopen the ticket.')
          }}>
            Reopen
          </button>
        ) : null}
        <button type="button" className={btnGhost} onClick={() => { void onToggleOverdue() }}>
          {isOverdue ? 'Clear overdue' : 'Mark overdue'}
        </button>
        <button type="button" className={btnGhost} onClick={() => setShowMerge((v) => !v)}>
          Merge
        </button>
        <button type="button" className={btnGhost} onClick={() => { void banEmailFromTicket(current.id, actor).catch((error: unknown) => setToast(error instanceof Error ? error.message : 'Could not ban requester email.')) }}>
          Ban email
        </button>
        <button
          type="button"
          title="Delete ticket"
          aria-label="Delete ticket"
          className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-rose-600 transition-colors hover:bg-rose-50"
          onClick={onDelete}
        >
          <Trash2 className="h-4 w-4" />
        </button>
        {slaDeadline ? <SlaCountdown deadline={slaDeadline} createdAt={current.createdAt} label={usingExplicitDue ? 'Due date' : 'SLA deadline'} /> : null}
      </div>
      {showMerge ? (
        <div className="flex flex-wrap items-end gap-2 rounded-2xl border border-line bg-surface p-4">
          <label className="text-sm font-medium">
            Merge ticket #
            <input
              value={mergeNumber}
              onChange={(e) => setMergeNumber(e.target.value)}
              placeholder="481188"
              className={inputClass + " mt-1 block"}
            />
          </label>
          <button type="button" className={btnPrimary} onClick={onMerge}>
            Merge into this ticket
          </button>
          <button type="button" className={btnGhost} onClick={() => setShowMerge(false)}>
            Cancel
          </button>
        </div>
      ) : null}
      {(current.mergedTicketIds?.length ?? 0) > 0 ? (
        <p className="text-sm text-ink-600">Merged tickets: {current.mergedTicketIds!.length} child ticket(s) folded into this thread.</p>
      ) : null}
      {current.parentTicketId ? (
        <p className="text-sm text-ink-600">
          Merged into{' '}
          <Link to={`/scp/tickets/${current.parentTicketId}`} className="text-brand-600">
            parent ticket
          </Link>
          .
        </p>
      ) : null}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="space-y-4">
           <TicketThread messages={thread} includeInternal ticketNumber={current.number} />
          <form onSubmit={onReply} className="rounded-2xl border border-line bg-surface p-4">
            <p className="mb-2 text-xs font-medium uppercase tracking-wide text-ink-400">Canned replies</p>
            <div className="mb-3 flex flex-wrap gap-2">
              {db.canned.filter((c) => isCannedVisibleToUser(c, user)).map((c) => (
                <button key={c.id} type="button" className="rounded-full bg-paper px-3 py-1 text-xs ring-1 ring-line" onClick={() => setBody(c.body)}>
                  {c.title}
                </button>
              ))}
            </div>
            <label className="block text-sm font-medium">
              Reply / note
              <textarea required name="body" rows={5} value={body} onChange={(e) => setBody(e.target.value)} className={inputClass + " mt-1"} />
            </label>
            <div className="mt-3">
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-medium">Attachments</span>
                <span className="text-xs text-ink-500">{attachments.length} / {MAX_FILES} files</span>
              </div>
              <div
                onDragOver={handleAttachmentDragOver}
                onDragLeave={handleAttachmentDragLeave}
                onDrop={handleAttachmentDrop}
                onClick={() => fileInputRef.current?.click()}
                className={`relative mt-1 flex cursor-pointer flex-col items-center justify-center rounded-2xl border-2 border-dashed p-4 text-center transition ${
                  isDragging ? 'border-brand-500 bg-brand-50/50' : 'border-line bg-paper/50 hover:bg-paper'
                }`}
              >
                <Upload className="mb-1.5 h-5 w-5 text-ink-400" />
                <p className="text-sm text-ink-600">Drag &amp; drop files here, or</p>
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    fileInputRef.current?.click()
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
                <p className="mt-2 text-xs text-ink-400">PDF, PNG, JPG, GIF, WebP, TXT, CSV, DOC, XLS, ZIP · Up to {MAX_FILES} files, 8 MB each</p>
              </div>
              {attachmentError ? <p role="alert" className="mt-1 text-xs text-rose-600">{attachmentError}</p> : null}
              {attachments.length > 0 ? (
                <ul className="mt-2 space-y-2">
                  {attachments.map((file, idx) => (
                    <li
                      key={`${file.name}-${idx}`}
                      className="flex items-center justify-between rounded-xl border border-line bg-paper px-3 py-2 text-sm"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <Paperclip className="h-4 w-4 shrink-0 text-brand-600" />
                        <span className="truncate font-medium text-ink-800">{file.name}</span>
                        <span className="shrink-0 text-xs text-ink-400">({formatFileSize(file.size)})</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setAttachments((prev) => prev.filter((_, i) => i !== idx))}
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
            <label className="mt-3 block text-sm font-medium">From email
              <Select name="fromEmail" defaultValue={current.fromEmail || db.settings.defaultFromEmail}>
                <SelectTrigger className={inputClass + ' mt-1'}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={db.settings.defaultFromEmail}>{db.settings.defaultFromEmail} (default)</SelectItem>
                  {db.emails.filter((mail) => mail.active && mail.email !== db.settings.defaultFromEmail).map((mail) => (
                    <SelectItem key={mail.id} value={mail.email}>{mail.name} &lt;{mail.email}&gt;</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            <fieldset className="mt-3 rounded-xl border border-line p-3">
              <legend className="px-1 text-sm font-medium">Email recipients</legend>
              {[...(owner ? [{ name: owner.name, email: owner.email }] : []), ...collaboratorEntries.filter((person) => person.active)].map((person) => <label key={person.email} className="flex items-center gap-2 py-1 text-sm"><input type="checkbox" name="toRecipients" value={person.email} defaultChecked />{person.name} &lt;{person.email}&gt;</label>)}
            </fieldset>
            <label className="mt-3 flex items-center gap-2 text-sm">
              <input type="checkbox" name="internal" />
              Internal note (hidden from client)
            </label>
            <div className="mt-3 flex flex-wrap gap-2">
              <button name="action" value="reply" className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white">
                Post reply
              </button>
              <button name="action" value="pending" className="rounded-xl border border-line px-4 py-2 text-sm">
                Reply & pending
              </button>
              <button name="action" value="close" className="rounded-xl border border-line px-4 py-2 text-sm">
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
                <dd>{db.departments.find((d) => d.id === current.deptId)?.name}</dd>
              </div>
              <div>
                <dt className="text-ink-400">Branch</dt>
                <dd>{current.branchName || '—'}</dd>
              </div>
            </dl>
            {isAdminRole(actor.role) ? (
            <label className="mt-4 block text-sm font-medium">
              Ticket branch
              <Select
                value={current.branchId || '__none__'}
                disabled={branchSaving}
                onValueChange={(value) => void onBranchChange(value === '__none__' ? '' : value)}
              >
                <SelectTrigger className={inputClass + ' mt-1'}>
                  <SelectValue placeholder="No branch" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No branch</SelectItem>
                  {current.branchId && !branches.some((branch) => branch.id === current.branchId) ? (
                    <SelectItem value={current.branchId}>{current.branchName || `Branch ${current.branchId}`} (inactive)</SelectItem>
                  ) : null}
                  {branches.map((branch) => <SelectItem key={branch.id} value={branch.id}>{branch.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {branchSaving ? <span className="mt-1 block text-xs text-ink-400">Saving branch…</span> : null}
            </label>
            ) : null}
            {!current.assigneeId ? (
              <button type="button" className="mt-4 w-full rounded-xl border border-line px-3 py-2 text-sm" disabled={assigneeSaving} onClick={() => void onAssigneeChange(actor.id)}>
                Claim ticket
              </button>
            ) : null}
            {isAdminRole(actor.role) ? (
            <label className="mt-4 block text-sm font-medium">
              Assign
              <Select
                value={current.assigneeId || '__none__'}
                disabled={assigneeSaving}
                onValueChange={(value) => void onAssigneeChange(value === '__none__' ? '' : value)}
              >
                <SelectTrigger className={inputClass + " mt-1"}>
                  <SelectValue placeholder="Unassigned" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Unassigned</SelectItem>
                  {current.assigneeId && !agents.some((agent) => agent.id === current.assigneeId) ? (
                    <SelectItem value={current.assigneeId}>{currentAssignee?.name || current.assigneeId} (current)</SelectItem>
                  ) : null}
                  {agents.map((a) => (
                    <SelectItem key={a.id} value={a.id}>
                      {a.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {assigneeSaving ? <span className="mt-1 block text-xs text-ink-400">Saving assignee…</span> : null}
            </label>
            ) : (
              <div className="mt-4">
                <span className="block text-sm font-medium text-ink-400">Assigned to</span>
                <p className="mt-1 text-sm">{currentAssignee?.name || 'Unassigned'}</p>
              </div>
            )}
            {isAdminRole(actor.role) ? (
            <label className="mt-3 block text-sm font-medium">
              Transfer to department
              <Select
                value={current.deptId}
                disabled={deptSaving}
                onValueChange={(value) => void onDepartmentChange(value)}
              >
                <SelectTrigger className={inputClass + " mt-1"}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {current.deptId && !departments.some((department) => department.id === current.deptId) ? (
                    <SelectItem value={current.deptId}>{currentDepartment?.name || current.deptId} (current)</SelectItem>
                  ) : null}
                  {departments.map((d) => (
                    <SelectItem key={d.id} value={d.id}>
                      {d.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {deptSaving ? <span className="mt-1 block text-xs text-ink-400">Saving department…</span> : null}
            </label>
            ) : null}
            <label className="mt-3 block text-sm font-medium text-ink-400">
              Status
              <Select
                value={currentStatusValue}
                disabled={statusSaving}
                onValueChange={(value) => void onStatusChange(value)}
              >
                <SelectTrigger className={inputClass + " mt-1"}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!selectedStatus ? <SelectItem value={currentStatusValue}>{current.statusName || current.status}</SelectItem> : null}
                  {statusChoices.map((status) => (
                    <SelectItem key={status.id} value={status.id}>{status.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {statusSaving ? <span className="mt-1 block text-xs text-ink-400">Saving status…</span> : null}
            </label>
            {isAdminRole(actor.role) ? (
            <label className="mt-3 block text-sm font-medium">
              Help topic
              <Select
                value={selectedTopic?.id || current.topicId || '__none__'}
                onValueChange={(value) => {
                  if (value === '__none__') return
                  const topic = ticketOptions.topics.find((item) => item.id === value)
                  if (topic) void runAction(() => updateTicket(current.id, { topicId: topic.id, topicName: topic.name }, actor), 'Could not update the ticket topic.')
                }}
              >
                <SelectTrigger className={inputClass + " mt-1"}>
                  <SelectValue placeholder="Select topic" />
                </SelectTrigger>
                <SelectContent>
                  {current.topicId && !selectedTopic ? <SelectItem value={current.topicId}>{currentTopicName || current.topicId} (current)</SelectItem> : null}
                  {ticketOptions.topics.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">Help topic</span>
                <p className="mt-1 text-sm">{selectedTopic?.name || currentTopicName || '-'}</p>
              </div>
            )}
            {isAdminRole(actor.role) ? (
            <label className="mt-3 block text-sm font-medium">
              SLA plan
              <Select
                value={current.slaId && current.slaId !== '0' ? current.slaId : '__none__'}
                disabled={slaSaving}
                onValueChange={(value) => void onSlaChange(value === '__none__' ? '' : value)}
              >
                <SelectTrigger className={inputClass + " mt-1"}>
                  <SelectValue placeholder="No SLA" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">No SLA</SelectItem>
                  {current.slaId && current.slaId !== '0' && !ticketOptions.slas.some((sla) => sla.id === current.slaId) ? (
                    <SelectItem value={current.slaId}>{current.slaName || `SLA #${current.slaId}`} (current)</SelectItem>
                  ) : null}
                  {ticketOptions.slas.map((sla) => (
                    <SelectItem key={sla.id} value={sla.id}>
                      {sla.name} ({sla.graceHours}h{Number(sla.scheduleId) > 0 ? ', scheduled' : ', calendar'})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {slaSaving ? <span className="mt-1 block text-xs text-ink-400">Saving SLA…</span> : null}
            </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">SLA plan</span>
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
                  const value = e.target.value
                  setDueInput(value)
                  if (!value || value.length >= 16) void onDueChange(value)
                }}
              />
              {!canOverrideDeadline ? (
                <span className="mt-1 block text-xs text-ink-500">Only admins can override the SLA deadline.</span>
              ) : null}
              {dueSaving ? <span className="mt-1 block text-xs text-ink-400">Saving due date…</span> : null}
              {underlyingSlaDeadline ? (
                <span className="mt-1 block text-xs text-ink-500">SLA deadline: {formatDate(underlyingSlaDeadline)}</span>
              ) : null}
              {current.duedate ? (
                <span className="mt-1 block text-xs text-rose-600">Explicit due: {formatDate(current.duedate)}</span>
              ) : null}
            </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">Due date</span>
                <p className="mt-1 text-sm">{effectiveSlaDeadline ? formatDate(effectiveSlaDeadline) : 'No due date'}</p>
                {underlyingSlaDeadline ? (
                  <span className="mt-1 block text-xs text-ink-500">SLA deadline: {formatDate(underlyingSlaDeadline)}</span>
                ) : null}
                {current.duedate ? (
                  <span className="mt-1 block text-xs text-rose-600">Explicit due: {formatDate(current.duedate)}</span>
                ) : null}
              </div>
            )}
            {isAdminRole(actor.role) ? (
            <label className="mt-3 block text-sm font-medium">
              Priority
              <Select
                value={current.priority}
                disabled={prioritySaving}
                onValueChange={(value) => void onPriorityChange(value as typeof current.priority)}
              >
                <SelectTrigger className={inputClass + " mt-1"}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {!ticketOptions.priorities.includes(current.priority) ? <SelectItem value={current.priority}>{current.priority}</SelectItem> : null}
                  {ticketOptions.priorities.map((p) => (
                    <SelectItem key={p} value={p}>
                      {p}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {prioritySaving ? <span className="mt-1 block text-xs text-ink-400">Saving priority…</span> : null}
            </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">Priority</span>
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
                  if (e.target.value.trim() && e.target.value !== current.subject) void runAction(() => updateTicket(current.id, { subject: e.target.value.trim() }, actor), 'Could not update the ticket subject.')
                }}
              />
            </label>
            ) : (
              <div className="mt-3">
                <span className="block text-sm font-medium text-ink-400">Subject</span>
                <p className="mt-1 text-sm">{current.subject}</p>
              </div>
            )}
            {isAdminRole(actor.role) ? <p className="mt-3 text-xs text-ink-500">Add collaborators when assigning a ticket to one of your agents.</p> : null}
            {isAdminRole(actor.role) ? <div className="mt-4"><button type="button" className={`${btnGhost} w-full`} onClick={() => setShowCollaborators(true)}>👥 {collaboratorEntries.length} · Manage collaborators</button></div> : null}
            {owner ? (
              <Link to={`/scp/users/${owner.id}`} className="mt-4 inline-block text-brand-600">
                View user profile
              </Link>
            ) : null}
          </section>
          {db.settings.tasksEnabled && isAdminRole(actor.role) ? (
            <section className="rounded-2xl border border-line bg-surface p-4 text-sm">
              <h2 className="font-semibold">Tasks</h2>
              <ul className="mt-2 space-y-1">
                {linkedTasks.map((task) => (
                  <li key={task.id}>
                    <Link to={`/scp/tasks/${task.id}`} className="text-brand-600">
                      #{task.number} {task.title}
                    </Link>
                    <span className="ml-2 text-ink-400">{task.status}</span>
                  </li>
                ))}
                {linkedTasks.length === 0 ? <li className="text-ink-400">No linked tasks.</li> : null}
              </ul>
              <form onSubmit={onAddTask} className="mt-3 flex gap-2">
                <input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="New task title" className={inputClass + " flex-1"} />
                <button type="submit" className={btnPrimary}>
                  Add
                </button>
              </form>
            </section>
          ) : null}
        </aside>
      </div>
      <CollaboratorModal
        open={showCollaborators}
        value={collaboratorEntries}
        onClose={() => setShowCollaborators(false)}
        onSave={async (entries) => {
          await setTicketCollaborators(current.id, entries, actor)
          setToast('Collaborators saved successfully.')
        }}
      />
      {toast ? <div role="status" aria-live="polite" className="fixed bottom-5 right-5 z-[60] rounded-xl bg-emerald-700 px-4 py-3 text-sm font-medium text-white shadow-lg">{toast}</div> : null}
    </div>
  )
}

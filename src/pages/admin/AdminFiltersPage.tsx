import { useEffect, useMemo, useState, type FormEvent } from 'react'
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  CheckCircle2,
  FileText,
  Filter,
  Pencil,
  Plus,
  Search,
  Trash2,
  Zap,
} from 'lucide-react'
import { btnGhost, btnPrimary, Card, Field, inputClass, PageHeader } from '../../components/ui'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '../../components/ui/select'
import { Table, TableBody, TableCell, TableFooter, TableHeader, TableRow } from '../../components/ui/table'
import { useDialogs } from '../../context/DialogContext'
import { formatDate } from '../../lib/format'
import { accountSessionToken } from '../../lib/store'
import {
  createApiFilter,
  deleteApiFilter,
  listApiFilters,
  massApiFilterAction,
  updateApiFilter,
  type ApiFilterOptions,
  type ApiTicketFilter,
  type ApiTicketFilterInput,
} from '../../lib/api'
import { Button } from '../../components/ui/button'

type EditorTab = 'rules' | 'actions' | 'notes'
type StatusFilter = 'all' | 'active' | 'disabled'
type SortKey = 'name' | 'status' | 'execorder' | 'rules' | 'target' | 'created' | 'updated'
type SortDir = 'asc' | 'desc'

interface DraftRule {
  localId: string
  what: string
  how: string
  val: string
  isactive: boolean
  notes: string
}

interface DraftAction {
  localId: string
  type: string
  configuration: Record<string, unknown>
}

const MAX_RULES = 25
const MAX_NAME_LEN = 32

const emptyOptions: ApiFilterOptions = {
  targets: [
    { value: 'Any', label: 'Any' },
    { value: 'Web', label: 'Web Forms' },
    { value: 'API', label: 'API Calls' },
    { value: 'Email', label: 'Emails' },
  ],
  emails: [],
  departments: [],
  staff: [],
  teams: [],
  topics: [],
  statuses: [],
  priorities: [],
  slas: [],
  cannedResponses: [],
  forms: [],
  lists: [],
  matchGroups: [],
  matchOperators: [
    { value: 'equal', label: 'Equal' },
    { value: 'not_equal', label: 'Not Equal' },
    { value: 'contains', label: 'Contains' },
    { value: 'dn_contain', label: 'Does Not Contain' },
    { value: 'starts', label: 'Starts With' },
    { value: 'ends', label: 'Ends With' },
    { value: 'match', label: 'Matches Regex' },
    { value: 'not_match', label: 'Does Not Match Regex' },
  ],
  actionTypes: [],
}

let uidCounter = 1
function nextLocalId(prefix: string) {
  uidCounter += 1
  return `${prefix}-${Date.now()}-${uidCounter}`
}

function emptyRule(): DraftRule {
  return { localId: nextLocalId('rule'), what: '', how: 'contains', val: '', isactive: true, notes: '' }
}

function defaultActionConfig(type: string, options: ApiFilterOptions): Record<string, unknown> {
  switch (type) {
    case 'dept': return { dept_id: '' }
    case 'topic': return { topic_id: '' }
    case 'pri': return { priority: '' }
    case 'sla': return { sla_id: '' }
    case 'team': return { team_id: '' }
    case 'agent': return { staff_id: '' }
    case 'status': return { status_id: '' }
    case 'canned': return { canned_id: '' }
    case 'email':
      return {
        recipients: '%{user}',
        subject: '',
        message: '',
        from: options.emails[0]?.id || '',
      }
    default:
      return {}
  }
}

function StatusBadge({ active }: { active: boolean }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ${
        active ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
      }`}
    >
      {active ? 'Active' : 'Disabled'}
    </span>
  )
}

export function AdminFiltersPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs()
  const [filters, setFilters] = useState<ApiTicketFilter[]>([])
  const [options, setOptions] = useState<ApiFilterOptions>(emptyOptions)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // List controls
  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [targetFilter, setTargetFilter] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('execorder')
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  // Editor state
  const [editing, setEditing] = useState<ApiTicketFilter | 'new' | null>(null)
  const [tab, setTab] = useState<EditorTab>('rules')
  const [name, setName] = useState('')
  const [execorder, setExecorder] = useState('99')
  const [isactive, setIsactive] = useState(true)
  const [stopOnMatch, setStopOnMatch] = useState(false)
  const [targetChannel, setTargetChannel] = useState('Any')
  const [matchAllRules, setMatchAllRules] = useState(false)
  const [notes, setNotes] = useState('')
  const [rulesDraft, setRulesDraft] = useState<DraftRule[]>([])
  const [actionsDraft, setActionsDraft] = useState<DraftAction[]>([])
  const [newActionType, setNewActionType] = useState('')
  const [freeTextRules, setFreeTextRules] = useState<Set<string>>(new Set())

  const token = accountSessionToken()

  async function reload() {
    if (!token) throw new Error('Administrator session expired. Sign in again.')
    const data = await listApiFilters(token)
    setFilters(data.filters)
    setOptions(data.options)
  }

  useEffect(() => {
    let live = true
    if (!token) {
      setError('Administrator session expired. Sign in again.')
      setLoading(false)
      return
    }
    void listApiFilters(token)
      .then((data) => {
        if (!live) return
        setFilters(data.filters)
        setOptions(data.options)
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : 'Could not load ticket filters.')
      })
      .finally(() => {
        if (live) setLoading(false)
      })
    return () => {
      live = false
    }
  }, [])

  const matchFieldMeta = useMemo(() => {
    const map = new Map<string, { label: string; listId?: string; fieldType?: string }>()
    for (const g of options.matchGroups) {
      for (const item of g.items) {
        map.set(item.key, { label: item.label, listId: item.listId, fieldType: item.fieldType })
      }
    }
    return map
  }, [options.matchGroups])

  const listMap = useMemo(() => new Map(options.lists.map((l) => [l.id, l])), [options.lists])

  const actionMetaMap = useMemo(
    () => new Map(options.actionTypes.map((a) => [a.type, a])),
    [options.actionTypes],
  )

  const groupedActionTypes = useMemo(() => {
    const groups = new Map<string, typeof options.actionTypes>()
    for (const t of options.actionTypes) {
      const arr = groups.get(t.group) || []
      arr.push(t)
      groups.set(t.group, arr)
    }
    return Array.from(groups.entries())
  }, [options.actionTypes])

  function openEditor(filter: ApiTicketFilter | 'new') {
    setEditing(filter)
    setTab('rules')
    setError('')
    setNewActionType('')
    setFreeTextRules(new Set())
    if (filter === 'new') {
      const nextOrder = filters.length
        ? Math.min(99, Math.max(...filters.map((f) => f.execorder)) + 1)
        : 10
      setName('')
      setExecorder(String(nextOrder))
      setIsactive(true)
      setStopOnMatch(false)
      setTargetChannel('Any')
      setMatchAllRules(false)
      setNotes('')
      setRulesDraft([emptyRule()])
      setActionsDraft([])
    } else {
      setName(filter.name)
      setExecorder(String(filter.execorder))
      setIsactive(filter.isactive)
      setStopOnMatch(filter.stopOnMatch)
      setTargetChannel(filter.targetChannel || filter.target)
      setMatchAllRules(filter.matchAllRules)
      setNotes(filter.notes || '')
      setRulesDraft(
        filter.rules.length
          ? filter.rules.map((r) => ({
              localId: nextLocalId('rule'),
              what: r.what,
              how: r.how,
              val: r.val,
              isactive: r.isactive !== false,
              notes: r.notes || '',
            }))
          : [emptyRule()],
      )
      setActionsDraft(
        filter.actions.map((a) => ({
          localId: nextLocalId('action'),
          type: a.type,
          configuration: { ...a.configuration },
        })),
      )
    }
  }

  function closeEditor() {
    setEditing(null)
    setError('')
  }

  // Filtering + sorting
  const visibleFilters = useMemo(() => {
    const q = search.trim().toLowerCase()
    const filtered = filters.filter((f) => {
      if (statusFilter === 'active' && !f.isactive) return false
      if (statusFilter === 'disabled' && f.isactive) return false
      if (targetFilter && f.target !== targetFilter) return false
      if (!q) return true
      return (
        f.name.toLowerCase().includes(q) ||
        f.targetLabel.toLowerCase().includes(q) ||
        f.notes.toLowerCase().includes(q) ||
        f.rules.some((r) => r.val.toLowerCase().includes(q) || (r.whatLabel || r.what).toLowerCase().includes(q)) ||
        f.actions.some((a) => (a.summary || a.label || a.type).toLowerCase().includes(q))
      )
    })

    const dir = sortDir === 'asc' ? 1 : -1
    return [...filtered].sort((a, b) => {
      switch (sortKey) {
        case 'name': return a.name.localeCompare(b.name) * dir
        case 'status': return (Number(a.isactive) - Number(b.isactive)) * dir
        case 'execorder': return (a.execorder - b.execorder) * dir || a.name.localeCompare(b.name)
        case 'rules': return (a.ruleCount - b.ruleCount) * dir
        case 'target': return a.targetLabel.localeCompare(b.targetLabel) * dir
        case 'created': return (new Date(a.created).getTime() - new Date(b.created).getTime()) * dir
        case 'updated': return (new Date(a.updated).getTime() - new Date(b.updated).getTime()) * dir
      }
    })
  }, [filters, search, statusFilter, targetFilter, sortKey, sortDir])

  function toggleSort(key: SortKey) {
    if (sortKey === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSortKey(key)
      setSortDir('asc')
    }
  }

  function sortIndicator(key: SortKey) {
    if (sortKey !== key) return ''
    return sortDir === 'asc' ? ' ▲' : ' ▼'
  }

  function toggleSelect(id: string) {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleSelectAll() {
    if (visibleFilters.length && visibleFilters.every((f) => selected.has(f.id))) {
      setSelected(new Set())
    } else {
      setSelected(new Set(visibleFilters.map((f) => f.id)))
    }
  }

  async function handleMassAction(action: 'enable' | 'disable' | 'delete') {
    const ids = Array.from(selected)
    if (!ids.length) return
    const label =
      action === 'delete'
        ? `Delete ${ids.length} selected ticket filter${ids.length === 1 ? '' : 's'}? Associated rules and actions cannot be recovered.`
        : `${action === 'enable' ? 'Enable' : 'Disable'} ${ids.length} selected ticket filter${ids.length === 1 ? '' : 's'}?`
    const ok = await confirm({
      title: action === 'delete' ? 'Delete ticket filters' : `${action === 'enable' ? 'Enable' : 'Disable'} ticket filters`,
      description: label,
      confirmLabel: action === 'delete' ? 'Delete' : action === 'enable' ? 'Enable' : 'Disable',
      destructive: action === 'delete',
    })
    if (!ok) return
    setError('')
    try {
      const res = await massApiFilterAction(action, ids, token)
      await reload()
      setSelected(new Set())
      const msg = `Successfully ${action === 'enable' ? 'enabled' : action === 'disable' ? 'disabled' : 'deleted'} ${res.count} ticket filter${res.count === 1 ? '' : 's'}.`
      void showSuccess({
        title: action === 'delete' ? 'Filters Deleted' : 'Filters Updated',
        description: msg,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Mass action failed.'
      setError(msg)
      void showError({ title: 'Unable to Update Filters', description: msg })
    }
  }

  async function handleDeleteSingle(filter: ApiTicketFilter) {
    const ok = await confirm({
      title: 'Delete ticket filter',
      description: `Are you sure you want to delete "${filter.name}"? Associated rules and actions cannot be recovered.`,
      confirmLabel: 'Delete filter',
      destructive: true,
    })
    if (!ok) return
    setError('')
    try {
      await deleteApiFilter(filter.id, token)
      await reload()
      setSelected((prev) => {
        const next = new Set(prev)
        next.delete(filter.id)
        return next
      })
      if (editing && editing !== 'new' && editing.id === filter.id) {
        setEditing(null)
      }
      const msg = `Deleted ticket filter "${filter.name}".`
      void showSuccess({ title: 'Filter Deleted', description: msg })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not delete ticket filter.'
      setError(msg)
      void showError({ title: 'Unable to Delete Filter', description: msg })
    }
  }

  // Rule mutations
  function updateRule(localId: string, patch: Partial<DraftRule>) {
    setRulesDraft((prev) => prev.map((r) => (r.localId === localId ? { ...r, ...patch } : r)))
  }

  function addRule() {
    if (rulesDraft.length >= MAX_RULES) return
    setRulesDraft((prev) => [...prev, emptyRule()])
  }

  function removeRule(localId: string) {
    setRulesDraft((prev) => (prev.length > 1 ? prev.filter((r) => r.localId !== localId) : [emptyRule()]))
  }

  // Action mutations
  function addAction(type: string) {
    if (!type) return
    const meta = actionMetaMap.get(type)
    if (!meta) return
    if (!meta.multiUse && actionsDraft.some((a) => a.type === type)) return
    setActionsDraft((prev) => [
      ...prev,
      { localId: nextLocalId('action'), type, configuration: defaultActionConfig(type, options) },
    ])
    setNewActionType('')
  }

  function updateActionConfig(localId: string, patch: Record<string, unknown>) {
    setActionsDraft((prev) =>
      prev.map((a) =>
        a.localId === localId ? { ...a, configuration: { ...a.configuration, ...patch } } : a,
      ),
    )
  }

  function moveAction(index: number, delta: number) {
    setActionsDraft((prev) => {
      const target = index + delta
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  function removeAction(localId: string) {
    setActionsDraft((prev) => prev.filter((a) => a.localId !== localId))
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing) return
    setError('')

    const trimmedName = name.trim()
    if (!trimmedName) {
      setError('Filter name is required.')
      return
    }
    if (trimmedName.length > MAX_NAME_LEN) {
      setError(`Filter name must be ${MAX_NAME_LEN} characters or fewer.`)
      return
    }
    const orderNum = Number(execorder)
    if (!Number.isInteger(orderNum) || orderNum < 1) {
      setError('Execution order must be a positive whole number.')
      return
    }

    const activeRules = rulesDraft.filter((r) => r.what || r.val.trim())
    if (!activeRules.length) {
      setError('You must configure at least one filter rule.')
      setTab('rules')
      return
    }

    const payload: ApiTicketFilterInput = {
      name: trimmedName,
      execorder: orderNum,
      isactive,
      matchAllRules,
      stopOnMatch,
      targetChannel,
      notes,
      rules: activeRules.map((r) => ({
        what: r.what,
        how: r.how,
        val: r.val.trim(),
        isactive: r.isactive,
        notes: r.notes,
      })),
      actions: actionsDraft.map((a, idx) => ({
        type: a.type,
        sort: idx,
        configuration: a.configuration,
      })),
    }

    setSaving(true)
    try {
      const isNew = editing === 'new'
      if (isNew) {
        await createApiFilter(payload, token)
      } else {
        await updateApiFilter(editing.id, payload, token)
      }
      await reload()
      setEditing(null)
      void showSuccess({
        title: isNew ? 'Filter Created' : 'Filter Saved',
        description: `Ticket filter “${trimmedName}” has been ${isNew ? 'created' : 'updated'}.`,
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save ticket filter.'
      setError(msg)
      void showError({ title: 'Unable to Save Filter', description: msg })
    } finally {
      setSaving(false)
    }
  }

  function renderRuleValueInput(rule: DraftRule) {
    const meta = matchFieldMeta.get(rule.what)
    const isExactOp = rule.how === 'equal' || rule.how === 'not_equal'
    const isRegexOp = rule.how === 'match' || rule.how === 'not_match'
    const list = meta?.listId ? listMap.get(meta.listId) : undefined
    const usingFreeText = freeTextRules.has(rule.localId)

    const toggleFreeText = () => {
      setFreeTextRules((prev) => {
        const next = new Set(prev)
        if (next.has(rule.localId)) next.delete(rule.localId)
        else next.add(rule.localId)
        return next
      })
    }

    if (rule.what === 'topicId' && isExactOp && !usingFreeText && options.topics.length) {
      return (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Select
            value={rule.val || '__none__'}
            onValueChange={(value) => updateRule(rule.localId, { val: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— Select Help Topic —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Select Help Topic —</SelectItem>
              {options.topics.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name} {!t.active ? `(${t.status})` : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="ghost"
            type="button"
            onClick={toggleFreeText}
            className="shrink-0 text-xs text-ink-500 underline hover:text-ink-800"
          >
            Text
          </Button>
        </div>
      )
    }

    if (list && list.items.length > 0 && isExactOp && !usingFreeText) {
      return (
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Select
            value={rule.val || '__none__'}
            onValueChange={(value) => updateRule(rule.localId, { val: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder={`— Select from ${list.name} —`} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Select from {list.name} —</SelectItem>
              {list.items.map((item) => (
                <SelectItem key={item.id} value={item.value}>
                  {item.value}
                  {!item.active ? ' (disabled)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button variant="ghost"
            type="button"
            onClick={toggleFreeText}
            className="shrink-0 text-xs text-ink-500 underline hover:text-ink-800"
          >
            Text
          </Button>
        </div>
      )
    }

    return (
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <input
          type="text"
          className={inputClass}
          maxLength={255}
          value={rule.val}
          placeholder={
            isRegexOp
              ? 'e.g. /urgent|outage/i'
              : rule.what === 'email'
                ? 'e.g. @example.com'
                : 'Match value…'
          }
          onChange={(e) => updateRule(rule.localId, { val: e.target.value })}
        />
        {(list?.items.length || (rule.what === 'topicId' && options.topics.length)) && isExactOp && usingFreeText ? (
          <Button variant="ghost"
            type="button"
            onClick={toggleFreeText}
            className="shrink-0 text-xs text-ink-500 underline hover:text-ink-800"
          >
            List
          </Button>
        ) : null}
      </div>
    )
  }

  function renderActionEditor(action: DraftAction) {
    const cfg = action.configuration
    switch (action.type) {
      case 'reject':
        return (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm font-semibold text-rose-700">
            Reject Ticket — matching incoming tickets will be blocked immediately.
          </div>
        )
      case 'replyto':
        return (
          <p className="text-sm text-ink-600">
            <strong>Use</strong> the Reply-To email header as the ticket requester address.
          </p>
        )
      case 'noresp':
        return (
          <p className="text-sm text-ink-600">
            <strong>Disable</strong> new ticket auto-response email for matching tickets.
          </p>
        )
      case 'dept': {
        const selectedId = String(cfg.dept_id ?? '')
        const selectedDept = options.departments.find((d) => d.id === selectedId)
        return (
          <div className="space-y-1">
            <Select
              value={selectedId || '__none__'}
              onValueChange={(value) => updateActionConfig(action.localId, { dept_id: value === '__none__' ? '' : value })}
            >
              <SelectTrigger className={inputClass}>
                <SelectValue placeholder="— Unchanged / Select Department —" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">— Unchanged / Select Department —</SelectItem>
                {options.departments.map((d) => (
                  <SelectItem key={d.id} value={d.id}>
                    {d.name} {!d.active ? `(${d.archived ? 'archived' : 'inactive'})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedId && selectedDept && !selectedDept.active ? (
              <p className="text-xs text-amber-700">Department must be active to save this filter.</p>
            ) : null}
          </div>
        )
      }
      case 'topic': {
        const selectedId = String(cfg.topic_id ?? '')
        const selectedTopic = options.topics.find((t) => t.id === selectedId)
        return (
          <div className="space-y-1">
            <Select
              value={selectedId || '__none__'}
              onValueChange={(value) => updateActionConfig(action.localId, { topic_id: value === '__none__' ? '' : value })}
            >
              <SelectTrigger className={inputClass}>
                <SelectValue placeholder="— Unchanged / Select Help Topic —" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">— Unchanged / Select Help Topic —</SelectItem>
                {options.topics.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name} {!t.active ? `(${t.status})` : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedId && selectedTopic && !selectedTopic.active ? (
              <p className="text-xs text-amber-700">Help Topic must be active to save this filter.</p>
            ) : null}
          </div>
        )
      }
      case 'pri': {
        const selectedId = String(cfg.priority ?? '')
        return (
          <Select
            value={selectedId || '__none__'}
            onValueChange={(value) => updateActionConfig(action.localId, { priority: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— Unchanged / Select Priority —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Unchanged / Select Priority —</SelectItem>
              {options.priorities.map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {p.desc}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
      case 'sla': {
        const selectedId = String(cfg.sla_id ?? '')
        return (
          <Select
            value={selectedId || '__none__'}
            onValueChange={(value) => updateActionConfig(action.localId, { sla_id: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— Unchanged / Select SLA Plan —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Unchanged / Select SLA Plan —</SelectItem>
              {options.slas.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name} {!s.active ? '(disabled)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
      case 'team': {
        const selectedId = String(cfg.team_id ?? '')
        return (
          <Select
            value={selectedId || '__none__'}
            onValueChange={(value) => updateActionConfig(action.localId, { team_id: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— Unchanged / Select Team —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Unchanged / Select Team —</SelectItem>
              {options.teams.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.name} {!t.enabled ? '(disabled)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
      case 'agent': {
        const selectedId = String(cfg.staff_id ?? '')
        return (
          <Select
            value={selectedId || '__none__'}
            onValueChange={(value) => updateActionConfig(action.localId, { staff_id: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— Unchanged / Select Agent —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Unchanged / Select Agent —</SelectItem>
              {options.staff.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name} {!s.active ? '(inactive)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
      case 'status': {
        const selectedId = String(cfg.status_id ?? '')
        return (
          <Select
            value={selectedId || '__none__'}
            onValueChange={(value) => updateActionConfig(action.localId, { status_id: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— Unchanged / Select Ticket Status —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— Unchanged / Select Ticket Status —</SelectItem>
              {options.statuses.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name} {!s.enabled ? '(disabled)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
      case 'canned': {
        const selectedId = String(cfg.canned_id ?? '')
        return (
          <Select
            value={selectedId || '__none__'}
            onValueChange={(value) => updateActionConfig(action.localId, { canned_id: value === '__none__' ? '' : value })}
          >
            <SelectTrigger className={inputClass}>
              <SelectValue placeholder="— None / Select Canned Response —" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="__none__">— None / Select Canned Response —</SelectItem>
              {options.cannedResponses.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.title} {!c.enabled ? '(disabled)' : ''}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )
      }
      case 'email':
        return (
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Recipients (comma-separated, supports %{user})" className="sm:col-span-2">
              <input
                type="text"
                className={inputClass}
                value={String(cfg.recipients ?? '')}
                placeholder="%{user}, team@example.com"
                onChange={(e) => updateActionConfig(action.localId, { recipients: e.target.value })}
              />
            </Field>
            <Field label="From Email">
              <Select
                value={String(cfg.from ?? '') || '__none__'}
                onValueChange={(value) => updateActionConfig(action.localId, { from: value === '__none__' ? '' : value })}
              >
                <SelectTrigger className={inputClass}>
                  <SelectValue placeholder="— System Default Email —" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">— System Default Email —</SelectItem>
                  {options.emails.map((em) => (
                    <SelectItem key={em.id} value={em.id}>
                      {em.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Subject">
              <input
                type="text"
                className={inputClass}
                value={String(cfg.subject ?? '')}
                placeholder="Ticket #%{ticket.number}: %{subject}"
                onChange={(e) => updateActionConfig(action.localId, { subject: e.target.value })}
              />
            </Field>
            <Field label="Message" className="sm:col-span-2">
              <textarea
                rows={4}
                className={inputClass}
                value={String(cfg.message ?? '')}
                placeholder="Message body (supports %{user}, %{ticket.number}, %{subject})"
                onChange={(e) => updateActionConfig(action.localId, { message: e.target.value })}
              />
            </Field>
          </div>
        )
      default:
        return <p className="text-sm text-ink-500">No configuration options for this action.</p>
    }
  }

  // ==================== EDITOR VIEW ====================
  if (editing !== null) {
    const isNew = editing === 'new'
    const usedSingleActionTypes = new Set(
      actionsDraft
        .filter((a) => !actionMetaMap.get(a.type)?.multiUse)
        .map((a) => a.type),
    )

    return (
      <div className="min-w-0 space-y-5">
        <PageHeader
          title={isNew ? 'Add New Filter' : `Update Filter — ${editing.name}`}
          subtitle="Filters are evaluated in execution order and can target specific ticket creation channels."
          actions={
            <Button variant="outline" type="button" className={btnGhost} onClick={closeEditor}>
              <ArrowLeft className="mr-1.5 h-4 w-4" />
              Back to filters
            </Button>
          }
        />

        {error ? (
          <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        ) : null}

        {!isNew && editing.warnings.length > 0 ? (
          <div className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            {editing.warnings.map((w) => (
              <div key={w.code} className="flex items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{w.message}</span>
              </div>
            ))}
          </div>
        ) : null}

        <form onSubmit={handleSubmit} className="space-y-5">
          {/* Top core settings */}
          <Card>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label={`Filter Name (${name.length}/${MAX_NAME_LEN})`}>
                <input
                  type="text"
                  className={inputClass}
                  value={name}
                  maxLength={MAX_NAME_LEN}
                  required
                  autoFocus
                  placeholder="e.g. Escalate VIP Emails"
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>

              <Field label="Target Channel">
                <Select
                  value={targetChannel || '__none__'}
                  onValueChange={(value) => setTargetChannel(value === '__none__' ? '' : value)}
                  required
                >
                  <SelectTrigger className={inputClass}>
                    <SelectValue placeholder="— Select a Channel —" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— Select a Channel —</SelectItem>
                    {options.targets.map((t) => (
                      <SelectItem key={t.value} value={t.value}>
                        {t.label}
                      </SelectItem>
                    ))}
                    {options.emails.length > 0 ? (
                      <SelectGroup>
                        <SelectLabel>System Emails</SelectLabel>
                        {options.emails.map((em) => (
                          <SelectItem key={em.id} value={em.id}>
                            {em.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ) : null}
                  </SelectContent>
                </Select>
              </Field>

              <Field label="Execution Order (1–99+)">
                <div className="flex flex-wrap items-center gap-4">
                  <input
                    type="number"
                    min={1}
                    max={99999}
                    required
                    className={`${inputClass} w-28`}
                    value={execorder}
                    onChange={(e) => setExecorder(e.target.value)}
                  />
                  <label className="flex items-center gap-2 text-sm text-ink-700">
                    <input
                      type="checkbox"
                      checked={stopOnMatch}
                      onChange={(e) => setStopOnMatch(e.target.checked)}
                    />
                    <span>
                      <strong>Stop</strong> processing further on match!
                    </span>
                  </label>
                </div>
              </Field>

              <Field label="Filter Status">
                <div className="flex items-center gap-5 pt-2">
                  <label className="flex items-center gap-2 text-sm font-normal text-ink-700">
                    <input
                      type="radio"
                      name="filter-status"
                      checked={isactive}
                      onChange={() => setIsactive(true)}
                    />
                    Active
                  </label>
                  <label className="flex items-center gap-2 text-sm font-normal text-ink-700">
                    <input
                      type="radio"
                      name="filter-status"
                      checked={!isactive}
                      onChange={() => setIsactive(false)}
                    />
                    Disabled
                  </label>
                </div>
              </Field>
            </div>
          </Card>

          {/* Tabs */}
          <div className="flex flex-wrap gap-1 border-b border-line">
            <Button variant="ghost"
              type="button"
              onClick={() => setTab('rules')}
              className={`inline-flex items-center gap-1.5 rounded-t-xl px-4 py-2.5 text-sm font-medium ${
                tab === 'rules'
                  ? 'border border-b-0 border-line bg-surface text-brand-700'
                  : 'text-ink-600 hover:bg-paper'
              }`}
            >
              <Filter className="h-4 w-4" />
              Filter Rules ({rulesDraft.length})
            </Button>
            <Button variant="ghost"
              type="button"
              onClick={() => setTab('actions')}
              className={`inline-flex items-center gap-1.5 rounded-t-xl px-4 py-2.5 text-sm font-medium ${
                tab === 'actions'
                  ? 'border border-b-0 border-line bg-surface text-brand-700'
                  : 'text-ink-600 hover:bg-paper'
              }`}
            >
              <Zap className="h-4 w-4" />
              Filter Actions ({actionsDraft.length})
            </Button>
            <Button variant="ghost"
              type="button"
              onClick={() => setTab('notes')}
              className={`inline-flex items-center gap-1.5 rounded-t-xl px-4 py-2.5 text-sm font-medium ${
                tab === 'notes'
                  ? 'border border-b-0 border-line bg-surface text-brand-700'
                  : 'text-ink-600 hover:bg-paper'
              }`}
            >
              <FileText className="h-4 w-4" />
              Internal Notes
            </Button>
          </div>

          {/* Rules Tab */}
          {tab === 'rules' ? (
            <Card className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line pb-3">
                <div className="flex flex-wrap items-center gap-4 text-sm">
                  <span className="font-medium text-ink-700">Rules Matching Criteria:</span>
                  <label className="flex items-center gap-1.5 text-ink-700">
                    <input
                      type="radio"
                      name="match-all"
                      checked={matchAllRules}
                      onChange={() => setMatchAllRules(true)}
                    />
                    Match All
                  </label>
                  <label className="flex items-center gap-1.5 text-ink-700">
                    <input
                      type="radio"
                      name="match-all"
                      checked={!matchAllRules}
                      onChange={() => setMatchAllRules(false)}
                    />
                    Match Any
                  </label>
                  <span className="text-xs text-ink-500">(case-insensitive comparison)</span>
                </div>
                <span className="text-xs text-ink-500">
                  {rulesDraft.length} / {MAX_RULES} rules
                </span>
              </div>

              <div className="space-y-3">
                {rulesDraft.map((rule, index) => (
                  <div
                    key={rule.localId}
                    className="flex flex-col gap-2 rounded-xl border border-line bg-paper p-3 lg:flex-row lg:items-center"
                  >
                    <span className="hidden w-6 shrink-0 text-center text-xs font-medium text-ink-400 lg:inline">
                      {index + 1}
                    </span>

                    <Select
                      value={rule.what || '__none__'}
                      onValueChange={(value) => {
                        const nextWhat = value === '__none__' ? '' : value
                        setFreeTextRules((prev) => {
                          const next = new Set(prev)
                          next.delete(rule.localId)
                          return next
                        })
                        updateRule(rule.localId, { what: nextWhat, val: '' })
                      }}
                    >
                      <SelectTrigger className={`${inputClass} lg:w-56 lg:shrink-0`}>
                        <SelectValue placeholder="— Select Field —" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">— Select Field —</SelectItem>
                        {options.matchGroups.map((group) => (
                          <SelectGroup key={group.group}>
                            <SelectLabel>{group.group}</SelectLabel>
                            {group.items.map((item) => (
                              <SelectItem key={item.key} value={item.key}>
                                {item.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        ))}
                      </SelectContent>
                    </Select>

                    <Select
                      value={rule.how}
                      onValueChange={(value) => updateRule(rule.localId, { how: value })}
                    >
                      <SelectTrigger className={`${inputClass} lg:w-48 lg:shrink-0`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {options.matchOperators.map((op) => (
                          <SelectItem key={op.value} value={op.value}>
                            {op.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>

                    {renderRuleValueInput(rule)}

                    <Button variant="ghost" size="icon"
                      type="button"
                      onClick={() => removeRule(rule.localId)}
                      title="Remove rule"
                      className="inline-flex h-9 w-9 shrink-0 items-center justify-center self-end rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600 lg:self-auto"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                ))}
              </div>

              <div className="pt-1">
                <Button variant="ghost"
                  type="button"
                  onClick={addRule}
                  disabled={rulesDraft.length >= MAX_RULES}
                  className={`${btnGhost} gap-1.5 disabled:opacity-50`}
                >
                  <Plus className="h-4 w-4" />
                  Add Rule
                </Button>
                {rulesDraft.length >= MAX_RULES ? (
                  <span className="ml-3 text-xs text-ink-500">Maximum of {MAX_RULES} rules reached.</span>
                ) : null}
              </div>
            </Card>
          ) : null}

          {/* Actions Tab */}
          {tab === 'actions' ? (
            <Card className="space-y-4">
              <div className="border-b border-line pb-3">
                <p className="text-sm font-medium text-ink-700">Filter Actions</p>
                <p className="mt-0.5 text-xs text-ink-500">
                  Actions execute in the order declared below and can be overridden by subsequent filters depending on execution order.
                </p>
              </div>

              {actionsDraft.length === 0 ? (
                <div className="rounded-xl border border-dashed border-line bg-paper px-4 py-6 text-center text-sm text-ink-500">
                  No actions added yet. Choose an action below to configure what happens when a ticket matches.
                </div>
              ) : (
                <div className="space-y-3">
                  {actionsDraft.map((action, idx) => {
                    const meta = actionMetaMap.get(action.type)
                    return (
                      <div key={action.localId} className="rounded-xl border border-line bg-paper p-3">
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-surface text-xs font-semibold text-ink-600">
                              {idx + 1}
                            </span>
                            <span className="text-sm font-semibold text-ink-800">
                              {meta?.label || action.type}
                            </span>
                          </div>
                          <div className="flex items-center gap-1">
                            <Button variant="ghost"
                              type="button"
                              onClick={() => moveAction(idx, -1)}
                              disabled={idx === 0}
                              title="Move up"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 hover:bg-surface disabled:opacity-30"
                            >
                              <ArrowUp className="h-4 w-4" />
                            </Button>
                            <Button variant="ghost"
                              type="button"
                              onClick={() => moveAction(idx, 1)}
                              disabled={idx === actionsDraft.length - 1}
                              title="Move down"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 hover:bg-surface disabled:opacity-30"
                            >
                              <ArrowDown className="h-4 w-4" />
                            </Button>
                            <Button variant="ghost" size="icon"
                              type="button"
                              onClick={() => removeAction(action.localId)}
                              title="Remove action"
                              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                            >
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </div>
                        </div>
                        {renderActionEditor(action)}
                      </div>
                    )
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
                <Select
                  value={newActionType || '__none__'}
                  onValueChange={(value) => {
                    const val = value === '__none__' ? '' : value
                    setNewActionType(val)
                    if (val) addAction(val)
                  }}
                >
                  <SelectTrigger className={`${inputClass} sm:w-72`}>
                    <SelectValue placeholder="— Select an Action to Add —" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="__none__">— Select an Action to Add —</SelectItem>
                    {groupedActionTypes.map(([group, types]) => (
                      <SelectGroup key={group}>
                        <SelectLabel>{group}</SelectLabel>
                        {types.map((t) => (
                          <SelectItem
                            key={t.type}
                            value={t.type}
                            disabled={!t.multiUse && usedSingleActionTypes.has(t.type)}
                          >
                            {t.label}
                            {!t.multiUse && usedSingleActionTypes.has(t.type) ? ' (added)' : ''}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    ))}
                  </SelectContent>
                </Select>
                <Button variant="ghost"
                  type="button"
                  onClick={() => addAction(newActionType)}
                  disabled={!newActionType}
                  className={`${btnGhost} gap-1.5 disabled:opacity-50`}
                >
                  <Plus className="h-4 w-4" />
                  Add Action
                </Button>
              </div>
            </Card>
          ) : null}

          {/* Notes Tab */}
          {tab === 'notes' ? (
            <Card className="space-y-3">
              <div>
                <p className="text-sm font-medium text-ink-700">Internal Notes</p>
                <p className="mt-0.5 text-xs text-ink-500">
                  Be liberal — these notes are visible only to administrators.
                </p>
              </div>
              <textarea
                rows={8}
                className={inputClass}
                value={notes}
                placeholder="Document why this filter exists, what tickets it targets, or any caveats…"
                onChange={(e) => setNotes(e.target.value)}
              />
            </Card>
          ) : null}

          {/* Footer Buttons */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              {!isNew ? (
                <Button variant="ghost" size="icon"
                  type="button"
                  onClick={() => void handleDeleteSingle(editing)}
                  title="Delete filter"
                  aria-label="Delete filter"
                  className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" type="button" className={btnGhost} onClick={closeEditor}>
                Cancel
              </Button>
              <Button variant="default" type="submit" disabled={saving} className={`${btnPrimary} disabled:opacity-50`}>
                {saving ? 'Saving…' : isNew ? 'Add Filter' : 'Save Changes'}
              </Button>
            </div>
          </div>
        </form>
      </div>
    )
  }

  // ==================== LIST VIEW ====================
  const allVisibleSelected =
    visibleFilters.length > 0 && visibleFilters.every((f) => selected.has(f.id))

  return (
    <div className="min-w-0 space-y-5">
      <PageHeader
        title="Ticket Filters"
        subtitle="Automate routing, assignments, SLA plans, status, priorities, canned responses, and rejections for incoming tickets."
        actions={
          <Button variant="default" type="button" className={`${btnPrimary} gap-1.5`} onClick={() => openEditor('new')}>
            <Plus className="h-4 w-4" />
            Add New Filter
          </Button>
        }
      />

      {error ? (
        <div className="flex items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      ) : null}

      {/* Toolbar */}
      <Card>
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-400" />
            <input
              type="text"
              className={`${inputClass} pl-9`}
              placeholder="Search by filter name, target, rule value, or action…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={statusFilter}
              onValueChange={(value) => setStatusFilter(value as StatusFilter)}
            >
              <SelectTrigger className={`${inputClass} w-auto`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
              </SelectContent>
            </Select>
            <Select
              value={targetFilter || '__all__'}
              onValueChange={(value) => setTargetFilter(value === '__all__' ? '' : value)}
            >
              <SelectTrigger className={`${inputClass} w-auto`}>
                <SelectValue placeholder="All targets" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All targets</SelectItem>
                {options.targets.map((t) => (
                  <SelectItem key={t.value} value={t.value}>
                    {t.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {selected.size > 0 ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
            <span className="text-sm font-medium text-ink-700">
              {selected.size} filter{selected.size === 1 ? '' : 's'} selected
            </span>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" type="button" className={btnGhost} onClick={() => void handleMassAction('enable')}>
                Enable
              </Button>
              <Button variant="outline" type="button" className={btnGhost} onClick={() => void handleMassAction('disable')}>
                Disable
              </Button>
              <Button variant="ghost" size="icon"
                type="button"
                onClick={() => void handleMassAction('delete')}
                title="Delete selected filters"
                aria-label="Delete selected filters"
                className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100"
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ) : null}
      </Card>

      {loading ? (
        <Card>
          <p className="text-sm text-ink-500">Loading ticket filters…</p>
        </Card>
      ) : visibleFilters.length === 0 ? (
        <Card>
          <div className="py-8 text-center">
            <Filter className="mx-auto h-8 w-8 text-ink-300" />
            <p className="mt-2 text-sm font-medium text-ink-700">
              {filters.length === 0 ? 'No ticket filters configured yet' : 'No matching ticket filters'}
            </p>
            <p className="mt-1 text-xs text-ink-500">
              {filters.length === 0
                ? 'Create your first filter to automate routing, assignments, SLA plans, or spam rejection.'
                : 'Try adjusting your search or filter criteria.'}
            </p>
            {filters.length === 0 ? (
              <Button variant="default"
                type="button"
                className={`${btnPrimary} mt-4 gap-1.5`}
                onClick={() => openEditor('new')}
              >
                <Plus className="h-4 w-4" />
                Add New Filter
              </Button>
            ) : null}
          </div>
        </Card>
      ) : (
        <>
          {/* Mobile cards */}
          <ul className="grid gap-3 lg:hidden">
            {visibleFilters.map((f) => (
              <li key={f.id}>
                <Card className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <label className="flex items-center gap-2 font-semibold text-ink-800">
                      <input
                        type="checkbox"
                        checked={selected.has(f.id)}
                        onChange={() => toggleSelect(f.id)}
                      />
                      <Button variant="ghost"
                        type="button"
                        onClick={() => openEditor(f)}
                        className="text-left hover:text-brand-700 hover:underline"
                      >
                        {f.name}
                      </Button>
                    </label>
                    <StatusBadge active={f.isactive} />
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-600">
                    <span>Order: {f.execorder}</span>
                    <span>Rules: {f.ruleCount}</span>
                    <span>Actions: {f.actionCount}</span>
                    <span>Target: {f.targetLabel}</span>
                    {f.stopOnMatch ? <span className="font-medium text-amber-700">Stop on match</span> : null}
                  </div>
                  {f.warnings.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {f.warnings.map((w) => (
                        <span
                          key={w.code}
                          className="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-700"
                        >
                          <AlertTriangle className="h-3 w-3" />
                          {w.message}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between border-t border-line pt-2 text-xs text-ink-500">
                    <span>Updated {formatDate(f.updated)}</span>
                    <div className="flex items-center gap-1">
                      <Button variant="ghost" size="icon"
                        type="button"
                        onClick={() => openEditor(f)}
                        title="Edit filter"
                        aria-label={`Edit filter ${f.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
                      >
                        <Pencil className="h-4 w-4" />
                      </Button>
                      <Button variant="ghost" size="icon"
                        type="button"
                        onClick={() => void handleDeleteSingle(f)}
                        title="Delete filter"
                        aria-label={`Delete filter ${f.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </Card>
              </li>
            ))}
          </ul>

          {/* Desktop table */}
          <Table className="w-full min-w-[52rem] text-left text-sm">
            <TableHeader className="bg-paper text-ink-600">
              <TableRow>
                <TableCell variant="header" className="w-10 px-4 py-3">
                  <input
                    type="checkbox"
                    checked={allVisibleSelected}
                    onChange={toggleSelectAll}
                    aria-label="Select all filters"
                  />
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('name')} className="hover:text-ink-900">
                    Name{sortIndicator('name')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('status')} className="hover:text-ink-900">
                    Status{sortIndicator('status')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-center font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('execorder')} className="hover:text-ink-900">
                    Order{sortIndicator('execorder')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 text-center font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('rules')} className="hover:text-ink-900">
                    Rules{sortIndicator('rules')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 font-medium">Actions</TableCell>
                <TableCell variant="header" className="px-4 py-3 font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('target')} className="hover:text-ink-900">
                    Target{sortIndicator('target')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('created')} className="hover:text-ink-900">
                    Date Added{sortIndicator('created')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="px-4 py-3 font-medium">
                  <Button variant="ghost" type="button" onClick={() => toggleSort('updated')} className="hover:text-ink-900">
                    Last Updated{sortIndicator('updated')}
                  </Button>
                </TableCell>
                <TableCell variant="header" className="w-16 px-4 py-3 text-right font-medium"></TableCell>
              </TableRow>
            </TableHeader>
            <TableBody className="divide-y divide-line">
              {visibleFilters.map((f) => (
                <TableRow key={f.id} className="hover:bg-paper/60">
                  <TableCell className="px-4 py-3">
                    <input
                      type="checkbox"
                      checked={selected.has(f.id)}
                      onChange={() => toggleSelect(f.id)}
                      aria-label={`Select ${f.name}`}
                    />
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <Button variant="ghost"
                        type="button"
                        onClick={() => openEditor(f)}
                        className="font-medium text-brand-700 hover:underline"
                      >
                        {f.name}
                      </Button>
                      {f.stopOnMatch ? (
                        <span
                          title="Stops processing further filters on match"
                          className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-amber-700"
                        >
                          Stop
                        </span>
                      ) : null}
                      {f.warnings.length > 0 ? (
                        <span
                          title={f.warnings.map((w) => w.message).join(' • ')}
                          className="inline-flex text-amber-600"
                        >
                          <AlertTriangle className="h-4 w-4" />
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    <StatusBadge active={f.isactive} />
                  </TableCell>
                  <TableCell className="px-4 py-3 text-center tabular-nums text-ink-700">{f.execorder}</TableCell>
                  <TableCell className="px-4 py-3 text-center">
                    <span className="tabular-nums text-ink-700">{f.ruleCount}</span>
                    <span className="ml-1 text-[10px] uppercase text-ink-400">
                      {f.matchAllRules ? 'All' : 'Any'}
                    </span>
                  </TableCell>
                  <TableCell className="px-4 py-3">
                    {f.actions.length === 0 ? (
                      <span className="text-xs text-ink-400">—</span>
                    ) : (
                      <div className="flex max-w-xs flex-wrap gap-1">
                        {f.actions.slice(0, 3).map((a, idx) => (
                          <span
                            key={a.id || `${a.type}-${idx}`}
                            title={a.summary}
                            className={`inline-flex rounded-md px-1.5 py-0.5 text-xs ${
                              a.type === 'reject'
                                ? 'bg-rose-50 text-rose-700'
                                : a.warning
                                  ? 'bg-amber-50 text-amber-700'
                                  : 'bg-paper text-ink-700'
                            }`}
                          >
                            {a.label || a.type}
                          </span>
                        ))}
                        {f.actions.length > 3 ? (
                          <span className="text-xs text-ink-500">+{f.actions.length - 3}</span>
                        ) : null}
                      </div>
                    )}
                  </TableCell>
                  <TableCell className="px-4 py-3 text-ink-700">{f.targetLabel}</TableCell>
                  <TableCell className="whitespace-nowrap px-4 py-3 text-ink-600">{formatDate(f.created)}</TableCell>
                  <TableCell className="whitespace-nowrap px-4 py-3 text-ink-600">{formatDate(f.updated)}</TableCell>
                  <TableCell className="px-4 py-3 text-right">
                    <Button variant="ghost" size="icon"
                      type="button"
                      onClick={() => void handleDeleteSingle(f)}
                      title={`Delete ${f.name}`}
                      aria-label={`Delete filter ${f.name}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-400 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
            <TableFooter className="bg-paper text-xs text-ink-500">
              <TableRow>
                <TableCell colSpan={10} className="px-4 py-2.5">
                  Showing {visibleFilters.length} of {filters.length} filter{filters.length === 1 ? '' : 's'}
                  {visibleFilters.length > 0 ? (
                    <>
                      {' · '}Select:{' '}
                      <Button variant="ghost"
                        type="button"
                        onClick={() => setSelected(new Set(visibleFilters.map((f) => f.id)))}
                        className="font-medium text-brand-700 hover:underline"
                      >
                        All
                      </Button>{' '}
                      <Button variant="ghost"
                        type="button"
                        onClick={() => setSelected(new Set())}
                        className="font-medium text-brand-700 hover:underline"
                      >
                        None
                      </Button>{' '}
                      <Button variant="ghost"
                        type="button"
                        onClick={() =>
                          setSelected((prev) => {
                            const next = new Set(prev)
                            for (const f of visibleFilters) {
                              if (next.has(f.id)) next.delete(f.id)
                              else next.add(f.id)
                            }
                            return next
                          })
                        }
                        className="font-medium text-brand-700 hover:underline"
                      >
                        Toggle
                      </Button>
                    </>
                  ) : null}
                </TableCell>
              </TableRow>
            </TableFooter>
          </Table>
        </>
      )}
    </div>
  )
}

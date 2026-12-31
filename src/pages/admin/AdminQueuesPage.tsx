import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Columns3,
  ListFilter,
  Pencil,
  Plus,
  Power,
  Trash2,
  X,
} from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, DataTable, Field, inputClass, PageHeader } from '../../components/ui'
import { Button } from '../../components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { useDialogs } from '../../context/DialogContext'
import {
  createApiAdminQueue,
  deleteApiAdminQueue,
  getApiAdminQueueOptions,
  listApiAdminQueues,
  updateApiAdminQueue,
  type ApiCustomQueue,
  type ApiQueueOptions,
} from '../../lib/api'

const NONE = '__none__'

interface DraftCriterion {
  field: string
  operator: string
  value: string
}

interface Draft {
  id: string
  title: string
  parentId: string
  sortOrder: number
  enabled: boolean
  notes: string
  criteria: DraftCriterion[]
  columns: string[]
  sortField: string
  sortDirection: 'asc' | 'desc'
  pageSize: number
}

const DEFAULT_COLUMNS = ['number', 'subject', 'priority', 'status', 'department', 'assignee', 'updated']

function emptyDraft(nextSort: number): Draft {
  return {
    id: '',
    title: '',
    parentId: '',
    sortOrder: nextSort,
    enabled: true,
    notes: '',
    criteria: [],
    columns: [...DEFAULT_COLUMNS],
    sortField: 'updated',
    sortDirection: 'desc',
    pageSize: 25,
  }
}

function draftFromQueue(queue: ApiCustomQueue, nextSort: number): Draft {
  return {
    id: queue.id,
    title: queue.title,
    parentId: queue.parentId || '',
    sortOrder: queue.sort || nextSort,
    enabled: queue.enabled,
    notes: queue.notes || '',
    criteria: queue.criteria.map((c) => ({
      field: c.field,
      // The editor offers single-value is / is-not conditions; collapse any
      // set-based operator onto the closest equivalent so the Select always
      // has a matching option.
      operator: c.operator === 'not_equals' || c.operator === 'not_in' || c.operator === 'neq' ? 'not_equals' : 'equals',
      value: c.value || '',
    })),
    columns: queue.columns.map((c) => c.field).filter(Boolean),
    sortField: queue.sortConfig?.field || '',
    sortDirection: queue.sortConfig?.direction === 'asc' ? 'asc' : 'desc',
    pageSize: queue.pageSize || 25,
  }
}

function dedupeStatuses(options: ApiQueueOptions) {
  const byState = new Map<string, string>()
  for (const status of options.statuses) {
    const state = (status.state || 'open').toLowerCase()
    if (!byState.has(state)) byState.set(state, status.name)
  }
  return [...byState.entries()].map(([value, label]) => ({ value, label }))
}

function valueChoices(field: string, options: ApiQueueOptions): Array<{ value: string; label: string }> {
  switch (field) {
    case 'status':
      return dedupeStatuses(options)
    case 'priority':
      return options.priorities.map((p) => ({ value: (p.key || p.name).toLowerCase(), label: p.name }))
    case 'source':
      return options.sources
    case 'department':
      return options.departments.map((d) => ({ value: d.id, label: d.name }))
    case 'topic':
      return options.topics.map((t) => ({ value: t.id, label: t.name }))
    case 'team':
      return options.teams.map((t) => ({ value: t.id, label: t.name }))
    case 'assignee':
      return [
        { value: 'me', label: 'Current agent (Me)' },
        { value: '0', label: 'Unassigned' },
        ...options.staff.map((s) => ({ value: s.id, label: s.name })),
      ]
    case 'isoverdue':
    case 'isanswered':
      return [
        { value: 'true', label: 'Yes' },
        { value: 'false', label: 'No' },
      ]
    default:
      return []
  }
}

function defaultValueFor(field: string): string {
  if (field === 'isoverdue' || field === 'isanswered') return 'true'
  if (field === 'assignee') return 'me'
  return ''
}

function fieldLabel(field: string, options: ApiQueueOptions | null): string {
  const known = options?.criterionFields.find((f) => f.value === field)
  if (known) return known.label
  const fallback: Record<string, string> = {
    status: 'Status',
    priority: 'Priority',
    source: 'Source',
    department: 'Department',
    topic: 'Help Topic',
    assignee: 'Assignee',
    team: 'Team',
    isoverdue: 'Overdue',
    isanswered: 'Answered',
  }
  return fallback[field] || field
}

function operatorLabel(operator: string): string {
  switch (operator) {
    case 'not_equals':
    case 'neq':
      return 'is not'
    case 'in':
      return 'is any of'
    case 'not_in':
      return 'is none of'
    default:
      return 'is'
  }
}

function criterionSummary(criterion: DraftCriterion, options: ApiQueueOptions | null): string {
  const label = fieldLabel(criterion.field, options)
  const choices = options ? valueChoices(criterion.field, options) : []
  const matched = choices.find((choice) => choice.value === criterion.value)
  const valueLabel = matched?.label || criterion.value || '—'
  return `${label} ${operatorLabel(criterion.operator)} ${valueLabel}`
}

function sortSummary(queue: ApiCustomQueue, options: ApiQueueOptions | null): string {
  if (!queue.sortConfig?.field) return 'Default order'
  const field = options?.sortFields.find((f) => f.field === queue.sortConfig?.field)
  const label = field?.label || queue.sortConfig.field
  return `${label} · ${queue.sortConfig.direction === 'asc' ? 'Ascending' : 'Descending'}`
}

// ---------------------------------------------------------------------------
// Editor form
// ---------------------------------------------------------------------------

function QueueForm({
  initial,
  options,
  parentChoices,
  saving,
  formError,
  onSubmit,
  onCancel,
}: {
  initial: Draft
  options: ApiQueueOptions
  parentChoices: ApiCustomQueue[]
  saving: boolean
  formError: string
  onSubmit: (draft: Draft) => void
  onCancel: () => void
}) {
  const [draft, setDraft] = useState<Draft>(initial)

  const patch = (changes: Partial<Draft>) => setDraft((current) => ({ ...current, ...changes }))

  const updateCriterion = (index: number, changes: Partial<DraftCriterion>) => {
    patch({
      criteria: draft.criteria.map((criterion, i) => (i === index ? { ...criterion, ...changes } : criterion)),
    })
  }

  const addCriterion = () => {
    patch({ criteria: [...draft.criteria, { field: 'status', operator: 'equals', value: '' }] })
  }

  const removeCriterion = (index: number) => {
    patch({ criteria: draft.criteria.filter((_, i) => i !== index) })
  }

  const moveColumn = (index: number, direction: -1 | 1) => {
    const target = index + direction
    if (target < 0 || target >= draft.columns.length) return
    const next = [...draft.columns]
    ;[next[index], next[target]] = [next[target], next[index]]
    patch({ columns: next })
  }

  const addColumn = (field: string) => {
    if (!field || draft.columns.includes(field)) return
    patch({ columns: [...draft.columns, field] })
  }

  const removeColumn = (field: string) => {
    patch({ columns: draft.columns.filter((item) => item !== field) })
  }

  const availableColumns = options.columns.filter((column) => !draft.columns.includes(column.field))

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit(draft)
      }}
      className="space-y-6"
    >
      {/* Details */}
      <section className="space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-ink-800">Queue details</h3>
          <p className="mt-0.5 text-xs text-ink-500">Name the queue and control where it appears for agents.</p>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Queue name">
            <input
              required
              maxLength={60}
              value={draft.title}
              onChange={(event) => patch({ title: event.target.value })}
              placeholder="e.g. Billing escalations"
              className={inputClass}
            />
          </Field>
          <Field label="Parent queue">
            <Select value={draft.parentId || NONE} onValueChange={(value) => patch({ parentId: value === NONE ? '' : value })}>
              <SelectTrigger className={inputClass}><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Top-level queue</SelectItem>
                {parentChoices.map((queue) => (
                  <SelectItem key={queue.id} value={queue.id}>{queue.title}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Display position">
            <input
              type="number"
              min={0}
              max={9999}
              value={draft.sortOrder}
              onChange={(event) => patch({ sortOrder: Number(event.target.value) })}
              className={inputClass}
            />
          </Field>
          <Field label="Results per page">
            <input
              type="number"
              min={10}
              max={200}
              step={5}
              value={draft.pageSize}
              onChange={(event) => patch({ pageSize: Number(event.target.value) })}
              className={inputClass}
            />
          </Field>
          <div className="sm:col-span-2">
            <label className="flex items-center gap-2 text-sm font-medium text-ink-800">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(event) => patch({ enabled: event.target.checked })}
                className="h-4 w-4 rounded border-line text-brand-600 focus:ring-brand-500"
              />
              Queue enabled and visible to agents
            </label>
          </div>
          <Field label="Notes" className="sm:col-span-2">
            <textarea
              rows={2}
              maxLength={1000}
              value={draft.notes}
              onChange={(event) => patch({ notes: event.target.value })}
              placeholder="Optional internal description shown to administrators."
              className={inputClass}
            />
          </Field>
        </div>
      </section>

      {/* Filters */}
      <section className="space-y-3 border-t border-line pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-800">
              <ListFilter className="h-4 w-4 text-brand-600" /> Filter conditions
            </h3>
            <p className="mt-0.5 text-xs text-ink-500">Tickets must match every condition (AND). Leave empty to include all tickets.</p>
          </div>
          <Button type="button" variant="outline" size="sm" className={btnGhost} onClick={addCriterion}>
            <Plus className="mr-1 h-4 w-4" /> Add filter
          </Button>
        </div>

        {draft.criteria.length === 0 ? (
          <p className="rounded-xl border border-dashed border-line bg-paper px-4 py-5 text-center text-sm text-ink-500">
            No filters yet — this queue will list every ticket its agents can access.
          </p>
        ) : (
          <ul className="space-y-2">
            {draft.criteria.map((criterion, index) => {
              const isBoolean = criterion.field === 'isoverdue' || criterion.field === 'isanswered'
              const choices = valueChoices(criterion.field, options)
              return (
                <li key={index} className="grid gap-2 rounded-xl border border-line bg-paper p-2.5 sm:grid-cols-[1fr_9rem_1fr_auto] sm:items-center">
                  <Select
                    value={criterion.field}
                    onValueChange={(value) => updateCriterion(index, { field: value, operator: 'equals', value: defaultValueFor(value) })}
                  >
                    <SelectTrigger className={inputClass} aria-label="Filter field"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {options.criterionFields.map((field) => (
                        <SelectItem key={field.value} value={field.value}>{field.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  {isBoolean ? (
                    <div className="hidden sm:block" />
                  ) : (
                    <Select value={criterion.operator} onValueChange={(value) => updateCriterion(index, { operator: value })}>
                      <SelectTrigger className={inputClass} aria-label="Operator"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="equals">is</SelectItem>
                        <SelectItem value="not_equals">is not</SelectItem>
                      </SelectContent>
                    </Select>
                  )}

                  <Select
                    value={criterion.value || NONE}
                    onValueChange={(value) => updateCriterion(index, { value: value === NONE ? '' : value })}
                  >
                    <SelectTrigger className={inputClass} aria-label="Filter value"><SelectValue placeholder="Select value" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>Select value…</SelectItem>
                      {choices.map((choice) => (
                        <SelectItem key={choice.value} value={choice.value}>{choice.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    title="Remove condition"
                    aria-label="Remove condition"
                    className="inline-flex h-10 w-10 items-center justify-center rounded-lg text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                    onClick={() => removeCriterion(index)}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      {/* Columns + sorting */}
      <section className="space-y-4 border-t border-line pt-5">
        <div>
          <h3 className="flex items-center gap-2 text-sm font-semibold text-ink-800">
            <Columns3 className="h-4 w-4 text-brand-600" /> Columns &amp; sorting
          </h3>
          <p className="mt-0.5 text-xs text-ink-500">Choose the columns agents see and the default result order.</p>
        </div>

        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2">
            <span className="text-sm font-medium text-ink-800">Displayed columns ({draft.columns.length})</span>
            {draft.columns.length === 0 ? (
              <p className="rounded-xl border border-dashed border-line bg-paper px-3 py-4 text-center text-xs text-ink-500">No columns selected.</p>
            ) : (
              <ul className="space-y-1.5">
                {draft.columns.map((field, index) => {
                  const label = options.columns.find((c) => c.field === field)?.label || field
                  return (
                    <li key={field} className="flex items-center gap-2 rounded-lg border border-line bg-surface px-2.5 py-1.5">
                      <span className="w-5 text-center text-xs font-semibold text-ink-400">{index + 1}</span>
                      <span className="min-w-0 flex-1 truncate text-sm text-ink-800">{label}</span>
                      <Button type="button" variant="ghost" size="icon" title="Move up" aria-label={`Move ${label} up`} disabled={index === 0}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-500 hover:bg-paper disabled:opacity-30"
                        onClick={() => moveColumn(index, -1)}>
                        <ArrowUp className="h-3.5 w-3.5" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" title="Move down" aria-label={`Move ${label} down`} disabled={index === draft.columns.length - 1}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-500 hover:bg-paper disabled:opacity-30"
                        onClick={() => moveColumn(index, 1)}>
                        <ArrowDown className="h-3.5 w-3.5" />
                      </Button>
                      <Button type="button" variant="ghost" size="icon" title="Remove column" aria-label={`Remove ${label}`}
                        className="inline-flex h-7 w-7 items-center justify-center rounded-md text-ink-500 hover:bg-rose-50 hover:text-rose-600"
                        onClick={() => removeColumn(field)}>
                        <X className="h-3.5 w-3.5" />
                      </Button>
                    </li>
                  )
                })}
              </ul>
            )}
            <Select value={NONE} onValueChange={(value) => addColumn(value)}>
              <SelectTrigger className={inputClass} aria-label="Add column"><SelectValue placeholder="Add a column…" /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Add a column…</SelectItem>
                {availableColumns.map((column) => (
                  <SelectItem key={column.field} value={column.field}>{column.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-4">
            <Field label="Sort results by">
              <Select value={draft.sortField || NONE} onValueChange={(value) => patch({ sortField: value === NONE ? '' : value })}>
                <SelectTrigger className={inputClass}><SelectValue placeholder="Default order" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Default order (recently updated)</SelectItem>
                  {options.sortFields.map((field) => (
                    <SelectItem key={field.field} value={field.field}>{field.label}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field label="Direction">
              <Select
                value={draft.sortDirection}
                onValueChange={(value) => patch({ sortDirection: value === 'asc' ? 'asc' : 'desc' })}
                disabled={!draft.sortField}
              >
                <SelectTrigger className={inputClass}><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="desc">Descending (newest / highest first)</SelectItem>
                  <SelectItem value="asc">Ascending (oldest / lowest first)</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <div className="rounded-xl border border-line bg-paper px-3 py-2.5 text-xs text-ink-500">
              Sorting and columns are saved to <code className="rounded bg-surface px-1 py-0.5">ost_queue_sort</code>,{' '}
              <code className="rounded bg-surface px-1 py-0.5">ost_queue_column</code> and their link tables.
            </div>
          </div>
        </div>
      </section>

      {formError ? (
        <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{formError}</p>
      ) : null}

      <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-4">
        <Button variant="outline" type="button" className={btnGhost} disabled={saving} onClick={onCancel}>Cancel</Button>
        <Button variant="default" type="submit" className={btnPrimary} disabled={saving}>
          {saving ? 'Saving…' : initial.id ? 'Save queue' : 'Create queue'}
        </Button>
      </div>
    </form>
  )
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function AdminQueuesPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs()
  const [searchParams, setSearchParams] = useSearchParams()

  const [options, setOptions] = useState<ApiQueueOptions | null>(null)
  const [queues, setQueues] = useState<ApiCustomQueue[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [editing, setEditing] = useState<ApiCustomQueue | 'new' | null>(null)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState('')
  const [togglingId, setTogglingId] = useState('')
  const autoOpened = useRef(false)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const [optionsResult, queuesResult] = await Promise.all([
        getApiAdminQueueOptions(),
        listApiAdminQueues(),
      ])
      setOptions(optionsResult)
      setQueues(queuesResult.queues)
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Could not load custom queues.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // Support deep links from Ticket Settings → “New queue” / “Configure”.
  useEffect(() => {
    if (autoOpened.current || loading || !options) return
    const newParam = searchParams.get('new')
    const editParam = searchParams.get('edit')
    if (newParam === '1') {
      autoOpened.current = true
      setEditing('new')
    } else if (editParam) {
      const target = queues.find((queue) => queue.id === editParam)
      if (target) {
        autoOpened.current = true
        setEditing(target)
      } else if (!loading) {
        // Unknown id: clear the param rather than leaving a dead deep link.
        autoOpened.current = true
      }
    }
    if (autoOpened.current && (newParam === '1' || editParam)) {
      const next = new URLSearchParams(searchParams)
      next.delete('new')
      next.delete('edit')
      setSearchParams(next, { replace: true })
    }
  }, [loading, options, queues, searchParams, setSearchParams])

  const nextSort = useMemo(() => queues.reduce((max, queue) => Math.max(max, queue.sort || 0), 0) + 1, [queues])
  const editingQueue = editing && editing !== 'new' ? editing : null

  const parentTitle = useCallback((parentId: string) => queues.find((q) => q.id === parentId)?.title || '', [queues])

  async function handleSubmit(draft: Draft) {
    if (!draft.title.trim()) {
      setFormError('Queue name is required.')
      return
    }
    if (!options) return
    setSaving(true)
    setFormError('')

    const payload = {
      title: draft.title.trim(),
      parentId: draft.parentId || '0',
      sortOrder: Number.isFinite(draft.sortOrder) ? draft.sortOrder : nextSort,
      enabled: draft.enabled,
      notes: draft.notes.trim(),
      criteria: draft.criteria
        .filter((criterion) => criterion.field && criterion.value)
        .map((criterion) => ({ field: criterion.field, operator: criterion.operator, value: criterion.value })),
      columns: draft.columns.map((field) => {
        const column = options.columns.find((item) => item.field === field)
        return { field, heading: column?.label || field, width: column?.width ? String(column.width) : '' }
      }),
      sort: draft.sortField ? { field: draft.sortField, direction: draft.sortDirection } : null,
      pageSize: Number.isFinite(draft.pageSize) ? draft.pageSize : 25,
    }

    try {
      if (editingQueue) {
        await updateApiAdminQueue(editingQueue.id, payload)
        await showSuccess({ title: 'Queue Saved', description: `Queue “${payload.title}” has been updated.` })
      } else {
        await createApiAdminQueue(payload)
        await showSuccess({ title: 'Queue Created', description: `Queue “${payload.title}” is now available to agents.` })
      }
      setEditing(null)
      await load()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save the queue.'
      setFormError(message)
      void showError({ title: 'Unable to Save Queue', description: message })
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(queue: ApiCustomQueue) {
    const confirmed = await confirm({
      title: 'Delete custom queue',
      description: `Delete “${queue.title}”? Its filters, columns and sorting are removed, but the tickets themselves are not deleted.`,
      confirmLabel: 'Delete',
    })
    if (!confirmed) return
    try {
      await deleteApiAdminQueue(queue.id)
      await load()
      void showSuccess({ title: 'Queue Deleted', description: `“${queue.title}” has been removed.` })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not delete the queue.'
      void showError({ title: 'Unable to Delete Queue', description: message })
    }
  }

  async function handleToggle(queue: ApiCustomQueue) {
    setTogglingId(queue.id)
    try {
      await updateApiAdminQueue(queue.id, { title: queue.title, enabled: !queue.enabled })
      await load()
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not update the queue.'
      void showError({ title: 'Unable to Update Queue', description: message })
    } finally {
      setTogglingId('')
    }
  }

  function queueActions(queue: ApiCustomQueue) {
    return (
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          size="icon"
          type="button"
          title={queue.enabled ? 'Disable queue' : 'Enable queue'}
          aria-label={queue.enabled ? `Disable ${queue.title}` : `Enable ${queue.title}`}
          disabled={togglingId === queue.id}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700 disabled:opacity-50"
          onClick={() => void handleToggle(queue)}
        >
          <Power className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          title="Edit queue"
          aria-label={`Edit queue ${queue.title}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700"
          onClick={() => { setFormError(''); setEditing(queue) }}
        >
          <Pencil className="h-4 w-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          title="Delete queue"
          aria-label={`Delete queue ${queue.title}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600"
          onClick={() => void handleDelete(queue)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
    )
  }

  return (
    <div>
      <PageHeader
        title="Custom ticket queues"
        subtitle="Build saved ticket views with AND filters, choose columns and default sorting. Queues are stored in ost_queue and apply to the agent ticket list."
        actions={
          <>
            <Link to="/scp/admin/settings" className={btnGhost}>Ticket settings</Link>
            <Button variant="default" className={btnPrimary} onClick={() => { setFormError(''); setEditing('new') }}>
              <Plus className="mr-1.5 h-4 w-4" /> Create queue
            </Button>
          </>
        }
      />

      {loadError ? (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3">
          <p role="alert" className="text-sm text-rose-800">{loadError}</p>
          <Button variant="outline" type="button" className={btnGhost} onClick={() => void load()}>Retry</Button>
        </div>
      ) : null}

      {loading && !options ? (
        <Card><p className="text-sm text-ink-500">Loading queues…</p></Card>
      ) : options ? (
        <DataTable
          rows={queues as unknown as Record<string, unknown>[]}
          rowKey={(row) => String((row as unknown as ApiCustomQueue).id)}
          empty="No custom queues yet. Create the first one to give agents a saved, filtered ticket view."
          columns={[
            {
              key: 'title',
              label: 'Queue',
              render: (row) => {
                const queue = row as unknown as ApiCustomQueue
                const parent = parentTitle(queue.parentId)
                return (
                  <div className="min-w-0">
                    <p className="font-semibold text-ink-800">{queue.title}</p>
                    {parent ? <p className="text-xs text-ink-400">Nested under {parent}</p> : null}
                    {queue.notes ? <p className="mt-1 line-clamp-2 text-xs text-ink-500">{queue.notes}</p> : null}
                  </div>
                )
              },
            },
            {
              key: 'filters',
              label: 'Filters',
              render: (row) => {
                const queue = row as unknown as ApiCustomQueue
                if (!queue.criteria.length) {
                  return <span className="text-sm text-ink-500">All tickets</span>
                }
                return (
                  <ul className="space-y-1">
                    {queue.criteria.slice(0, 4).map((criterion, index) => (
                      <li key={index} className="text-xs text-ink-600">{criterionSummary(criterion, options)}</li>
                    ))}
                    {queue.criteria.length > 4 ? (
                      <li className="text-xs font-medium text-brand-700">+{queue.criteria.length - 4} more</li>
                    ) : null}
                  </ul>
                )
              },
            },
            {
              key: 'display',
              label: 'Display',
              render: (row) => {
                const queue = row as unknown as ApiCustomQueue
                return (
                  <div className="space-y-1 text-xs text-ink-600">
                    <p className="flex items-center gap-1.5">
                      <Columns3 className="h-3.5 w-3.5 text-ink-400" />
                      {queue.columns.length} column{queue.columns.length === 1 ? '' : 's'}
                    </p>
                    <p className="flex items-center gap-1.5">
                      <ArrowUpDown className="h-3.5 w-3.5 text-ink-400" />
                      {sortSummary(queue, options)}
                    </p>
                  </div>
                )
              },
            },
            {
              key: 'status',
              label: 'Status',
              render: (row) => {
                const queue = row as unknown as ApiCustomQueue
                return (
                  <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${queue.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                    {queue.enabled ? 'Enabled' : 'Disabled'}
                  </span>
                )
              },
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) => queueActions(row as unknown as ApiCustomQueue),
            },
          ]}
          renderCard={(row) => {
            const queue = row as unknown as ApiCustomQueue
            return (
              <Card className="flex flex-col gap-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-semibold text-ink-800">{queue.title}</span>
                      <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold ${queue.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                        {queue.enabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                    {queue.notes ? <p className="mt-1 text-sm text-ink-500">{queue.notes}</p> : null}
                  </div>
                  {queueActions(queue)}
                </div>
                <div className="space-y-1 text-sm text-ink-600">
                  {queue.criteria.length ? queue.criteria.map((criterion, index) => (
                    <p key={index} className="text-xs">{criterionSummary(criterion, options)}</p>
                  )) : <p className="text-xs text-ink-500">All tickets (no filters)</p>}
                  <p className="pt-1 text-xs text-ink-500">{queue.columns.length} columns · {sortSummary(queue, options)}</p>
                </div>
              </Card>
            )
          }}
        />
      ) : null}

      <FormModal
        open={editing !== null}
        onOpenChange={(open) => { if (!open && !saving) { setEditing(null); setFormError('') } }}
        title={editingQueue ? `Edit ${editingQueue.title}` : 'Create custom queue'}
        description="Define filters, columns and sorting. Saved queues appear in the agent ticket queue list and can be set as the default in Ticket Settings → Queues."
        size="2xl"
      >
        {editing && options ? (
          <QueueForm
            key={editingQueue?.id || 'new'}
            initial={editingQueue ? draftFromQueue(editingQueue, nextSort) : emptyDraft(nextSort)}
            options={options}
            parentChoices={queues.filter((queue) => queue.id !== editingQueue?.id)}
            saving={saving}
            formError={formError}
            onSubmit={(draft) => void handleSubmit(draft)}
            onCancel={() => { setEditing(null); setFormError('') }}
          />
        ) : null}
      </FormModal>
    </div>
  )
}

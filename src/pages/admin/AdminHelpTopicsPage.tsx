import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, Field, inputClass, PageHeader } from '../../components/ui'
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '../../components/ui/select'
import { Table, TableBody, TableCell, TableHeader, TableRow } from '../../components/ui/table'
import { useDialogs } from '../../context/DialogContext'
import { findMissingFields } from '../../lib/validation'
import { accountSessionToken } from '../../lib/store'
import {
  createApiHelpTopic,
  deleteApiHelpTopic,
  listApiHelpTopics,
  massActionApiHelpTopics,
  updateApiHelpTopic,
  type ApiHelpTopic,
  type ApiHelpTopicFormLink,
  type ApiHelpTopicInput,
  type ApiHelpTopicOptions,
} from '../../lib/api'
import { Button } from '../../components/ui/button'

type Tab = 'information' | 'new-ticket' | 'forms'
type TopicStatus = ApiHelpTopic['status']

const emptyOptions: ApiHelpTopicOptions = {
  topics: [],
  departments: [],
  statuses: [],
  priorities: [],
  slas: [],
  pages: [],
  sequences: [],
  staff: [],
  teams: [],
  forms: [],
}

const statusTone: Record<TopicStatus, string> = {
  active: 'bg-emerald-50 text-emerald-700',
  disabled: 'bg-amber-50 text-amber-700',
  archived: 'bg-slate-100 text-slate-600',
}

function OptionList({ items, none }: { items: Array<{ id: string; name: string }>; none: string }) {
  return (
    <>
      <SelectItem value="0">— {none} —</SelectItem>
      {items.map(item => <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>)}
    </>
  )
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <section className="border-t border-line pt-4 first:border-t-0 first:pt-0">
      <h3 className="text-sm font-semibold text-ink-800">{title}</h3>
      {description ? <p className="mt-1 text-xs text-ink-500">{description}</p> : null}
      <div className="mt-3 grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  )
}

function StatusBadge({ status }: { status: TopicStatus }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${statusTone[status]}`}>{status}</span>
}

function orderTopics(items: ApiHelpTopic[]) {
  const ids = new Set(items.map(item => item.id))
  const byParent = new Map<string, ApiHelpTopic[]>()
  for (const item of items) {
    const parentId = item.parentId && ids.has(item.parentId) ? item.parentId : ''
    const siblings = byParent.get(parentId) || []
    siblings.push(item)
    byParent.set(parentId, siblings)
  }
  for (const siblings of byParent.values()) siblings.sort((a, b) => a.name.localeCompare(b.name))

  const ordered: Array<{ topic: ApiHelpTopic; depth: number }> = []
  const seen = new Set<string>()
  const visit = (parentId: string, depth: number) => {
    for (const topic of byParent.get(parentId) || []) {
      if (seen.has(topic.id)) continue
      seen.add(topic.id)
      ordered.push({ topic, depth })
      visit(topic.id, depth + 1)
    }
  }
  visit('', 0)
  for (const topic of items) {
    if (!seen.has(topic.id)) ordered.push({ topic, depth: 0 })
  }
  return ordered
}

function newTopicForms(options: ApiHelpTopicOptions): ApiHelpTopicFormLink[] {
  return options.forms
    .filter(form => form.type === 'T' && !form.deleted)
    .map((form, index) => ({
      formId: form.id,
      sort: index + 1,
      title: form.title,
      instructions: form.instructions,
      type: form.type,
      fields: form.fields.map(field => ({ ...field, disabled: false })),
      disabledFieldIds: [],
    }))
}

export function AdminHelpTopicsPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs()
  const [options, setOptions] = useState<ApiHelpTopicOptions>(emptyOptions)
  const [editing, setEditing] = useState<ApiHelpTopic | 'new' | null>(null)
  const [tab, setTab] = useState<Tab>('information')
  const [formsDraft, setFormsDraft] = useState<ApiHelpTopicFormLink[]>([])
  const [addFormId, setAddFormId] = useState('')
  const [customNumbers, setCustomNumbers] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState('')
  const [departmentFilter, setDepartmentFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const token = accountSessionToken()

  async function reload() {
    if (!token) throw new Error('Administrator session expired. Sign in again.')
    setOptions(await listApiHelpTopics(token))
  }

  useEffect(() => {
    let live = true
    if (!token) {
      setError('Administrator session expired. Sign in again.')
      setLoading(false)
      return
    }
    void listApiHelpTopics(token)
      .then(result => { if (live) setOptions(result) })
      .catch(reason => { if (live) setError(reason instanceof Error ? reason.message : 'Could not load help topics.') })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [])

  function open(topic: ApiHelpTopic | 'new') {
    setEditing(topic)
    setTab('information')
    setError('')
    setAddFormId('')
    if (topic === 'new') {
      setFormsDraft(newTopicForms(options))
      setCustomNumbers(false)
    } else {
      setFormsDraft(topic.forms.map(link => ({ ...link, fields: link.fields.map(field => ({ ...field })) })))
      setCustomNumbers(topic.customNumbers)
    }
  }

  function addForm() {
    const form = options.forms.find(item => item.id === addFormId)
    if (!form) return
    if (formsDraft.some(link => link.formId === form.id)) {
      setError('That form is already attached to this help topic.')
      return
    }
    setFormsDraft(current => [
      ...current,
      {
        formId: form.id,
        sort: current.length + 1,
        title: form.title,
        instructions: form.instructions,
        type: form.type,
        fields: form.fields.map(field => ({ ...field, disabled: false })),
        disabledFieldIds: [],
      },
    ])
    setAddFormId('')
    setError('')
  }

  function moveForm(index: number, delta: number) {
    setFormsDraft(current => {
      const next = [...current]
      const target = index + delta
      if (target < 0 || target >= next.length) return current
      const [item] = next.splice(index, 1)
      next.splice(target, 0, item)
      return next
    })
  }

  function toggleField(formId: string, fieldId: string) {
    setFormsDraft(current => current.map(link => {
      if (link.formId !== formId) return link
      const disabled = link.disabledFieldIds.includes(fieldId)
      return {
        ...link,
        disabledFieldIds: disabled
          ? link.disabledFieldIds.filter(id => id !== fieldId)
          : [...link.disabledFieldIds, fieldId],
      }
    }))
  }

  function buildInput(form: FormData): ApiHelpTopicInput {
    const assign = String(form.get('assign') || '0')
    const staffId = assign.startsWith('s') ? assign.slice(1) : '0'
    const teamId = assign.startsWith('t') ? assign.slice(1) : '0'
    return {
      name: String(form.get('name') || '').trim(),
      parentId: String(form.get('parentId') || '0'),
      departmentId: String(form.get('departmentId') || '0'),
      status: String(form.get('status') || 'active') as TopicStatus,
      isPublic: form.get('isPublic') === 'on',
      statusId: String(form.get('statusId') || '0'),
      priorityId: String(form.get('priorityId') || '0'),
      slaId: String(form.get('slaId') || '0'),
      pageId: String(form.get('pageId') || '0'),
      sequenceId: customNumbers ? String(form.get('sequenceId') || '0') : '0',
      numberFormat: String(form.get('numberFormat') || '').trim(),
      customNumbers,
      staffId,
      teamId,
      noautoresp: form.get('noautoresp') === 'on',
      notes: String(form.get('notes') || ''),
      forms: formsDraft.map(link => ({ formId: link.formId, disabledFieldIds: link.disabledFieldIds })),
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing) return
    if (!token) { setError('Administrator session expired. Sign in again.'); return }
    const data = buildInput(new FormData(event.currentTarget))
    const missingFields = findMissingFields([
      { label: 'Help Topic Name', value: data.name },
      ...(data.customNumbers ? [{ label: 'Ticket Number Format', value: data.numberFormat }] : []),
    ])
    if (missingFields.length > 0) {
      setError(`Please complete the following mandatory fields: ${missingFields.join(', ')}.`)
      setTab(missingFields.includes('Help Topic Name') ? 'information' : 'new-ticket')
      void showError({
        title: 'Missing Mandatory Fields',
        description: 'Please complete the following mandatory fields before saving the help topic:',
        missingFields,
      })
      return
    }
    if (data.name.length < 5) {
      const msg = 'Topic is too short. Five characters minimum.'
      setError(msg)
      setTab('information')
      void showError({ title: 'Invalid Help Topic Name', description: msg })
      return
    }
    if (data.customNumbers && !/(?<!\\)#/.test(data.numberFormat || '')) {
      const msg = 'Ticket number format requires at least one hash character (#).'
      setError(msg)
      setTab('new-ticket')
      void showError({ title: 'Invalid Ticket Number Format', description: msg })
      return
    }
    setSaving(true)
    setError('')
    try {
      const isNew = editing === 'new'
      if (isNew) await createApiHelpTopic(data, token)
      else await updateApiHelpTopic(editing.id, data, token)
      await reload()
      setEditing(null)
      setFormsDraft([])
      void showSuccess({
        title: isNew ? 'Help Topic Created' : 'Help Topic Saved',
        description: `Help topic “${data.name}” has been ${isNew ? 'created' : 'saved'} successfully.`,
      })
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not save the help topic.'
      setError(msg)
      void showError({ title: 'Unable to Save Help Topic', description: msg })
    } finally {
      setSaving(false)
    }
  }

  async function remove(topic: ApiHelpTopic) {
    if (!token) { setError('Administrator session expired. Sign in again.'); return }
    if (!(await confirm({
      title: 'Delete help topic',
      description: `Delete the “${topic.name}” help topic? This action cannot be undone.`,
      confirmLabel: 'Delete',
    }))) return
    setSaving(true)
    setError('')
    try {
      await deleteApiHelpTopic(topic.id, token)
      await reload()
      void showSuccess({
        title: 'Help Topic Deleted',
        description: `Help topic “${topic.name}” has been deleted.`,
      })
      if (editing !== 'new' && editing?.id === topic.id) setEditing(null)
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not delete the help topic.'
      setError(msg)
      void showError({ title: 'Unable to Delete Help Topic', description: msg })
    } finally {
      setSaving(false)
    }
  }

  async function runMassAction(action: 'enable' | 'disable' | 'archive' | 'delete') {
    if (!selected.size) { setError('Select one or more help topics first.'); return }
    if (!token) { setError('Administrator session expired. Sign in again.'); return }
    if (action === 'delete' && !(await confirm({
      title: 'Delete help topics',
      description: `Delete ${selected.size} selected help topic(s)?`,
      confirmLabel: 'Delete',
    }))) return
    setSaving(true)
    setError('')
    try {
      const result = await massActionApiHelpTopics(action, Array.from(selected), token)
      await reload()
      setSelected(new Set())
      void showSuccess({
        title: 'Help Topics Updated',
        description:
          action === 'delete'
            ? `Deleted ${result.deleted ?? 0} help topic(s)${result.skipped ? `; ${result.skipped} could not be deleted` : ''}.`
            : `Updated ${result.updated ?? 0} help topic(s).`,
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not apply the selected action.')
    } finally {
      setSaving(false)
    }
  }

  const initial = editing === 'new' ? undefined : editing
  const editingId = initial?.id || ''
  const descendantIds = useMemo(() => {
    const childrenByParent = new Map<string, string[]>()
    for (const topic of options.topics) {
      if (!topic.parentId) continue
      const children = childrenByParent.get(topic.parentId) || []
      children.push(topic.id)
      childrenByParent.set(topic.parentId, children)
    }
    const result = new Set<string>()
    const stack = editingId ? [editingId] : []
    while (stack.length) {
      const current = stack.pop() as string
      for (const child of childrenByParent.get(current) || []) {
        if (result.has(child)) continue
        result.add(child)
        stack.push(child)
      }
    }
    return result
  }, [options.topics, editingId])
  const parentChoices = options.topics.filter(topic =>
    topic.id !== editingId
    && !descendantIds.has(topic.id)
    && (topic.status !== 'archived' || topic.id === initial?.parentId),
  )
  const availableForms = options.forms.filter(form => !form.deleted && !formsDraft.some(link => link.formId === form.id))
  const filteredTopics = options.topics.filter(topic => {
    const needle = search.trim().toLowerCase()
    return (!needle || `${topic.name} ${topic.departmentName}`.toLowerCase().includes(needle))
      && (!departmentFilter || topic.departmentId === departmentFilter)
      && (!statusFilter || topic.status === statusFilter)
  })
  const orderedTopics = useMemo(() => orderTopics(filteredTopics), [filteredTopics])
  const allVisibleSelected = filteredTopics.length > 0 && filteredTopics.every(topic => selected.has(topic.id))

  function toggleSelected(id: string) {
    setSelected(current => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  function toggleAllVisible() {
    setSelected(current => {
      const next = new Set(current)
      if (allVisibleSelected) for (const topic of filteredTopics) next.delete(topic.id)
      else for (const topic of filteredTopics) next.add(topic.id)
      return next
    })
  }

  return (
    <div>
      <PageHeader
        title="Help topics"
        subtitle="Configure ticket routing, auto-assignment, custom numbers, and the forms shown when a ticket is opened."
        actions={<Button variant="default" type="button" className={btnPrimary} onClick={() => open('new')}>Add help topic</Button>}
      />

      {error && !editing ? <p role="alert" className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}

      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => { if (!open && !saving) { setEditing(null); setFormsDraft([]); setError('') } }}
        title={editing === 'new' ? 'Add new help topic' : editing ? `Update ${editing.name}` : 'Help topic'}
        description={editing === 'new' ? 'Create a topic and choose where new tickets are routed.' : editing ? `Topic #${editing.id}${editing.sequenceName ? ` · ${editing.sequenceName}` : ''}` : undefined}
        size="xl"
        headerExtra={
          <div role="tablist" aria-label="Help topic settings" className="flex flex-wrap gap-2">
            {([
              ['information', 'Help Topic Information'],
              ['new-ticket', 'New Ticket Options'],
              ['forms', 'Forms'],
            ] as Array<[Tab, string]>).map(([value, label]) => (
              <Button variant="ghost"
                type="button"
                role="tab"
                aria-selected={tab === value}
                key={value}
                onClick={() => setTab(value)}
                className={`rounded-full px-3 py-1.5 text-sm ${tab === value ? 'bg-brand-600 text-white' : 'bg-paper text-ink-600'}`}
              >
                {label}
              </Button>
            ))}
          </div>
        }
      >
        {editing ? (
          <form key={editing === 'new' ? 'new' : editing.id} onSubmit={event => void submit(event)} noValidate>
            <div className={tab === 'information' ? 'space-y-6' : 'hidden'}>
              <Section title="Help topic information">
                <Field label="Parent topic">
                  <Select name="parentId" defaultValue={initial?.parentId || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">— Top-level topic —</SelectItem>
                      {parentChoices.map(topic => (
                        <SelectItem key={topic.id} value={topic.id}>
                          {topic.name}{topic.status !== 'active' ? ` (${topic.status})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">Nested topics are displayed as Parent / Child in the client portal.</span>
                </Field>

                <Field label="Topic name">
                  <input name="name" required minLength={5} maxLength={128} defaultValue={initial?.name || ''} className={inputClass} />
                </Field>

                <Field label="Status">
                  <Select name="status" defaultValue={initial?.status || 'active'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="disabled">Disabled</SelectItem>
                      <SelectItem value="archived">Archived</SelectItem>
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">Only active topics accept new tickets. At least one topic must remain active.</span>
                </Field>

                <Field label="Visibility">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input name="isPublic" type="checkbox" defaultChecked={initial ? initial.isPublic : true} className="mt-0.5 h-4 w-4" />
                    <span><strong>Public</strong> — show this topic in the client portal</span>
                  </label>
                  <span className="mt-1 block text-xs font-normal text-ink-500">At least one help topic must remain public.</span>
                </Field>

                <Field label="Internal notes" className="sm:col-span-2">
                  <textarea name="notes" rows={4} defaultValue={initial?.notes || ''} className={inputClass} placeholder="Notes are visible to agents only and are never shown in the client portal." />
                </Field>
              </Section>
            </div>

            <div className={tab === 'new-ticket' ? 'space-y-6' : 'hidden'}>
              <Section title="Ticket routing" description="These defaults are applied when a client opens a ticket with this help topic.">
                <Field label="Department">
                  <Select name="departmentId" defaultValue={initial?.departmentId || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.departments.filter(item => !item.archived)} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Ticket status">
                  <Select name="statusId" defaultValue={initial?.statusId || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.statuses.filter(item => item.enabled)} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Priority">
                  <Select name="priorityId" defaultValue={initial?.priorityId || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.priorities} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="SLA plan">
                  <Select name="slaId" defaultValue={initial?.slaId || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.slas} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Thank-you page">
                  <Select name="pageId" defaultValue={initial?.pageId || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.pages} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Auto-assignment">
                  <Select name="assign" defaultValue={initial?.assign || '0'}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">— Unassigned —</SelectItem>
                      {options.staff.length ? (
                        <SelectGroup>
                          <SelectLabel>Agents</SelectLabel>
                          {options.staff.map(staff => <SelectItem key={`s${staff.id}`} value={`s${staff.id}`}>{staff.name}{staff.departmentId ? ` · ${options.departments.find(dept => dept.id === staff.departmentId)?.name || ''}` : ''}</SelectItem>)}
                        </SelectGroup>
                      ) : null}
                      {options.teams.length ? (
                        <SelectGroup>
                          <SelectLabel>Teams</SelectLabel>
                          {options.teams.map(team => <SelectItem key={`t${team.id}`} value={`t${team.id}`}>{team.name}</SelectItem>)}
                        </SelectGroup>
                      ) : null}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">Agents take precedence over teams when a ticket is created.</span>
                </Field>
              </Section>

              <Section title="Ticket number" description="Override the system ticket number for tickets opened with this topic.">
                <Field label="Custom numbers">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input type="checkbox" checked={customNumbers} onChange={event => setCustomNumbers(event.target.checked)} className="mt-0.5 h-4 w-4" />
                    <span>Use a custom ticket number format for this topic</span>
                  </label>
                </Field>

                <Field label="Sequence">
                  <Select name="sequenceId" defaultValue={initial?.sequenceId || '0'} disabled={!customNumbers}>
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.sequences} none="Random" />
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">Random generates a fresh number for each ticket. A sequence advances a stored counter.</span>
                </Field>

                <Field label="Number format" className="sm:col-span-2">
                  <input name="numberFormat" defaultValue={initial?.numberFormat || ''} placeholder="######" maxLength={20} className={inputClass} disabled={!customNumbers} />
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Use hash characters (#) for sequence digits, for example <code>TX-######-US</code>. Escape a literal hash with a backslash.
                  </span>
                </Field>
              </Section>

              <Section title="Auto-responder">
                <Field label="New ticket auto-response">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input name="noautoresp" type="checkbox" defaultChecked={initial?.noautoresp} className="mt-0.5 h-4 w-4" />
                    <span><strong>Disable</strong> the new-ticket auto-response for this help topic</span>
                  </label>
                </Field>
              </Section>
            </div>

            <div className={tab === 'forms' ? 'space-y-6' : 'hidden'}>
              <Section title="Custom forms" description="Choose the forms shown when a client opens a ticket with this help topic. System ticket forms are always included.">
                <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:items-center">
                  <Select value={addFormId || '__none__'} onValueChange={value => setAddFormId(value === '__none__' ? '' : value)}>
                    <SelectTrigger aria-label="Add form" className={`${inputClass} sm:w-72`}>
                      <SelectValue placeholder="Select a form to add…" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Select a form to add…</SelectItem>
                      {availableForms.map(form => <SelectItem key={form.id} value={form.id}>{form.title || form.name || `Form #${form.id}`} ({form.type})</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Button variant="outline" type="button" className={btnGhost} onClick={addForm} disabled={!addFormId}>Add form</Button>
                </div>

                <div className="sm:col-span-2">
                  {formsDraft.length ? (
                    <ul className="space-y-3">
                      {formsDraft.map((link, index) => (
                        <li key={link.formId} className="rounded-xl border border-line">
                          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
                            <div>
                              <p className="text-sm font-semibold">{link.title || link.formId}</p>
                              <p className="text-xs text-ink-500">
                                {link.type === 'T' ? 'System ticket form' : 'Custom form'}
                                {link.instructions ? ` · ${link.instructions}` : ''}
                              </p>
                            </div>
                            <div className="flex items-center gap-2">
                              <Button variant="ghost" type="button" className="text-sm text-ink-600 disabled:opacity-40" disabled={index === 0} onClick={() => moveForm(index, -1)}>Move up</Button>
                              <Button variant="ghost" type="button" className="text-sm text-ink-600 disabled:opacity-40" disabled={index === formsDraft.length - 1} onClick={() => moveForm(index, 1)}>Move down</Button>
                              {link.type === 'T' ? (
                                <span className="text-xs text-ink-400">Required</span>
                              ) : (
                                <Button variant="ghost" type="button" className="text-sm text-rose-600" onClick={() => setFormsDraft(current => current.filter(item => item.formId !== link.formId))}>Remove</Button>
                              )}
                            </div>
                          </div>
                          {link.fields.length ? (
                            <div className="grid gap-2 px-3 py-3 sm:grid-cols-2">
                              {link.fields.map(field => (
                                <label key={field.id} className="flex items-center gap-2 text-sm">
                                  <input
                                    type="checkbox"
                                    checked={!link.disabledFieldIds.includes(field.id)}
                                    onChange={() => toggleField(link.formId, field.id)}
                                    className="h-4 w-4"
                                  />
                                  <span>{field.label || field.name || `Field #${field.id}`} <span className="text-xs text-ink-400">({field.type})</span></span>
                                </label>
                              ))}
                            </div>
                          ) : (
                            <p className="px-3 py-2 text-sm text-ink-500">This form has no fields.</p>
                          )}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-500">No custom forms have been attached. Add a form above to collect additional information.</p>
                  )}
                </div>
              </Section>
            </div>

            {error ? <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}

            <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-line pt-4">
              <Button variant="outline" type="button" disabled={saving} className={btnGhost} onClick={() => { setEditing(null); setFormsDraft([]); setError('') }}>Cancel</Button>
              <Button variant="default" type="submit" disabled={saving} className={btnPrimary}>
                {saving ? 'Saving…' : editing === 'new' ? 'Create help topic' : 'Save changes'}
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>

      <Card className="mb-4">
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Search">
            <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Topic or department" className={inputClass} />
          </Field>
          <Field label="Department">
            <Select value={departmentFilter || '__all__'} onValueChange={value => setDepartmentFilter(value === '__all__' ? '' : value)}>
              <SelectTrigger className={inputClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All departments</SelectItem>
                {options.departments.map(department => <SelectItem key={department.id} value={department.id}>{department.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Status">
            <Select value={statusFilter || '__all__'} onValueChange={value => setStatusFilter(value === '__all__' ? '' : value)}>
              <SelectTrigger className={inputClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__all__">All statuses</SelectItem>
                <SelectItem value="active">Active</SelectItem>
                <SelectItem value="disabled">Disabled</SelectItem>
                <SelectItem value="archived">Archived</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field label="Selected">
            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="outline" type="button" disabled={saving || !selected.size} className={btnGhost} onClick={() => void runMassAction('enable')}>Enable</Button>
              <Button variant="outline" type="button" disabled={saving || !selected.size} className={btnGhost} onClick={() => void runMassAction('disable')}>Disable</Button>
              <Button variant="outline" type="button" disabled={saving || !selected.size} className={btnGhost} onClick={() => void runMassAction('archive')}>Archive</Button>
              <Button variant="ghost" size="icon"
                type="button"
                disabled={saving || !selected.size}
                title="Delete selected help topics"
                aria-label="Delete selected help topics"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-rose-200 text-rose-700 transition-colors hover:bg-rose-50 disabled:opacity-50"
                onClick={() => void runMassAction('delete')}
              >
                <Trash2 className="h-4 w-4" />
              </Button>
            </div>
          </Field>
        </div>
      </Card>

      {loading ? (
        <p className="text-sm text-ink-500">Loading help topics…</p>
      ) : orderedTopics.length === 0 ? (
        <Card>
          <p className="text-sm text-ink-600">No help topics match the current filters.</p>
        </Card>
      ) : (
        <Table className="min-w-full text-left text-sm">
          <TableHeader className="border-b border-line bg-paper text-xs uppercase tracking-wide text-ink-500">
            <TableRow>
              <TableCell variant="header" className="w-10 px-3 py-3">
                <input type="checkbox" aria-label="Select all visible help topics" checked={allVisibleSelected} onChange={toggleAllVisible} className="h-4 w-4" />
              </TableCell>
              <TableCell variant="header" className="px-3 py-3">Topic</TableCell>
              <TableCell variant="header" className="px-3 py-3">Status</TableCell>
              <TableCell variant="header" className="px-3 py-3">Department</TableCell>
              <TableCell variant="header" className="px-3 py-3">Priority</TableCell>
              <TableCell variant="header" className="px-3 py-3">Visibility</TableCell>
              <TableCell variant="header" className="px-3 py-3">Forms</TableCell>
              <TableCell variant="header" className="px-3 py-3" />
            </TableRow>
          </TableHeader>
          <TableBody className="divide-y divide-line">
            {orderedTopics.map(({ topic, depth }) => (
              <TableRow key={topic.id} className="align-top">
                <TableCell className="px-3 py-3">
                  <input type="checkbox" aria-label={`Select ${topic.name}`} checked={selected.has(topic.id)} onChange={() => toggleSelected(topic.id)} className="h-4 w-4" />
                </TableCell>
                <TableCell className="px-3 py-3">
                  <div style={{ paddingLeft: depth ? `${depth * 1.25}rem` : undefined }} className={depth ? 'border-l-2 border-line pl-3' : ''}>
                    <Button variant="ghost" type="button" className="font-medium text-brand-700 hover:underline" onClick={() => open(topic)}>
                      {topic.name}
                    </Button>
                    {topic.notes ? <p className="mt-0.5 line-clamp-2 text-xs text-ink-500">{topic.notes}</p> : null}
                  </div>
                </TableCell>
                <TableCell className="px-3 py-3"><StatusBadge status={topic.status} /></TableCell>
                <TableCell className="px-3 py-3 text-ink-600">{topic.departmentName || 'System default'}</TableCell>
                <TableCell className="px-3 py-3 capitalize text-ink-600">{topic.priorityName || topic.priority || 'Normal'}</TableCell>
                <TableCell className="px-3 py-3 text-ink-600">{topic.isPublic ? 'Public' : 'Private'}</TableCell>
                <TableCell className="px-3 py-3 text-ink-600">{topic.forms.length}</TableCell>
                <TableCell className="whitespace-nowrap px-3 py-3 text-right">
                  <div className="flex items-center justify-end gap-1">
                    <Button variant="ghost" size="icon"
                      type="button"
                      disabled={saving}
                      title="Edit help topic"
                      aria-label={`Edit help topic ${topic.name}`}
                      className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700 disabled:opacity-50"
                      onClick={() => open(topic)}
                    >
                      <Pencil className="h-4 w-4" />
                    </Button>
                    {topic.canDelete !== false ? (
                      <Button variant="ghost" size="icon"
                        type="button"
                        disabled={saving}
                        title="Delete help topic"
                        aria-label={`Delete help topic ${topic.name}`}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
                        onClick={() => void remove(topic)}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    ) : (
                      <span
                        className="px-2 text-xs text-ink-400"
                        title={topic.ticketCount ? `In use by ${topic.ticketCount} ticket(s)` : topic.isDefault ? 'System default help topic' : 'In use'}
                      >
                        In use
                      </span>
                    )}
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </div>
  )
}

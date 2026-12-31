import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Pencil, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, DataTable, Field, inputClass, PageHeader } from '../../components/ui'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { accountSessionToken, upsertRecord } from '../../lib/store'
import {
  createApiDepartment,
  deleteApiDepartment,
  listApiDepartments,
  updateApiDepartment,
  type ApiDepartment,
  type ApiDepartmentMember,
  type ApiDepartmentOptions,
} from '../../lib/api'
import { Button } from '../../components/ui/button'
import { useDialogs } from '../../context/DialogContext'
import { findMissingFields } from '../../lib/validation'

type Tab = 'settings' | 'access'

const emptyOptions: ApiDepartmentOptions = {
  departments: [],
  staff: [],
  slas: [],
  schedules: [],
  emails: [],
  templates: [],
  roles: [],
  defaultDeptId: '',
}

const selectClass = inputClass
const statusTone: Record<ApiDepartment['status'], string> = {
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

function RoleOptions({ roles }: { roles: Array<{ id: string; name: string }> }) {
  return (
    <>
      <SelectItem value="0">— Select role —</SelectItem>
      {roles.map(role => <SelectItem key={role.id} value={role.id}>{role.name || `Role ${role.id}`}</SelectItem>)}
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

function StatusBadge({ status }: { status: ApiDepartment['status'] }) {
  return <span className={`inline-flex rounded-full px-2 py-0.5 text-xs font-semibold capitalize ${statusTone[status]}`}>{status}</span>
}

function orderDepartments(items: ApiDepartment[]) {
  const ids = new Set(items.map(item => item.id))
  const byParent = new Map<string, ApiDepartment[]>()
  for (const item of items) {
    const parentId = item.parentId && ids.has(item.parentId) ? item.parentId : ''
    const siblings = byParent.get(parentId) || []
    siblings.push(item)
    byParent.set(parentId, siblings)
  }
  for (const siblings of byParent.values()) siblings.sort((a, b) => a.name.localeCompare(b.name))

  const ordered: Array<{ department: ApiDepartment; depth: number }> = []
  const seen = new Set<string>()
  const visit = (parentId: string, depth: number) => {
    for (const department of byParent.get(parentId) || []) {
      if (seen.has(department.id)) continue
      seen.add(department.id)
      ordered.push({ department, depth })
      visit(department.id, depth + 1)
    }
  }
  visit('', 0)
  for (const department of items) {
    if (!seen.has(department.id)) ordered.push({ department, depth: 0 })
  }
  return ordered
}

export function AdminDepartmentsPage() {
  const { confirm, success: showSuccess, error: showError } = useDialogs()
  const [options, setOptions] = useState<ApiDepartmentOptions>(emptyOptions)
  const [editing, setEditing] = useState<ApiDepartment | 'new' | null>(null)
  const [tab, setTab] = useState<Tab>('settings')
  const [primaryMembers, setPrimaryMembers] = useState<ApiDepartmentMember[]>([])
  const [extendedMembers, setExtendedMembers] = useState<ApiDepartmentMember[]>([])
  const [addStaff, setAddStaff] = useState('')
  const [addRole, setAddRole] = useState('')
  const [addAlerts, setAddAlerts] = useState(true)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const token = accountSessionToken()

  async function reload() {
    if (!token) throw new Error('Administrator session expired. Sign in again.')
    setOptions(await listApiDepartments(token))
  }

  useEffect(() => {
    let live = true
    if (!token) {
      setError('Administrator session expired. Sign in again.')
      setLoading(false)
      return
    }
    void listApiDepartments(token)
      .then(result => { if (live) setOptions(result) })
      .catch(reason => { if (live) setError(reason instanceof Error ? reason.message : 'Could not load departments.') })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [])

  function open(department: ApiDepartment | 'new') {
    setEditing(department)
    setTab('settings')
    setError('')
    setPrimaryMembers(department === 'new' ? [] : [...(department.primaryMembers || [])])
    setExtendedMembers(department === 'new' ? [] : [...(department.extendedMembers || [])])
    setAddStaff('')
    setAddRole(options.roles[0]?.id || '')
    setAddAlerts(true)
  }

  function addExtendedMember() {
    const agent = options.staff.find(item => item.id === addStaff)
    if (!agent || !addRole) {
      setError('Select an agent and role before adding extended access.')
      return
    }
    if (primaryMembers.some(member => member.id === agent.id) || extendedMembers.some(member => member.id === agent.id)) {
      setError('That agent already has access to this department.')
      return
    }
    setExtendedMembers(current => [...current, { id: agent.id, name: agent.name, departmentId: agent.departmentId, primary: false, roleId: addRole, alerts: addAlerts }])
    setAddStaff('')
    setAddAlerts(true)
    setError('')
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editing) return
    const form = new FormData(event.currentTarget)
    const current = editing === 'new' ? undefined : editing
    const isDefault = Boolean(current?.isDefault)
    const data: Partial<ApiDepartment> & { name: string } = {
      name: String(form.get('name') || '').trim(),
      parentId: ((value) => (value === '__none__' ? '' : value))(String(form.get('parentId') || '')),
      status: String(form.get('status') || 'active') as ApiDepartment['status'],
      type: String(form.get('type') || 'public') as ApiDepartment['type'],
      signature: String(form.get('signature') || ''),
      slaId: String(form.get('slaId') || '0'),
      scheduleId: String(form.get('scheduleId') || '0'),
      managerId: String(form.get('managerId') || '0'),
      emailId: String(form.get('emailId') || '0'),
      templateId: String(form.get('templateId') || '0'),
      autoresponderEmailId: String(form.get('autoresponderEmailId') || '0'),
      assignment: String(form.get('assignment') || 'all') as ApiDepartment['assignment'],
      disableAutoClaim: form.get('disableAutoClaim') === 'on',
      disableReopenAutoAssign: form.get('disableReopenAutoAssign') === 'on',
      alertRecipients: Number(form.get('alertRecipients') || 1),
      ticketAutoResponse: form.get('disableTicketAutoResponse') !== 'on',
      messageAutoResponse: form.get('disableMessageAutoResponse') !== 'on',
      primaryMembers,
      extendedMembers,
    }

    const missingFields = findMissingFields([{ label: 'Department Name', value: data.name }])
    if (missingFields.length > 0) {
      setError('Department name is required.')
      setTab('settings')
      void showError({
        title: 'Missing Mandatory Fields',
        description: 'Please complete the following mandatory fields before saving the department:',
        missingFields,
      })
      return
    }
    if (isDefault && data.status !== 'active') {
      setError('The system default department must remain active.')
      return
    }
    if (isDefault && data.type === 'private') {
      setError('The system default department cannot be private.')
      return
    }
    if (data.parentId && data.parentId === current?.id) {
      setError('A department cannot be its own parent.')
      return
    }
    const parent = options.departments.find(department => department.id === data.parentId)
    if (parent && parent.status !== 'active') {
      setError('The selected parent department must be active.')
      return
    }
    if (data.type === 'private' && !options.departments.some(department => department.id !== current?.id && department.type === 'public')) {
      setError('At least one department must remain public.')
      return
    }

    setSaving(true)
    setError('')
    try {
      if (!token) throw new Error('Administrator session expired. Sign in again.')
      const saved = editing === 'new'
        ? (await createApiDepartment(data, token)).department
        : (await updateApiDepartment({ ...editing, ...data, id: editing.id } as ApiDepartment, token)).department
      upsertRecord('departments', { id: saved.id, name: saved.name, active: saved.status === 'active' })
      await reload()
      setEditing(null)
      setPrimaryMembers([])
      setExtendedMembers([])
      void showSuccess({
        title: editing === 'new' ? 'Department Created' : 'Department Saved',
        description: `Department “${saved.name}” has been ${editing === 'new' ? 'created' : 'saved'} successfully.`,
      })
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not save the department.'
      setError(msg)
      void showError({ title: 'Unable to Save Department', description: msg })
    } finally {
      setSaving(false)
    }
  }

  async function remove(department: ApiDepartment) {
    if (!token) { setError('Administrator session expired. Sign in again.'); return }
    if (!(await confirm({
      title: 'Delete department',
      description: `Delete the “${department.name}” department? This action cannot be undone.`,
      confirmLabel: 'Delete',
    }))) return
    setSaving(true)
    setError('')
    try {
      await deleteApiDepartment(department.id, token)
      await reload()
      if (editing !== 'new' && editing?.id === department.id) setEditing(null)
      void showSuccess({
        title: 'Department Deleted',
        description: `Department “${department.name}” has been deleted.`,
      })
    } catch (reason) {
      const msg = reason instanceof Error ? reason.message : 'Could not delete the department.'
      setError(msg)
      void showError({ title: 'Unable to Delete Department', description: msg })
    } finally {
      setSaving(false)
    }
  }

  const initial = editing === 'new' ? undefined : editing
  const editingId = initial?.id || ''
  const isDefault = Boolean(initial?.isDefault)
  const descendantIds = useMemo(() => {
    const childrenByParent = new Map<string, string[]>()
    for (const department of options.departments) {
      if (!department.parentId) continue
      const children = childrenByParent.get(department.parentId) || []
      children.push(department.id)
      childrenByParent.set(department.parentId, children)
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
  }, [options.departments, editingId])
  const parentChoices = useMemo(
    () => options.departments.filter(department =>
      department.id !== editingId
      && !descendantIds.has(department.id)
      && (department.status === 'active' || department.id === initial?.parentId)),
    [options.departments, editingId, descendantIds, initial?.parentId],
  )
  const availableStaff = options.staff.filter(staff =>
    !primaryMembers.some(member => member.id === staff.id) &&
    !extendedMembers.some(member => member.id === staff.id),
  )
  const orderedDepartments = useMemo(() => orderDepartments(options.departments), [options.departments])

  const departmentHeading = (department: ApiDepartment, depth: number) => (
    <div style={{ paddingLeft: depth ? `${depth * 1.25}rem` : undefined }}>
      <div className={`flex min-w-0 flex-wrap items-center gap-2 ${depth ? 'border-l-2 border-line pl-3' : ''}`}>
        <span className="font-semibold">{department.name}</span>
        <StatusBadge status={department.status} />
        <span className="rounded-full bg-paper px-2 py-0.5 text-xs font-medium capitalize text-ink-600">{department.type}</span>
        {department.isDefault ? <span className="rounded-full bg-brand-50 px-2 py-0.5 text-xs font-semibold text-brand-700">System default</span> : null}
      </div>
      {department.parentName ? <p className="mt-1 text-xs text-ink-500">Parent: {department.parentName}</p> : null}
    </div>
  )

  const departmentActions = (department: ApiDepartment) => (
    <div className="flex items-center gap-1">
      <Button variant="ghost" size="icon"
        type="button"
        disabled={saving}
        title="Edit department"
        aria-label={`Edit department ${department.name}`}
        className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-paper hover:text-brand-700 disabled:opacity-50"
        onClick={() => open(department)}
      >
        <Pencil className="h-4 w-4" />
      </Button>
      {department.canDelete ? (
        <Button variant="ghost" size="icon"
          type="button"
          disabled={saving}
          title="Delete department"
          aria-label={`Delete department ${department.name}`}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-500 transition-colors hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50"
          onClick={() => void remove(department)}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      ) : (
        <span
          className="px-2 text-xs text-ink-400"
          title={department.ticketCount ? `In use by ${department.ticketCount} ticket(s)` : department.isDefault ? 'System default department' : 'In use'}
        >
          In use
        </span>
      )}
    </div>
  )

  return (
    <div>
      <PageHeader
        title="Departments"
        subtitle="Route tickets, configure department email and auto-responders, and control agent access."
        actions={<Button variant="default" type="button" className={btnPrimary} onClick={() => open('new')}>Add department</Button>}
      />

      {error && !editing ? <p role="alert" className="mb-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}

      <FormModal
        open={Boolean(editing)}
        onOpenChange={(open) => { if (!open && !saving) setEditing(null) }}
        title={editing === 'new' ? 'Add new department' : editing ? `Update ${editing.name}` : 'Department'}
        description={editing === 'new' ? 'Create a department and optionally assign agents after saving.' : editing ? `Department #${editing.id}${isDefault ? ' · System default' : ''}` : undefined}
        size="xl"
        headerExtra={
          <div role="tablist" aria-label="Department settings" className="flex gap-2">
            {(['settings', 'access'] as Tab[]).map(value => (
              <Button variant="ghost"
                type="button"
                role="tab"
                aria-selected={tab === value}
                key={value}
                onClick={() => setTab(value)}
                className={`rounded-full px-3 py-1.5 text-sm capitalize ${tab === value ? 'bg-brand-600 text-white' : 'bg-paper text-ink-600'}`}
              >
                {value}
              </Button>
            ))}
          </div>
        }
      >
        {editing ? (
          <form key={editing === 'new' ? 'new' : editing.id} onSubmit={event => void submit(event)} noValidate>
            <div className={tab === 'settings' ? 'space-y-6' : 'hidden'}>
              <Section title="Department information">
                <Field label="Parent department">
                  <Select name="parentId" defaultValue={initial?.parentId || '__none__'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">— Top-level department —</SelectItem>
                      {parentChoices.map(department => (
                        <SelectItem key={department.id} value={department.id}>
                          {department.name}{department.status !== 'active' ? ` (${department.status})` : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">Agents with access to the parent also see its nested departments.</span>
                </Field>

                <Field label="Name">
                  <input name="name" required maxLength={128} defaultValue={initial?.name || ''} className={inputClass} />
                </Field>

                <Field label="Status">
                  <Select name="status" defaultValue={initial?.status || 'active'} disabled={isDefault}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="active">Active</SelectItem>
                      <SelectItem value="disabled">Disabled</SelectItem>
                      <SelectItem value="archived">Archived</SelectItem>
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    {isDefault ? 'The system default department always remains active.' : 'Only active departments can receive transferred tickets.'}
                  </span>
                </Field>

                <Field label="Type">
                  <Select name="type" defaultValue={initial?.type || 'public'} disabled={isDefault}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="public">Public</SelectItem>
                      <SelectItem value="private">Private (internal)</SelectItem>
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    {isDefault ? 'The system default department is always public.' : 'Private departments hide their signature and assignments in the client portal.'}
                  </span>
                </Field>

                <Field label="SLA">
                  <Select name="slaId" defaultValue={initial?.slaId || '0'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.slas} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Schedule">
                  <Select name="scheduleId" defaultValue={initial?.scheduleId || '0'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.schedules} none="SLA's default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Manager">
                  <Select name="managerId" defaultValue={initial?.managerId || '0'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.staff} none="None" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Ticket assignment">
                  <Select name="assignment" defaultValue={initial?.assignment || 'all'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">All agents</SelectItem>
                      <SelectItem value="members">Department members</SelectItem>
                      <SelectItem value="primary">Primary members</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Claim on response">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input name="disableAutoClaim" type="checkbox" defaultChecked={initial?.disableAutoClaim} className="mt-0.5 h-4 w-4" />
                    <span><strong>Disable</strong> auto-claim when an agent responds</span>
                  </label>
                </Field>

                <Field label="Reopen auto assignment">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input name="disableReopenAutoAssign" type="checkbox" defaultChecked={initial?.disableReopenAutoAssign} className="mt-0.5 h-4 w-4" />
                    <span><strong>Disable</strong> auto-assignment when a ticket is reopened</span>
                  </label>
                </Field>
              </Section>

              <Section title="Outgoing email settings" description="Used when agents post replies to tickets routed to this department.">
                <Field label="Outgoing email">
                  <Select name="emailId" defaultValue={initial?.emailId || '0'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.emails} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Template set">
                  <Select name="templateId" defaultValue={initial?.templateId || '0'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.templates} none="System default" />
                    </SelectContent>
                  </Select>
                </Field>
              </Section>

              <Section title="Auto responder settings" description="Override the global autoresponder settings for this department.">
                <Field label="New ticket">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input name="disableTicketAutoResponse" type="checkbox" defaultChecked={initial ? !initial.ticketAutoResponse : false} className="mt-0.5 h-4 w-4" />
                    <span><strong>Disable</strong> the new-ticket auto-response for this department</span>
                  </label>
                </Field>

                <Field label="New message">
                  <label className="flex items-start gap-2 text-sm font-normal">
                    <input name="disableMessageAutoResponse" type="checkbox" defaultChecked={initial ? !initial.messageAutoResponse : false} className="mt-0.5 h-4 w-4" />
                    <span><strong>Disable</strong> the new-message auto-response for this department</span>
                  </label>
                </Field>

                <Field label="Auto-response email">
                  <Select name="autoresponderEmailId" defaultValue={initial?.autoresponderEmailId || '0'}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <OptionList items={options.emails} none="Department email" />
                    </SelectContent>
                  </Select>
                </Field>
              </Section>

              <Section title="Alerts and notices" description="Choose who receives alerts and notices for tickets routed to this department.">
                <Field label="Recipients">
                  <Select name="alertRecipients" defaultValue={String(initial?.alertRecipients ?? 1)}>
                    <SelectTrigger className={selectClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="2">No one (disable alerts and notices)</SelectItem>
                      <SelectItem value="3">Admin email only</SelectItem>
                      <SelectItem value="0">Department members only</SelectItem>
                      <SelectItem value="1">Department and extended access members</SelectItem>
                    </SelectContent>
                  </Select>
                </Field>
              </Section>

              <Section title="Department signature" description="Shown on email replies. Private department signatures are never included.">
                <Field label="Signature" className="sm:col-span-2">
                  <textarea name="signature" rows={5} defaultValue={initial?.signature || ''} className={inputClass} />
                </Field>
              </Section>
            </div>

            <div className={tab === 'access' ? 'space-y-6' : 'hidden'}>
              <Section title="Department members" description={`Agents who are primary members${initial ? ` of ${initial.name}` : ' of this department'}. Primary members always have access.`}>
                <div className="sm:col-span-2">
                  {primaryMembers.length ? (
                    <ul className="divide-y divide-line rounded-xl border border-line">
                      {primaryMembers.map(member => (
                        <li key={member.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                          <span className="text-sm">{member.name} <span className="text-xs text-ink-400">(primary)</span></span>
                          <Select
                            value={member.roleId}
                            onValueChange={value => setPrimaryMembers(list => list.map(item => item.id === member.id ? { ...item, roleId: value } : item))}
                          >
                            <SelectTrigger aria-label={`Role for ${member.name}`} className={`${selectClass} sm:w-56`}>
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <RoleOptions roles={options.roles} />
                            </SelectContent>
                          </Select>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-500">This department has no primary members. Assign an agent's primary department from the Agents page.</p>
                  )}
                </div>
              </Section>

              <Section title="Extended access members" description="Agents from other departments who can also access tickets in this department.">
                <div className="flex flex-col gap-2 sm:col-span-2 sm:flex-row sm:flex-wrap sm:items-center">
                  <Select value={addStaff || '__none__'} onValueChange={value => setAddStaff(value === '__none__' ? '' : value)}>
                    <SelectTrigger aria-label="Agent" className={`${selectClass} sm:w-56`}>
                      <SelectValue placeholder="Select agent" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Select agent</SelectItem>
                      {availableStaff.map(staff => <SelectItem key={staff.id} value={staff.id}>{staff.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                  <Select value={addRole} onValueChange={value => setAddRole(value)}>
                    <SelectTrigger aria-label="Role" className={`${selectClass} sm:w-56`}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <RoleOptions roles={options.roles} />
                    </SelectContent>
                  </Select>
                  <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={addAlerts} onChange={event => setAddAlerts(event.target.checked)} className="h-4 w-4" />
                    Alerts
                  </label>
                  <Button variant="outline" type="button" onClick={addExtendedMember} className={btnGhost} disabled={!addStaff || !addRole}>Add agent</Button>
                </div>

                <div className="sm:col-span-2">
                  {extendedMembers.length ? (
                    <ul className="divide-y divide-line rounded-xl border border-line">
                      {extendedMembers.map(member => (
                        <li key={member.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                          <span className="text-sm">{member.name}</span>
                          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                            <Select
                              value={member.roleId}
                              onValueChange={value => setExtendedMembers(list => list.map(item => item.id === member.id ? { ...item, roleId: value } : item))}
                            >
                              <SelectTrigger aria-label={`Role for ${member.name}`} className={`${selectClass} sm:w-48`}>
                                <SelectValue />
                              </SelectTrigger>
                              <SelectContent>
                                <RoleOptions roles={options.roles} />
                              </SelectContent>
                            </Select>
                            <label className="flex items-center gap-2 text-sm">
                              <input
                                type="checkbox"
                                checked={member.alerts}
                                onChange={event => setExtendedMembers(list => list.map(item => item.id === member.id ? { ...item, alerts: event.target.checked } : item))}
                                className="h-4 w-4"
                              />
                              Alerts
                            </label>
                            <Button variant="ghost" type="button" className="text-sm text-rose-600" onClick={() => setExtendedMembers(list => list.filter(item => item.id !== member.id))}>
                              Remove
                            </Button>
                          </div>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="text-sm text-ink-500">No agents have extended access.</p>
                  )}
                </div>
              </Section>
            </div>

            {error ? <p role="alert" className="mt-4 rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}

            <div className="mt-5 flex flex-wrap justify-end gap-2 border-t border-line pt-4">
              <Button variant="outline" type="button" disabled={saving} className={btnGhost} onClick={() => setEditing(null)}>Cancel</Button>
              <Button variant="default" type="submit" disabled={saving} className={btnPrimary}>
                {saving ? 'Saving…' : editing === 'new' ? 'Create department' : 'Save changes'}
              </Button>
            </div>
          </form>
        ) : null}
      </FormModal>

      {loading ? (
        <p className="text-sm text-ink-500">Loading departments…</p>
      ) : (
        <DataTable
          rows={orderedDepartments as unknown as Record<string, unknown>[]}
          rowKey={(row) => (row as unknown as { department: ApiDepartment }).department.id}
          empty="No departments have been created. Add the first department to start routing tickets."
          columns={[
            {
              key: 'department',
              label: 'Department',
              render: (row) => {
                const { department, depth } = row as unknown as { department: ApiDepartment; depth: number }
                return departmentHeading(department, depth)
              },
            },
            {
              key: 'access',
              label: 'Access',
              render: (row) => {
                const { department } = row as unknown as { department: ApiDepartment }
                return (
                  <div className="space-y-1 text-sm text-ink-600">
                    <p>{department.primaryMembers.length} primary · {department.extendedMembers.length} extended access</p>
                    <p className="text-xs text-ink-500">Manager: {department.managerName || 'None'}</p>
                  </div>
                )
              },
            },
            {
              key: 'routing',
              label: 'Routing',
              render: (row) => {
                const { department } = row as unknown as { department: ApiDepartment }
                return (
                  <div className="space-y-1 text-xs text-ink-500">
                    <p>SLA: {department.slaName || 'System default'}</p>
                    <p>Schedule: {department.scheduleName || "SLA's default"}</p>
                  </div>
                )
              },
            },
            {
              key: 'email',
              label: 'Email',
              render: (row) => {
                const { department } = row as unknown as { department: ApiDepartment }
                return (
                  <div className="space-y-1 text-xs text-ink-500">
                    <p>Outgoing email: {department.emailName || 'System default'}</p>
                    <p>Template: {department.templateName || 'System default'}</p>
                    <p>Auto-response email: {department.autoresponderEmailName || 'Department email'}</p>
                  </div>
                )
              },
            },
            {
              key: 'actions',
              label: 'Actions',
              render: (row) => {
                const { department } = row as unknown as { department: ApiDepartment }
                return departmentActions(department)
              },
            },
          ]}
          renderCard={(row) => {
            const { department, depth } = row as unknown as { department: ApiDepartment; depth: number }
            return (
              <Card>
                <div className="flex flex-col gap-3">
                  {departmentHeading(department, depth)}
                  <p className="text-sm text-ink-600">
                    {department.primaryMembers.length} primary · {department.extendedMembers.length} extended access
                  </p>
                  <p className="text-xs text-ink-500">
                    Manager: {department.managerName || 'None'} · SLA: {department.slaName || 'System default'} · Schedule: {department.scheduleName || "SLA's default"}
                  </p>
                  <p className="text-xs text-ink-500">
                    Outgoing email: {department.emailName || 'System default'} · Template: {department.templateName || 'System default'} · Auto-response email: {department.autoresponderEmailName || 'Department email'}
                  </p>
                  {departmentActions(department)}
                </div>
              </Card>
            )
          }}
        />
      )}
    </div>
  )
}

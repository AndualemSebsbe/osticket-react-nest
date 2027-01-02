import { FormEvent, useEffect, useState } from 'react'
import { Pencil, Plus, Settings2, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, Field, inputClass } from '../../components/ui'
import { Button } from '../../components/ui/button'
import { ScrollArea } from '../../components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { useDialogs } from '../../context/DialogContext'
import {
  createApiTaskSequence,
  deleteApiTaskSequence,
  getApiTaskSettings,
  previewApiTaskNumber,
  saveApiTaskAttachmentSettings,
  saveApiTaskSettings,
  updateApiTaskSequence,
  type ApiTaskSettingsResponse,
  type ApiTaskSettingsValues,
  type ApiTicketSequence,
} from '../../lib/api'
import { saveSettings } from '../../lib/store'

type TaskSection = 'settings' | 'alerts'

const sections: Array<{ id: TaskSection; label: string }> = [
  { id: 'settings', label: 'Settings' },
  { id: 'alerts', label: 'Alerts and Notices' },
]

function messageOf(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback
}

function priorityDotColor(key: string, name: string, dbColor?: string) {
  const normalized = `${key} ${name}`.toLowerCase()
  if (normalized.includes('emergency') || normalized.includes('urgent') || normalized.includes('critical')) {
    return '#e11d48'
  }
  if (normalized.includes('high')) return '#f97316'
  if (normalized.includes('normal') || normalized.includes('medium')) return '#0284c7'
  if (normalized.includes('low')) return '#64748b'
  return dbColor || '#64748b'
}

function AlertGroup({
  title,
  description,
  active,
  onActiveChange,
  children,
}: {
  title: string
  description: string
  active: boolean
  onActiveChange: (value: boolean) => void
  children: React.ReactNode
}) {
  return (
    <div className="rounded-xl border border-line bg-paper p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-semibold text-ink-800">{title}</h3>
          <p className="text-xs text-ink-500">{description}</p>
        </div>
        <div className="flex items-center gap-4 text-sm">
          <label className="flex items-center gap-1.5 font-normal">
            <input type="radio" checked={active} onChange={() => onActiveChange(true)} />
            Enable
          </label>
          <label className="flex items-center gap-1.5 font-normal">
            <input type="radio" checked={!active} onChange={() => onActiveChange(false)} />
            Disable
          </label>
        </div>
      </div>
      <div className={`mt-3 grid gap-2 sm:grid-cols-2 ${active ? '' : 'opacity-60'}`}>
        {children}
      </div>
    </div>
  )
}

export function AdminTaskSettings() {
  const { confirm, success, error: showError } = useDialogs()
  const [data, setData] = useState<ApiTaskSettingsResponse | null>(null)
  const [values, setValues] = useState<ApiTaskSettingsValues | null>(null)
  const [section, setSection] = useState<TaskSection>('settings')
  const [previewExample, setPreviewExample] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  // Sequence manager modal state
  const [sequencesOpen, setSequencesOpen] = useState(false)
  const [editingSeq, setEditingSeq] = useState<ApiTicketSequence | 'new' | null>(null)
  const [seqName, setSeqName] = useState('')
  const [seqNext, setSeqNext] = useState('1')
  const [seqIncrement, setSeqIncrement] = useState('1')
  const [seqPadding, setSeqPadding] = useState('0')
  const [seqSaving, setSeqSaving] = useState(false)

  // Attachment config modal state
  const [attachmentsOpen, setAttachmentsOpen] = useState(false)
  const [attEnabled, setAttEnabled] = useState(true)
  const [attMaxSize, setAttMaxSize] = useState(2097152)
  const [attMaxUploads, setAttMaxUploads] = useState(5)
  const [attExtensions, setAttExtensions] = useState('')
  const [attMimeTypes, setAttMimeTypes] = useState('')
  const [attSaving, setAttSaving] = useState(false)

  async function load(showSpinner = true) {
    if (showSpinner) setLoading(true)
    try {
      const result = await getApiTaskSettings()
      setData(result)
      setValues(result.values)
      setPreviewExample(result.previewExample)
      if (result.attachmentField) {
        setAttEnabled(result.attachmentField.attachmentsEnabled)
        setAttMaxSize(result.attachmentField.maxFileSize)
        setAttMaxUploads(result.attachmentField.maxUploads)
        setAttExtensions(result.attachmentField.extensions)
        setAttMimeTypes(result.attachmentField.mimeTypes)
      }
      setError('')
    } catch (err) {
      const msg = messageOf(err, 'Could not load task settings.')
      setError(msg)
      void showError({ title: 'Unable to Load Task Settings', description: msg })
    } finally {
      if (showSpinner) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Live preview of task number format + sequence
  useEffect(() => {
    if (!values || !data) return
    const timer = window.setTimeout(() => {
      void previewApiTaskNumber(values.taskNumberFormat, values.taskSequenceId)
        .then((res) => setPreviewExample(res.example))
        .catch(() => {})
    }, 180)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values?.taskNumberFormat, values?.taskSequenceId])

  function setValue<K extends keyof ApiTaskSettingsValues>(key: K, value: ApiTaskSettingsValues[K]) {
    setValues((current) => (current ? { ...current, [key]: value } : current))
  }

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!values || !data) return

    const fmt = values.taskNumberFormat.trim()
    if (!fmt || !/(?<!\\)#/.test(fmt)) {
      const msg = 'Default Task Number Format must include at least one "#" placeholder for digits (e.g. ######).'
      setError(msg)
      void showError({ title: 'Invalid Task Number Format', description: msg })
      return
    }

    if (
      values.taskAlertActive &&
      !values.taskAlertAdmin &&
      !values.taskAlertDeptManager &&
      !values.taskAlertDeptMembers
    ) {
      const msg = 'Select at least one recipient for New Task Alert.'
      setError(msg)
      void showError({ title: 'Missing Alert Recipients', description: msg })
      return
    }
    if (
      values.taskActivityAlertActive &&
      !values.taskActivityAlertLaststaff &&
      !values.taskActivityAlertAssigned &&
      !values.taskActivityAlertDeptManager
    ) {
      const msg = 'Select at least one recipient for New Activity Alert.'
      setError(msg)
      void showError({ title: 'Missing Alert Recipients', description: msg })
      return
    }
    if (
      values.taskAssignmentAlertActive &&
      !values.taskAssignmentAlertStaff &&
      !values.taskAssignmentAlertTeamLead &&
      !values.taskAssignmentAlertTeamMembers
    ) {
      const msg = 'Select at least one recipient for Task Assignment Alert.'
      setError(msg)
      void showError({ title: 'Missing Alert Recipients', description: msg })
      return
    }
    if (
      values.taskTransferAlertActive &&
      !values.taskTransferAlertAssigned &&
      !values.taskTransferAlertDeptManager &&
      !values.taskTransferAlertDeptMembers
    ) {
      const msg = 'Select at least one recipient for Task Transfer Alert.'
      setError(msg)
      void showError({ title: 'Missing Alert Recipients', description: msg })
      return
    }
    if (
      values.taskOverdueAlertActive &&
      !values.taskOverdueAlertAssigned &&
      !values.taskOverdueAlertDeptManager &&
      !values.taskOverdueAlertDeptMembers
    ) {
      const msg = 'Select at least one recipient for Overdue Task Alert.'
      setError(msg)
      void showError({ title: 'Missing Alert Recipients', description: msg })
      return
    }

    setSaving(true)
    setError('')
    try {
      const result = await saveApiTaskSettings(values)
      setData(result)
      setValues(result.values)
      setPreviewExample(result.previewExample)
      saveSettings({ tasksEnabled: result.values.tasksEnabled })
      void success({
        title: 'Task Settings Saved',
        description: 'Your task settings and options have been saved.',
      })
    } catch (err) {
      const msg = messageOf(err, 'Could not save task settings.')
      setError(msg)
      void showError({ title: 'Unable to Save Task Settings', description: msg })
    } finally {
      setSaving(false)
    }
  }

  function openNewSequence() {
    setEditingSeq('new')
    setSeqName('')
    setSeqNext('1')
    setSeqIncrement('1')
    setSeqPadding('0')
  }

  function openEditSequence(seq: ApiTicketSequence) {
    setEditingSeq(seq)
    setSeqName(seq.name)
    setSeqNext(seq.next)
    setSeqIncrement(String(seq.increment))
    setSeqPadding(seq.padding || '0')
  }

  async function saveSequence(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editingSeq) return
    setSeqSaving(true)
    setError('')
    try {
      const payload = {
        name: seqName.trim(),
        next: Number(seqNext),
        increment: Number(seqIncrement),
        padding: (seqPadding || '0').slice(0, 1),
      }
      if (editingSeq === 'new') {
        await createApiTaskSequence(payload)
      } else {
        await updateApiTaskSequence(editingSeq.id, payload)
      }
      setEditingSeq(null)
      await load(false)
      void success({
        title: editingSeq === 'new' ? 'Sequence Created' : 'Sequence Updated',
        description: `Task number sequence "${payload.name}" saved.`,
      })
    } catch (err) {
      void showError({
        title: 'Unable to Save Sequence',
        description: messageOf(err, 'Could not save sequence.'),
      })
    } finally {
      setSeqSaving(false)
    }
  }

  async function removeSequence(seq: ApiTicketSequence) {
    const ok = await confirm({
      title: 'Delete sequence',
      description: `Delete sequence "${seq.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
    })
    if (!ok) return
    try {
      await deleteApiTaskSequence(seq.id)
      await load(false)
      void success({
        title: 'Sequence Deleted',
        description: `Sequence "${seq.name}" has been deleted.`,
      })
    } catch (err) {
      void showError({
        title: 'Unable to Delete Sequence',
        description: messageOf(err, 'Could not delete sequence.'),
      })
    }
  }

  async function saveAttachments(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setAttSaving(true)
    try {
      const res = await saveApiTaskAttachmentSettings({
        attachmentsEnabled: attEnabled,
        maxFileSize: attMaxSize,
        maxUploads: Number(attMaxUploads),
        extensions: attExtensions,
        mimeTypes: attMimeTypes,
      })
      setData((current) => (current ? { ...current, attachmentField: res.attachmentField } : current))
      setAttachmentsOpen(false)
      void success({
        title: 'Attachment Settings Saved',
        description: 'Task attachment rules have been updated.',
      })
    } catch (err) {
      void showError({
        title: 'Unable to Save Attachment Settings',
        description: messageOf(err, 'Could not save attachment settings.'),
      })
    } finally {
      setAttSaving(false)
    }
  }

  if (loading) {
    return (
      <Card>
        <p className="py-10 text-center text-sm text-ink-600">Loading task settings...</p>
      </Card>
    )
  }

  if (!data || !values) {
    return (
      <Card>
        <div className="space-y-3 py-6 text-center">
          <p className="text-sm text-rose-600">{error || 'Task settings could not be loaded.'}</p>
          <Button variant="outline" type="button" className={btnGhost} onClick={() => void load()}>
            Try again
          </Button>
        </div>
      </Card>
    )
  }

  return (
    <>
      <Card>
        <form onSubmit={onSave} noValidate className="space-y-5">
          <ScrollArea orientation="horizontal" className="-mx-1" viewportClassName="px-1 pb-1">
            <div className="flex gap-2">
              {sections.map((item) => (
                <Button
                  variant="ghost"
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`shrink-0 rounded-full px-3 py-1.5 text-sm ${
                    section === item.id ? 'bg-brand-600 text-white' : 'bg-paper text-ink-700 ring-1 ring-line'
                  }`}
                >
                  {item.label}
                </Button>
              ))}
            </div>
          </ScrollArea>

          {section === 'settings' ? (
            <div className="space-y-6">
              <div>
                <h2 className="text-base font-semibold text-ink-800">Task Settings and Options</h2>
                <p className="mt-1 text-sm text-ink-600">
                  Global default task settings, numbering rules, attachment options, and availability stored in ost_config.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Enable Tasks" className="sm:col-span-2">
                  <label className="flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-normal">
                    <input
                      type="checkbox"
                      checked={values.tasksEnabled}
                      onChange={(event) => setValue('tasksEnabled', event.target.checked)}
                    />
                    Enable internal tasks for agents and linked ticket workflows.
                  </label>
                </Field>

                <Field label="Default Task Number Format">
                  <input
                    required
                    maxLength={32}
                    value={values.taskNumberFormat}
                    onChange={(event) => setValue('taskNumberFormat', event.target.value)}
                    placeholder="######"
                    className={inputClass}
                  />
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Use <code className="rounded bg-paper px-1 py-0.5">#</code> where digits should be placed. Example:{' '}
                    <strong className="font-mono text-ink-700">{previewExample || '—'}</strong>
                  </span>
                </Field>

                <Field label="Default Task Number Sequence">
                  <div className="flex gap-2">
                    <Select
                      value={values.taskSequenceId}
                      onValueChange={(value) => setValue('taskSequenceId', value)}
                    >
                      <SelectTrigger className={inputClass}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="0">— Random —</SelectItem>
                        {data.sequences.map((seq) => (
                          <SelectItem key={seq.id} value={seq.id}>
                            {seq.name} (next: {seq.next})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button
                      variant="outline"
                      type="button"
                      className="shrink-0 gap-1.5"
                      onClick={() => setSequencesOpen(true)}
                    >
                      <Settings2 className="h-4 w-4" />
                      Manage
                    </Button>
                  </div>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Choose Random or a sequential counter from ost_sequence.
                  </span>
                </Field>

                <Field label="Default Priority">
                  <Select
                    value={values.defaultTaskPriorityId}
                    onValueChange={(value) => setValue('defaultTaskPriorityId', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {data.priorities.map((p) => (
                        <SelectItem key={p.id} value={p.id}>
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="inline-block h-2.5 w-2.5 rounded-full"
                              style={{ backgroundColor: priorityDotColor(p.key, p.name, p.color) }}
                            />
                            {p.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>

                <Field label="Task Attachment Settings">
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm font-normal">
                    <span className="text-ink-600">
                      {data.attachmentField?.attachmentsEnabled
                        ? `Up to ${data.attachmentField.maxUploads} files · ${Math.round(data.attachmentField.maxFileSize / 1024)} KB`
                        : 'Attachments disabled'}
                    </span>
                    <Button
                      variant="outline"
                      type="button"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => setAttachmentsOpen(true)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Config
                    </Button>
                  </div>
                </Field>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-semibold text-ink-800">Alerts &amp; Notices</h2>
                <p className="mt-1 text-sm text-ink-600">
                  Configure automated notifications sent to agents throughout a task&apos;s lifecycle.
                </p>
              </div>

              <AlertGroup
                title="New Task Alert"
                description="Alert sent out to Agents when a new task is created."
                active={values.taskAlertActive}
                onActiveChange={(checked) => setValue('taskAlertActive', checked)}
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskAlertAdmin}
                    onChange={(e) => setValue('taskAlertAdmin', e.target.checked)}
                  />
                  Admin Email {data.adminEmail ? `(${data.adminEmail})` : ''}
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskAlertDeptManager}
                    onChange={(e) => setValue('taskAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskAlertDeptMembers}
                    onChange={(e) => setValue('taskAlertDeptMembers', e.target.checked)}
                  />
                  Department Members
                </label>
              </AlertGroup>

              <AlertGroup
                title="New Activity Alert"
                description="Alert sent out to Agents when a new message or note is added to an existing task."
                active={values.taskActivityAlertActive}
                onActiveChange={(checked) => setValue('taskActivityAlertActive', checked)}
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskActivityAlertLaststaff}
                    onChange={(e) => setValue('taskActivityAlertLaststaff', e.target.checked)}
                  />
                  Last Respondent
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskActivityAlertAssigned}
                    onChange={(e) => setValue('taskActivityAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskActivityAlertDeptManager}
                    onChange={(e) => setValue('taskActivityAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
              </AlertGroup>

              <AlertGroup
                title="Task Assignment Alert"
                description="Alert sent out to Agents when a task is assigned or reassigned."
                active={values.taskAssignmentAlertActive}
                onActiveChange={(checked) => setValue('taskAssignmentAlertActive', checked)}
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskAssignmentAlertStaff}
                    onChange={(e) => setValue('taskAssignmentAlertStaff', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskAssignmentAlertTeamLead}
                    onChange={(e) => setValue('taskAssignmentAlertTeamLead', e.target.checked)}
                  />
                  Team Lead
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskAssignmentAlertTeamMembers}
                    onChange={(e) => setValue('taskAssignmentAlertTeamMembers', e.target.checked)}
                  />
                  Team Members
                </label>
              </AlertGroup>

              <AlertGroup
                title="Task Transfer Alert"
                description="Alert sent out to Agents when a task is transferred to another department."
                active={values.taskTransferAlertActive}
                onActiveChange={(checked) => setValue('taskTransferAlertActive', checked)}
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskTransferAlertAssigned}
                    onChange={(e) => setValue('taskTransferAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskTransferAlertDeptManager}
                    onChange={(e) => setValue('taskTransferAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskTransferAlertDeptMembers}
                    onChange={(e) => setValue('taskTransferAlertDeptMembers', e.target.checked)}
                  />
                  Department Members
                </label>
              </AlertGroup>

              <AlertGroup
                title="Overdue Task Alert"
                description="Alert sent out when a task becomes overdue past its due date."
                active={values.taskOverdueAlertActive}
                onActiveChange={(checked) => setValue('taskOverdueAlertActive', checked)}
              >
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskOverdueAlertAssigned}
                    onChange={(e) => setValue('taskOverdueAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskOverdueAlertDeptManager}
                    onChange={(e) => setValue('taskOverdueAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={values.taskOverdueAlertDeptMembers}
                    onChange={(e) => setValue('taskOverdueAlertDeptMembers', e.target.checked)}
                  />
                  Department Members
                </label>
              </AlertGroup>
            </div>
          )}

          <div className="flex justify-end border-t border-line pt-4">
            <Button type="submit" disabled={saving} className={btnPrimary}>
              {saving ? 'Saving...' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </Card>

      <FormModal
        open={sequencesOpen}
        onOpenChange={(open) => {
          if (!open) {
            setSequencesOpen(false)
            setEditingSeq(null)
          }
        }}
        title="Manage Task Number Sequences"
        description="Sequences stored in ost_sequence"
        size="lg"
      >
        {editingSeq ? (
          <form onSubmit={saveSequence} className="space-y-4">
            <Field label="Name">
              <input
                required
                maxLength={64}
                value={seqName}
                onChange={(e) => setSeqName(e.target.value)}
                placeholder="e.g. Task Sequence"
                className={inputClass}
              />
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="Next Value">
                <input
                  type="number"
                  min={1}
                  required
                  value={seqNext}
                  onChange={(e) => setSeqNext(e.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field label="Increment">
                <input
                  type="number"
                  min={1}
                  max={1000}
                  required
                  value={seqIncrement}
                  onChange={(e) => setSeqIncrement(e.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field label="Padding Char">
                <input
                  maxLength={1}
                  value={seqPadding}
                  onChange={(e) => setSeqPadding(e.target.value)}
                  className={inputClass}
                />
              </Field>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setEditingSeq(null)}>
                Back
              </Button>
              <Button type="submit" disabled={seqSaving} className={btnPrimary}>
                {seqSaving ? 'Saving...' : 'Save Sequence'}
              </Button>
            </div>
          </form>
        ) : (
          <div className="space-y-4">
            <div className="flex justify-end">
              <Button type="button" size="sm" className={btnPrimary} onClick={openNewSequence}>
                <Plus className="mr-1.5 h-4 w-4" />
                Add New Sequence
              </Button>
            </div>
            <div className="divide-y divide-line rounded-xl border border-line">
              {data.sequences.length === 0 ? (
                <p className="p-4 text-center text-sm text-ink-500">No sequences defined.</p>
              ) : (
                data.sequences.map((seq) => (
                  <div key={seq.id} className="flex items-center justify-between gap-3 px-4 py-3 text-sm">
                    <div>
                      <p className="font-medium text-ink-800">{seq.name}</p>
                      <p className="text-xs text-ink-500">
                        Next: {seq.next} · Increment: {seq.increment} · Pad: &ldquo;{seq.padding}&rdquo;
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <Button type="button" variant="ghost" size="sm" onClick={() => openEditSequence(seq)}>
                        <Pencil className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-rose-600 hover:text-rose-700"
                        onClick={() => void removeSequence(seq)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </FormModal>

      <FormModal
        open={attachmentsOpen}
        onOpenChange={(open) => {
          if (!open) setAttachmentsOpen(false)
        }}
        title="Task Attachment Settings"
        description="Configure file uploads for task descriptions and replies"
      >
        <form onSubmit={saveAttachments} className="space-y-4">
          <Field label="Attachments">
            <label className="flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2 text-sm font-normal">
              <input
                type="checkbox"
                checked={attEnabled}
                onChange={(e) => setAttEnabled(e.target.checked)}
              />
              Allow file attachments on tasks and task messages
            </label>
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Maximum File Size">
              <Select value={String(attMaxSize)} onValueChange={(v) => setAttMaxSize(Number(v))}>
                <SelectTrigger className={inputClass}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {data.options.attachmentFileSizes.map((s) => (
                    <SelectItem key={s.value} value={String(s.value)}>
                      {s.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Max Files per Task">
              <input
                type="number"
                min={1}
                max={20}
                required
                value={attMaxUploads}
                onChange={(e) => setAttMaxUploads(Number(e.target.value))}
                className={inputClass}
              />
            </Field>
          </div>

          <Field label="Allowed File Extensions">
            <input
              value={attExtensions}
              onChange={(e) => setAttExtensions(e.target.value)}
              placeholder="e.g. .pdf, .png, .jpg, .docx (blank for default safe list)"
              className={inputClass}
            />
          </Field>

          <Field label="Additional MIME Types">
            <input
              value={attMimeTypes}
              onChange={(e) => setAttMimeTypes(e.target.value)}
              placeholder="Optional comma-separated MIME types"
              className={inputClass}
            />
          </Field>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="outline" onClick={() => setAttachmentsOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={attSaving} className={btnPrimary}>
              {attSaving ? 'Saving...' : 'Save Settings'}
            </Button>
          </div>
        </form>
      </FormModal>
    </>
  )
}

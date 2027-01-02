import { FormEvent, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Pencil, Plus, Settings2, Trash2 } from 'lucide-react'
import { FormModal } from '../../components/FormModal'
import { btnGhost, btnPrimary, Card, Field, inputClass } from '../../components/ui'
import { Button } from '../../components/ui/button'
import { ScrollArea } from '../../components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../components/ui/select'
import { useDialogs } from '../../context/DialogContext'
import {
  createApiTicketSequence,
  deleteApiTicketSequence,
  getApiTicketSettings,
  previewApiTicketNumber,
  purgeApiTicketExpiredLocks,
  saveApiTicketAttachmentSettings,
  saveApiTicketSettings,
  updateApiTicketSequence,
  type ApiTicketSequence,
  type ApiTicketSettingsResponse,
  type ApiTicketSettingsValues,
} from '../../lib/api'
import { formatDate } from '../../lib/format'
import { saveSettings } from '../../lib/store'

type TicketSection = 'settings' | 'autoresp' | 'alerts' | 'queues'

const sections: Array<{ id: TicketSection; label: string }> = [
  { id: 'settings', label: 'Settings' },
  { id: 'autoresp', label: 'Autoresponder' },
  { id: 'alerts', label: 'Alerts and Notices' },
  { id: 'queues', label: 'Queues' },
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

export function AdminTicketSettings() {
  const { confirm, success, error: showError } = useDialogs()
  const [data, setData] = useState<ApiTicketSettingsResponse | null>(null)
  const [values, setValues] = useState<ApiTicketSettingsValues | null>(null)
  const [section, setSection] = useState<TicketSection>('settings')
  const [previewExample, setPreviewExample] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [busy, setBusy] = useState('')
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
      const result = await getApiTicketSettings()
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
      setError(messageOf(err, 'Could not load ticket settings.'))
    } finally {
      if (showSpinner) setLoading(false)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  // Live preview of ticket number format + sequence
  useEffect(() => {
    if (!values || !data) return
    const timer = window.setTimeout(() => {
      void previewApiTicketNumber(values.ticketNumberFormat, values.ticketSequenceId)
        .then((res) => setPreviewExample(res.example))
        .catch(() => {})
    }, 180)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [values?.ticketNumberFormat, values?.ticketSequenceId])

  const openStatuses = useMemo(
    () => (data?.statuses || []).filter((s) => s.state === 'open'),
    [data],
  )

  function setValue<K extends keyof ApiTicketSettingsValues>(key: K, value: ApiTicketSettingsValues[K]) {
    setValues((current) => (current ? { ...current, [key]: value } : current))
  }

  async function onSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!values || !data) return

    const fmt = values.ticketNumberFormat.trim()
    if (!fmt || !fmt.includes('#')) {
      const msg = 'Default Ticket Number Format must include at least one "#" placeholder for digits (e.g. ######).'
      setError(msg)
      void showError({ title: 'Invalid Ticket Number Format', description: msg })
      return
    }
    if (!Number.isInteger(values.maxOpenTickets) || values.maxOpenTickets < 0) {
      const msg = 'Maximum Open Tickets must be 0 (unlimited) or a positive whole number.'
      setError(msg)
      void showError({ title: 'Invalid Maximum Open Tickets', description: msg })
      return
    }

    setSaving(true)
    setError('')
    try {
      const result = await saveApiTicketSettings(values)
      setData(result)
      setValues(result.values)
      setPreviewExample(result.previewExample)

      const matchedPriority = result.priorities.find((p) => p.id === result.values.defaultPriorityId)
      saveSettings({
        maxOpenTickets: result.values.maxOpenTickets,
        autolock: result.values.ticketLock !== 0,
        allowClientReopen: result.values.allowClientReopen,
        autorespNewTicket: result.values.ticketAutoresponder,
        autorespMessageActivity: result.values.messageAutoresponder,
        alertNewTicket: result.values.ticketAlertActive,
        alertMessageActivity: result.values.messageAlertActive,
        alertAssignment: result.values.assignedAlertActive,
        ...(matchedPriority && ['low', 'normal', 'high', 'emergency'].includes(matchedPriority.key.toLowerCase())
          ? { defaultPriority: matchedPriority.key.toLowerCase() as 'low' | 'normal' | 'high' | 'emergency' }
          : {}),
      })

      void success({
        title: 'Ticket Settings Saved',
        description: 'Your ticket settings have been saved.',
      })
    } catch (err) {
      const msg = messageOf(err, 'Could not save ticket settings.')
      setError(msg)
      void showError({ title: 'Unable to Save Ticket Settings', description: msg })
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
        await createApiTicketSequence(payload)
      } else {
        await updateApiTicketSequence(editingSeq.id, payload)
      }
      setEditingSeq(null)
      await load(false)
      void success({
        title: editingSeq === 'new' ? 'Sequence Created' : 'Sequence Updated',
        description: `Ticket number sequence "${payload.name}" saved.`,
      })
    } catch (err) {
      const msg = messageOf(err, 'Could not save sequence.')
      void showError({ title: 'Unable to Save Sequence', description: msg })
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
      await deleteApiTicketSequence(seq.id)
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
      const res = await saveApiTicketAttachmentSettings({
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
        description: 'Ticket message attachment rules have been updated.',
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

  async function handlePurgeLocks() {
    const ok = await confirm({
      title: 'Purge expired locks',
      description: 'Delete all expired ticket and task locks from ost_lock? Active locks will not be affected.',
      confirmLabel: 'Purge',
    })
    if (!ok) return
    setBusy('locks')
    try {
      const res = await purgeApiTicketExpiredLocks()
      void success({
        title: 'Expired Locks Purged',
        description: `${res.deleted} expired lock${res.deleted === 1 ? '' : 's'} removed from ost_lock.`,
      })
      await load(false)
    } catch (err) {
      void showError({
        title: 'Unable to Purge Locks',
        description: messageOf(err, 'Could not purge expired locks.'),
      })
    } finally {
      setBusy('')
    }
  }

  if (loading) {
    return (
      <Card>
        <p className="py-10 text-center text-sm text-ink-600">Loading ticket settings...</p>
      </Card>
    )
  }

  if (!data || !values) {
    return (
      <Card>
        <div className="space-y-3 py-6 text-center">
          <p className="text-sm text-rose-600">{error || 'Ticket settings could not be loaded.'}</p>
          <Button variant="outline" type="button" className={btnGhost} onClick={() => void load()}>Try again</Button>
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

          {error ? (
            <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">
              {error}
            </p>
          ) : null}

          {section === 'settings' ? (
            <div className="space-y-6">
              <div>
                <h2 className="text-base font-semibold text-ink-800">Ticket Settings and Options</h2>
                <p className="mt-1 text-sm text-ink-600">
                  System-wide default ticket settings, numbering rules, locking semantics, and collaboration options stored in ost_config.
                </p>
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Default Ticket Number Format">
                  <input
                    required
                    maxLength={32}
                    value={values.ticketNumberFormat}
                    onChange={(event) => setValue('ticketNumberFormat', event.target.value)}
                    placeholder="######"
                    className={inputClass}
                  />
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Use <code className="rounded bg-paper px-1 py-0.5">#</code> for digits. Example:{' '}
                    <strong className="font-mono text-ink-700">{previewExample || '—'}</strong>
                  </span>
                </Field>

                <Field label="Default Ticket Number Sequence">
                  <div className="flex gap-2">
                    <Select
                      value={values.ticketSequenceId}
                      onValueChange={(value) => setValue('ticketSequenceId', value)}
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

                <Field label="Top-Level Ticket Counts">
                  <label className="flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-normal">
                    <input
                      type="checkbox"
                      checked={values.queueBucketCounts}
                      onChange={(event) => setValue('queueBucketCounts', event.target.checked)}
                    />
                    Enable ticket counts for top-level queues.
                  </label>
                </Field>

                <Field label="Default Status">
                  <Select
                    value={values.defaultTicketStatusId}
                    onValueChange={(value) => setValue('defaultTicketStatusId', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(openStatuses.length ? openStatuses : data.statuses).map((status) => (
                        <SelectItem key={status.id} value={status.id}>
                          {status.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Initial open status from ost_ticket_status for newly created tickets.
                  </span>
                </Field>

                <Field label="Default Priority">
                  <Select
                    value={values.defaultPriorityId}
                    onValueChange={(value) => setValue('defaultPriorityId', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {data.priorities.map((priority) => (
                        <SelectItem key={priority.id} value={priority.id}>
                          <span className="inline-flex items-center gap-2">
                            <span
                              className="inline-block h-2.5 w-2.5 shrink-0 rounded-full"
                              style={{ backgroundColor: priorityDotColor(priority.key, priority.name, priority.color) }}
                            />
                            {priority.name}
                          </span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Fallback priority from ost_ticket_priority when not set by help topic or department.
                  </span>
                </Field>

                <Field label="Default SLA">
                  <Select
                    value={values.defaultSlaId}
                    onValueChange={(value) => setValue('defaultSlaId', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">— None —</SelectItem>
                      {data.slas.map((sla) => (
                        <SelectItem key={sla.id} value={sla.id}>
                          {sla.name} ({sla.graceHours}h)
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Default Service Level Agreement from ost_sla.
                  </span>
                </Field>

                <Field label="Default Help Topic">
                  <Select
                    value={values.defaultHelpTopic}
                    onValueChange={(value) => setValue('defaultHelpTopic', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">— None —</SelectItem>
                      {data.helpTopics.map((topic) => (
                        <SelectItem key={topic.id} value={topic.id}>
                          {topic.name}{topic.active ? '' : ' (disabled)'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Pre-selected topic for new tickets without one specified.
                  </span>
                </Field>

                <Field label="Lock Semantics">
                  <Select
                    disabled={data.autolockMinutes === 0}
                    value={String(values.ticketLock)}
                    onValueChange={(value) => setValue('ticketLock', Number(value))}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {data.options.lockModes.map((mode) => (
                        <SelectItem key={mode.value} value={String(mode.value)}>
                          {mode.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    {data.autolockMinutes === 0
                      ? 'Collision Avoidance Duration is 0 in System Settings (locking disabled).'
                      : `Agent collision avoidance locks expire after ${data.autolockMinutes} minute(s) of inactivity.`}
                  </span>
                </Field>

                <Field label="Default Ticket Queue">
                  <Select
                    value={values.defaultTicketQueue}
                    onValueChange={(value) => setValue('defaultTicketQueue', value)}
                  >
                    <SelectTrigger className={inputClass}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="0">— Default —</SelectItem>
                      {data.queues.map((queue) => (
                        <SelectItem key={queue.id} value={queue.id}>
                          {queue.fullName}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Default landing queue when agents open the Tickets workspace.
                  </span>
                </Field>

                <Field label="Maximum Open Tickets">
                  <input
                    type="number"
                    min="0"
                    max="100000"
                    step="1"
                    value={values.maxOpenTickets}
                    onChange={(event) => setValue('maxOpenTickets', Number(event.target.value))}
                    className={inputClass}
                  />
                  <span className="mt-1 block text-xs font-normal text-ink-500">
                    Maximum open tickets allowed per end user. Enter 0 for unlimited.
                  </span>
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.autoClaimTickets}
                    onChange={(event) => setValue('autoClaimTickets', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">Claim on Response</span>
                    <span className="text-xs text-ink-500">Automatically assign unassigned tickets to the responding agent.</span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.allowClientReopen}
                    onChange={(event) => setValue('allowClientReopen', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">Allow Clients to Reopen Closed Tickets</span>
                    <span className="text-xs text-ink-500">Let end users reopen a resolved or closed ticket by posting a reply.</span>
                  </span>
                </label>
              </div>

              <div className="rounded-xl border border-line bg-paper p-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-semibold text-ink-800">Ticket Attachment Settings</h3>
                    <p className="mt-0.5 text-xs text-ink-500">
                      Size and maximum uploads setting mainly apply to web tickets (stored on the ticket message field in ost_form_field).
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    type="button"
                    className="gap-1.5"
                    onClick={() => setAttachmentsOpen(true)}
                  >
                    <Settings2 className="h-4 w-4" />
                    Config
                  </Button>
                </div>
                {data.attachmentField ? (
                  <p className="mt-2 text-xs text-ink-600">
                    Status: <strong>{data.attachmentField.attachmentsEnabled ? 'Enabled' : 'Disabled'}</strong> · Max file size:{' '}
                    <strong>
                      {data.options.attachmentFileSizes.find((s) => s.value === data.attachmentField?.maxFileSize)?.label ||
                        `${Math.round(data.attachmentField.maxFileSize / 1024)} KB`}
                    </strong>{' '}
                    · Max uploads per message: <strong>{data.attachmentField.maxUploads}</strong>
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-ink-500">No ticket message form field found.</p>
                )}
              </div>
            </div>
          ) : null}

          {section === 'autoresp' ? (
            <div className="space-y-6">
              <div>
                <h2 className="text-base font-semibold text-ink-800">Autoresponder</h2>
                <p className="mt-1 text-sm text-ink-600">
                  Global settings — can be disabled at department, help topic, or email level.
                </p>
              </div>
              <div className="grid gap-3">
                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-3 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.ticketAutoresponder}
                    onChange={(event) => setValue('ticketAutoresponder', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">New Ticket — Ticket Owner</span>
                    <span className="text-xs text-ink-500">Send an autoresponse to the ticket owner when a new ticket is created.</span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-3 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.ticketNoticeActive}
                    onChange={(event) => setValue('ticketNoticeActive', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">New Ticket by Agent — Ticket Owner</span>
                    <span className="text-xs text-ink-500">Send a notice to the ticket owner when an agent opens a ticket on their behalf.</span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-3 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.messageAutoresponder}
                    onChange={(event) => setValue('messageAutoresponder', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">New Message — Submitter</span>
                    <span className="text-xs text-ink-500">Send receipt confirmation to the submitter when a new message is appended.</span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-3 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.messageAutoresponderCollabs}
                    onChange={(event) => setValue('messageAutoresponderCollabs', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">New Message — Participants</span>
                    <span className="text-xs text-ink-500">Send new activity notices to collaborators on the ticket thread.</span>
                  </span>
                </label>

                <label className="flex items-start gap-2.5 rounded-xl border border-line bg-paper px-3 py-3 text-sm font-normal">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={values.overlimitNoticeActive}
                    onChange={(event) => setValue('overlimitNoticeActive', event.target.checked)}
                  />
                  <span>
                    <span className="block font-medium text-ink-800">Overlimit Notice — Ticket Submitter</span>
                    <span className="text-xs text-ink-500">Notify users when they exceed the Maximum Open Tickets limit.</span>
                  </span>
                </label>
              </div>
            </div>
          ) : null}

          {section === 'alerts' ? (
            <div className="space-y-4">
              <div>
                <h2 className="text-base font-semibold text-ink-800">Alerts and Notices</h2>
                <p className="mt-1 text-sm text-ink-600">
                  Configure who receives staff email alerts when ticket events occur.
                </p>
              </div>

              <AlertGroup
                title="New Ticket Alert"
                description="Triggered when a new ticket is created."
                active={values.ticketAlertActive}
                onActiveChange={(v) => setValue('ticketAlertActive', v)}
              >
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.ticketAlertAdmin}
                    onChange={(e) => setValue('ticketAlertAdmin', e.target.checked)}
                  />
                  Admin Email {data.adminEmail ? <span className="text-xs text-ink-500">({data.adminEmail})</span> : null}
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.ticketAlertDeptManager}
                    onChange={(e) => setValue('ticketAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.ticketAlertDeptMembers}
                    onChange={(e) => setValue('ticketAlertDeptMembers', e.target.checked)}
                  />
                  Department Members
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.ticketAlertAcctManager}
                    onChange={(e) => setValue('ticketAlertAcctManager', e.target.checked)}
                  />
                  Organization Account Manager
                </label>
              </AlertGroup>

              <AlertGroup
                title="New Message Alert"
                description="Triggered when a new message from the user is appended to an existing ticket."
                active={values.messageAlertActive}
                onActiveChange={(v) => setValue('messageAlertActive', v)}
              >
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.messageAlertLaststaff}
                    onChange={(e) => setValue('messageAlertLaststaff', e.target.checked)}
                  />
                  Last Respondent
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.messageAlertAssigned}
                    onChange={(e) => setValue('messageAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.messageAlertDeptManager}
                    onChange={(e) => setValue('messageAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.messageAlertAcctManager}
                    onChange={(e) => setValue('messageAlertAcctManager', e.target.checked)}
                  />
                  Organization Account Manager
                </label>
              </AlertGroup>

              <AlertGroup
                title="New Internal Activity Alert"
                description="Triggered when an internal note or reply is added to a ticket."
                active={values.noteAlertActive}
                onActiveChange={(v) => setValue('noteAlertActive', v)}
              >
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.noteAlertLaststaff}
                    onChange={(e) => setValue('noteAlertLaststaff', e.target.checked)}
                  />
                  Last Respondent
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.noteAlertAssigned}
                    onChange={(e) => setValue('noteAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.noteAlertDeptManager}
                    onChange={(e) => setValue('noteAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
              </AlertGroup>

              <AlertGroup
                title="Ticket Assignment Alert"
                description="Triggered when a ticket is assigned to an agent or team."
                active={values.assignedAlertActive}
                onActiveChange={(v) => setValue('assignedAlertActive', v)}
              >
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.assignedAlertStaff}
                    onChange={(e) => setValue('assignedAlertStaff', e.target.checked)}
                  />
                  Assigned Agent
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.assignedAlertTeamLead}
                    onChange={(e) => setValue('assignedAlertTeamLead', e.target.checked)}
                  />
                  Team Lead
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.assignedAlertTeamMembers}
                    onChange={(e) => setValue('assignedAlertTeamMembers', e.target.checked)}
                  />
                  Team Members
                </label>
              </AlertGroup>

              <AlertGroup
                title="Ticket Transfer Alert"
                description="Triggered when a ticket is transferred between departments."
                active={values.transferAlertActive}
                onActiveChange={(v) => setValue('transferAlertActive', v)}
              >
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.transferAlertAssigned}
                    onChange={(e) => setValue('transferAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.transferAlertDeptManager}
                    onChange={(e) => setValue('transferAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.transferAlertDeptMembers}
                    onChange={(e) => setValue('transferAlertDeptMembers', e.target.checked)}
                  />
                  Department Members
                </label>
              </AlertGroup>

              <AlertGroup
                title="Overdue Ticket Alert"
                description="Triggered when a ticket passes its SLA due date without resolution."
                active={values.overdueAlertActive}
                onActiveChange={(v) => setValue('overdueAlertActive', v)}
              >
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.overdueAlertAssigned}
                    onChange={(e) => setValue('overdueAlertAssigned', e.target.checked)}
                  />
                  Assigned Agent / Team
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.overdueAlertDeptManager}
                    onChange={(e) => setValue('overdueAlertDeptManager', e.target.checked)}
                  />
                  Department Manager
                </label>
                <label className="flex items-center gap-2 text-sm font-normal">
                  <input
                    type="checkbox"
                    checked={values.overdueAlertDeptMembers}
                    onChange={(e) => setValue('overdueAlertDeptMembers', e.target.checked)}
                  />
                  Department Members
                </label>
              </AlertGroup>

              <div className="rounded-xl border border-line bg-paper p-4">
                <h3 className="text-sm font-semibold text-ink-800">System Alerts</h3>
                <p className="text-xs text-ink-500">Critical operational events emailed to the system administrator.</p>
                <div className="mt-3 grid gap-2 sm:grid-cols-2">
                  <label className="flex items-center gap-2 text-sm font-normal text-ink-500">
                    <input type="checkbox" checked disabled />
                    System Errors <span className="text-xs">(enabled by default)</span>
                  </label>
                  <label className="flex items-center gap-2 text-sm font-normal">
                    <input
                      type="checkbox"
                      checked={values.sendSqlErrors}
                      onChange={(e) => setValue('sendSqlErrors', e.target.checked)}
                    />
                    SQL / Database errors
                  </label>
                  <label className="flex items-center gap-2 text-sm font-normal">
                    <input
                      type="checkbox"
                      checked={values.sendLoginErrors}
                      onChange={(e) => setValue('sendLoginErrors', e.target.checked)}
                    />
                    Excessive failed login attempts
                  </label>
                </div>
              </div>
            </div>
          ) : null}

          {section === 'queues' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-ink-800">Ticket Queues</h2>
                  <p className="mt-1 text-sm text-ink-600">
                    System ticket queues stored in ost_queue. Select the Default Ticket Queue in the Settings tab.
                  </p>
                </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link to="/scp/admin/queues?new=1" className={btnPrimary}>
                  <Plus className="mr-1.5 h-4 w-4" />
                  New Queue
                </Link>
                <Link to="/scp/admin/queues" className={btnGhost}>
                  Manage Custom Queues
                </Link>
              </div>
              </div>

              {data.queues.length === 0 ? (
                <p className="rounded-xl border border-line bg-paper px-4 py-6 text-center text-sm text-ink-500">
                  No system queues are configured in ost_queue yet.
                </p>
              ) : (
                <ScrollArea orientation="horizontal" className="rounded-xl border border-line">
                  <table className="w-full text-left text-sm">
                    <thead className="bg-paper text-xs uppercase tracking-wide text-ink-500">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Queue</th>
                        <th className="px-4 py-2.5 font-medium">Status</th>
                        <th className="px-4 py-2.5 font-medium">Root</th>
                        <th className="px-4 py-2.5 font-medium">Default</th>
                        <th className="px-4 py-2.5 font-medium">Configure</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {data.queues.map((queue) => {
                        const queueEnabled = (Number(queue.flags || 0) & 0x0004) === 0
                        return (
                          <tr key={queue.id} className="bg-surface">
                            <td className="px-4 py-2.5 font-medium text-ink-800">{queue.fullName}</td>
                            <td className="px-4 py-2.5">
                              <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${queueEnabled ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>
                                {queueEnabled ? 'Enabled' : 'Disabled'}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 text-ink-500">{queue.root}</td>
                            <td className="px-4 py-2.5">
                              {values.defaultTicketQueue === queue.id ? (
                                <span className="inline-flex rounded-full bg-brand-100 px-2 py-0.5 text-xs font-medium text-brand-700">
                                  Default
                                </span>
                              ) : (
                                <Button
                                  variant="ghost"
                                  type="button"
                                  size="sm"
                                  className="h-7 px-2 text-xs text-ink-600"
                                  onClick={() => setValue('defaultTicketQueue', queue.id)}
                                >
                                  Set default
                                </Button>
                              )}
                            </td>
                            <td className="px-4 py-2.5">
                              <Link
                                to={`/scp/admin/queues?edit=${encodeURIComponent(queue.id)}`}
                                className="inline-flex h-7 items-center rounded-lg px-2 text-xs font-medium text-brand-700 hover:bg-brand-50"
                              >
                                Edit queue
                              </Link>
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </ScrollArea>
              )}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
            <Button
              variant="outline"
              type="button"
              className={btnGhost}
              disabled={saving}
              onClick={() => void load(false)}
            >
              Reset Changes
            </Button>
            <Button variant="default" type="submit" disabled={saving} className={btnPrimary}>
              {saving ? 'Saving…' : 'Save Changes'}
            </Button>
          </div>
        </form>
      </Card>

      {/* Manage Ticket Number Sequences Modal */}
      <FormModal
        open={sequencesOpen}
        onOpenChange={(open) => {
          setSequencesOpen(open)
          if (!open) setEditingSeq(null)
        }}
        title="Manage Ticket Number Sequences"
        size="lg"
      >
        <div className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-ink-500">
              Sequences stored in <code className="rounded bg-paper px-1 py-0.5">ost_sequence</code> control sequential ticket numbering.
            </p>
            <Button variant="default" type="button" size="sm" className="gap-1.5" onClick={openNewSequence}>
              <Plus className="h-3.5 w-3.5" />
              Add Sequence
            </Button>
          </div>

          {editingSeq ? (
            <form onSubmit={(e) => void saveSequence(e)} className="grid gap-3 rounded-xl border border-line bg-paper p-4 sm:grid-cols-2">
              <Field label="Sequence Name" className="sm:col-span-2">
                <input
                  required
                  maxLength={64}
                  value={seqName}
                  onChange={(e) => setSeqName(e.target.value)}
                  placeholder="e.g. Support Tickets 2026"
                  className={inputClass}
                />
              </Field>
              <Field label="Next Value">
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={seqNext}
                  onChange={(e) => setSeqNext(e.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field label="Increment">
                <input
                  type="number"
                  min="1"
                  max="1000"
                  step="1"
                  required
                  value={seqIncrement}
                  onChange={(e) => setSeqIncrement(e.target.value)}
                  className={inputClass}
                />
              </Field>
              <Field label="Padding Character">
                <input
                  maxLength={1}
                  value={seqPadding}
                  onChange={(e) => setSeqPadding(e.target.value)}
                  placeholder="0"
                  className={inputClass}
                />
              </Field>
              <div className="flex items-end justify-end gap-2">
                <Button variant="outline" type="button" size="sm" disabled={seqSaving} onClick={() => setEditingSeq(null)}>
                  Cancel
                </Button>
                <Button variant="default" type="submit" size="sm" disabled={seqSaving}>
                  {seqSaving ? 'Saving…' : 'Save Sequence'}
                </Button>
              </div>
            </form>
          ) : null}

          {data.sequences.length === 0 ? (
            <p className="py-6 text-center text-sm text-ink-500">No custom sequences created yet.</p>
          ) : (
            <ScrollArea orientation="horizontal" className="rounded-xl border border-line">
              <table className="w-full text-left text-sm">
                <thead className="bg-paper text-xs uppercase tracking-wide text-ink-500">
                  <tr>
                    <th className="px-3 py-2 font-medium">Name</th>
                    <th className="px-3 py-2 font-medium">Next</th>
                    <th className="px-3 py-2 font-medium">Step</th>
                    <th className="px-3 py-2 font-medium">Pad</th>
                    <th className="px-3 py-2 font-medium">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {data.sequences.map((seq) => (
                    <tr key={seq.id} className="bg-surface">
                      <td className="px-3 py-2 font-medium text-ink-800">{seq.name}</td>
                      <td className="px-3 py-2 font-mono text-xs">{seq.next}</td>
                      <td className="px-3 py-2">{seq.increment}</td>
                      <td className="px-3 py-2 font-mono">{seq.padding}</td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon"
                            type="button"
                            className="h-7 w-7"
                            title="Edit sequence"
                            onClick={() => openEditSequence(seq)}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            type="button"
                            className="h-7 w-7 text-rose-600 hover:bg-rose-50"
                            title="Delete sequence"
                            onClick={() => void removeSequence(seq)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </ScrollArea>
          )}
        </div>
      </FormModal>

      {/* Ticket Attachment Settings Modal */}
      <FormModal
        open={attachmentsOpen}
        onOpenChange={setAttachmentsOpen}
        title="Ticket Attachment Settings"
        size="md"
      >
        <form onSubmit={(e) => void saveAttachments(e)} className="space-y-4">
          <label className="flex items-center gap-2 rounded-xl border border-line bg-paper px-3 py-2.5 text-sm font-normal">
            <input
              type="checkbox"
              checked={attEnabled}
              onChange={(e) => setAttEnabled(e.target.checked)}
            />
            Allow file attachments on ticket messages
          </label>
          <Field label="Maximum File Size">
            <Select value={String(attMaxSize)} onValueChange={(v) => setAttMaxSize(Number(v))}>
              <SelectTrigger className={inputClass}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {data.options.attachmentFileSizes.map((size) => (
                  <SelectItem key={size.value} value={String(size.value)}>
                    {size.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Maximum Uploads per Message">
            <input
              type="number"
              min="1"
              max="20"
              step="1"
              required
              value={attMaxUploads}
              onChange={(e) => setAttMaxUploads(Number(e.target.value))}
              className={inputClass}
            />
          </Field>
          <Field label="Allowed File Extensions">
            <input
              value={attExtensions}
              onChange={(e) => setAttExtensions(e.target.value)}
              placeholder=".pdf, .png, .jpg, .docx (blank for any)"
              className={inputClass}
            />
          </Field>
          <Field label="Allowed MIME Types">
            <input
              value={attMimeTypes}
              onChange={(e) => setAttMimeTypes(e.target.value)}
              placeholder="image/*, application/pdf (blank for any)"
              className={inputClass}
            />
          </Field>
          <div className="flex justify-end gap-2 border-t border-line pt-4">
            <Button variant="outline" type="button" disabled={attSaving} className={btnGhost} onClick={() => setAttachmentsOpen(false)}>
              Cancel
            </Button>
            <Button variant="default" type="submit" disabled={attSaving} className={btnPrimary}>
              {attSaving ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </form>
      </FormModal>
    </>
  )
}

import { FormEvent, useState } from 'react'
import { Link, Navigate, useNavigate, useParams } from 'react-router-dom'
import { EmptyState } from '../components/TicketThread'
import { useAuth } from '../context/AuthContext'
import { useDialogs } from '../context/DialogContext'
import { useDb } from '../hooks/useDb'
import { canAccessTicket, editClientTicket, getTicket } from '../lib/store'
import { findMissingFields } from '../lib/validation'
import { inputClass } from "../components/ui"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../components/ui/select'
import { Button } from '../components/ui/button'

export function EditTicketPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user } = useAuth()
  const { success, error: showError } = useDialogs()
  const db = useDb()
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const ticket = id ? getTicket(id) : undefined

  if (!user || user.role !== 'client') {
    return <EmptyState title="Sign in first" body="Only registered clients can edit tickets." to="/login" cta="Sign in" />
  }
  if (!ticket || !canAccessTicket(ticket.id, user) || ticket.userId !== user.id) {
    return <EmptyState title="Ticket not found" body="You can only edit tickets you opened." to="/tickets" cta="My tickets" />
  }
  if (ticket.status === 'closed') {
    return <Navigate to={`/tickets/${ticket.id}`} replace />
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = new FormData(e.currentTarget)
    const subject = String(form.get('subject') || '').trim()
    const topicId = String(form.get('topicId') || '').trim()
    const missingFields = findMissingFields([
      { label: 'Subject', value: subject },
      { label: 'Help topic', value: topicId },
    ])
    if (missingFields.length > 0) {
      const msg = `Please complete the following mandatory fields: ${missingFields.join(', ')}.`
      setError(msg)
      void showError({
        title: 'Missing Mandatory Fields',
        description: 'Please complete the following mandatory fields before saving your ticket changes:',
        missingFields,
      })
      return
    }
    setSaving(true)
    setError('')
    try {
      editClientTicket(ticket!.id, user!.id, {
        subject,
        topicId,
      })
      await success({
        title: 'Ticket Changes Saved',
        description: `Your changes to ticket #${ticket!.number} have been saved successfully.`,
      })
      navigate(`/tickets/${ticket!.id}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not save ticket changes.'
      setError(msg)
      void showError({ title: 'Unable to Save Ticket Changes', description: msg })
    } finally { setSaving(false) }
  }

  return (
    <div className="mx-auto max-w-lg">
      <Link to={`/tickets/${ticket.id}`} className="text-sm text-brand-600">
        ← Back to ticket
      </Link>
      <h1 className="mt-2 text-2xl font-semibold">Edit ticket #{ticket.number}</h1>
      <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4 rounded-2xl border border-line bg-surface p-5">
        <label className="block text-sm font-medium">
          Subject
          <input name="subject" required defaultValue={ticket.subject} className={inputClass + " mt-1"} />
        </label>
        <div className="block text-sm font-medium">
          <span>Help topic</span>
          <div className="mt-1">
            <Select name="topicId" defaultValue={ticket.topicId}>
              <SelectTrigger aria-label="Help topic">
                <SelectValue placeholder="Select a topic" />
              </SelectTrigger>
              <SelectContent>
                {db.topics.filter((t) => t.active !== false).map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        {error ? <p role="alert" className="rounded-xl bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p> : null}
        <Button variant="default" type="submit" disabled={saving} className="rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          {saving ? 'Saving…' : 'Save changes'}
        </Button>
      </form>
    </div>
  )
}

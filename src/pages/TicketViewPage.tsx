import { AttachmentsCard } from "../components/AttachmentsCard";
import { FormEvent, useEffect, useState } from 'react'
import { Pencil } from 'lucide-react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { PriorityBadge, StatusBadge } from '../components/Badges'
import { EmptyState, TicketThread } from '../components/TicketThread'
import { btnGhost, inputClass} from '../components/ui'
import { useAuth } from '../context/AuthContext'
import { useDialogs } from '../context/DialogContext'
import { useTicketAttachmentSettings } from '../hooks/useTicketAttachmentSettings'
import { formatDate } from '../lib/format'
import { printTicket } from '../lib/printTicket'
import { addReply, canAccessTicket, getDb, getTicket, messagesFor, reopenTicket, subscribe } from '../lib/store'
import { Button } from '../components/ui/button'

export function TicketViewPage() {
  const { id } = useParams()
  const [params] = useSearchParams()
  const { user, ready } = useAuth()
  const { success: showSuccess, error: showError } = useDialogs()
  const [replyFiles, setReplyFiles] = useState<File[]>([])
  const [replyError, setReplyError] = useState('')
  const [replying, setReplying] = useState(false)
  const [, setTick] = useState(0)
  useEffect(() => subscribe(() => setTick((n) => n + 1)), [])

  const db = getDb()
  const ticketAttachments = useTicketAttachmentSettings(db.settings.maxFileSize)
  const guestEmail = params.get('email') ?? ''
  const isGuest = params.get('guest') === '1' && Boolean(guestEmail)
  let ticket = id ? (getTicket(id) ?? db.tickets.find((t) => t.number === id)) : undefined

  if (!ready && !isGuest) {
    return <div className="py-12 text-center text-sm text-ink-500">Checking your session…</div>
  }

  if (ticket && !canAccessTicket(ticket.id, user, isGuest ? guestEmail : undefined)) {
    ticket = undefined
  }

  if (!ticket) {
    return <EmptyState title="Ticket not found" body="Sign in or use Check status with the correct email and number." to="/status" cta="Check status" />
  }

  const owner = db.users.find((u) => u.id === ticket.userId)
  const dept = db.departments.find((d) => d.id === ticket.deptId)
  const topic = db.topics.find((t) => t.id === ticket.topicId)
  const thread = messagesFor(ticket.id, false)
  const isOwner = user?.id === ticket.userId
  const isCollaborator = Boolean(user && !isOwner && ticket.collaboratorIds?.includes(user.id))
  const orgPeer = user?.orgId && owner?.orgId === user.orgId && !isOwner
  const activeCollaborators = (ticket.collaborators || []).filter((person) => person.active)
  const canReply = (user?.role === 'client' && (isOwner || ticket.collaboratorIds?.includes(user.id))) || isGuest
  const canEdit = isOwner && ticket.status !== 'closed'
  const allowClientReopen = ticket.allowClientReopen ?? db.settings.allowClientReopen
  const canReopen = isOwner && ticket.status === 'closed' && allowClientReopen

  async function onReply(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (replying) return
    const author = user?.role === 'client' ? user : db.users.find((u) => u.email.toLowerCase() === guestEmail.toLowerCase())
    if (!author) return
    const form = e.currentTarget
    const data = new FormData(form)
    const files = replyFiles
    setReplyError('')
    setReplying(true)
    try {
      await addReply({
        ticketId: ticket!.id,
        author,
        body: String(data.get('body')),
        attachments: files.filter((f) => f.name).map((f) => f.name),
        files: files.filter((f) => f.name),
      })
      setReplyFiles([])
      form.reset()
      void showSuccess({
        title: 'Reply Sent',
        description: 'Your reply has been posted to the ticket.',
      })
    } catch (error: unknown) {
      const msg = error instanceof Error ? error.message : 'Could not post the reply.'
      setReplyError(msg)
      void showError({
        title: 'Unable to Post Reply',
        description: msg,
      })
    } finally {
      setReplying(false)
    }
  }

  function onReopen() {
    if (!user || !canReopen) return
    void reopenTicket(ticket!.id, user)
      .then(() => {
        void showSuccess({
          title: 'Ticket Reopened',
          description: `Ticket #${ticket!.number} has been reopened.`,
        })
      })
      .catch((error: unknown) => {
        void showError({
          title: 'Unable to Reopen Ticket',
          description: error instanceof Error ? error.message : 'Could not reopen the ticket.',
        })
      })
  }

  return (
    <div className="space-y-6">
      <div>
        <Link to={user?.role === 'client' ? '/tickets' : '/status'} className="text-sm text-brand-600">
          ← Back
        </Link>
        <div className="mt-2 flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <h1 className="text-2xl font-semibold">
            {ticket.subject} <span className="text-ink-400">#{ticket.number}</span>
            {isCollaborator ? (
              <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-violet-50 px-2.5 py-0.5 text-xs font-medium text-violet-700 align-middle">
                Collaborator
              </span>
            ) : null}
          </h1>
          <div className="flex flex-wrap gap-2">
            <StatusBadge status={ticket.status} />
            <PriorityBadge priority={ticket.priority} />
          </div>
        </div>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button
            variant="outline"
            type="button"
            className={btnGhost}
            onClick={() =>
              printTicket(ticket!, thread, db, {
                includeNotes: false,
                includeEvents: false,
                printedBy: user?.name ?? owner?.name,
              })
            }
          >
            Print
          </Button>
          {canEdit ? (
            <Link
              to={`/tickets/${ticket.id}/edit`}
              title="Edit ticket"
              aria-label="Edit ticket"
              className="inline-flex h-10 w-10 items-center justify-center rounded-xl border border-line bg-surface text-ink-800 transition-colors hover:bg-paper"
            >
              <Pencil className="h-4 w-4" />
            </Link>
          ) : null}
          {canReopen ? (
            <Button variant="outline" type="button" className={btnGhost} onClick={onReopen}>
              Reopen ticket
            </Button>
          ) : null}
        </div>
        {orgPeer ? <p className="mt-2 text-sm text-ink-600">Organization ticket — visible because you share an org with {owner?.name}.</p> : null}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <section className="rounded-2xl border border-line bg-surface p-4">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-400">Ticket</h2>
          <dl className="mt-3 grid grid-cols-1 gap-y-2 text-sm sm:grid-cols-[7rem_1fr]">
            <dt className="text-ink-600 ">Department</dt>
            <dd className="capitalize dark:text-white">{dept?.name}</dd>
            <dt className="text-ink-600">Help topic</dt>
            <dd className="capitalize dark:text-white">{topic?.name}</dd>
            <dt className="text-ink-600">Branch</dt>
            <dd className="capitalize dark:text-white">{ticket.branchName || '—'}</dd>
            <dt className="text-ink-600">Created</dt>
            <dd className="capitalize dark:text-white">{formatDate(ticket.createdAt)}</dd>
            <dt className="text-ink-600">Source</dt>
            <dd className="capitalize dark:text-white">{ticket.source}</dd>
          </dl>
        </section>
        <section className="rounded-2xl border border-line bg-surface p-4">
          <h2 className="text-sm font-semibold uppercase tracking-wide text-ink-400">User</h2>
          <dl className="mt-3 grid grid-cols-1 gap-y-2 text-sm sm:grid-cols-[7rem_1fr]">
            <dt className="text-ink-600">Name</dt>
            <dd className="capitalize dark:text-white">{owner?.name}</dd>
            <dt className="text-ink-600">Email</dt>
            <dd className="break-all dark:text-white">{owner?.email}</dd>
            <dt className="text-ink-600">Phone</dt>
            <dd className="capitalize dark:text-white">{owner?.phone || '—'}</dd>
            {activeCollaborators.length > 0 ? (
              <>
                <dt className="text-ink-600">Collaborators</dt>
                <dd className="space-y-1 dark:text-white">
                  {activeCollaborators.map((person) => (
                    <div key={person.email} className="break-all text-xs text-ink-700 dark:text-ink-200">
                      {person.name} ({person.email})
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
          </dl>
        </section>
      </div>
      <TicketThread messages={thread} ticketNumber={ticket.number} attachmentEmail={isGuest ? guestEmail : undefined} />
      {canReply ? (
        <form onSubmit={onReply} className="rounded-2xl border border-line bg-surface p-4">
          <label className="block text-sm font-medium">
            Post a reply
            <textarea required name="body" rows={4} className={inputClass + " mt-1"} />
          </label>
          <div className="mt-3">
            {ticketAttachments.attachmentsEnabled ? (
              <AttachmentsCard
                id="client-reply-attachments"
                files={replyFiles}
                onFilesChange={setReplyFiles}
                maxFiles={ticketAttachments.maxUploads}
                maxFileSize={ticketAttachments.maxFileSize}
                allowedExtensions={ticketAttachments.allowedExtensions}
                accept={ticketAttachments.accept}
                error={replyError}
                onError={setReplyError}
                disabled={replying}
              />
            ) : (
              <p className="rounded-xl border border-line bg-paper px-4 py-3 text-sm text-ink-500">
                File attachments are currently disabled by the administrator.
              </p>
            )}
          </div>
          <Button variant="default" type="submit" disabled={replying} className="mt-3 rounded-xl bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
            {replying ? 'Sending…' : 'Send reply'}
          </Button>
          {ticket.status === 'closed' && allowClientReopen ? (
            <p className="mt-2 text-xs text-ink-500">Replying will reopen this ticket.</p>
          ) : null}
        </form>
      ) : ticket.status === 'closed' ? (
        <p className="text-sm text-ink-600">
          This ticket is closed.
          {allowClientReopen && isOwner ? ' Use Reopen ticket above, or sign in to reply.' : ' Sign in as the ticket owner to follow up.'}
        </p>
      ) : (
        <p className="text-sm text-ink-600">Sign in as the ticket owner to reply, or use the guest access link from Check status.</p>
      )}
    </div>
  )
}

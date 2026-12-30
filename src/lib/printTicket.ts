import type { Audit, Database, Message, Ticket } from '../types'
import { formatDate } from './format'

export type PrintPaperSize = 'Letter' | 'Legal' | 'A4' | 'A5' | 'A3'

export interface PrintTicketOptions {
  includeNotes?: boolean
  includeEvents?: boolean
  paperSize?: PrintPaperSize
  printedBy?: string
}

type PrintableItem =
  | { kind: 'message'; createdAt: string; message: Message }
  | { kind: 'audit'; createdAt: string; audit: Audit }

export function printTicket(
  ticket: Ticket,
  messages: Message[],
  db: Database,
  options: PrintTicketOptions = {},
): boolean {
  const {
    includeNotes = false,
    includeEvents = false,
    paperSize = 'Letter',
    printedBy,
  } = options

  const owner = db.users.find((u) => u.id === ticket.userId)
  const dept = db.departments.find((d) => d.id === ticket.deptId)
  const topic = db.topics.find((t) => t.id === ticket.topicId)
  const assignee = ticket.assigneeId ? db.users.find((u) => u.id === ticket.assigneeId) : undefined
  const sla = ticket.slaId ? db.slas.find((s) => s.id === ticket.slaId) : undefined
  const company = db.settings.companyName || db.settings.helpdeskName || 'osTicket'
  const printedAt = formatDate(new Date().toISOString())
  const dueValue = ticket.dueAt || ticket.duedate || ticket.estDueAt

  const filteredMessages = messages.filter((m) => {
    if (m.internal && !includeNotes) return false
    if (m.kind === 'system' && !includeEvents) return false
    return true
  })

  const items: PrintableItem[] = filteredMessages.map((message) => ({
    kind: 'message',
    createdAt: message.createdAt,
    message,
  }))

  if (includeEvents) {
    const systemTimestamps = filteredMessages
      .filter((m) => m.kind === 'system')
      .map((m) => new Date(m.createdAt).getTime())
    const ticketAudits = (db.audits ?? []).filter((a) => {
      if (a.objectType !== 'ticket' || a.objectId !== ticket.id) return false
      // Skip audits that mirror a system thread message already in the thread.
      const auditTime = new Date(a.createdAt).getTime()
      const hasMatchingSystemMsg = systemTimestamps.some(
        (t) => Math.abs(t - auditTime) < 2000,
      )
      return !hasMatchingSystemMsg
    })
    for (const audit of ticketAudits) {
      items.push({ kind: 'audit', createdAt: audit.createdAt, audit })
    }
  }

  items.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

  const threadHtml = items
    .map((item) => {
      if (item.kind === 'audit') {
        const { audit } = item
        const label = formatAuditEvent(audit)
        return `<div class="thread-event">
          ${escapeHtml(label)}
          <span class="faded"> (${escapeHtml(audit.actorName)} · ${escapeHtml(formatDate(audit.createdAt))})</span>
        </div>`
      }

      const m = item.message
      if (m.kind === 'system') {
        return `<div class="thread-event">
          ${renderBody(m.body)}
          <span class="faded"> (${escapeHtml(m.authorName)} · ${escapeHtml(formatDate(m.createdAt))})</span>
        </div>`
      }

      const entryClass = m.internal
        ? 'note'
        : m.kind === 'agent'
          ? 'response'
          : 'message'
      const typeLabel = m.internal
        ? 'Internal Note'
        : m.kind === 'agent'
          ? 'Staff Response'
          : m.kind === 'collaborator'
            ? 'Collaborator'
            : 'Message'

      const attachmentNames = Array.from(
        new Set([
          ...(m.attachmentFiles?.map((f) => f.name) ?? []),
          ...(m.attachments ?? []),
        ]),
      )

      return `<article class="thread-entry ${entryClass}">
        <div class="entry-header">
          <span><strong>${escapeHtml(m.authorName)}</strong> <span class="faded">(${typeLabel})</span></span>
          <time class="faded">${escapeHtml(formatDate(m.createdAt))}</time>
        </div>
        <div class="thread-body">
          <div>${renderBody(m.body)}</div>
          ${
            attachmentNames.length
              ? `<div class="attachments">Attachments: ${attachmentNames.map(escapeHtml).join(', ')}</div>`
              : ''
          }
        </div>
      </article>`
    })
    .join('')

  const bodyContent = `
<header class="print-header">
  <div><strong>${escapeHtml(company)}</strong></div>
  <div class="faded">${escapeHtml(printedAt)}</div>
</header>
<h1>Ticket #${escapeHtml(ticket.number)}</h1>
<table class="meta-data" cellpadding="0" cellspacing="0">
  <tbody>
    <tr>
      <th>Status</th><td>${escapeHtml(ticket.statusName || ticket.status)}</td>
      <th>Name</th><td>${escapeHtml(owner?.name ?? '—')}</td>
    </tr>
    <tr>
      <th>Priority</th><td>${escapeHtml(ticket.priority)}</td>
      <th>Email</th><td>${escapeHtml(owner?.email ?? ticket.fromEmail ?? '—')}</td>
    </tr>
    <tr>
      <th>Department</th><td>${escapeHtml(dept?.name ?? '—')}</td>
      <th>Phone</th><td>${escapeHtml(owner?.phone ?? '—')}</td>
    </tr>
    <tr>
      <th>Create Date</th><td>${escapeHtml(formatDate(ticket.createdAt))}</td>
      <th>Source</th><td>${escapeHtml(ticket.source)}</td>
    </tr>
    <tr>
      <th>Assigned To</th><td>${escapeHtml(assignee?.name ?? 'Unassigned')}</td>
      <th>Help Topic</th><td>${escapeHtml(topic?.name ?? '—')}</td>
    </tr>
    <tr>
      <th>SLA Plan</th><td>${escapeHtml(sla?.name ?? ticket.slaName ?? '—')}</td>
      <th>Due Date</th><td>${escapeHtml(dueValue ? formatDate(dueValue) : '—')}</td>
    </tr>
  </tbody>
</table>
<h2 class="subject">${escapeHtml(ticket.subject)}</h2>
<div id="ticket_thread">
  ${threadHtml || '<p class="faded">No thread entries to display.</p>'}
</div>
<footer class="print-footer">
  Ticket #${escapeHtml(ticket.number)} printed${printedBy ? ` by ${escapeHtml(printedBy)}` : ''} on ${escapeHtml(printedAt)}
</footer>`

  const buildHtml = (autoClosePopup: boolean) => `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Ticket #${escapeHtml(ticket.number)}</title>
<style>
@page { size: ${paperSize}; margin: 0; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: system-ui, -apple-system, sans-serif; color: #111; line-height: 1.5; font-size: 13px; }
table.print-sheet { width: 100%; border-collapse: collapse; }
td.page-margin { height: 15mm; padding: 0; border: 0; }
td.page-body { padding: 0 15mm; vertical-align: top; }
.print-header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #bbb; padding-bottom: 6px; margin-bottom: 14px; font-size: 12px; }
.print-footer { border-top: 1px solid #bbb; margin-top: 24px; padding-top: 6px; font-size: 11px; color: #666; }
h1 { font-size: 18px; margin: 0 0 10px; }
h2.subject { font-size: 15px; margin: 18px 0 10px; padding-bottom: 4px; border-bottom: 2px solid #222; }
table.meta-data { width: 100%; border-collapse: collapse; margin-bottom: 12px; font-size: 12px; }
table.meta-data th { text-align: right; background: #eee; padding: 4px 8px; width: 16%; border: 1px solid #ddd; font-weight: 600; }
table.meta-data td { padding: 4px 8px; width: 34%; border: 1px solid #ddd; }
.thread-entry { margin-top: 10px; border: 1px solid #aaa; border-bottom: 2px solid #aaa; page-break-inside: avoid; }
.entry-header { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 5px 8px; border-bottom: 1px solid #aaa; font-size: 12px; }
.thread-entry.message .entry-header { background: #C3D9FF; }
.thread-entry.response .entry-header { background: #FFE0B3; }
.thread-entry.note .entry-header { background: #FFFBEB; }
.thread-body { padding: 8px 10px; background: #fff; }
.thread-body img { max-width: 100%; height: auto; }
.attachments { margin-top: 8px; padding-top: 6px; border-top: 1px solid #ddd; font-size: 11px; color: #555; }
.thread-event { margin: 8px 0; padding: 6px 10px; border-radius: 6px; background: #f3f4f6; font-size: 12px; color: #374151; page-break-inside: avoid; }
.faded { color: #666; }
</style></head><body>
<table class="print-sheet">
  <thead><tr><td class="page-margin"></td></tr></thead>
  <tbody><tr><td class="page-body">${bodyContent}</td></tr></tbody>
  <tfoot><tr><td class="page-margin"></td></tr></tfoot>
</table>
${
  autoClosePopup
    ? `<script>
window.onload = function () {
  setTimeout(function () {
    window.focus();
    window.print();
  }, 100);
};
window.onafterprint = function () {
  window.close();
};
</script>`
    : ''
}
</body></html>`

  // Note: Never pass `noopener` or `noreferrer` to window.open when writing
  // document contents, because the HTML spec requires window.open to return null.
  const win = window.open('', '_blank', 'width=900,height=700')
  if (win) {
    win.document.open()
    win.document.write(buildHtml(true))
    win.document.close()
    win.opener = null
    return true
  }

  // Fallback for strict popup blockers: print via a hidden iframe.
  const iframe = document.createElement('iframe')
  iframe.style.position = 'fixed'
  iframe.style.right = '0'
  iframe.style.bottom = '0'
  iframe.style.width = '0'
  iframe.style.height = '0'
  iframe.style.border = '0'
  iframe.setAttribute('aria-hidden', 'true')
  document.body.appendChild(iframe)

  const doc = iframe.contentDocument ?? iframe.contentWindow?.document
  if (!doc) {
    iframe.remove()
    return false
  }
  doc.open()
  doc.write(buildHtml(false))
  doc.close()

  const triggerIframePrint = () => {
    const cw = iframe.contentWindow
    if (!cw) {
      iframe.remove()
      return
    }
    const cleanup = () => {
      setTimeout(() => iframe.remove(), 500)
    }
    cw.onafterprint = cleanup
    cw.focus()
    cw.print()
    setTimeout(cleanup, 60_000)
  }

  setTimeout(triggerIframePrint, 150)
  return true
}

function formatAuditEvent(audit: Audit): string {
  const details = normalizeMojibake(audit.details ?? '').trim()
  const labels: Record<string, string> = {
    status: 'Status changed',
    assign: 'Assignment changed',
    priority: 'Priority changed',
    transfer: 'Department transferred',
    branch: 'Branch changed',
    update: 'Ticket updated',
  }
  const prefix = labels[audit.action] ?? audit.action
  return details ? `${prefix}: ${details}` : prefix
}

function normalizeMojibake(value: string): string {
  return value.replaceAll('â†’', '→').replaceAll('â€”', '—')
}

function renderBody(body: string): string {
  const clean = normalizeMojibake(body)
  return /<[a-z][\s\S]*>/i.test(clean) ? clean : escapeHtml(clean).replace(/\n/g, '<br>')
}

function escapeHtml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
}

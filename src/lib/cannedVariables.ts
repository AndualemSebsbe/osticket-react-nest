export interface CannedVariableToken {
  token: string
  desc: string
  sample: string
}

export interface CannedVariableGroup {
  label: string
  tokens: CannedVariableToken[]
}

export const CANNED_VARIABLE_GROUPS: CannedVariableGroup[] = [
  {
    label: 'Ticket',
    tokens: [
      { token: '%{ticket.number}', desc: 'Ticket number', sample: '104829' },
      { token: '%{ticket.subject}', desc: 'Ticket subject', sample: 'Unable to access VPN' },
      { token: '%{ticket.status}', desc: 'Current status', sample: 'Open' },
      { token: '%{ticket.priority}', desc: 'Priority level', sample: 'Normal' },
      { token: '%{ticket.dept.name}', desc: 'Department name', sample: 'IT Support' },
      { token: '%{ticket.topic.name}', desc: 'Help topic', sample: 'Network / VPN' },
      { token: '%{ticket.assigned}', desc: 'Assigned agent/team', sample: 'Alex Rivera' },
      { token: '%{ticket.create_date}', desc: 'Created date', sample: 'Dec 28, 2026' },
      { token: '%{ticket.due_date}', desc: 'Due date', sample: 'Dec 30, 2026' },
    ],
  },
  {
    label: 'User & Recipient',
    tokens: [
      { token: '%{ticket.name}', desc: 'Ticket owner name', sample: 'Jordan Lee' },
      { token: '%{ticket.name.first}', desc: 'Owner first name', sample: 'Jordan' },
      { token: '%{ticket.email}', desc: 'Ticket owner email', sample: 'jordan.lee@example.com' },
      { token: '%{recipient.name.full}', desc: 'Recipient full name', sample: 'Jordan Lee' },
      { token: '%{recipient.name.first}', desc: 'Recipient first name', sample: 'Jordan' },
    ],
  },
  {
    label: 'Staff & System',
    tokens: [
      { token: '%{ticket.staff}', desc: 'Assigned staff member', sample: 'Alex Rivera' },
      { token: '%{signature}', desc: 'Agent/department signature', sample: 'Best regards,\nIT Support Team' },
      { token: '%{company.name}', desc: 'Company name', sample: 'Acme Helpdesk' },
      { token: '%{url}', desc: 'Portal base URL', sample: 'https://support.example.com' },
      { token: '%{ticket.client_link}', desc: 'Client ticket link', sample: 'https://support.example.com/tickets/104829' },
      { token: '%{ticket.staff_link}', desc: 'Staff ticket link', sample: 'https://support.example.com/scp/tickets/104829' },
    ],
  },
]

export interface CannedVariableContext {
  ticket?: {
    number?: string | null
    subject?: string | null
    status?: string | null
    priority?: string | null
    deptName?: string | null
    topicName?: string | null
    assigned?: string | null
    staff?: string | null
    createDate?: string | null
    dueDate?: string | null
    ownerName?: string | null
    ownerEmail?: string | null
    clientLink?: string | null
    staffLink?: string | null
  }
  recipient?: {
    name?: string | null
    email?: string | null
  }
  signature?: string | null
  companyName?: string | null
  url?: string | null
}

function cleanValue(val: unknown): string {
  if (val === undefined || val === null) return ''
  return String(val).trim()
}

function firstNameOf(fullName?: string | null): string {
  const cleaned = cleanValue(fullName)
  if (!cleaned) return ''
  return cleaned.split(/\s+/)[0] || ''
}

function formatDateValue(raw?: string | null): string {
  const cleaned = cleanValue(raw)
  if (!cleaned) return ''
  const date = new Date(cleaned)
  if (Number.isNaN(date.getTime())) return cleaned
  return date.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' })
}

export function buildCannedVariableMap(context: CannedVariableContext): Record<string, string> {
  const t = context.ticket || {}
  const ownerName = cleanValue(t.ownerName)
  const recipientName = cleanValue(context.recipient?.name) || ownerName
  const baseUrl = cleanValue(context.url) || (typeof window !== 'undefined' ? window.location.origin : '')
  const ticketNumber = cleanValue(t.number)

  const clientLink =
    cleanValue(t.clientLink) ||
    (baseUrl && ticketNumber ? `${baseUrl.replace(/\/+$/, '')}/tickets/${encodeURIComponent(ticketNumber)}` : '')
  const staffLink =
    cleanValue(t.staffLink) ||
    (baseUrl && ticketNumber ? `${baseUrl.replace(/\/+$/, '')}/scp/tickets/${encodeURIComponent(ticketNumber)}` : '')

  const staffName = cleanValue(t.staff)
  const assignedName = cleanValue(t.assigned) || staffName

  return {
    'ticket.number': ticketNumber,
    'ticket.subject': cleanValue(t.subject),
    'ticket.status': cleanValue(t.status),
    'ticket.priority': cleanValue(t.priority),
    'ticket.dept.name': cleanValue(t.deptName),
    'ticket.topic.name': cleanValue(t.topicName),
    'ticket.assigned': assignedName,
    'ticket.staff': staffName,
    'ticket.create_date': formatDateValue(t.createDate),
    'ticket.due_date': formatDateValue(t.dueDate),
    'ticket.name': ownerName,
    'ticket.name.full': ownerName,
    'ticket.name.first': firstNameOf(ownerName),
    'ticket.email': cleanValue(t.ownerEmail),
    'ticket.user.name': ownerName,
    'ticket.user.email': cleanValue(t.ownerEmail),
    'ticket.client_link': clientLink,
    'ticket.staff_link': staffLink,
    'recipient.name.full': recipientName,
    'recipient.name': recipientName,
    'recipient.name.first': firstNameOf(recipientName),
    'recipient.email': cleanValue(context.recipient?.email) || cleanValue(t.ownerEmail),
    'subject': cleanValue(t.subject),
    'user': ownerName || recipientName,
    'signature': cleanValue(context.signature),
    'company.name': cleanValue(context.companyName),
    'url': baseUrl,
  }
}

/**
 * Replaces %{variable} tokens in a canned response body using the given context.
 * Any missing/empty field (or unrecognized token) is replaced with an empty string
 * so the space where the variable was located is left blank.
 */
export function resolveCannedVariables(
  template: string,
  context: CannedVariableContext,
): string {
  if (!template) return ''
  const map = buildCannedVariableMap(context)
  return template.replace(/%\{\s*([a-zA-Z0-9._-]+)\s*\}/g, (_match, rawKey: string) => {
    const key = rawKey.toLowerCase()
    const value = map[key]
    return value !== undefined ? value : ''
  })
}

/**
 * Builds a sample context demonstrating variable substitution in the admin editor.
 */
export function buildSampleCannedContext(): CannedVariableContext {
  return {
    ticket: {
      number: '104829',
      subject: 'Unable to access VPN',
      status: 'Open',
      priority: 'Normal',
      deptName: 'IT Support',
      topicName: 'Network / VPN',
      assigned: 'Alex Rivera',
      staff: 'Alex Rivera',
      createDate: '2026-12-28T10:00:00Z',
      dueDate: '',
      ownerName: 'Jordan Lee',
      ownerEmail: 'jordan.lee@example.com',
    },
    recipient: {
      name: 'Jordan Lee',
      email: 'jordan.lee@example.com',
    },
    signature: 'Best regards,\nIT Support Team',
    companyName: 'Acme Helpdesk',
    url: typeof window !== 'undefined' ? window.location.origin : 'https://support.example.com',
  }
}

/**
 * Converts HTML canned response content (after variable substitution) to clean plain text
 * suitable for plain <textarea> reply boxes.
 */
export function htmlToPlainText(html: string): string {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function resolveCannedPlainText(
  template: string,
  context: CannedVariableContext,
): string {
  return htmlToPlainText(resolveCannedVariables(template, context))
}

import { getDb } from './store'

function bcp47Locale(raw?: string): string | undefined {
  const cleaned = String(raw || '').trim().replace(/_/g, '-')
  if (!cleaned) return undefined
  try {
    return Intl.getCanonicalLocales(cleaned)[0]
  } catch {
    return undefined
  }
}

function formatCustomPattern(date: Date, pattern: string, locale: string | undefined, timeZone: string | undefined): string {
  const parts = new Intl.DateTimeFormat(locale || 'en-US', {
    timeZone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    hour12: /a/i.test(pattern),
  }).formatToParts(date)

  const byType = new Map(parts.map((p) => [p.type, p.value]))
  const hour24Parts = new Intl.DateTimeFormat(locale || 'en-US', {
    timeZone,
    hour: '2-digit',
    hour12: false,
  }).formatToParts(date)
  const h24 = hour24Parts.find((p) => p.type === 'hour')?.value || '00'
  const h12 = byType.get('hour') || '12'
  const monthShort = new Intl.DateTimeFormat(locale || 'en-US', { timeZone, month: 'short' }).format(date)
  const monthLong = new Intl.DateTimeFormat(locale || 'en-US', { timeZone, month: 'long' }).format(date)
  const weekdayLong = new Intl.DateTimeFormat(locale || 'en-US', { timeZone, weekday: 'long' }).format(date)
  const monthNum = byType.get('month') || '1'
  const dayNum = byType.get('day') || '1'
  const yearFull = byType.get('year') || String(date.getFullYear())
  const minute = byType.get('minute') || '00'
  const second = byType.get('second') || '00'
  const dayPeriod = byType.get('dayPeriod') || ''

  const tokens: Record<string, string> = {
    yyyy: yearFull,
    yy: yearFull.slice(-2),
    y: yearFull,
    MMMM: monthLong,
    MMM: monthShort,
    MM: monthNum.padStart(2, '0'),
    M: monthNum,
    dd: dayNum.padStart(2, '0'),
    d: dayNum,
    EEEE: weekdayLong,
    EEE: byType.get('weekday') || '',
    HH: h24.padStart(2, '0'),
    H: String(Number(h24)),
    hh: h12.padStart(2, '0'),
    h: String(Number(h12)),
    mm: minute.padStart(2, '0'),
    m: String(Number(minute)),
    ss: second.padStart(2, '0'),
    s: String(Number(second)),
    a: dayPeriod,
  }

  return pattern.replace(/yyyy|yy|y|MMMM|MMM|MM|M|dd|d|EEEE|EEE|HH|H|hh|h|mm|m|ss|s|a/g, (tok) => tokens[tok] ?? tok)
}

export function formatDate(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const settings = getDb().settings
  const locale = bcp47Locale(settings?.defaultLocale || settings?.language)
  let timeZone: string | undefined = settings?.timezone || undefined
  if (timeZone) {
    try {
      new Intl.DateTimeFormat(locale, { timeZone })
    } catch {
      timeZone = undefined
    }
  }
  if (settings?.dateFormats === 'custom' && settings?.datetimeFormat) {
    try {
      return formatCustomPattern(date, settings.datetimeFormat, locale, timeZone)
    } catch {
      // Fall back to Intl defaults below
    }
  }
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short',
      ...(timeZone ? { timeZone } : {}),
      ...(settings?.dateFormats === '24' ? { hour12: false } : {}),
    }).format(date)
  } catch {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(date)
  }
}

export function stripHtml(raw: string | null | undefined): string {
  const input = String(raw || '')
  if (!input) return ''
  // Decode common HTML entities first in case escaped HTML was stored, then strip tags
  const decoded = input
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
  return decoded.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
}

export function relativeTime(iso: string) {
  const delta = Date.now() - new Date(iso).getTime()
  const minutes = Math.round(delta / 60000)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 14) return `${days}d ago`
  return formatDate(iso)
}

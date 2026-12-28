import { Inject, Injectable, OnModuleInit, forwardRef } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';

export type CivilDate = { year: number; month: number; day: number };
type Zone = { kind: 'iana'; name: string } | { kind: 'offset'; minutes: number };

type ScheduleEntryLike = {
  repeats?: string | null;
  starts_on?: Date | string | null;
  starts_at?: Date | string | null;
  ends_at?: Date | string | null;
  stops_on?: Date | string | null;
  day?: number | null;
  month?: number | null;
};

type ScheduleLike = {
  id: bigint | number | string;
  timezone?: string | null;
  entries: ScheduleEntryLike[];
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

// Common timezone abbreviations used in schedule configuration.
const ABBREVIATIONS: Record<string, number> = {
  UTC: 0, GMT: 0, Z: 0,
  WAT: 60,
  CAT: 120, SAST: 120, EET: 120,
  EAT: 180, MSK: 180,
  GST: 240, MSK2: 240,
  IST: 330,
  ICT: 420, WIB: 420,
  SGT: 480, HKT: 480, CST8: 480,
  JST: 540, KST: 540,
  AEST: 600,
  NZST: 720,
  EST: -300, CDT: -300,
  EDT: -240,
  CST: -360,
  MDT: -360,
  MST: -420,
  PDT: -420,
  PST: -480,
  AKST: -540,
};

function isValidIanaTimeZone(value: string) {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function resolveZone(value: unknown, fallback: unknown): Zone {
  const raw = String(value || '').trim();
  if (isValidIanaTimeZone(raw)) return { kind: 'iana', name: raw };
  const upper = raw.toUpperCase();
  if (Object.prototype.hasOwnProperty.call(ABBREVIATIONS, upper)) {
    return { kind: 'offset', minutes: ABBREVIATIONS[upper] };
  }
  const backup = String(fallback || '').trim();
  if (isValidIanaTimeZone(backup)) return { kind: 'iana', name: backup };
  return { kind: 'iana', name: 'UTC' };
}

function localParts(date: Date, zone: Zone) {
  if (zone.kind === 'offset') {
    const shifted = new Date(date.getTime() + zone.minutes * 60 * 1000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      weekday: shifted.getUTCDay() === 0 ? 7 : shifted.getUTCDay(),
    };
  }
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone: zone.name,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
  });
  const parts = formatter.formatToParts(date);
  const get = (type: string) => parts.find((part) => part.type === type)?.value || '';
  const weekdays: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: Number(get('hour')),
    minute: Number(get('minute')),
    weekday: weekdays[get('weekday')] || 1,
  };
}

function civilToUtcMs(civil: CivilDate, hour = 0, minute = 0) {
  return Date.UTC(civil.year, civil.month - 1, civil.day, hour, minute, 0, 0);
}

function addCivilDays(civil: CivilDate, days: number): CivilDate {
  const value = new Date(civilToUtcMs(civil) + days * DAY_MS);
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

function zonedToUtc(civil: CivilDate, hour: number, minute: number, zone: Zone) {
  if (zone.kind === 'offset') {
    return new Date(civilToUtcMs(civil, hour, minute) - zone.minutes * 60 * 1000);
  }
  const desired = civilToUtcMs(civil, hour, minute);
  let guess = desired;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const parts = localParts(new Date(guess), zone);
    const represented = civilToUtcMs({ year: parts.year, month: parts.month, day: parts.day }, parts.hour, parts.minute);
    const offset = represented - guess;
    const next = desired - offset;
    if (next === guess) break;
    guess = next;
  }
  return new Date(guess);
}

function toCivilDate(value: Date | string | null | undefined): CivilDate | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate() };
}

function dateKey(civil: CivilDate | null) {
  if (!civil) return '';
  return `${civil.year}-${String(civil.month).padStart(2, '0')}-${String(civil.day).padStart(2, '0')}`;
}

function timeParts(value: Date | string | null | undefined): { hour: number; minute: number } | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return { hour: value.getUTCHours(), minute: value.getUTCMinutes() };
  }
  const text = String(value);
  const match = /^(\d{1,2}):(\d{2})/.exec(text);
  if (match) return { hour: Number(match[1]), minute: Number(match[2]) };
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return null;
  return { hour: parsed.getUTCHours(), minute: parsed.getUTCMinutes() };
}

function entryApplies(entry: ScheduleEntryLike, civil: CivilDate) {
  const startsOn = dateKey(toCivilDate(entry.starts_on));
  const stopsOn = dateKey(toCivilDate(entry.stops_on));
  const current = dateKey(civil);
  if (startsOn && current < startsOn) return false;
  if (stopsOn && current > stopsOn) return false;
  const weekday = new Date(Date.UTC(civil.year, civil.month - 1, civil.day)).getUTCDay() === 0
    ? 7
    : new Date(Date.UTC(civil.year, civil.month - 1, civil.day)).getUTCDay();
  switch (String(entry.repeats || 'never')) {
    case 'daily':
      return true;
    case 'weekdays':
      return weekday <= 5;
    case 'weekends':
      return weekday >= 6;
    case 'weekly':
      return (Number(entry.day) || 1) === weekday;
    case 'monthly':
      return civil.day === (Number(entry.day) || 1);
    case 'yearly':
      return civil.month === (Number(entry.month) || 1) && civil.day === (Number(entry.day) || 1);
    case 'never':
    default:
      return Boolean(startsOn) && current === startsOn;
  }
}

function isHoliday(civil: CivilDate, holidays: ScheduleEntryLike[]) {
  const key = dateKey(civil);
  const monthDay = `${String(civil.month).padStart(2, '0')}-${String(civil.day).padStart(2, '0')}`;
  return holidays.some((entry) => {
    const start = toCivilDate(entry.starts_on);
    const stop = toCivilDate(entry.stops_on);
    if (start && stop) {
      const startKey = dateKey(start);
      const stopKey = dateKey(stop);
      if (key >= startKey && key <= stopKey) return true;
    }
    if (!start) return false;
    const startMonthDay = `${String(start.month).padStart(2, '0')}-${String(start.day).padStart(2, '0')}`;
    const repeats = String(entry.repeats || 'never');
    if (repeats === 'never') return key === dateKey(start);
    return monthDay === startMonthDay;
  });
}

/**
 * Adds SLA grace hours using business hours from a schedule. Time outside the
 * schedule's entries (nights, weekends, and assigned holiday schedules) is not
 * counted. With no schedule, grace hours are counted as calendar hours.
 */
export function addBusinessHours(
  start: Date,
  hours: number,
  schedule: ScheduleLike | null,
  holidays: ScheduleEntryLike[],
  fallbackTimeZone?: string | null,
): Date {
  if (!(hours > 0)) return new Date(start.getTime());
  const entries = schedule?.entries || [];
  if (!schedule || !entries.length) {
    return new Date(start.getTime() + hours * HOUR_MS);
  }

  const zone = resolveZone(schedule.timezone, fallbackTimeZone);
  const startCivil = localParts(start, zone);
  let cursor = start.getTime();
  let remaining = hours * HOUR_MS;

  // Bound the walk so malformed schedules cannot spin forever.
  for (let offset = 0; offset < 3660; offset += 1) {
    const civil = addCivilDays(startCivil, offset);
    if (isHoliday(civil, holidays)) continue;

    const intervals: Array<[number, number]> = [];
    for (const entry of entries) {
      const begins = timeParts(entry.starts_at);
      const ends = timeParts(entry.ends_at);
      if (!begins || !ends || !entryApplies(entry, civil)) continue;
      const from = zonedToUtc(civil, begins.hour, begins.minute, zone).getTime();
      let to = zonedToUtc(civil, ends.hour, ends.minute, zone).getTime();
      if (to <= from) {
        to = zonedToUtc(addCivilDays(civil, 1), ends.hour, ends.minute, zone).getTime();
      }
      if (to > from) intervals.push([from, to]);
    }
    intervals.sort((left, right) => left[0] - right[0]);

    for (const [from, to] of intervals) {
      if (to <= cursor) continue;
      const availableFrom = Math.max(from, cursor);
      const available = to - availableFrom;
      if (remaining <= available) return new Date(availableFrom + remaining);
      remaining -= available;
      cursor = to;
    }
  }

  return new Date(start.getTime() + hours * HOUR_MS);
}

export function scheduleDateSlug(value: Date | string | null | undefined) {
  return dateKey(toCivilDate(value));
}

@Injectable()
export class SlaScheduleService implements OnModuleInit {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(forwardRef(() => NotificationsService)) private readonly notifications: NotificationsService,
  ) {}

  onModuleInit() {
    // Older tickets predate the SLA engine and have an SLA but no deadline.
    void this.backfillMissingDueDates().catch(() => undefined);
  }

  private positiveId(value: unknown) {
    const text = String(value ?? '');
    return /^\d+$/.test(text) && text !== '0' ? Number(text) : 0;
  }

  async getSla(id: unknown) {
    const slaId = this.positiveId(id);
    if (!slaId) return null;
    return this.prisma.sla.findUnique({ where: { id: slaId } });
  }

  async defaultSlaId() {
    const rows = await this.prisma.config.findMany({
      where: { namespace: 'core', key: { in: ['default_sla_id', 'default_sla'] } },
    });
    const current = rows.find((row) => row.key === 'default_sla_id')?.value || rows.find((row) => row.key === 'default_sla')?.value;
    return this.positiveId(current);
  }

  private async defaultScheduleId() {
    const rows = await this.prisma.config.findMany({
      where: { namespace: 'core', key: { in: ['default_schedule', 'schedule_id'] } },
    });
    const current = rows.find((row) => row.key === 'default_schedule')?.value || rows.find((row) => row.key === 'schedule_id')?.value;
    return this.positiveId(current);
  }

  private async defaultTimeZone() {
    const row = await this.prisma.config.findUnique({
      where: { namespace_key: { namespace: 'core', key: 'default_timezone' } },
    });
    return row?.value || 'UTC';
  }

  /**
   * osTicket order: help topic (client) or department (email) first, then the
   * other, then the system default SLA. An SLA chosen by an agent always wins.
   */
  async resolveSlaId(input: {
    explicitSlaId?: unknown;
    source?: unknown;
    topicSlaId?: unknown;
    departmentSlaId?: unknown;
  }) {
    const explicit = this.positiveId(input.explicitSlaId);
    if (explicit) return explicit;
    const topic = this.positiveId(input.topicSlaId);
    const department = this.positiveId(input.departmentSlaId);
    const fallback = await this.defaultSlaId();
    const source = String(input.source || '').toLowerCase();
    if (source === 'email') return department || topic || fallback;
    return topic || department || fallback;
  }

  private async scheduleContext(scheduleId: number) {
    const schedule = await this.prisma.schedule.findUnique({
      where: { id: BigInt(scheduleId) },
      include: { entries: { orderBy: [{ sort: 'asc' }, { id: 'asc' }] } },
    });
    if (!schedule || !(Number(schedule.flags) & 1)) return null;
    let holidayIds: number[] = [];
    try {
      const configuration = await this.prisma.config.findFirst({
        where: { namespace: `schedule.${schedule.id}`, key: 'configuration' },
      });
      const parsed = configuration ? JSON.parse(configuration.value || '{}') : {};
      holidayIds = Array.isArray(parsed.holidays) ? parsed.holidays.map((value: unknown) => this.positiveId(value)).filter(Boolean) : [];
    } catch {
      holidayIds = [];
    }
    const holidays = holidayIds.length
      ? (await this.prisma.schedule.findMany({
          where: { id: { in: holidayIds.map((id) => BigInt(id)) } },
          include: { entries: true },
        })).flatMap((holiday) => holiday.entries)
      : [];
    return { schedule, holidays };
  }

  /**
   * Calculates the estimated SLA deadline for a ticket. Schedule priority:
   * the SLA's schedule, then the department's schedule, then the system
   * default schedule. If none is configured, calendar hours are used.
   */
  async estimateDueDate(input: {
    slaId: unknown;
    start: Date;
    departmentId?: unknown;
  }): Promise<Date | null> {
    const sla = await this.getSla(input.slaId);
    if (!sla || !(Number(sla.flags) & 1)) return null;
    const graceHours = Number(sla.grace_period || 0);
    if (!(graceHours > 0)) return null;

    let scheduleId = this.positiveId(sla.schedule_id);
    if (!scheduleId) {
      const departmentId = this.positiveId(input.departmentId);
      if (departmentId) {
        const department = await this.prisma.department.findUnique({ where: { id: departmentId } });
        scheduleId = this.positiveId(department?.schedule_id);
      }
    }
    if (!scheduleId) scheduleId = await this.defaultScheduleId();

    const fallbackTimeZone = await this.defaultTimeZone();
    if (!scheduleId) return addBusinessHours(input.start, graceHours, null, [], fallbackTimeZone);
    const context = await this.scheduleContext(scheduleId);
    if (!context) return addBusinessHours(input.start, graceHours, null, [], fallbackTimeZone);
    return addBusinessHours(input.start, graceHours, context.schedule, context.holidays, fallbackTimeZone);
  }

  /** Fills SLA deadlines for tickets created before deadlines were calculated. */
  async backfillMissingDueDates() {
    const rows = await this.prisma.ticket.findMany({
      where: { sla_id: { gt: 0 }, duedate: null, est_duedate: null, closed: null },
      orderBy: { ticket_id: 'asc' },
      take: 500,
    });
    for (const row of rows) {
      const due = await this.estimateDueDate({
        slaId: row.sla_id,
        start: row.sla_start ?? row.created,
        departmentId: row.dept_id,
      });
      if (due) {
        await this.prisma.ticket.update({
          where: { ticket_id: row.ticket_id },
          data: { est_duedate: due, updated: new Date() },
        });
      }
    }
    return rows.length;
  }

  /**
   * Recalculates est_duedate (and overdue state) for all non-closed tickets
   * assigned to the given SLA plan, e.g. after the plan's grace period,
   * schedule, or active status changes.
   */
  async recalculateDueDatesForSla(slaId: unknown) {
    const id = this.positiveId(slaId);
    if (!id) return 0;
    const statuses = await this.prisma.ticketStatus.findMany({ select: { id: true, state: true, name: true } });
    const openStatusIds = statuses
      .filter((status) => String(status.state || status.name || '').toLowerCase() !== 'closed')
      .map((status) => status.id);
    if (!openStatusIds.length) return 0;

    const sla = await this.getSla(id);
    const rows = await this.prisma.ticket.findMany({
      where: {
        sla_id: BigInt(id),
        status_id: { in: openStatusIds },
        closed: null,
      },
      select: { ticket_id: true, number: true, dept_id: true, created: true, sla_start: true, duedate: true, est_duedate: true, isoverdue: true, overdue_at: true },
    });

    const now = new Date();
    let updated = 0;
    for (const row of rows) {
      const estimated = await this.estimateDueDate({
        slaId: id,
        start: row.sla_start ?? row.created,
        departmentId: row.dept_id,
      });
      const effectiveDue = row.duedate && estimated
        ? (row.duedate.getTime() > estimated.getTime() ? row.duedate : estimated)
        : (row.duedate || estimated);
      const nextOverdue = effectiveDue && effectiveDue.getTime() <= now.getTime() ? 1 : 0;
      const prevTime = row.est_duedate ? row.est_duedate.getTime() : null;
      const nextTime = estimated ? estimated.getTime() : null;
      const nextOverdueAt = nextOverdue
        ? (Number(row.isoverdue || 0) && row.overdue_at ? row.overdue_at : now)
        : null;
      if (
        prevTime !== nextTime ||
        Number(row.isoverdue || 0) !== nextOverdue ||
        (row.overdue_at ? row.overdue_at.getTime() : null) !== (nextOverdueAt ? nextOverdueAt.getTime() : null)
      ) {
        await this.prisma.ticket.update({
          where: { ticket_id: row.ticket_id },
          data: { est_duedate: estimated, isoverdue: nextOverdue, overdue_at: nextOverdueAt, updated: now },
        });
        if (prevTime !== nextTime) {
          const data = await this.prisma.ticketCdata.findUnique({
            where: { ticket_id: row.ticket_id },
            select: { subject: true },
          });
          await this.notifications.notifyDeadlineChanged(
            {
              id: row.ticket_id,
              number: row.number || String(row.ticket_id),
              subject: data?.subject || '',
            },
            {
              dueAt: effectiveDue,
              slaName: sla?.name || '',
              explicitDue: false,
              audience: 'staff',
              dedupeKey: `deadline:${row.ticket_id}:${now.getTime()}`,
            },
          );
        }
        updated += 1;
      }
    }
    return updated;
  }
}

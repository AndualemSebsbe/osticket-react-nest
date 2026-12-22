import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

export const FILTER_FLAG_INACTIVE_HT = 0x0001;
export const FILTER_FLAG_INACTIVE_DEPT = 0x0002;
export const FILTER_FLAG_DELETED_OBJECT = 0x0004;

const TOPIC_FLAG_ACTIVE = 0x0002;
const TOPIC_FLAG_ARCHIVED = 0x0004;
const DEPT_FLAG_ACTIVE = 0x0004;
const DEPT_FLAG_ARCHIVED = 0x0008;
const TEAM_FLAG_ENABLED = 0x0001;
const SLA_FLAG_ACTIVE = 0x0001;
const STATUS_FLAG_ENABLED = 0x0001;
const FORM_FLAG_DELETED = 0x0002;
const FIELD_FLAG_ENABLED = 0x0001;

const MAX_RULES_PER_FILTER = 25;
const MAX_FILTER_NAME_LENGTH = 32;
const SYSTEM_BANLIST_NAME = 'SYSTEM BAN LIST';

const VALID_TARGETS = ['Any', 'Web', 'API', 'Email'] as const;
export type FilterTarget = (typeof VALID_TARGETS)[number];

const TARGET_LABELS: Record<FilterTarget, string> = {
  Any: 'Any',
  Web: 'Web Forms',
  API: 'API Calls',
  Email: 'Emails',
};

const MATCH_OPERATORS = [
  { value: 'equal', label: 'Equal' },
  { value: 'not_equal', label: 'Not Equal' },
  { value: 'contains', label: 'Contains' },
  { value: 'dn_contain', label: 'Does Not Contain' },
  { value: 'starts', label: 'Starts With' },
  { value: 'ends', label: 'Ends With' },
  { value: 'match', label: 'Matches Regex' },
  { value: 'not_match', label: 'Does Not Match Regex' },
] as const;

const VALID_HOW = new Set<string>(MATCH_OPERATORS.map((o) => o.value));

export const FILTER_ACTION_TYPES = [
  {
    group: 'Ticket',
    type: 'reject',
    label: 'Reject Ticket',
    multiUse: false,
    description: 'Reject incoming matching tickets immediately.',
  },
  {
    group: 'Ticket',
    type: 'dept',
    label: 'Set Department',
    multiUse: false,
    description: 'Route the ticket to a specific active department.',
  },
  {
    group: 'Ticket',
    type: 'pri',
    label: 'Set Priority',
    multiUse: false,
    description: 'Override the ticket priority level.',
  },
  {
    group: 'Ticket',
    type: 'sla',
    label: 'Set SLA Plan',
    multiUse: false,
    description: 'Assign a specific SLA plan to the ticket.',
  },
  {
    group: 'Ticket',
    type: 'team',
    label: 'Assign Team',
    multiUse: false,
    description: 'Automatically assign the ticket to a team.',
  },
  {
    group: 'Ticket',
    type: 'agent',
    label: 'Assign Agent',
    multiUse: false,
    description: 'Automatically assign the ticket to an agent.',
  },
  {
    group: 'Ticket',
    type: 'topic',
    label: 'Set Help Topic',
    multiUse: false,
    description: 'Assign an active help topic to the ticket.',
  },
  {
    group: 'Ticket',
    type: 'status',
    label: 'Set Ticket Status',
    multiUse: false,
    description: 'Set the initial status for the ticket.',
  },
  {
    group: 'Communication',
    type: 'replyto',
    label: 'Use Reply-To Email',
    multiUse: false,
    description: 'Use the Reply-To email header as the requester address.',
  },
  {
    group: 'Communication',
    type: 'noresp',
    label: 'Disable autoresponse',
    multiUse: false,
    description: 'Suppress the new ticket auto-response email.',
  },
  {
    group: 'Communication',
    type: 'canned',
    label: 'Attach Canned Response',
    multiUse: false,
    description: 'Attach a canned response to the matching ticket.',
  },
  {
    group: 'Communication',
    type: 'email',
    label: 'Send an Email',
    multiUse: true,
    description: 'Send a custom email notification (supports multiple actions).',
  },
] as const;

const ACTION_TYPE_MAP = new Map<string, (typeof FILTER_ACTION_TYPES)[number]>(
  FILTER_ACTION_TYPES.map((t) => [t.type, t]),
);

const toStr = (v: unknown) => String(v ?? '');
const toNum = (v: unknown) => Number(v || 0);
const toKey = (v: unknown): bigint => {
  const s = String(v ?? '').trim();
  if (!/^\d+$/.test(s)) return 0n;
  return BigInt(s);
};

function parseJsonObject(value: string | null | undefined): Record<string, unknown> {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function staffDisplayName(s: {
  firstname?: string | null;
  lastname?: string | null;
  username?: string | null;
}) {
  return [s.firstname, s.lastname].filter(Boolean).join(' ').trim() || s.username || '';
}

function isSimpleEmail(val: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(val.trim());
}

/**
 * Compile a user-supplied regex pattern matching osTicket's convention:
 * either bare pattern (compiled case-insensitively with `iu`) or `/pattern/flags`.
 */
function compileRegex(pattern: string): { ok: true; regex: RegExp; normalized: string } | { ok: false; error: string } {
  const raw = pattern.trim();
  if (!raw) return { ok: false, error: 'Regex pattern is required.' };
  const slashMatch = raw.match(/^\/(.+)\/([a-z]*)$/s);
  if (slashMatch) {
    const [, body, rawFlags] = slashMatch;
    // Strip PHP-only flags like 'u' (valid in JS too) and unknown flags carefully
    const flags = rawFlags.replace(/[^dgimsuvy]/g, '');
    try {
      return { ok: true, regex: new RegExp(body, flags), normalized: raw };
    } catch (err) {
      return {
        ok: false,
        error: `Invalid regex: ${err instanceof Error ? err.message : 'syntax error'}`,
      };
    }
  }
  try {
    const regex = new RegExp(raw, 'i');
    return { ok: true, regex, normalized: `/${raw}/i` };
  } catch (err) {
    return {
      ok: false,
      error: `Invalid regex: ${err instanceof Error ? err.message : 'syntax error'}`,
    };
  }
}

export interface FilterRuleInput {
  id?: string | number;
  what?: string;
  how?: string;
  val?: string;
  isactive?: boolean | number;
  notes?: string;
}

export interface FilterActionInput {
  id?: string | number;
  sort?: number;
  type?: string;
  configuration?: Record<string, unknown>;
}

export interface FilterInput {
  name?: string;
  execorder?: number | string;
  isactive?: boolean | number;
  matchAllRules?: boolean | number;
  match_all_rules?: boolean | number;
  stopOnMatch?: boolean | number;
  stop_onmatch?: boolean | number;
  target?: string;
  emailId?: string | number;
  email_id?: string | number;
  targetChannel?: string;
  notes?: string;
  rules?: FilterRuleInput[];
  actions?: FilterActionInput[];
}

export interface FilterWarning {
  code: 'inactive_dept' | 'inactive_topic' | 'deleted_object';
  message: string;
}

export interface FilterEvaluationContext {
  source: 'Web' | 'Email' | 'API' | 'Phone' | 'Other';
  emailId?: number | bigint;
  name: string;
  email: string;
  subject: string;
  body: string;
  replyTo?: string;
  replyToName?: string;
  addressee?: string;
  topicId?: string | number | bigint;
  customFields?: Record<string, string>;
}

export interface FilterEvaluationResult {
  rejected: boolean;
  rejectedBy?: string;
  matchedFilters: string[];
  deptId?: bigint;
  topicId?: bigint;
  priority?: string;
  slaId?: number;
  teamId?: bigint;
  staffId?: bigint;
  statusId?: bigint;
  cannedResponseId?: bigint;
  disableAutoResponse: boolean;
  useReplyTo: boolean;
  emailsToSend: Array<{
    filterName: string;
    recipients: string;
    subject: string;
    message: string;
    fromEmailId?: number;
  }>;
}

interface FilterActionRow {
  id: bigint;
  filter_id: bigint;
  sort: bigint;
  type: string;
  configuration: string | null;
  updated: Date;
}

@Injectable()
export class FiltersService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async queryActions(filterIds?: bigint[]): Promise<FilterActionRow[]> {
    if (filterIds && filterIds.length === 0) return [];
    if (filterIds && filterIds.length > 0) {
      return this.prisma.$queryRawUnsafe<FilterActionRow[]>(
        `SELECT id, filter_id, sort, type, configuration, updated
         FROM "osticket"."ost_filter_action"
         WHERE filter_id = ANY($1::bigint[])
         ORDER BY filter_id ASC, sort ASC, id ASC`,
        filterIds.map((id) => id.toString()),
      );
    }
    return this.prisma.$queryRawUnsafe<FilterActionRow[]>(
      `SELECT id, filter_id, sort, type, configuration, updated
       FROM "osticket"."ost_filter_action"
       ORDER BY filter_id ASC, sort ASC, id ASC`,
    );
  }

  private async deleteActionsByFilterIds(
    client: { $executeRawUnsafe: typeof PrismaService.prototype.$executeRawUnsafe },
    filterIds: bigint[],
  ) {
    if (!filterIds.length) return;
    await client.$executeRawUnsafe(
      `DELETE FROM "osticket"."ost_filter_action" WHERE filter_id = ANY($1::bigint[])`,
      filterIds.map((id) => id.toString()),
    );
  }

  private async insertActions(
    client: { $executeRawUnsafe: typeof PrismaService.prototype.$executeRawUnsafe },
    filterId: bigint,
    actions: Array<{ sort: bigint; type: string; configuration: string }>,
    timestamp: Date,
  ) {
    for (const a of actions) {
      await client.$executeRawUnsafe(
        `INSERT INTO "osticket"."ost_filter_action" (filter_id, sort, type, configuration, updated)
         VALUES ($1::bigint, $2::bigint, $3, $4, $5)`,
        filterId.toString(),
        a.sort.toString(),
        a.type,
        a.configuration,
        timestamp,
      );
    }
  }

  private async loadLookups() {
    const [
      emails,
      departments,
      staff,
      teams,
      topics,
      statuses,
      priorities,
      slas,
      cannedResponses,
      forms,
      formFields,
      lists,
      listItems,
    ] = await Promise.all([
      this.prisma.email.findMany({ orderBy: [{ name: 'asc' }, { email: 'asc' }] }),
      this.prisma.department.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.staff.findMany({ orderBy: [{ firstname: 'asc' }, { lastname: 'asc' }] }),
      this.prisma.team.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.helpTopic.findMany({ orderBy: { topic: 'asc' } }),
      this.prisma.ticketStatus.findMany({ orderBy: [{ sort: 'asc' }, { name: 'asc' }] }),
      this.prisma.ticketPriority.findMany({ orderBy: { priority_urgency: 'desc' } }),
      this.prisma.sla.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.cannedResponse.findMany({ orderBy: { title: 'asc' } }),
      this.prisma.form.findMany({ orderBy: [{ type: 'asc' }, { title: 'asc' }] }),
      this.prisma.formField.findMany({ orderBy: [{ form_id: 'asc' }, { sort: 'asc' }, { id: 'asc' }] }),
      this.prisma.list.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.listItems.findMany({ orderBy: [{ list_id: 'asc' }, { sort: 'asc' }, { value: 'asc' }] }),
    ]);

    const emailOptions = emails.map((e) => ({
      id: toStr(e.email_id),
      email: e.email,
      name: e.name,
      label: e.name ? `${e.name} <${e.email}>` : e.email,
    }));

    const deptOptions = departments.map((d) => {
      const flags = toNum(d.flags);
      const archived = Boolean(flags & DEPT_FLAG_ARCHIVED);
      const active = (Boolean(flags & DEPT_FLAG_ACTIVE) || flags === 0) && !archived;
      return {
        id: toStr(d.id),
        name: d.name,
        active,
        archived,
      };
    });

    const staffOptions = staff.map((s) => ({
      id: toStr(s.staff_id),
      name: staffDisplayName(s),
      username: s.username,
      email: s.email,
      active: toNum(s.isactive) === 1,
      departmentId: toStr(s.dept_id),
    }));

    const teamOptions = teams.map((t) => ({
      id: toStr(t.team_id),
      name: t.name,
      enabled: Boolean(toNum(t.flags) & TEAM_FLAG_ENABLED),
    }));

    const topicOptions = topics.map((t) => {
      const flags = toNum(t.flags);
      const active = Boolean(flags & TOPIC_FLAG_ACTIVE);
      const archived = Boolean(flags & TOPIC_FLAG_ARCHIVED);
      return {
        id: toStr(t.topic_id),
        name: t.topic,
        active,
        status: active ? 'active' : archived ? 'archived' : 'disabled',
      };
    });

    const statusOptions = statuses.map((s) => {
      const flags = toNum(s.flags);
      return {
        id: toStr(s.id),
        name: s.name,
        state: (s.state || 'open').toLowerCase(),
        enabled: Boolean(flags & STATUS_FLAG_ENABLED) || flags === 0,
      };
    });

    const priorityOptions = priorities.map((p) => ({
      id: toStr(p.priority_id),
      name: p.priority,
      desc: p.priority_desc || p.priority,
      color: p.priority_color || '',
      urgency: toNum(p.priority_urgency),
    }));

    const slaOptions = slas.map((s) => ({
      id: toStr(s.id),
      name: s.name,
      active: Boolean(toNum(s.flags) & SLA_FLAG_ACTIVE),
      gracePeriod: toNum(s.grace_period),
    }));

    const cannedOptions = cannedResponses.map((c) => ({
      id: toStr(c.canned_id),
      title: c.title,
      enabled: toNum(c.isenabled) === 1,
      deptId: toStr(c.dept_id),
    }));

    const listItemsByListId = new Map<string, Array<{ id: string; value: string; extra: string; active: boolean }>>();
    for (const item of listItems) {
      const lid = toStr(item.list_id);
      const arr = listItemsByListId.get(lid) || [];
      arr.push({
        id: toStr(item.id),
        value: item.value,
        extra: item.extra || '',
        active: toNum(item.status) === 1,
      });
      listItemsByListId.set(lid, arr);
    }

    const listOptions = lists.map((l) => ({
      id: toStr(l.id),
      name: l.name,
      items: listItemsByListId.get(toStr(l.id)) || [],
    }));
    const listMap = new Map(listOptions.map((l) => [l.id, l]));

    const fieldsByForm = new Map<string, typeof formFields>();
    for (const f of formFields) {
      const fid = toStr(f.form_id);
      const arr = fieldsByForm.get(fid) || [];
      arr.push(f);
      fieldsByForm.set(fid, arr);
    }

    const formOptions = forms.map((form) => {
      const deleted = Boolean(toNum(form.flags) & FORM_FLAG_DELETED);
      const fields = (fieldsByForm.get(toStr(form.id)) || [])
        .filter((fld) => !['break', 'memo', 'section'].includes(String(fld.type || '').toLowerCase()))
        .map((fld) => {
          const config = parseJsonObject(fld.configuration);
          const listMatch = String(fld.type || '').match(/^list-(\d+)$/);
          const listId = listMatch ? listMatch[1] : config.list_id ? toStr(config.list_id) : undefined;
          const list = listId ? listMap.get(listId) : undefined;
          return {
            id: toStr(fld.id),
            key: `field.${toStr(fld.id)}`,
            name: fld.name || '',
            label: fld.label || fld.name || `Field #${toStr(fld.id)}`,
            type: fld.type,
            enabled: Boolean(toNum(fld.flags ?? 1) & FIELD_FLAG_ENABLED),
            listId: list?.id,
            listName: list?.name,
          };
        });
      return {
        id: toStr(form.id),
        title: form.title || form.name || `Form #${toStr(form.id)}`,
        type: form.type,
        deleted,
        fields,
      };
    });

    const matchGroups: Array<{
      group: string;
      items: Array<{ key: string; label: string; listId?: string; fieldType?: string }>;
    }> = [
      {
        group: 'User Information',
        items: [
          { key: 'name', label: 'Name' },
          { key: 'email', label: 'Email' },
        ],
      },
      {
        group: 'Email Meta-Data',
        items: [
          { key: 'reply-to', label: 'Reply-To Email' },
          { key: 'reply-to-name', label: 'Reply-To Name' },
          { key: 'addressee', label: 'Addressee (To and Cc)' },
        ],
      },
    ];

    const appendFormGroup = (groupName: string, formType: string, prefixLabel?: string) => {
      const items: Array<{ key: string; label: string; listId?: string; fieldType?: string }> = [];
      for (const form of formOptions) {
        if (form.type !== formType || form.deleted) continue;
        for (const fld of form.fields) {
          items.push({
            key: fld.key,
            label: `${prefixLabel || form.title} / ${fld.label}`,
            listId: fld.listId,
            fieldType: fld.type,
          });
        }
      }
      if (items.length) matchGroups.push({ group: groupName, items });
    };

    appendFormGroup('User Data', 'U', 'User');
    appendFormGroup('Ticket Data', 'T', 'Ticket');
    appendFormGroup('Organization Data', 'O', 'Organization');
    appendFormGroup('Custom Forms', 'G');

    matchGroups.push({
      group: 'Help Topic',
      items: [{ key: 'topicId', label: 'Topic ID' }],
    });

    // Maps for fast lookups
    const emailMap = new Map(emailOptions.map((e) => [e.id, e]));
    const deptMap = new Map(deptOptions.map((d) => [d.id, d]));
    const staffMap = new Map(staffOptions.map((s) => [s.id, s]));
    const teamMap = new Map(teamOptions.map((t) => [t.id, t]));
    const topicMap = new Map(topicOptions.map((t) => [t.id, t]));
    const statusMap = new Map(statusOptions.map((s) => [s.id, s]));
    const priorityMap = new Map(priorityOptions.map((p) => [p.id, p]));
    const slaMap = new Map(slaOptions.map((s) => [s.id, s]));
    const cannedMap = new Map(cannedOptions.map((c) => [c.id, c]));
    const matchKeySet = new Set<string>();
    const matchLabelMap = new Map<string, string>();
    for (const g of matchGroups) {
      for (const item of g.items) {
        matchKeySet.add(item.key);
        matchLabelMap.set(item.key, item.label);
      }
    }

    return {
      options: {
        targets: VALID_TARGETS.map((value) => ({ value, label: TARGET_LABELS[value] })),
        emails: emailOptions,
        departments: deptOptions,
        staff: staffOptions,
        teams: teamOptions,
        topics: topicOptions,
        statuses: statusOptions,
        priorities: priorityOptions,
        slas: slaOptions,
        cannedResponses: cannedOptions,
        forms: formOptions,
        lists: listOptions,
        matchGroups,
        matchOperators: MATCH_OPERATORS.map((o) => ({ value: o.value, label: o.label })),
        actionTypes: FILTER_ACTION_TYPES.map((t) => ({ ...t })),
      },
      maps: {
        emailMap,
        deptMap,
        staffMap,
        teamMap,
        topicMap,
        statusMap,
        priorityMap,
        slaMap,
        cannedMap,
        listMap,
        matchKeySet,
        matchLabelMap,
      },
    };
  }

  private summarizeAction(
    type: string,
    config: Record<string, unknown>,
    maps: Awaited<ReturnType<FiltersService['loadLookups']>>['maps'],
  ): { label: string; summary: string; warning?: string; flag?: number } {
    const meta = ACTION_TYPE_MAP.get(type);
    const label = meta?.label || type;

    switch (type) {
      case 'reject':
        return { label, summary: 'Reject Ticket' };
      case 'replyto':
        return { label, summary: 'Use the Reply-To email header' };
      case 'noresp':
        return { label, summary: 'Disable new ticket auto-response' };
      case 'dept': {
        const id = toStr(config.dept_id ?? '');
        const dept = maps.deptMap.get(id);
        if (!dept) return { label, summary: `Department #${id || '—'} (deleted)`, warning: 'Selected department no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        if (!dept.active) return { label, summary: `${dept.name} (inactive)`, warning: 'Department must be active.', flag: FILTER_FLAG_INACTIVE_DEPT };
        return { label, summary: dept.name };
      }
      case 'topic': {
        const id = toStr(config.topic_id ?? '');
        const topic = maps.topicMap.get(id);
        if (!topic) return { label, summary: `Help Topic #${id || '—'} (deleted)`, warning: 'Selected help topic no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        if (!topic.active) return { label, summary: `${topic.name} (${topic.status})`, warning: 'Help Topic must be active.', flag: FILTER_FLAG_INACTIVE_HT };
        return { label, summary: topic.name };
      }
      case 'pri': {
        const id = toStr(config.priority ?? '');
        const pri = maps.priorityMap.get(id);
        if (!pri) return { label, summary: `Priority #${id || '—'} (deleted)`, warning: 'Selected priority no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        return { label, summary: pri.desc };
      }
      case 'sla': {
        const id = toStr(config.sla_id ?? '');
        const sla = maps.slaMap.get(id);
        if (!sla) return { label, summary: `SLA #${id || '—'} (deleted)`, warning: 'Selected SLA plan no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        return { label, summary: sla.active ? sla.name : `${sla.name} (disabled)` };
      }
      case 'team': {
        const id = toStr(config.team_id ?? '');
        const team = maps.teamMap.get(id);
        if (!team) return { label, summary: `Team #${id || '—'} (deleted)`, warning: 'Selected team no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        return { label, summary: team.enabled ? team.name : `${team.name} (disabled)` };
      }
      case 'agent': {
        const id = toStr(config.staff_id ?? '');
        const staff = maps.staffMap.get(id);
        if (!staff) return { label, summary: `Agent #${id || '—'} (deleted)`, warning: 'Selected agent no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        return { label, summary: staff.active ? staff.name : `${staff.name} (inactive)` };
      }
      case 'status': {
        const id = toStr(config.status_id ?? '');
        const status = maps.statusMap.get(id);
        if (!status) return { label, summary: `Status #${id || '—'} (deleted)`, warning: 'Selected status no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        return { label, summary: status.enabled ? status.name : `${status.name} (disabled)` };
      }
      case 'canned': {
        const id = toStr(config.canned_id ?? '');
        const canned = maps.cannedMap.get(id);
        if (!canned) return { label, summary: `Canned Response #${id || '—'} (deleted)`, warning: 'Selected canned response no longer exists.', flag: FILTER_FLAG_DELETED_OBJECT };
        return { label, summary: canned.enabled ? canned.title : `${canned.title} (disabled)` };
      }
      case 'email': {
        const recipients = toStr(config.recipients || '').trim();
        const subject = toStr(config.subject || '').trim();
        const fromId = toStr(config.from ?? '');
        const fromEmail = fromId ? maps.emailMap.get(fromId) : undefined;
        const flag = fromId && fromId !== '0' && !fromEmail ? FILTER_FLAG_DELETED_OBJECT : undefined;
        return {
          label,
          summary: recipients ? `To: ${recipients}${subject ? ` — ${subject}` : ''}` : 'Send an Email',
          warning: flag ? 'Selected From email no longer exists.' : undefined,
          flag,
        };
      }
      default:
        return { label, summary: type };
    }
  }

  private formatFilter(
    filter: {
      id: bigint;
      execorder: bigint;
      isactive: number;
      flags: bigint | null;
      status: bigint;
      match_all_rules: number;
      stop_onmatch: number;
      target: string;
      email_id: bigint;
      name: string;
      notes: string | null;
      created: Date;
      updated: Date;
    },
    rules: Array<{
      id: bigint;
      filter_id: bigint;
      what: string;
      how: string;
      val: string;
      isactive: number;
      notes: string;
      created: Date;
      updated: Date;
    }>,
    actions: Array<{
      id: bigint;
      filter_id: bigint;
      sort: bigint;
      type: string;
      configuration: string | null;
      updated: Date;
    }>,
    maps: Awaited<ReturnType<FiltersService['loadLookups']>>['maps'],
  ) {
    const target = VALID_TARGETS.includes(filter.target as FilterTarget)
      ? (filter.target as FilterTarget)
      : 'Any';
    const emailId = toStr(filter.email_id);
    const targetEmail = emailId !== '0' ? maps.emailMap.get(emailId) : undefined;
    const targetLabel =
      target === 'Email' && emailId !== '0'
        ? targetEmail?.label || `Email #${emailId} (deleted)`
        : TARGET_LABELS[target];
    const targetChannel = target === 'Email' && emailId !== '0' ? emailId : target;

    const storedFlags = toNum(filter.flags);
    let computedFlags = storedFlags;
    const warnings: FilterWarning[] = [];

    const formattedActions = actions
      .sort((a, b) => toNum(a.sort) - toNum(b.sort) || (a.id < b.id ? -1 : 1))
      .map((a) => {
        const configuration = parseJsonObject(a.configuration);
        const info = this.summarizeAction(a.type, configuration, maps);
        if (info.flag) computedFlags |= info.flag;
        return {
          id: toStr(a.id),
          sort: toNum(a.sort),
          type: a.type,
          label: info.label,
          summary: info.summary,
          configuration,
          warning: info.warning,
        };
      });

    if (target === 'Email' && emailId !== '0' && !targetEmail) {
      computedFlags |= FILTER_FLAG_DELETED_OBJECT;
    }

    if (computedFlags & FILTER_FLAG_INACTIVE_DEPT) {
      warnings.push({ code: 'inactive_dept', message: 'Inactive Department Selected' });
    }
    if (computedFlags & FILTER_FLAG_INACTIVE_HT) {
      warnings.push({ code: 'inactive_topic', message: 'Inactive Help Topic Selected' });
    }
    if (computedFlags & FILTER_FLAG_DELETED_OBJECT) {
      warnings.push({ code: 'deleted_object', message: 'Deleted Object Selected' });
    }

    const formattedRules = rules.map((r) => ({
      id: toStr(r.id),
      what: r.what,
      whatLabel: maps.matchLabelMap.get(r.what) || r.what,
      how: r.how,
      howLabel: MATCH_OPERATORS.find((o) => o.value === r.how)?.label || r.how,
      val: r.val,
      isactive: toNum(r.isactive) === 1,
      notes: r.notes || '',
    }));

    return {
      id: toStr(filter.id),
      name: filter.name,
      execorder: toNum(filter.execorder),
      isactive: toNum(filter.isactive) === 1,
      flags: computedFlags,
      status: toNum(filter.status),
      matchAllRules: toNum(filter.match_all_rules) === 1,
      stopOnMatch: toNum(filter.stop_onmatch) === 1,
      target,
      emailId,
      targetChannel,
      targetLabel,
      notes: filter.notes || '',
      ruleCount: formattedRules.length,
      actionCount: formattedActions.length,
      rules: formattedRules,
      actions: formattedActions,
      warnings,
      created: filter.created.toISOString(),
      updated: filter.updated.toISOString(),
    };
  }

  async list() {
    const [lookups, filters, rules, actions] = await Promise.all([
      this.loadLookups(),
      this.prisma.filter.findMany({
        where: { name: { not: SYSTEM_BANLIST_NAME } },
        orderBy: [{ execorder: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.filterRule.findMany({ orderBy: [{ filter_id: 'asc' }, { id: 'asc' }] }),
      this.queryActions(),
    ]);

    const rulesByFilter = new Map<string, typeof rules>();
    for (const r of rules) {
      const k = toStr(r.filter_id);
      const list = rulesByFilter.get(k) || [];
      list.push(r);
      rulesByFilter.set(k, list);
    }

    const actionsByFilter = new Map<string, typeof actions>();
    for (const a of actions) {
      const k = toStr(a.filter_id);
      const list = actionsByFilter.get(k) || [];
      list.push(a);
      actionsByFilter.set(k, list);
    }

    return {
      filters: filters.map((f) =>
        this.formatFilter(
          f,
          rulesByFilter.get(toStr(f.id)) || [],
          actionsByFilter.get(toStr(f.id)) || [],
          lookups.maps,
        ),
      ),
      options: lookups.options,
    };
  }

  async getOptions() {
    const lookups = await this.loadLookups();
    return { options: lookups.options };
  }

  async get(idStr: string) {
    const id = toKey(idStr);
    if (id <= 0n) throw new NotFoundException('Ticket filter not found.');

    const [lookups, filter, rules, actions] = await Promise.all([
      this.loadLookups(),
      this.prisma.filter.findUnique({ where: { id } }),
      this.prisma.filterRule.findMany({ where: { filter_id: id }, orderBy: { id: 'asc' } }),
      this.queryActions([id]),
    ]);

    if (!filter || filter.name.toUpperCase() === SYSTEM_BANLIST_NAME) {
      throw new NotFoundException('Ticket filter not found.');
    }

    return {
      filter: this.formatFilter(filter, rules, actions, lookups.maps),
      options: lookups.options,
    };
  }

  private async validateAndNormalize(
    input: FilterInput,
    existingId: bigint | null,
    maps: Awaited<ReturnType<FiltersService['loadLookups']>>['maps'],
  ) {
    const name = String(input.name ?? '').trim();
    if (!name) throw new BadRequestException('Filter name is required.');
    if (name.toUpperCase() === SYSTEM_BANLIST_NAME) {
      throw new BadRequestException('This filter name is reserved for the system ban list.');
    }
    if (name.length > MAX_FILTER_NAME_LENGTH) {
      throw new BadRequestException(`Filter name must be ${MAX_FILTER_NAME_LENGTH} characters or fewer.`);
    }

    const duplicate = await this.prisma.filter.findFirst({
      where: {
        name: { equals: name, mode: 'insensitive' },
        ...(existingId ? { id: { not: existingId } } : {}),
      },
      select: { id: true },
    });
    if (duplicate) throw new ConflictException('A ticket filter with that name already exists.');

    const rawOrder = String(input.execorder ?? '').trim();
    if (!rawOrder || !/^\d+$/.test(rawOrder)) {
      throw new BadRequestException('Execution order must be a positive number.');
    }
    const execorder = Number(rawOrder);
    if (!Number.isFinite(execorder) || execorder < 1 || execorder > 99999) {
      throw new BadRequestException('Execution order must be between 1 and 99999.');
    }

    // Resolve target channel: may be 'Any' | 'Web' | 'API' | 'Email' OR a numeric ost_email.email_id
    const rawTargetChannel = String(input.targetChannel ?? input.target ?? '').trim();
    let target: FilterTarget = 'Any';
    let emailId = 0n;

    if (!rawTargetChannel) {
      throw new BadRequestException('Target channel is required.');
    }

    if (/^\d+$/.test(rawTargetChannel)) {
      const email = maps.emailMap.get(rawTargetChannel);
      if (!email) throw new BadRequestException('Selected system email was not found.');
      target = 'Email';
      emailId = BigInt(rawTargetChannel);
    } else if (VALID_TARGETS.includes(rawTargetChannel as FilterTarget)) {
      target = rawTargetChannel as FilterTarget;
      const explicitEmailId = toKey(input.emailId ?? input.email_id ?? 0);
      if (target === 'Email' && explicitEmailId > 0n) {
        if (!maps.emailMap.has(toStr(explicitEmailId))) {
          throw new BadRequestException('Selected system email was not found.');
        }
        emailId = explicitEmailId;
      }
    } else {
      throw new BadRequestException('Unknown or invalid target channel.');
    }

    const isactive = input.isactive === undefined ? 1 : input.isactive ? 1 : 0;
    const matchAllRules = (input.matchAllRules ?? input.match_all_rules) ? 1 : 0;
    const stopOnMatch = (input.stopOnMatch ?? input.stop_onmatch) ? 1 : 0;
    const notes = typeof input.notes === 'string' ? input.notes : '';

    // Validate rules
    const rawRules = Array.isArray(input.rules) ? input.rules : [];
    const rules: Array<{ what: string; how: string; val: string; isactive: number; notes: string }> = [];
    const seenRuleKeys = new Set<string>();

    for (let i = 0; i < rawRules.length; i++) {
      const r = rawRules[i];
      const what = String(r?.what ?? '').trim();
      const how = String(r?.how ?? '').trim();
      let val = String(r?.val ?? '').trim();
      if (!what && !how && !val) continue;

      if (!what || (!maps.matchKeySet.has(what) && !/^field\.\d+$/.test(what))) {
        throw new BadRequestException(`Rule #${i + 1}: Select a valid field to match.`);
      }
      if (!how || !VALID_HOW.has(how)) {
        throw new BadRequestException(`Rule #${i + 1}: Select a valid matching operator.`);
      }
      if (!val) {
        throw new BadRequestException(`Rule #${i + 1}: Value is required.`);
      }
      if (val.length > 255) {
        throw new BadRequestException(`Rule #${i + 1}: Value must be 255 characters or fewer.`);
      }
      if (what === 'email' && how === 'equal' && !isSimpleEmail(val)) {
        throw new BadRequestException(`Rule #${i + 1}: A valid email address is required for "Equal" matching.`);
      }
      if (how === 'match' || how === 'not_match') {
        const compiled = compileRegex(val);
        if (!compiled.ok) {
          throw new BadRequestException(`Rule #${i + 1}: ${compiled.error}`);
        }
        val = compiled.normalized;
        if (val.length > 255) {
          throw new BadRequestException(`Rule #${i + 1}: Regex pattern is too long (max 255 chars).`);
        }
      }

      const dedupeKey = `${what}|${how}|${val.toLowerCase()}`;
      if (seenRuleKeys.has(dedupeKey)) continue;
      seenRuleKeys.add(dedupeKey);

      rules.push({
        what,
        how,
        val,
        isactive: r?.isactive === undefined ? 1 : r.isactive ? 1 : 0,
        notes: String(r?.notes ?? '').slice(0, 255),
      });
    }

    if (rules.length === 0) {
      throw new BadRequestException('You must set at least one filter rule.');
    }
    if (rules.length > MAX_RULES_PER_FILTER) {
      throw new BadRequestException(`A filter can have at most ${MAX_RULES_PER_FILTER} rules.`);
    }

    // Validate actions
    const rawActions = Array.isArray(input.actions) ? input.actions : [];
    const actions: Array<{ sort: bigint; type: string; configuration: string }> = [];
    const usedSingleActions = new Set<string>();

    for (let i = 0; i < rawActions.length; i++) {
      const a = rawActions[i];
      const type = String(a?.type ?? '').trim();
      const meta = ACTION_TYPE_MAP.get(type);
      if (!meta) {
        throw new BadRequestException(`Action #${i + 1}: Unknown filter action type "${type}".`);
      }
      if (!meta.multiUse && usedSingleActions.has(type)) {
        throw new BadRequestException(`Action "${meta.label}" can only be added once per filter.`);
      }
      usedSingleActions.add(type);

      const cfg = a?.configuration && typeof a.configuration === 'object' ? a.configuration : {};
      let normalizedConfig: Record<string, unknown> = {};

      switch (type) {
        case 'reject':
        case 'replyto':
        case 'noresp':
          normalizedConfig = {};
          break;
        case 'dept': {
          const id = toStr(cfg.dept_id ?? '').trim();
          const dept = maps.deptMap.get(id);
          if (!id || id === '0' || !dept || !dept.active) {
            throw new BadRequestException('Unable to save: Please choose an active Department.');
          }
          normalizedConfig = { dept_id: Number(id) };
          break;
        }
        case 'topic': {
          const id = toStr(cfg.topic_id ?? '').trim();
          const topic = maps.topicMap.get(id);
          if (!id || id === '0' || !topic || !topic.active) {
            throw new BadRequestException('Unable to save: Please choose an active Help Topic.');
          }
          normalizedConfig = { topic_id: Number(id) };
          break;
        }
        case 'pri': {
          const id = toStr(cfg.priority ?? '').trim();
          if (!id || !maps.priorityMap.has(id)) {
            throw new BadRequestException('Unable to save: Please select a valid Priority.');
          }
          normalizedConfig = { priority: Number(id) };
          break;
        }
        case 'sla': {
          const id = toStr(cfg.sla_id ?? '').trim();
          if (!id || id === '0' || !maps.slaMap.has(id)) {
            throw new BadRequestException('Unable to save: Please select a valid SLA Plan.');
          }
          normalizedConfig = { sla_id: Number(id) };
          break;
        }
        case 'team': {
          const id = toStr(cfg.team_id ?? '').trim();
          if (!id || id === '0' || !maps.teamMap.has(id)) {
            throw new BadRequestException('Unable to save: Please select a valid Team.');
          }
          normalizedConfig = { team_id: Number(id) };
          break;
        }
        case 'agent': {
          const id = toStr(cfg.staff_id ?? '').trim();
          if (!id || id === '0' || !maps.staffMap.has(id)) {
            throw new BadRequestException('Unable to save: Please select a valid Agent.');
          }
          normalizedConfig = { staff_id: Number(id) };
          break;
        }
        case 'status': {
          const id = toStr(cfg.status_id ?? '').trim();
          if (!id || id === '0' || !maps.statusMap.has(id)) {
            throw new BadRequestException('Unable to save: Please select a valid Ticket Status.');
          }
          normalizedConfig = { status_id: Number(id) };
          break;
        }
        case 'canned': {
          const id = toStr(cfg.canned_id ?? '').trim();
          if (!id || id === '0' || !maps.cannedMap.has(id)) {
            throw new BadRequestException('Unable to save: Please select a valid Canned Response.');
          }
          normalizedConfig = { canned_id: Number(id) };
          break;
        }
        case 'email': {
          const recipients = String(cfg.recipients ?? '').trim();
          const subject = String(cfg.subject ?? '').trim();
          const message = String(cfg.message ?? '').trim();
          const from = toStr(cfg.from ?? '').trim();
          if (!recipients) throw new BadRequestException('Send an Email: Recipients field is required.');
          const tokens = recipients
            .split(',')
            .map((t) => t.trim())
            .filter(Boolean);
          if (!tokens.length) throw new BadRequestException('Send an Email: Enter at least one recipient.');
          for (const token of tokens) {
            if (token === '%{user}') continue;
            const angle = token.match(/<([^>]+)>/);
            const addr = angle ? angle[1].trim() : token;
            if (!isSimpleEmail(addr)) {
              throw new BadRequestException(`Send an Email: Invalid recipient address "${token}".`);
            }
          }
          if (!subject) throw new BadRequestException('Send an Email: Subject is required.');
          if (!message) throw new BadRequestException('Send an Email: Message is required.');
          if (from && from !== '0' && !maps.emailMap.has(from)) {
            throw new BadRequestException('Send an Email: Selected From Email does not exist.');
          }
          normalizedConfig = {
            recipients,
            subject,
            message,
            from: from && from !== '0' ? Number(from) : 0,
          };
          break;
        }
      }

      actions.push({
        sort: BigInt(i),
        type,
        configuration: JSON.stringify(normalizedConfig),
      });
    }

    return {
      name,
      execorder: BigInt(execorder),
      isactive,
      match_all_rules: matchAllRules,
      stop_onmatch: stopOnMatch,
      target,
      email_id: emailId,
      notes,
      rules,
      actions,
    };
  }

  async create(input: FilterInput) {
    const lookups = await this.loadLookups();
    const data = await this.validateAndNormalize(input, null, lookups.maps);
    const timestamp = new Date();

    const created = await this.prisma.$transaction(async (tx) => {
      const filter = await tx.filter.create({
        data: {
          name: data.name,
          execorder: data.execorder,
          isactive: data.isactive,
          flags: 0n,
          status: 0n,
          match_all_rules: data.match_all_rules,
          stop_onmatch: data.stop_onmatch,
          target: data.target,
          email_id: data.email_id,
          notes: data.notes,
          created: timestamp,
          updated: timestamp,
        },
      });

      if (data.rules.length) {
        await tx.filterRule.createMany({
          data: data.rules.map((r) => ({
            filter_id: filter.id,
            what: r.what,
            how: r.how,
            val: r.val,
            isactive: r.isactive,
            notes: r.notes,
            created: timestamp,
            updated: timestamp,
          })),
        });
      }

      if (data.actions.length) {
        await this.insertActions(tx, filter.id, data.actions, timestamp);
      }

      return filter;
    });

    const result = await this.get(toStr(created.id));
    return { saved: true, id: toStr(created.id), filter: result.filter };
  }

  async update(idStr: string, input: FilterInput) {
    const id = toKey(idStr);
    if (id <= 0n) throw new NotFoundException('Ticket filter not found.');

    const existing = await this.prisma.filter.findUnique({ where: { id } });
    if (!existing || existing.name.toUpperCase() === SYSTEM_BANLIST_NAME) {
      throw new NotFoundException('Ticket filter not found.');
    }

    const lookups = await this.loadLookups();
    const data = await this.validateAndNormalize(input, id, lookups.maps);
    const timestamp = new Date();

    // Clear stale inactive/deleted warning flags on a clean save
    const clearedFlags =
      existing.flags !== null
        ? existing.flags & ~BigInt(FILTER_FLAG_INACTIVE_HT | FILTER_FLAG_INACTIVE_DEPT | FILTER_FLAG_DELETED_OBJECT)
        : 0n;

    await this.prisma.$transaction(async (tx) => {
      await tx.filter.update({
        where: { id },
        data: {
          name: data.name,
          execorder: data.execorder,
          isactive: data.isactive,
          flags: clearedFlags,
          match_all_rules: data.match_all_rules,
          stop_onmatch: data.stop_onmatch,
          target: data.target,
          email_id: data.email_id,
          notes: data.notes,
          updated: timestamp,
        },
      });

      await tx.filterRule.deleteMany({ where: { filter_id: id } });
      if (data.rules.length) {
        await tx.filterRule.createMany({
          data: data.rules.map((r) => ({
            filter_id: id,
            what: r.what,
            how: r.how,
            val: r.val,
            isactive: r.isactive,
            notes: r.notes,
            created: timestamp,
            updated: timestamp,
          })),
        });
      }

      await this.deleteActionsByFilterIds(tx, [id]);
      if (data.actions.length) {
        await this.insertActions(tx, id, data.actions, timestamp);
      }
    });

    const result = await this.get(toStr(id));
    return { saved: true, id: toStr(id), filter: result.filter };
  }

  async remove(idStr: string) {
    const id = toKey(idStr);
    if (id <= 0n) throw new NotFoundException('Ticket filter not found.');

    const existing = await this.prisma.filter.findUnique({ where: { id } });
    if (!existing || existing.name.toUpperCase() === SYSTEM_BANLIST_NAME) {
      throw new NotFoundException('Ticket filter not found.');
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.filterRule.deleteMany({ where: { filter_id: id } });
      await this.deleteActionsByFilterIds(tx, [id]);
      await tx.filter.delete({ where: { id } });
    });

    return { deleted: true, id: toStr(id) };
  }

  async massAction(action: string, ids: Array<string | number>) {
    const normalized = String(action || '').toLowerCase().trim();
    if (!['enable', 'disable', 'delete'].includes(normalized)) {
      throw new BadRequestException('Unknown mass action.');
    }

    const filterIds = Array.from(new Set(ids.map((id) => toKey(id)).filter((id) => id > 0n)));
    if (!filterIds.length) {
      throw new BadRequestException('Select at least one ticket filter.');
    }

    const eligible = await this.prisma.filter.findMany({
      where: {
        id: { in: filterIds },
        name: { not: SYSTEM_BANLIST_NAME },
      },
      select: { id: true },
    });
    const eligibleIds = eligible.map((f) => f.id);
    if (!eligibleIds.length) {
      throw new NotFoundException('No matching ticket filters found.');
    }

    const timestamp = new Date();
    if (normalized === 'enable' || normalized === 'disable') {
      const updated = await this.prisma.filter.updateMany({
        where: { id: { in: eligibleIds } },
        data: { isactive: normalized === 'enable' ? 1 : 0, updated: timestamp },
      });
      return { action: normalized, count: updated.count };
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.filterRule.deleteMany({ where: { filter_id: { in: eligibleIds } } });
      await this.deleteActionsByFilterIds(tx, eligibleIds);
      await tx.filter.deleteMany({ where: { id: { in: eligibleIds } } });
    });

    return { action: 'delete', count: eligibleIds.length };
  }

  /**
   * Evaluate active ticket filters in execution order against an incoming ticket payload
   * and return the merged mutations (or rejection flag).
   */
  async evaluate(ctx: FilterEvaluationContext): Promise<FilterEvaluationResult> {
    const result: FilterEvaluationResult = {
      rejected: false,
      matchedFilters: [],
      disableAutoResponse: false,
      useReplyTo: false,
      emailsToSend: [],
    };

    const filters = await this.prisma.filter.findMany({
      where: {
        isactive: 1,
        name: { not: SYSTEM_BANLIST_NAME },
      },
      orderBy: [{ execorder: 'asc' }, { id: 'asc' }],
    });
    if (!filters.length) return result;

    const filterIds = filters.map((f) => f.id);
    const [rules, actions, priorities] = await Promise.all([
      this.prisma.filterRule.findMany({
        where: { filter_id: { in: filterIds }, isactive: 1 },
        orderBy: { id: 'asc' },
      }),
      this.queryActions(filterIds),
      this.prisma.ticketPriority.findMany(),
    ]);

    const priorityById = new Map(priorities.map((p) => [toStr(p.priority_id), p.priority]));

    const rulesByFilter = new Map<string, typeof rules>();
    for (const r of rules) {
      const k = toStr(r.filter_id);
      const arr = rulesByFilter.get(k) || [];
      arr.push(r);
      rulesByFilter.set(k, arr);
    }

    const actionsByFilter = new Map<string, typeof actions>();
    for (const a of actions) {
      const k = toStr(a.filter_id);
      const arr = actionsByFilter.get(k) || [];
      arr.push(a);
      actionsByFilter.set(k, arr);
    }

    const fieldValue = (what: string): string => {
      switch (what) {
        case 'name': return ctx.name || '';
        case 'email': return ctx.email || '';
        case 'reply-to': return ctx.replyTo || '';
        case 'reply-to-name': return ctx.replyToName || '';
        case 'addressee': return ctx.addressee || '';
        case 'topicId': return ctx.topicId !== undefined ? toStr(ctx.topicId) : '';
        case 'subject': return ctx.subject || '';
        case 'body': return ctx.body || '';
        default:
          return ctx.customFields?.[what] ?? '';
      }
    };

    const matchesRule = (what: string, how: string, val: string): boolean => {
      const haystack = fieldValue(what);
      const hLower = haystack.toLowerCase();
      const vLower = val.toLowerCase();
      switch (how) {
        case 'equal': return hLower === vLower;
        case 'not_equal': return hLower !== vLower;
        case 'contains': return hLower.includes(vLower);
        case 'dn_contain': return !hLower.includes(vLower);
        case 'starts': return hLower.startsWith(vLower);
        case 'ends': return hLower.endsWith(vLower);
        case 'match': {
          const compiled = compileRegex(val);
          return compiled.ok && compiled.regex.test(haystack);
        }
        case 'not_match': {
          const compiled = compileRegex(val);
          return compiled.ok && !compiled.regex.test(haystack);
        }
        default:
          return false;
      }
    };

    const sourceMatchesTarget = (target: string, emailId: bigint): boolean => {
      if (target === 'Any') return true;
      if (target === 'Web') return ctx.source === 'Web';
      if (target === 'API') return ctx.source === 'API';
      if (target === 'Email') {
        if (ctx.source !== 'Email') return false;
        if (emailId > 0n && BigInt(ctx.emailId || 0) !== emailId) return false;
        return true;
      }
      return false;
    };

    for (const filter of filters) {
      if (!sourceMatchesTarget(filter.target, filter.email_id)) continue;
      const fRules = rulesByFilter.get(toStr(filter.id)) || [];
      if (!fRules.length) continue;

      const matchAll = toNum(filter.match_all_rules) === 1;
      const matched = matchAll
        ? fRules.every((r) => matchesRule(r.what, r.how, r.val))
        : fRules.some((r) => matchesRule(r.what, r.how, r.val));
      if (!matched) continue;

      result.matchedFilters.push(filter.name);
      const fActions = actionsByFilter.get(toStr(filter.id)) || [];

      for (const a of fActions) {
        const cfg = parseJsonObject(a.configuration);
        switch (a.type) {
          case 'reject':
            result.rejected = true;
            result.rejectedBy = filter.name;
            return result;
          case 'dept': {
            const id = toKey(cfg.dept_id);
            if (id > 0n) result.deptId = id;
            break;
          }
          case 'topic': {
            const id = toKey(cfg.topic_id);
            if (id > 0n) result.topicId = id;
            break;
          }
          case 'pri': {
            const priName = priorityById.get(toStr(cfg.priority));
            if (priName) result.priority = priName;
            break;
          }
          case 'sla': {
            const id = toNum(cfg.sla_id);
            if (id > 0) result.slaId = id;
            break;
          }
          case 'team': {
            const id = toKey(cfg.team_id);
            if (id > 0n) result.teamId = id;
            break;
          }
          case 'agent': {
            const id = toKey(cfg.staff_id);
            if (id > 0n) result.staffId = id;
            break;
          }
          case 'status': {
            const id = toKey(cfg.status_id);
            if (id > 0n) result.statusId = id;
            break;
          }
          case 'canned': {
            const id = toKey(cfg.canned_id);
            if (id > 0n) result.cannedResponseId = id;
            break;
          }
          case 'noresp':
            result.disableAutoResponse = true;
            break;
          case 'replyto':
            result.useReplyTo = true;
            break;
          case 'email':
            if (cfg.recipients && cfg.subject && cfg.message) {
              result.emailsToSend.push({
                filterName: filter.name,
                recipients: String(cfg.recipients),
                subject: String(cfg.subject),
                message: String(cfg.message),
                fromEmailId: toNum(cfg.from) || undefined,
              });
            }
            break;
        }
      }

      if (toNum(filter.stop_onmatch) === 1) break;
    }

    return result;
  }
}

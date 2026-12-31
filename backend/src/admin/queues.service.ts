import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

// ost_queue flag bits (mirror include/class.queue.php and queue-defaults.ts).
const QUEUE_FLAG_PUBLIC = 0x0001;
const QUEUE_FLAG_QUEUE = 0x0002;
const QUEUE_FLAG_DISABLED = 0x0004;

const MAX_TITLE_LENGTH = 60;
const MAX_NOTES_LENGTH = 1000;
const MAX_CRITERIA = 25;
const MAX_COLUMNS = 20;

const toStr = (value: unknown) => (value === null || value === undefined ? '' : String(value));
const toNum = (value: unknown, fallback = 0) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const now = () => new Date();

/** Ticket fields that a custom queue filter may target. */
const CRITERION_FIELDS = new Set([
  'status',
  'priority',
  'source',
  'department',
  'topic',
  'assignee',
  'team',
  'isoverdue',
  'isanswered',
]);

const CRITERION_OPERATORS = new Set(['equals', 'not_equals', 'in', 'not_in']);

/** Columns offered in the queue editor (path matches the search field registry). */
export const QUEUE_COLUMN_OPTIONS: Array<{ field: string; label: string; width: number }> = [
  { field: 'number', label: 'Ticket Number', width: 110 },
  { field: 'subject', label: 'Subject', width: 320 },
  { field: 'status', label: 'Status', width: 110 },
  { field: 'priority', label: 'Priority', width: 90 },
  { field: 'department', label: 'Department', width: 170 },
  { field: 'topic', label: 'Help Topic', width: 170 },
  { field: 'assignee', label: 'Assigned To', width: 160 },
  { field: 'team', label: 'Team', width: 140 },
  { field: 'requester', label: 'Requester', width: 180 },
  { field: 'source', label: 'Source', width: 90 },
  { field: 'created', label: 'Date Created', width: 150 },
  { field: 'updated', label: 'Last Updated', width: 150 },
  { field: 'duedate', label: 'Due Date', width: 150 },
  { field: 'closed', label: 'Date Closed', width: 150 },
  { field: 'isoverdue', label: 'Overdue', width: 90 },
  { field: 'isanswered', label: 'Answered', width: 90 },
];

const SORT_FIELD_OPTIONS: Array<{ field: string; label: string }> = [
  { field: 'updated', label: 'Last Updated' },
  { field: 'created', label: 'Date Created' },
  { field: 'closed', label: 'Date Closed' },
  { field: 'duedate', label: 'Due Date' },
  { field: 'number', label: 'Ticket Number' },
  { field: 'subject', label: 'Subject' },
  { field: 'priority', label: 'Priority' },
  { field: 'status', label: 'Status' },
  { field: 'department', label: 'Department' },
  { field: 'assignee', label: 'Assignee' },
];

// Legacy simple sort keys used by the previous local-only queue editor.
const LEGACY_SORT_MAP: Record<string, { field: string; direction: 'asc' | 'desc' }> = {
  updatedDesc: { field: 'updated', direction: 'desc' },
  updatedAsc: { field: 'updated', direction: 'asc' },
  createdDesc: { field: 'created', direction: 'desc' },
  priorityDesc: { field: 'priority', direction: 'desc' },
  numberAsc: { field: 'number', direction: 'asc' },
};

export interface QueueCriterionInput {
  field?: string;
  operator?: string;
  op?: string;
  value?: string | number | boolean;
}

export interface QueueColumnInput {
  field?: string;
  path?: string;
  name?: string;
  heading?: string;
  label?: string;
  width?: string | number;
}

export interface QueueSortInput {
  field?: string;
  direction?: string;
  dir?: string;
}

export interface QueueInput {
  title?: string;
  name?: string;
  parentId?: string | number;
  parent_id?: string | number;
  /** Display position among queues (ost_queue.sort). */
  sortOrder?: number | string;
  /** Sort configuration object, or a legacy sort-key string. */
  sort?: QueueSortInput | string | null;
  /** Legacy simple sort key (updatedDesc, createdDesc, ...). */
  sortBy?: string;
  enabled?: boolean | string;
  notes?: string;
  criteria?: QueueCriterionInput[];
  columns?: QueueColumnInput[];
  pageSize?: number | string;
}

export interface NormalisedCriterion {
  field: string;
  operator: string;
  value: string;
}

export interface NormalisedColumn {
  field: string;
  heading: string;
  width: string;
}

export interface NormalisedSort {
  field: string;
  direction: 'asc' | 'desc';
}

function parseJsonObject(raw: string | null | undefined): Record<string, any> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function parseJsonArray(raw: string | null | undefined): any[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

@Injectable()
export class QueuesService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  // ---------------------------------------------------------------------------
  // Options / metadata
  // ---------------------------------------------------------------------------

  async options() {
    const [statuses, priorities, departments, topics, staff, teams] = await Promise.all([
      this.prisma.ticketStatus.findMany({
        orderBy: [{ sort: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, state: true },
      }),
      this.prisma.ticketPriority.findMany({
        orderBy: [{ priority_urgency: 'desc' }, { priority_id: 'asc' }],
        select: { priority_id: true, priority: true, priority_desc: true, priority_color: true },
      }),
      this.prisma.department.findMany({
        orderBy: { name: 'asc' },
        select: { id: true, name: true },
      }),
      this.prisma.helpTopic.findMany({
        orderBy: [{ sort: 'asc' }, { topic: 'asc' }],
        select: { topic_id: true, topic: true },
      }),
      this.prisma.staff.findMany({
        where: { isactive: 1 },
        orderBy: [{ firstname: 'asc' }, { lastname: 'asc' }],
        select: { staff_id: true, firstname: true, lastname: true, username: true, email: true },
      }),
      this.prisma.team.findMany({
        orderBy: { name: 'asc' },
        select: { team_id: true, name: true },
      }),
    ]);

    return {
      statuses: statuses.map((s) => ({ id: toStr(s.id), name: s.name, state: toStr(s.state || 'open') })),
      priorities: priorities.map((p) => ({
        id: toStr(p.priority_id),
        key: p.priority,
        name: p.priority_desc || p.priority,
        color: p.priority_color || '#64748b',
      })),
      departments: departments.map((d) => ({ id: toStr(d.id), name: d.name })),
      topics: topics.map((t) => ({ id: toStr(t.topic_id), name: t.topic })),
      staff: staff.map((s) => ({
        id: toStr(s.staff_id),
        name: [s.firstname, s.lastname].filter(Boolean).join(' ') || s.username || s.email || `Agent #${s.staff_id}`,
      })),
      teams: teams.map((t) => ({ id: toStr(t.team_id), name: t.name })),
      sources: [
        { value: 'web', label: 'Web' },
        { value: 'email', label: 'Email' },
        { value: 'phone', label: 'Phone' },
        { value: 'api', label: 'API' },
        { value: 'other', label: 'Other' },
      ],
      columns: QUEUE_COLUMN_OPTIONS,
      sortFields: SORT_FIELD_OPTIONS,
      criterionFields: [
        { value: 'status', label: 'Status', type: 'select', entity: 'status' },
        { value: 'priority', label: 'Priority', type: 'select', entity: 'priority' },
        { value: 'source', label: 'Source', type: 'select', entity: 'source' },
        { value: 'department', label: 'Department', type: 'select', entity: 'department' },
        { value: 'topic', label: 'Help Topic', type: 'select', entity: 'topic' },
        { value: 'assignee', label: 'Assignee', type: 'select', entity: 'assignee' },
        { value: 'team', label: 'Team', type: 'select', entity: 'team' },
        { value: 'isoverdue', label: 'Overdue', type: 'boolean', entity: 'boolean' },
        { value: 'isanswered', label: 'Answered', type: 'boolean', entity: 'boolean' },
      ],
    };
  }

  // ---------------------------------------------------------------------------
  // Reads
  // ---------------------------------------------------------------------------

  private extractCriteria(config: Record<string, any>, rawConfig: string | null): NormalisedCriterion[] {
    let items: unknown[] = [];
    if (Array.isArray(config.criteria)) items = config.criteria;
    else if (Array.isArray(config)) items = config as unknown[];
    else items = parseJsonArray(rawConfig);

    const criteria: NormalisedCriterion[] = [];
    for (const item of items) {
      if (!item || typeof item !== 'object') continue;
      const row = item as Record<string, any>;
      const field = toStr(row.field || row.path || row.name).trim();
      if (!field || !CRITERION_FIELDS.has(field)) continue;
      const operator = toStr(row.operator || row.method || row.op || 'equals').trim() || 'equals';
      const value = Array.isArray(row.value) ? row.value.join(',') : toStr(row.value ?? '');
      criteria.push({ field, operator: CRITERION_OPERATORS.has(operator) ? operator : 'equals', value });
    }
    return criteria;
  }

  private extractColumns(config: Record<string, any>, links: Array<{ column_id: bigint; sort: bigint }>, columnById: Map<string, any>): NormalisedColumn[] {
    if (Array.isArray(config.columns) && config.columns.length) {
      const result: NormalisedColumn[] = [];
      for (const col of config.columns) {
        if (!col || typeof col !== 'object') continue;
        const row = col as Record<string, any>;
        const field = toStr(row.path || row.field || row.name).trim();
        if (!field) continue;
        result.push({
          field,
          heading: toStr(row.label || row.heading || field),
          width: toStr(row.width || ''),
        });
      }
      if (result.length) return result;
    }
    return links
      .slice()
      .sort((a, b) => Number(a.sort) - Number(b.sort))
      .map((link) => {
        const column = columnById.get(toStr(link.column_id));
        if (!column) return null;
        return {
          field: toStr(column.name),
          heading: toStr(column.heading || column.name),
          width: toStr(column.width || ''),
        };
      })
      .filter((c): c is NormalisedColumn => Boolean(c && c.field));
  }

  private extractSort(config: Record<string, any>, firstSortLink: { sort_id: bigint } | undefined, sortById: Map<string, any>): NormalisedSort | null {
    const sort = config.sort;
    if (sort && typeof sort === 'object') {
      const field = toStr((sort as any).field || (sort as any).path).trim();
      if (field) {
        return { field, direction: toStr((sort as any).direction || (sort as any).dir).toLowerCase() === 'asc' ? 'asc' : 'desc' };
      }
    }
    if (typeof config.sortBy === 'string' && LEGACY_SORT_MAP[config.sortBy]) {
      return LEGACY_SORT_MAP[config.sortBy];
    }
    if (firstSortLink) {
      const row = sortById.get(toStr(firstSortLink.sort_id));
      const field = toStr(row?.field);
      if (field) return { field, direction: 'desc' };
    }
    return null;
  }

  private async hydrate(queues: any[]) {
    if (!queues.length) return [];
    const ids = queues.map((q) => q.id as bigint);
    const [columns, sorts, colLinks, sortLinks, configRows] = await Promise.all([
      this.prisma.queueColumn.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
      this.prisma.queueSort.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
      this.prisma.queueColumns.findMany({ where: { queue_id: { in: ids } }, orderBy: [{ queue_id: 'asc' }, { sort: 'asc' }] }),
      this.prisma.queueSorts.findMany({ where: { queue_id: { in: ids } }, orderBy: [{ queue_id: 'asc' }, { sort: 'asc' }] }),
      this.prisma.queueConfig.findMany({ where: { queue_id: { in: ids } } }),
    ]);

    const columnById = new Map(columns.map((c) => [toStr(c.id), c]));
    const sortById = new Map(sorts.map((s) => [toStr(s.id), s]));
    const linksByQueue = new Map<string, typeof colLinks>();
    const sortLinksByQueue = new Map<string, typeof sortLinks>();
    const configByQueue = new Map<string, Map<string, string>>();

    for (const link of colLinks) {
      const key = toStr(link.queue_id);
      const list = linksByQueue.get(key) || [];
      list.push(link);
      linksByQueue.set(key, list);
    }
    for (const link of sortLinks) {
      const key = toStr(link.queue_id);
      const list = sortLinksByQueue.get(key) || [];
      list.push(link);
      sortLinksByQueue.set(key, list);
    }
    for (const row of configRows) {
      const key = toStr(row.queue_id);
      const map = configByQueue.get(key) || new Map<string, string>();
      map.set(row.key, row.value ?? '');
      configByQueue.set(key, map);
    }

    return queues.map((queue) => {
      const id = toStr(queue.id);
      const config = parseJsonObject(queue.config);
      const queueConfig = configByQueue.get(id) || new Map<string, string>();
      const notes = queueConfig.get('notes') ?? toStr(config.notes || '');
      const settings = parseJsonObject(queueConfig.get('settings'));
      const queueColLinks = linksByQueue.get(id) || [];
      const queueSortLinks = sortLinksByQueue.get(id) || [];
      const enabled = (Number(queue.flags || 0) & QUEUE_FLAG_DISABLED) === 0;

      return {
        id,
        title: queue.title || 'Untitled queue',
        parentId: toStr(queue.parent_id || 0) === '0' ? '' : toStr(queue.parent_id),
        sort: Number(queue.sort || 0),
        enabled,
        flags: Number(queue.flags || 0),
        root: queue.root || 'T',
        notes,
        criteria: this.extractCriteria(config, queue.config),
        columns: this.extractColumns(config, queueColLinks, columnById),
        sortConfig: this.extractSort(config, queueSortLinks[0], sortById),
        pageSize: Number(settings.pageSize || config.pageSize || 25),
        createdAt: queue.created?.toISOString?.() || null,
        updatedAt: queue.updated?.toISOString?.() || null,
      };
    });
  }

  async list() {
    const queues = await this.prisma.queue.findMany({
      where: { staff_id: BigInt(0) },
      orderBy: [{ sort: 'asc' }, { id: 'asc' }],
    });
    const items = await this.hydrate(queues);
    return { queues: items, total: items.length };
  }

  async get(idStr: string) {
    const queue = await this.prisma.queue.findFirst({
      where: { id: BigInt(idStr), staff_id: BigInt(0) },
    });
    if (!queue) throw new NotFoundException(`Custom queue #${idStr} was not found.`);
    const [view] = await this.hydrate([queue]);
    return { queue: view };
  }

  // ---------------------------------------------------------------------------
  // Normalisation
  // ---------------------------------------------------------------------------

  private normaliseCriteria(input: unknown): NormalisedCriterion[] {
    if (!Array.isArray(input)) return [];
    const result: NormalisedCriterion[] = [];
    for (const raw of input.slice(0, MAX_CRITERIA)) {
      if (!raw || typeof raw !== 'object') continue;
      const item = raw as QueueCriterionInput;
      const field = toStr(item.field).trim();
      if (!CRITERION_FIELDS.has(field)) {
        throw new BadRequestException(`Unsupported filter field “${field}”.`);
      }
      let operator = toStr(item.operator || item.op || 'equals').trim() || 'equals';
      if (operator === 'eq') operator = 'equals';
      if (operator === 'neq') operator = 'not_equals';
      if (!CRITERION_OPERATORS.has(operator)) operator = 'equals';

      let value = Array.isArray(item.value) ? item.value.join(',') : toStr(item.value ?? '').trim();
      if (field === 'assignee') {
        const lowered = value.toLowerCase();
        if (lowered === 'mine' || lowered === 'me' || lowered === 'current') value = 'me';
        else if (lowered === 'unassigned' || value === '0') value = '0';
        else if (!/^\d+$/.test(value)) {
          throw new BadRequestException('Assignee filter must be an agent id, “me”, or “unassigned”.');
        }
      }
      if (field === 'isoverdue' || field === 'isanswered') {
        value = ['1', 'true', 'yes', 'on'].includes(value.toLowerCase()) ? 'true' : 'false';
      }
      if ((operator === 'equals' || operator === 'in') && value === '') {
        // An empty value filter is meaningless; skip rather than store a broken rule.
        continue;
      }
      result.push({ field, operator, value: value.slice(0, 255) });
    }
    return result;
  }

  private normaliseColumns(input: unknown): NormalisedColumn[] {
    if (!Array.isArray(input)) return [];
    const allowed = new Map(QUEUE_COLUMN_OPTIONS.map((c) => [c.field, c]));
    const result: NormalisedColumn[] = [];
    const seen = new Set<string>();
    for (const raw of input.slice(0, MAX_COLUMNS)) {
      if (!raw) continue;
      const item = (typeof raw === 'string' ? { field: raw } : raw) as QueueColumnInput;
      const field = toStr(item.field || item.path || item.name).trim();
      if (!field || seen.has(field)) continue;
      seen.add(field);
      const known = allowed.get(field);
      const heading = toStr(item.heading || item.label || '').trim() || known?.label || field;
      const width = toStr(item.width || known?.width || '').trim();
      result.push({ field, heading: heading.slice(0, 64), width: width.slice(0, 16) });
    }
    return result;
  }

  private normaliseSort(input: QueueInput['sort'], legacySortBy?: string): NormalisedSort | null {
    if (input && typeof input === 'object') {
      const field = toStr((input as QueueSortInput).field).trim();
      if (field) {
        const direction = toStr((input as QueueSortInput).direction || (input as QueueSortInput).dir).toLowerCase() === 'asc' ? 'asc' : 'desc';
        return { field, direction };
      }
    }
    if (typeof input === 'string' && LEGACY_SORT_MAP[input]) return LEGACY_SORT_MAP[input];
    if (legacySortBy && LEGACY_SORT_MAP[legacySortBy]) return LEGACY_SORT_MAP[legacySortBy];
    if (typeof input === 'string' && SORT_FIELD_OPTIONS.some((f) => f.field === input)) {
      return { field: input, direction: 'desc' };
    }
    return null;
  }

  /** Resolve the queue's display position (ost_queue.sort), separate from result sorting. */
  private resolveOrder(input: QueueInput, fallback: number): bigint {
    if (input.sortOrder !== undefined && input.sortOrder !== '') {
      return BigInt(Math.max(0, toNum(input.sortOrder, fallback)));
    }
    // Backwards compatibility: a bare numeric `sort` value denotes position.
    if (typeof input.sort === 'number' && Number.isFinite(input.sort)) return BigInt(Math.max(0, Math.trunc(input.sort)));
    if (typeof input.sort === 'string' && /^\d+$/.test(input.sort.trim())) return BigInt(Math.max(0, Number(input.sort.trim())));
    return BigInt(fallback);
  }

  private async validateParent(parentId: bigint, selfId?: bigint) {
    if (parentId === BigInt(0)) return;
    if (selfId && parentId === selfId) {
      throw new BadRequestException('A queue cannot be nested under itself.');
    }
    const parent = await this.prisma.queue.findFirst({
      where: { id: parentId, staff_id: BigInt(0) },
      select: { id: true, parent_id: true },
    });
    if (!parent) throw new BadRequestException('The selected parent queue does not exist.');
    // Walk the ancestor chain to reject cycles.
    let cursor: bigint = parent.parent_id;
    const guard = new Set<string>([toStr(parentId)]);
    while (cursor && cursor !== BigInt(0)) {
      if (selfId && cursor === selfId) {
        throw new BadRequestException('This parent selection would create a queue cycle.');
      }
      const key = toStr(cursor);
      if (guard.has(key)) break;
      guard.add(key);
      const ancestor = await this.prisma.queue.findUnique({
        where: { id: cursor },
        select: { parent_id: true },
      });
      if (!ancestor) break;
      cursor = ancestor.parent_id;
    }
  }

  private buildConfig(criteria: NormalisedCriterion[], columns: NormalisedColumn[], sort: NormalisedSort | null, pageSize: number) {
    return {
      version: 2,
      criteria,
      columns: columns.map((c) => ({ path: c.field, label: c.heading, width: c.width ? Number(c.width) || undefined : undefined })),
      sort,
      pageSize,
    };
  }

  private async syncRelations(tx: any, queueId: bigint, columns: NormalisedColumn[], sort: NormalisedSort | null) {
    // Columns ----------------------------------------------------------------
    await tx.queueColumns.deleteMany({ where: { queue_id: queueId } });
    for (let index = 0; index < columns.length; index += 1) {
      const col = columns[index];
      let definition = await tx.queueColumn.findFirst({ where: { name: col.field } });
      if (!definition) {
        definition = await tx.queueColumn.create({
          data: {
            name: col.field,
            heading: col.heading,
            width: col.width || null,
            sort: BigInt(index),
          },
        });
      } else {
        await tx.queueColumn.update({
          where: { id: definition.id },
          data: { heading: col.heading, width: col.width || definition.width, sort: BigInt(index) },
        });
      }
      await tx.queueColumns.create({
        data: { queue_id: queueId, column_id: definition.id, sort: BigInt(index) },
      });
    }

    // Sorting ---------------------------------------------------------------
    await tx.queueSorts.deleteMany({ where: { queue_id: queueId } });
    if (sort) {
      let definition = await tx.queueSort.findFirst({ where: { field: sort.field } });
      if (!definition) {
        definition = await tx.queueSort.create({
          data: { field: sort.field, name: sort.field, sort: BigInt(0) },
        });
      }
      await tx.queueSorts.create({
        data: { queue_id: queueId, sort_id: definition.id, sort: BigInt(0) },
      });
    }
  }

  private async syncConfigRows(tx: any, queueId: bigint, notes: string, pageSize: number) {
    const rows: Array<{ key: string; value: string }> = [
      { key: 'notes', value: notes },
      { key: 'settings', value: JSON.stringify({ pageSize }) },
    ];
    for (const row of rows) {
      const existing = await tx.queueConfig.findFirst({ where: { queue_id: queueId, key: row.key } });
      if (existing) await tx.queueConfig.update({ where: { id: existing.id }, data: { value: row.value } });
      else await tx.queueConfig.create({ data: { queue_id: queueId, key: row.key, value: row.value } });
    }
  }

  // ---------------------------------------------------------------------------
  // Mutations
  // ---------------------------------------------------------------------------

  async create(input: QueueInput) {
    const title = toStr(input.title ?? input.name).trim();
    if (!title) throw new BadRequestException('Queue name is required.');
    if (title.length > MAX_TITLE_LENGTH) throw new BadRequestException(`Queue name must be ${MAX_TITLE_LENGTH} characters or fewer.`);

    const duplicate = await this.prisma.queue.findFirst({
      where: { staff_id: BigInt(0), title: { equals: title, mode: 'insensitive' } },
      select: { id: true },
    });
    if (duplicate) throw new ConflictException(`A queue named “${title}” already exists.`);

    const parentId = BigInt(toStr(input.parentId ?? input.parent_id ?? 0) || '0');
    await this.validateParent(parentId);

    const criteria = this.normaliseCriteria(input.criteria);
    const columns = this.normaliseColumns(input.columns);
    const sort = this.normaliseSort(input.sort, input.sortBy);
    const notes = toStr(input.notes).trim().slice(0, MAX_NOTES_LENGTH);
    const pageSize = Math.max(10, Math.min(200, toNum(input.pageSize, 25) || 25));
    const enabled = input.enabled === undefined ? true : !(input.enabled === false || input.enabled === 'false' || input.enabled === '0' || input.enabled === 'off');

    const maxSort = await this.prisma.queue.aggregate({ where: { staff_id: BigInt(0) }, _max: { sort: true } });
    const sortOrder = this.resolveOrder(input, Number(maxSort._max.sort || 0) + 1);

    const flags = (enabled ? QUEUE_FLAG_PUBLIC | QUEUE_FLAG_QUEUE : QUEUE_FLAG_PUBLIC | QUEUE_FLAG_QUEUE | QUEUE_FLAG_DISABLED);
    const config = this.buildConfig(criteria, columns, sort, pageSize);
    const stamp = now();

    const queue = await this.prisma.$transaction(async (tx) => {
      const created = await tx.queue.create({
        data: {
          parent_id: parentId,
          columns_id: null,
          sort_id: null,
          flags: BigInt(flags),
          staff_id: BigInt(0),
          sort: sortOrder,
          title,
          config: JSON.stringify(config),
          filter: null,
          root: 'T',
          path: '/',
          created: stamp,
          updated: stamp,
        },
      });
      await this.syncRelations(tx, created.id, columns, sort);
      await this.syncConfigRows(tx, created.id, notes, pageSize);
      return created;
    });

    return this.get(toStr(queue.id));
  }

  async update(idStr: string, input: QueueInput) {
    const queueId = BigInt(idStr);
    const existing = await this.prisma.queue.findFirst({ where: { id: queueId, staff_id: BigInt(0) } });
    if (!existing) throw new NotFoundException(`Custom queue #${idStr} was not found.`);

    const title = input.title !== undefined ? toStr(input.title ?? input.name).trim() : toStr(existing.title);
    if (!title) throw new BadRequestException('Queue name is required.');
    if (title.length > MAX_TITLE_LENGTH) throw new BadRequestException(`Queue name must be ${MAX_TITLE_LENGTH} characters or fewer.`);

    if (title.toLowerCase() !== toStr(existing.title).toLowerCase()) {
      const duplicate = await this.prisma.queue.findFirst({
        where: { staff_id: BigInt(0), title: { equals: title, mode: 'insensitive' }, id: { not: queueId } },
        select: { id: true },
      });
      if (duplicate) throw new ConflictException(`Another queue named “${title}” already exists.`);
    }

    const parentRaw = input.parentId ?? input.parent_id;
    const parentId = parentRaw !== undefined ? BigInt(toStr(parentRaw || 0) || '0') : existing.parent_id;
    await this.validateParent(parentId, queueId);

    const currentConfig = parseJsonObject(existing.config);
    const criteria = input.criteria !== undefined ? this.normaliseCriteria(input.criteria) : this.extractCriteria(currentConfig, existing.config);
    const columns = input.columns !== undefined ? this.normaliseColumns(input.columns) : this.extractColumns(currentConfig, await this.prisma.queueColumns.findMany({ where: { queue_id: queueId } }), new Map((await this.prisma.queueColumn.findMany()).map((c) => [toStr(c.id), c])));
    const sort = input.sort !== undefined || input.sortBy !== undefined
      ? this.normaliseSort(input.sort, input.sortBy)
      : this.extractSort(currentConfig, (await this.prisma.queueSorts.findMany({ where: { queue_id: queueId } }))[0], new Map((await this.prisma.queueSort.findMany()).map((s) => [toStr(s.id), s])));
    const notes = input.notes !== undefined ? toStr(input.notes).trim().slice(0, MAX_NOTES_LENGTH) : (await this.prisma.queueConfig.findFirst({ where: { queue_id: queueId, key: 'notes' } }))?.value ?? toStr(currentConfig.notes || '');
    const pageSize = input.pageSize !== undefined ? Math.max(10, Math.min(200, toNum(input.pageSize, 25) || 25)) : Number(currentConfig.pageSize || 25);

    let flags = Number(existing.flags || 0) | QUEUE_FLAG_PUBLIC | QUEUE_FLAG_QUEUE;
    if (input.enabled !== undefined) {
      const enabled = !(input.enabled === false || input.enabled === 'false' || input.enabled === '0' || input.enabled === 'off');
      flags = enabled ? flags & ~QUEUE_FLAG_DISABLED : flags | QUEUE_FLAG_DISABLED;
    }

    const sortOrder = this.resolveOrder(input, Number(existing.sort || 0));
    const config = this.buildConfig(criteria, columns, sort, pageSize);
    const stamp = now();

    await this.prisma.$transaction(async (tx) => {
      await tx.queue.update({
        where: { id: queueId },
        data: {
          parent_id: parentId,
          title,
          flags: BigInt(flags),
          sort: sortOrder,
          config: JSON.stringify(config),
          updated: stamp,
        },
      });
      await this.syncRelations(tx, queueId, columns, sort);
      await this.syncConfigRows(tx, queueId, notes, pageSize);
    });

    return this.get(idStr);
  }

  async remove(idStr: string) {
    const queueId = BigInt(idStr);
    const existing = await this.prisma.queue.findFirst({ where: { id: queueId, staff_id: BigInt(0) }, select: { id: true, title: true } });
    if (!existing) throw new NotFoundException(`Custom queue #${idStr} was not found.`);

    const defaultQueue = await this.prisma.config.findUnique({
      where: { namespace_key: { namespace: 'core', key: 'default_ticket_queue' } },
    });
    if (defaultQueue && toStr(defaultQueue.value) === idStr) {
      throw new BadRequestException('This queue is currently selected as the Default Ticket Queue. Choose another default queue in Ticket Settings before deleting it.');
    }

    await this.prisma.$transaction(async (tx) => {
      // Detach child queues so they become top-level instead of dangling.
      await tx.queue.updateMany({ where: { parent_id: queueId }, data: { parent_id: BigInt(0), updated: now() } });
      await tx.queueColumns.deleteMany({ where: { queue_id: queueId } });
      await tx.queueSorts.deleteMany({ where: { queue_id: queueId } });
      await tx.queueExport.deleteMany({ where: { queue_id: queueId } });
      await tx.queueConfig.deleteMany({ where: { queue_id: queueId } });
      await tx.queue.delete({ where: { id: queueId } });
    });

    return { deleted: true, id: idStr };
  }

  async massAction(action: string, ids: Array<string | number>) {
    const queueIds = Array.from(new Set((Array.isArray(ids) ? ids : []).map((v) => toStr(v).trim()).filter((v) => /^\d+$/.test(v)))).map((v) => BigInt(v));
    if (!queueIds.length) throw new BadRequestException('No queues selected.');

    if (action === 'enable' || action === 'disable') {
      const disable = action === 'disable';
      const queues = await this.prisma.queue.findMany({ where: { id: { in: queueIds }, staff_id: BigInt(0) } });
      await this.prisma.$transaction(queues.map((queue) => {
        const flags = disable
          ? Number(queue.flags || 0) | QUEUE_FLAG_DISABLED
          : (Number(queue.flags || 0) | QUEUE_FLAG_PUBLIC | QUEUE_FLAG_QUEUE) & ~QUEUE_FLAG_DISABLED;
        return this.prisma.queue.update({ where: { id: queue.id }, data: { flags: BigInt(flags), updated: now() } });
      }));
      return { updated: queues.length };
    }

    if (action === 'delete') {
      let deleted = 0;
      for (const id of queueIds) {
        try {
          await this.remove(toStr(id));
          deleted += 1;
        } catch (error) {
          // Skip queues that cannot be deleted (e.g. default queue) but report count.
          if (error instanceof BadRequestException) continue;
          throw error;
        }
      }
      return { deleted };
    }

    throw new BadRequestException(`Unsupported mass action: ${action}`);
  }
}

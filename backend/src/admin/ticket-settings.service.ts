import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService } from '../common/api-security.service';

const CORE = 'core';

const TICKET_CORE_KEYS = [
  // Ticket Settings tab
  'ticket_number_format',
  'ticket_sequence_id',
  'queue_bucket_counts',
  'default_ticket_status_id',
  'default_priority_id',
  'default_sla_id',
  'default_help_topic',
  'ticket_lock',
  'default_ticket_queue',
  'max_open_tickets',
  'auto_claim_tickets',
  'allow_client_reopen',
  // Autoresponder tab
  'ticket_autoresponder',
  'ticket_notice_active',
  'message_autoresponder',
  'message_autoresponder_collabs',
  'overlimit_notice_active',
  // Alerts and Notices tab
  'ticket_alert_active',
  'ticket_alert_admin',
  'ticket_alert_dept_manager',
  'ticket_alert_dept_members',
  'ticket_alert_acct_manager',
  'message_alert_active',
  'message_alert_laststaff',
  'message_alert_assigned',
  'message_alert_dept_manager',
  'message_alert_acct_manager',
  'note_alert_active',
  'note_alert_laststaff',
  'note_alert_assigned',
  'note_alert_dept_manager',
  'assigned_alert_active',
  'assigned_alert_staff',
  'assigned_alert_team_lead',
  'assigned_alert_team_members',
  'transfer_alert_active',
  'transfer_alert_assigned',
  'transfer_alert_dept_manager',
  'transfer_alert_dept_members',
  'overdue_alert_active',
  'overdue_alert_assigned',
  'overdue_alert_dept_manager',
  'overdue_alert_dept_members',
  'send_sql_errors',
  'send_login_errors',
] as const;

type TicketCoreKey = (typeof TICKET_CORE_KEYS)[number];

const LOCK_MODES = [
  { value: 0, label: 'Disabled' },
  { value: 1, label: 'Lock on view' },
  { value: 2, label: 'Lock on activity' },
];

const ATTACHMENT_FILE_SIZES = [
  { value: 262144, label: '256 KB' },
  { value: 524288, label: '512 KB' },
  { value: 1048576, label: '1 MB' },
  { value: 2097152, label: '2 MB' },
  { value: 5242880, label: '5 MB' },
  { value: 10485760, label: '10 MB' },
  { value: 20971520, label: '20 MB' },
];

function stringValue(value: unknown) {
  return value === null || value === undefined ? '' : String(value);
}

function boolValue(value: unknown, fallback = false) {
  if (value === null || value === undefined || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  return ['1', 'on', 'true', 'yes', 'enabled'].includes(normalized);
}

function intValue(value: unknown, fallback: number) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : fallback;
}

function formatNumberExample(
  format: string,
  sequence?: { next: bigint; increment: number | null; padding: string | null } | null,
) {
  const cleanFormat = (format || '######').trim() || '######';
  const hashRuns = cleanFormat.match(/#+/g);
  if (!hashRuns) return cleanFormat;

  const digitsNeeded = hashRuns.reduce((sum, run) => sum + run.length, 0);
  let digitSource: string;
  if (sequence) {
    const nextVal = String(sequence.next);
    const padChar = (sequence.padding || '0').slice(0, 1) || '0';
    digitSource = nextVal.length >= digitsNeeded
      ? nextVal.slice(-digitsNeeded)
      : nextVal.padStart(digitsNeeded, padChar);
  } else {
    let generated = '';
    for (let i = 0; i < digitsNeeded; i++) {
      generated += String(Math.floor(Math.random() * 10));
    }
    digitSource = generated;
  }

  let cursor = 0;
  return cleanFormat.replace(/#+/g, (run) => {
    const slice = digitSource.slice(cursor, cursor + run.length);
    cursor += run.length;
    return slice;
  });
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

@Injectable()
export class TicketSettingsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  private stamp() {
    return new Date();
  }

  private async legacySettings() {
    const row = await this.prisma.config.findUnique({
      where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } },
    }).catch(() => null);
    return parseJsonObject(row?.value);
  }

  private async metadata() {
    const now = this.stamp();
    const [
      departments,
      statuses,
      priorities,
      slas,
      helpTopics,
      sequences,
      queues,
      totalLocks,
      expiredLocks,
      syslogCount,
      latestSyslog,
      ticketForm,
    ] = await Promise.all([
      this.prisma.department.findMany({
        orderBy: [{ name: 'asc' }],
        select: { id: true, name: true, ispublic: true, flags: true },
      }),
      this.prisma.ticketStatus.findMany({
        orderBy: [{ sort: 'asc' }, { name: 'asc' }],
        select: { id: true, name: true, state: true, mode: true, flags: true, sort: true },
      }),
      this.prisma.ticketPriority.findMany({
        orderBy: [{ priority_urgency: 'desc' }, { priority_id: 'asc' }],
        select: { priority_id: true, priority: true, priority_desc: true, priority_color: true, priority_urgency: true, ispublic: true },
      }),
      this.prisma.sla.findMany({
        orderBy: [{ name: 'asc' }],
        select: { id: true, name: true, grace_period: true, flags: true, schedule_id: true },
      }),
      this.prisma.helpTopic.findMany({
        orderBy: [{ sort: 'asc' }, { topic: 'asc' }],
        select: { topic_id: true, topic_pid: true, topic: true, ispublic: true, flags: true, sequence_id: true },
      }),
      this.prisma.sequence.findMany({
        orderBy: [{ id: 'asc' }],
        select: { id: true, name: true, flags: true, next: true, increment: true, padding: true, updated: true },
      }),
      this.prisma.queue.findMany({
        where: { staff_id: BigInt(0) },
        orderBy: [{ sort: 'asc' }, { id: 'asc' }],
        select: { id: true, parent_id: true, title: true, root: true, path: true, flags: true, sort: true },
      }),
      this.prisma.lock.count().catch(() => 0),
      this.prisma.lock.count({ where: { expire: { lt: now } } }).catch(() => 0),
      this.prisma.syslog.count().catch(() => 0),
      this.prisma.syslog.findFirst({ orderBy: { created: 'desc' }, select: { created: true } }).catch(() => null),
      this.prisma.form.findFirst({
        where: {
          OR: [
            { type: 'T' },
            { title: { equals: 'Ticket Details', mode: 'insensitive' } },
          ],
        },
        orderBy: { id: 'asc' },
        select: { id: true, title: true },
      }).catch(() => null),
    ]);

    const findTicketMessageField = async (formId: bigint) =>
      this.prisma.formField
        .findFirst({
          where: {
            form_id: formId,
            OR: [
              { name: { in: ['message', 'issue_details', 'details'] } },
              { type: 'thread' },
            ],
          },
          orderBy: { sort: 'asc' },
          select: { id: true, form_id: true, label: true, configuration: true },
        })
        .catch(() => null);

    let msgField = ticketForm ? await findTicketMessageField(ticketForm.id) : null;
    const cfgFallbackRow = await this.prisma.config
      .findUnique({ where: { namespace_key: { namespace: CORE, key: 'ticket_attachment_settings' } } })
      .catch(() => null);
    const cfgFallback = parseJsonObject(cfgFallbackRow?.value);
    const rawCfg = msgField ? parseJsonObject(msgField.configuration) : cfgFallback;

    const attachmentField = {
      id: msgField ? String(msgField.id) : 'config',
      formId: msgField ? String(msgField.form_id) : ticketForm ? String(ticketForm.id) : '0',
      label: msgField?.label || 'Issue Details',
      maxFileSize: intValue(rawCfg.size ?? rawCfg.max_file_size ?? cfgFallback.size, 2097152),
      maxUploads: intValue(rawCfg.max ?? rawCfg.max_uploads ?? cfgFallback.max, 5),
      extensions: stringValue(rawCfg.ext ?? rawCfg.extensions ?? cfgFallback.ext ?? ''),
      mimeTypes: stringValue(rawCfg.mime ?? rawCfg.mime_types ?? cfgFallback.mime ?? ''),
      attachmentsEnabled: boolValue(rawCfg.attachments ?? rawCfg.enable_attachments ?? cfgFallback.attachments, true),
    };

    const topicNameById = new Map<string, string>();
    for (const topic of helpTopics) {
      topicNameById.set(String(topic.topic_id), topic.topic);
    }

    const queueTitleById = new Map<string, string>();
    for (const q of queues) {
      if (q.title) queueTitleById.set(String(q.id), q.title);
    }

    const sequenceUsage = new Map<string, number>();
    for (const topic of helpTopics) {
      const sid = String(topic.sequence_id || 0);
      if (sid !== '0') sequenceUsage.set(sid, (sequenceUsage.get(sid) || 0) + 1);
    }

    return {
      departments: departments.map((d) => ({
        id: String(d.id),
        name: d.name,
        isPublic: Boolean(d.ispublic),
        active: Boolean(Number(d.flags) & 4) || !Number(d.flags),
      })),
      statuses: statuses.map((s) => ({
        id: String(s.id),
        name: s.name,
        state: s.state || 'open',
        mode: Number(s.mode || 0),
        enabled: true,
        isDefault: Boolean(Number(s.flags) & 1),
      })),
      priorities: priorities.map((p) => ({
        id: String(p.priority_id),
        key: p.priority,
        name: p.priority_desc || p.priority,
        color: p.priority_color || '#64748b',
        urgency: Number(p.priority_urgency || 0),
        isPublic: Boolean(p.ispublic),
      })),
      slas: slas.map((s) => ({
        id: String(s.id),
        name: s.name,
        graceHours: Number(s.grace_period || 0),
        active: Boolean(Number(s.flags) & 2),
        scheduleId: String(s.schedule_id || 0),
      })),
      helpTopics: helpTopics.map((t) => {
        const pid = String(t.topic_pid || 0);
        const parentName = pid !== '0' ? topicNameById.get(pid) : '';
        return {
          id: String(t.topic_id),
          name: parentName ? `${parentName} / ${t.topic}` : t.topic,
          isPublic: Boolean(t.ispublic),
          active: !((Number(t.flags || 0) & 1) === 1),
          sequenceId: String(t.sequence_id || 0),
        };
      }),
      sequences: sequences.map((seq) => ({
        id: String(seq.id),
        name: seq.name || `Sequence #${seq.id}`,
        next: String(seq.next),
        increment: Number(seq.increment || 1),
        padding: seq.padding || '0',
        flags: Number(seq.flags || 0),
        usageCount: sequenceUsage.get(String(seq.id)) || 0,
        updated: seq.updated.toISOString(),
      })),
      queues: queues.map((q) => {
        const pid = String(q.parent_id || 0);
        const parentTitle = pid !== '0' ? queueTitleById.get(pid) : '';
        const title = q.title || `Queue #${q.id}`;
        return {
          id: String(q.id),
          parentId: pid,
          title,
          fullName: parentTitle ? `${parentTitle} / ${title}` : title,
          root: q.root || 'T',
          flags: Number(q.flags || 0),
        };
      }),
      attachmentField,
      stats: {
        departments: departments.length,
        statuses: statuses.length,
        priorities: priorities.length,
        slas: slas.length,
        helpTopics: helpTopics.length,
        queues: queues.length,
        locks: {
          total: totalLocks,
          active: Math.max(0, totalLocks - expiredLocks),
          expired: expiredLocks,
        },
        logs: {
          total: syslogCount,
          latestAt: latestSyslog?.created ? latestSyslog.created.toISOString() : null,
        },
      },
    };
  }

  private async readCoreConfig() {
    const rows = await this.prisma.config.findMany({
      where: {
        namespace: CORE,
        key: { in: [...TICKET_CORE_KEYS, 'autolock_minutes', 'helpdesk_email', 'admin_email'] },
      },
    });
    const map = new Map<string, string>();
    for (const row of rows) map.set(row.key, row.value ?? '');
    return map;
  }

  async getSettings() {
    const [configMap, meta, legacy] = await Promise.all([
      this.readCoreConfig(),
      this.metadata(),
      this.legacySettings(),
    ]);

    const get = (key: string) => configMap.get(key);
    const autolockMinutes = intValue(get('autolock_minutes'), 3);

    const openStatus = meta.statuses.find((s) => s.state === 'open') || meta.statuses[0];
    const normalPriority = meta.priorities.find((p) => p.key.toLowerCase() === 'normal') || meta.priorities[0];
    const defaultQueue = meta.queues.find((q) => q.title.toLowerCase() === 'open') || meta.queues[0];

    const sequenceId = stringValue(get('ticket_sequence_id') ?? '0') || '0';
    const selectedSequence = meta.sequences.find((s) => s.id === sequenceId) || null;
    const numberFormat = stringValue(get('ticket_number_format') || '######').trim() || '######';

    const values = {
      // Ticket Settings tab
      ticketNumberFormat: numberFormat,
      ticketSequenceId: selectedSequence ? selectedSequence.id : '0',
      queueBucketCounts: boolValue(get('queue_bucket_counts'), true),
      defaultTicketStatusId: stringValue(get('default_ticket_status_id') || openStatus?.id || '1'),
      defaultPriorityId: stringValue(get('default_priority_id') || normalPriority?.id || '2'),
      defaultSlaId: stringValue(get('default_sla_id') ?? '0') || '0',
      defaultHelpTopic: stringValue(get('default_help_topic') ?? '0') || '0',
      ticketLock: intValue(get('ticket_lock'), 2),
      defaultTicketQueue: stringValue(get('default_ticket_queue') || defaultQueue?.id || '0'),
      maxOpenTickets: intValue(get('max_open_tickets'), intValue(legacy.maxOpenTickets, 0)),
      autoClaimTickets: boolValue(get('auto_claim_tickets'), true),
      allowClientReopen: boolValue(get('allow_client_reopen'), boolValue(legacy.allowClientReopen, true)),
      // Autoresponder tab
      ticketAutoresponder: boolValue(get('ticket_autoresponder'), boolValue(legacy.autorespNewTicket, true)),
      ticketNoticeActive: boolValue(get('ticket_notice_active'), true),
      messageAutoresponder: boolValue(get('message_autoresponder'), boolValue(legacy.autorespMessageActivity, false)),
      messageAutoresponderCollabs: boolValue(get('message_autoresponder_collabs'), true),
      overlimitNoticeActive: boolValue(get('overlimit_notice_active'), true),
      // Alerts and Notices tab
      ticketAlertActive: boolValue(get('ticket_alert_active'), boolValue(legacy.alertNewTicket, true)),
      ticketAlertAdmin: boolValue(get('ticket_alert_admin'), true),
      ticketAlertDeptManager: boolValue(get('ticket_alert_dept_manager'), true),
      ticketAlertDeptMembers: boolValue(get('ticket_alert_dept_members'), false),
      ticketAlertAcctManager: boolValue(get('ticket_alert_acct_manager'), false),
      messageAlertActive: boolValue(get('message_alert_active'), boolValue(legacy.alertMessageActivity, true)),
      messageAlertLaststaff: boolValue(get('message_alert_laststaff'), true),
      messageAlertAssigned: boolValue(get('message_alert_assigned'), true),
      messageAlertDeptManager: boolValue(get('message_alert_dept_manager'), false),
      messageAlertAcctManager: boolValue(get('message_alert_acct_manager'), false),
      noteAlertActive: boolValue(get('note_alert_active'), false),
      noteAlertLaststaff: boolValue(get('note_alert_laststaff'), true),
      noteAlertAssigned: boolValue(get('note_alert_assigned'), true),
      noteAlertDeptManager: boolValue(get('note_alert_dept_manager'), false),
      assignedAlertActive: boolValue(get('assigned_alert_active'), boolValue(legacy.alertAssignment, true)),
      assignedAlertStaff: boolValue(get('assigned_alert_staff'), true),
      assignedAlertTeamLead: boolValue(get('assigned_alert_team_lead'), false),
      assignedAlertTeamMembers: boolValue(get('assigned_alert_team_members'), false),
      transferAlertActive: boolValue(get('transfer_alert_active'), true),
      transferAlertAssigned: boolValue(get('transfer_alert_assigned'), true),
      transferAlertDeptManager: boolValue(get('transfer_alert_dept_manager'), true),
      transferAlertDeptMembers: boolValue(get('transfer_alert_dept_members'), false),
      overdueAlertActive: boolValue(get('overdue_alert_active'), true),
      overdueAlertAssigned: boolValue(get('overdue_alert_assigned'), true),
      overdueAlertDeptManager: boolValue(get('overdue_alert_dept_manager'), true),
      overdueAlertDeptMembers: boolValue(get('overdue_alert_dept_members'), false),
      sendSqlErrors: boolValue(get('send_sql_errors'), true),
      sendLoginErrors: boolValue(get('send_login_errors'), true),
    };

    const previewExample = formatNumberExample(
      values.ticketNumberFormat,
      selectedSequence
        ? { next: BigInt(selectedSequence.next), increment: selectedSequence.increment, padding: selectedSequence.padding }
        : null,
    );

    return {
      values,
      previewExample,
      autolockMinutes,
      adminEmail: stringValue(get('admin_email') || get('helpdesk_email') || ''),
      departments: meta.departments,
      statuses: meta.statuses,
      priorities: meta.priorities,
      slas: meta.slas,
      helpTopics: meta.helpTopics,
      sequences: meta.sequences,
      queues: meta.queues,
      attachmentField: meta.attachmentField,
      stats: meta.stats,
      options: {
        lockModes: LOCK_MODES,
        attachmentFileSizes: ATTACHMENT_FILE_SIZES,
      },
    };
  }

  async previewNumber(format?: string, sequenceId?: string) {
    const cleanFormat = stringValue(format || '######').trim() || '######';
    if (cleanFormat.length > 32) {
      throw new BadRequestException('Ticket number format must be 32 characters or fewer.');
    }
    const seqId = stringValue(sequenceId || '0').trim() || '0';
    let seq: { next: bigint; increment: number | null; padding: string | null } | null = null;
    if (seqId !== '0') {
      const found = await this.prisma.sequence.findUnique({
        where: { id: BigInt(seqId) },
        select: { next: true, increment: true, padding: true },
      }).catch(() => null);
      if (found) seq = found;
    }
    return { example: formatNumberExample(cleanFormat, seq) };
  }

  async saveSettings(body: any) {
    const input = body && typeof body === 'object' ? body : {};
    const existing = await this.getSettings();
    const values: Record<string, any> = { ...existing.values };
    const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);

    if (has('ticketNumberFormat')) {
      const fmt = stringValue(input.ticketNumberFormat).trim();
      if (!fmt) throw new BadRequestException('Default Ticket Number Format is required.');
      if (fmt.length > 32) throw new BadRequestException('Default Ticket Number Format must be 32 characters or fewer.');
      if (!fmt.includes('#')) {
        throw new BadRequestException('Default Ticket Number Format must include at least one "#" digit placeholder.');
      }
      values.ticketNumberFormat = fmt;
    }

    if (has('ticketSequenceId')) {
      const seqId = stringValue(input.ticketSequenceId ?? '0').trim() || '0';
      if (seqId !== '0' && !existing.sequences.some((s) => s.id === seqId)) {
        throw new BadRequestException('Choose a valid Default Ticket Number Sequence.');
      }
      values.ticketSequenceId = seqId;
    }

    if (has('defaultTicketStatusId')) {
      const statusId = stringValue(input.defaultTicketStatusId).trim();
      const found = existing.statuses.find((s) => s.id === statusId);
      if (!found) throw new BadRequestException('Choose a valid Default Status.');
      if (found.state !== 'open') throw new BadRequestException('Default Status must be an open ticket status.');
      values.defaultTicketStatusId = statusId;
    }

    if (has('defaultPriorityId')) {
      const prioId = stringValue(input.defaultPriorityId).trim();
      if (!existing.priorities.some((p) => p.id === prioId)) {
        throw new BadRequestException('Choose a valid Default Priority.');
      }
      values.defaultPriorityId = prioId;
    }

    if (has('defaultSlaId')) {
      const slaId = stringValue(input.defaultSlaId ?? '0').trim() || '0';
      if (slaId !== '0' && !existing.slas.some((s) => s.id === slaId)) {
        throw new BadRequestException('Choose a valid Default SLA plan.');
      }
      values.defaultSlaId = slaId;
    }

    if (has('defaultHelpTopic')) {
      const topicId = stringValue(input.defaultHelpTopic ?? '0').trim() || '0';
      if (topicId !== '0' && !existing.helpTopics.some((t) => t.id === topicId)) {
        throw new BadRequestException('Choose a valid Default Help Topic.');
      }
      values.defaultHelpTopic = topicId;
    }

    if (has('ticketLock')) {
      const mode = Number(input.ticketLock);
      if (!LOCK_MODES.some((m) => m.value === mode)) {
        throw new BadRequestException('Choose a valid Lock Semantics mode.');
      }
      values.ticketLock = mode;
    }

    if (has('defaultTicketQueue')) {
      const queueId = stringValue(input.defaultTicketQueue ?? '0').trim() || '0';
      if (queueId !== '0' && !existing.queues.some((q) => q.id === queueId)) {
        throw new BadRequestException('Choose a valid Default Ticket Queue.');
      }
      values.defaultTicketQueue = queueId;
    }

    if (has('maxOpenTickets')) {
      const maxOpen = Number(input.maxOpenTickets);
      if (!Number.isInteger(maxOpen) || maxOpen < 0 || maxOpen > 100000) {
        throw new BadRequestException('Maximum Open Tickets must be a whole number from 0 to 100000 (0 for unlimited).');
      }
      values.maxOpenTickets = maxOpen;
    }

    const booleanFields: Array<[string, boolean]> = [
      ['queueBucketCounts', true],
      ['autoClaimTickets', true],
      ['allowClientReopen', true],
      ['ticketAutoresponder', true],
      ['ticketNoticeActive', true],
      ['messageAutoresponder', false],
      ['messageAutoresponderCollabs', true],
      ['overlimitNoticeActive', true],
      ['ticketAlertActive', true],
      ['ticketAlertAdmin', true],
      ['ticketAlertDeptManager', true],
      ['ticketAlertDeptMembers', false],
      ['ticketAlertAcctManager', false],
      ['messageAlertActive', true],
      ['messageAlertLaststaff', true],
      ['messageAlertAssigned', true],
      ['messageAlertDeptManager', false],
      ['messageAlertAcctManager', false],
      ['noteAlertActive', false],
      ['noteAlertLaststaff', true],
      ['noteAlertAssigned', true],
      ['noteAlertDeptManager', false],
      ['assignedAlertActive', true],
      ['assignedAlertStaff', true],
      ['assignedAlertTeamLead', false],
      ['assignedAlertTeamMembers', false],
      ['transferAlertActive', true],
      ['transferAlertAssigned', true],
      ['transferAlertDeptManager', true],
      ['transferAlertDeptMembers', false],
      ['overdueAlertActive', true],
      ['overdueAlertAssigned', true],
      ['overdueAlertDeptManager', true],
      ['overdueAlertDeptMembers', false],
      ['sendSqlErrors', true],
      ['sendLoginErrors', true],
    ];
    for (const [field, fallback] of booleanFields) {
      if (has(field)) values[field] = boolValue(input[field], fallback);
    }

    const stored: Record<TicketCoreKey, string> = {
      ticket_number_format: String(values.ticketNumberFormat),
      ticket_sequence_id: String(values.ticketSequenceId),
      queue_bucket_counts: values.queueBucketCounts ? '1' : '0',
      default_ticket_status_id: String(values.defaultTicketStatusId),
      default_priority_id: String(values.defaultPriorityId),
      default_sla_id: String(values.defaultSlaId),
      default_help_topic: String(values.defaultHelpTopic),
      ticket_lock: String(values.ticketLock),
      default_ticket_queue: String(values.defaultTicketQueue),
      max_open_tickets: String(values.maxOpenTickets),
      auto_claim_tickets: values.autoClaimTickets ? '1' : '0',
      allow_client_reopen: values.allowClientReopen ? '1' : '0',
      ticket_autoresponder: values.ticketAutoresponder ? '1' : '0',
      ticket_notice_active: values.ticketNoticeActive ? '1' : '0',
      message_autoresponder: values.messageAutoresponder ? '1' : '0',
      message_autoresponder_collabs: values.messageAutoresponderCollabs ? '1' : '0',
      overlimit_notice_active: values.overlimitNoticeActive ? '1' : '0',
      ticket_alert_active: values.ticketAlertActive ? '1' : '0',
      ticket_alert_admin: values.ticketAlertAdmin ? '1' : '0',
      ticket_alert_dept_manager: values.ticketAlertDeptManager ? '1' : '0',
      ticket_alert_dept_members: values.ticketAlertDeptMembers ? '1' : '0',
      ticket_alert_acct_manager: values.ticketAlertAcctManager ? '1' : '0',
      message_alert_active: values.messageAlertActive ? '1' : '0',
      message_alert_laststaff: values.messageAlertLaststaff ? '1' : '0',
      message_alert_assigned: values.messageAlertAssigned ? '1' : '0',
      message_alert_dept_manager: values.messageAlertDeptManager ? '1' : '0',
      message_alert_acct_manager: values.messageAlertAcctManager ? '1' : '0',
      note_alert_active: values.noteAlertActive ? '1' : '0',
      note_alert_laststaff: values.noteAlertLaststaff ? '1' : '0',
      note_alert_assigned: values.noteAlertAssigned ? '1' : '0',
      note_alert_dept_manager: values.noteAlertDeptManager ? '1' : '0',
      assigned_alert_active: values.assignedAlertActive ? '1' : '0',
      assigned_alert_staff: values.assignedAlertStaff ? '1' : '0',
      assigned_alert_team_lead: values.assignedAlertTeamLead ? '1' : '0',
      assigned_alert_team_members: values.assignedAlertTeamMembers ? '1' : '0',
      transfer_alert_active: values.transferAlertActive ? '1' : '0',
      transfer_alert_assigned: values.transferAlertAssigned ? '1' : '0',
      transfer_alert_dept_manager: values.transferAlertDeptManager ? '1' : '0',
      transfer_alert_dept_members: values.transferAlertDeptMembers ? '1' : '0',
      overdue_alert_active: values.overdueAlertActive ? '1' : '0',
      overdue_alert_assigned: values.overdueAlertAssigned ? '1' : '0',
      overdue_alert_dept_manager: values.overdueAlertDeptManager ? '1' : '0',
      overdue_alert_dept_members: values.overdueAlertDeptMembers ? '1' : '0',
      send_sql_errors: values.sendSqlErrors ? '1' : '0',
      send_login_errors: values.sendLoginErrors ? '1' : '0',
    };

    const stamp = this.stamp();

    await this.prisma.$transaction(
      TICKET_CORE_KEYS.map((key) =>
        this.prisma.config.upsert({
          where: { namespace_key: { namespace: CORE, key } },
          create: { namespace: CORE, key, value: stored[key], updated: stamp },
          update: { value: stored[key], updated: stamp },
        }),
      ),
    );

    this.security.invalidateConfigCache();
    return this.getSettings();
  }

  async createSequence(body: any) {
    const name = stringValue(body?.name).trim();
    if (!name) throw new BadRequestException('Sequence name is required.');
    if (name.length > 64) throw new BadRequestException('Sequence name must be 64 characters or fewer.');

    const next = Number(body?.next ?? 1);
    if (!Number.isInteger(next) || next < 1) {
      throw new BadRequestException('Next value must be a whole number of 1 or greater.');
    }

    const increment = Number(body?.increment ?? 1);
    if (!Number.isInteger(increment) || increment < 1 || increment > 1000) {
      throw new BadRequestException('Increment must be a whole number from 1 to 1000.');
    }

    const padding = stringValue(body?.padding ?? '0').slice(0, 1) || '0';
    const created = await this.prisma.sequence.create({
      data: {
        name,
        next: BigInt(next),
        increment,
        padding,
        flags: BigInt(0),
        updated: this.stamp(),
      },
    });
    return {
      sequence: {
        id: String(created.id),
        name: created.name || `Sequence #${created.id}`,
        next: String(created.next),
        increment: Number(created.increment || 1),
        padding: created.padding || '0',
        flags: Number(created.flags || 0),
        usageCount: 0,
        updated: created.updated.toISOString(),
      },
    };
  }

  async updateSequence(id: string, body: any) {
    const seqId = BigInt(id);
    const existing = await this.prisma.sequence.findUnique({ where: { id: seqId } });
    if (!existing) throw new NotFoundException('Ticket sequence not found.');

    const name = stringValue(body?.name ?? existing.name).trim();
    if (!name) throw new BadRequestException('Sequence name is required.');
    if (name.length > 64) throw new BadRequestException('Sequence name must be 64 characters or fewer.');

    const next = Number(body?.next ?? existing.next);
    if (!Number.isInteger(next) || next < 1) {
      throw new BadRequestException('Next value must be a whole number of 1 or greater.');
    }

    const increment = Number(body?.increment ?? existing.increment ?? 1);
    if (!Number.isInteger(increment) || increment < 1 || increment > 1000) {
      throw new BadRequestException('Increment must be a whole number from 1 to 1000.');
    }

    const padding = stringValue(body?.padding ?? existing.padding ?? '0').slice(0, 1) || '0';
    const updated = await this.prisma.sequence.update({
      where: { id: seqId },
      data: {
        name,
        next: BigInt(next),
        increment,
        padding,
        updated: this.stamp(),
      },
    });
    const usageCount = await this.prisma.helpTopic.count({ where: { sequence_id: seqId } });
    return {
      sequence: {
        id: String(updated.id),
        name: updated.name || `Sequence #${updated.id}`,
        next: String(updated.next),
        increment: Number(updated.increment || 1),
        padding: updated.padding || '0',
        flags: Number(updated.flags || 0),
        usageCount,
        updated: updated.updated.toISOString(),
      },
    };
  }

  async deleteSequence(id: string) {
    const seqId = BigInt(id);
    const existing = await this.prisma.sequence.findUnique({ where: { id: seqId } });
    if (!existing) throw new NotFoundException('Ticket sequence not found.');

    const defaultSeq = await this.prisma.config.findUnique({
      where: { namespace_key: { namespace: CORE, key: 'ticket_sequence_id' } },
    });
    if (defaultSeq && String(defaultSeq.value) === String(seqId)) {
      throw new BadRequestException('This sequence is currently set as the Default Ticket Number Sequence and cannot be deleted.');
    }
    const topicCount = await this.prisma.helpTopic.count({ where: { sequence_id: seqId } });
    if (topicCount > 0) {
      throw new BadRequestException(`This sequence is used by ${topicCount} help topic(s) and cannot be deleted.`);
    }

    await this.prisma.sequence.delete({ where: { id: seqId } });
    return { deleted: true, id: String(seqId) };
  }

  async saveAttachmentSettings(body: any) {
    const maxFileSize = Number(body?.maxFileSize);
    if (!ATTACHMENT_FILE_SIZES.some((s) => s.value === maxFileSize)) {
      throw new BadRequestException('Choose a valid maximum attachment file size.');
    }
    const maxUploads = Number(body?.maxUploads);
    if (!Number.isInteger(maxUploads) || maxUploads < 1 || maxUploads > 20) {
      throw new BadRequestException('Maximum uploads per message must be a whole number from 1 to 20.');
    }
    const extensions = stringValue(body?.extensions ?? '').trim();
    const mimeTypes = stringValue(body?.mimeTypes ?? '').trim();
    const attachmentsEnabled = boolValue(body?.attachmentsEnabled, true);

    const payload = {
      attachments: attachmentsEnabled,
      size: maxFileSize,
      max: maxUploads,
      ext: extensions,
      mime: mimeTypes,
    };
    const stamp = this.stamp();

    await this.prisma.config.upsert({
      where: { namespace_key: { namespace: CORE, key: 'ticket_attachment_settings' } },
      create: { namespace: CORE, key: 'ticket_attachment_settings', value: JSON.stringify(payload), updated: stamp },
      update: { value: JSON.stringify(payload), updated: stamp },
    });

    const ticketForm = await this.prisma.form
      .findFirst({
        where: {
          OR: [
            { type: 'T' },
            { title: { equals: 'Ticket Details', mode: 'insensitive' } },
          ],
        },
        orderBy: { id: 'asc' },
      })
      .catch(() => null);
    const msgField = ticketForm
      ? await this.prisma.formField
          .findFirst({
            where: {
              form_id: ticketForm.id,
              OR: [
                { name: { in: ['message', 'issue_details', 'details'] } },
                { type: 'thread' },
              ],
            },
            orderBy: { sort: 'asc' },
          })
          .catch(() => null)
      : null;

    if (msgField) {
      const currentCfg = parseJsonObject(msgField.configuration);
      await this.prisma.formField.update({
        where: { id: msgField.id },
        data: {
          configuration: JSON.stringify({ ...currentCfg, ...payload }),
          updated: stamp,
        },
      });
    }

    this.security.invalidateConfigCache();
    return {
      attachmentField: {
        id: msgField ? String(msgField.id) : 'config',
        formId: msgField ? String(msgField.form_id) : ticketForm ? String(ticketForm.id) : '0',
        label: msgField?.label || 'Issue Details',
        maxFileSize,
        maxUploads,
        extensions,
        mimeTypes,
        attachmentsEnabled,
      },
    };
  }

  async purgeExpiredLocks() {
    const result = await this.prisma.lock.deleteMany({ where: { expire: { lt: this.stamp() } } });
    return { deleted: result.count };
  }
}

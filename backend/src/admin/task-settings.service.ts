import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService } from '../common/api-security.service';

const CORE = 'core';

const TASK_CORE_KEYS = [
  // Enable Tasks
  'tasks_enabled',
  // Settings tab
  'task_number_format',
  'task_sequence_id',
  'default_task_priority_id',
  // Alerts and Notices tab
  'task_alert_active',
  'task_alert_admin',
  'task_alert_dept_manager',
  'task_alert_dept_members',
  'task_activity_alert_active',
  'task_activity_alert_laststaff',
  'task_activity_alert_assigned',
  'task_activity_alert_dept_manager',
  'task_assignment_alert_active',
  'task_assignment_alert_staff',
  'task_assignment_alert_team_lead',
  'task_assignment_alert_team_members',
  'task_transfer_alert_active',
  'task_transfer_alert_assigned',
  'task_transfer_alert_dept_manager',
  'task_transfer_alert_dept_members',
  'task_overdue_alert_active',
  'task_overdue_alert_assigned',
  'task_overdue_alert_dept_manager',
  'task_overdue_alert_dept_members',
] as const;

type TaskCoreKey = (typeof TASK_CORE_KEYS)[number];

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
  const hashRuns = cleanFormat.match(/(?<!\\)#+/g);
  if (!hashRuns) return cleanFormat.replace(/\\#/g, '#');

  const digitsNeeded = hashRuns.reduce((sum, run) => sum + run.length, 0);
  let digitSource: string;
  if (sequence) {
    const nextVal = String(sequence.next);
    const padChar = (sequence.padding || '0').slice(0, 1) || '0';
    digitSource =
      nextVal.length >= digitsNeeded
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
  return cleanFormat
    .replace(/(?<!\\)#+/g, (run) => {
      const slice = digitSource.slice(cursor, cursor + run.length);
      cursor += run.length;
      return slice;
    })
    .replace(/\\#/g, '#');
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
export class TaskSettingsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  private stamp() {
    return new Date();
  }

  private async legacySettings() {
    const row = await this.prisma.config
      .findUnique({
        where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } },
      })
      .catch(() => null);
    return parseJsonObject(row?.value);
  }

  private async metadata() {
    const [priorities, sequences, helpTopics, taskForm] = await Promise.all([
      this.prisma.ticketPriority.findMany({
        orderBy: [{ priority_urgency: 'desc' }, { priority_id: 'asc' }],
        select: {
          priority_id: true,
          priority: true,
          priority_desc: true,
          priority_color: true,
          priority_urgency: true,
          ispublic: true,
        },
      }),
      this.prisma.sequence.findMany({
        orderBy: [{ id: 'asc' }],
        select: {
          id: true,
          name: true,
          flags: true,
          next: true,
          increment: true,
          padding: true,
          updated: true,
        },
      }),
      this.prisma.helpTopic.findMany({
        select: { sequence_id: true },
      }),
      this.prisma.form
        .findFirst({
          where: {
            OR: [{ type: 'A' }, { title: { equals: 'Task Details', mode: 'insensitive' } }],
          },
          orderBy: { id: 'asc' },
          select: { id: true, title: true },
        })
        .catch(() => null),
    ]);

    const findTaskDescriptionField = async (formId: bigint) =>
      this.prisma.formField
        .findFirst({
          where: {
            form_id: formId,
            OR: [{ name: { in: ['description', 'details'] } }, { type: 'thread' }],
          },
          orderBy: { sort: 'asc' },
          select: { id: true, form_id: true, label: true, configuration: true },
        })
        .catch(() => null);

    const descField = taskForm ? await findTaskDescriptionField(taskForm.id) : null;
    const cfgFallbackRow = await this.prisma.config
      .findUnique({ where: { namespace_key: { namespace: CORE, key: 'task_attachment_settings' } } })
      .catch(() => null);
    const cfgFallback = parseJsonObject(cfgFallbackRow?.value);
    const rawCfg = descField ? parseJsonObject(descField.configuration) : cfgFallback;

    const attachmentField = {
      id: descField ? String(descField.id) : 'config',
      formId: descField ? String(descField.form_id) : taskForm ? String(taskForm.id) : '0',
      label: descField?.label || 'Description',
      maxFileSize: intValue(rawCfg.size ?? rawCfg.max_file_size ?? cfgFallback.size, 2097152),
      maxUploads: intValue(rawCfg.max ?? rawCfg.max_uploads ?? cfgFallback.max, 5),
      extensions: stringValue(rawCfg.ext ?? rawCfg.extensions ?? cfgFallback.ext ?? ''),
      mimeTypes: stringValue(rawCfg.mime ?? rawCfg.mime_types ?? cfgFallback.mime ?? ''),
      attachmentsEnabled: boolValue(
        rawCfg.attachments ?? rawCfg.enable_attachments ?? cfgFallback.attachments,
        true,
      ),
    };

    const sequenceUsage = new Map<string, number>();
    for (const topic of helpTopics) {
      const sid = String(topic.sequence_id || 0);
      if (sid !== '0') sequenceUsage.set(sid, (sequenceUsage.get(sid) || 0) + 1);
    }

    return {
      priorities: priorities.map((p) => ({
        id: String(p.priority_id),
        key: p.priority,
        name: p.priority_desc || p.priority,
        color: p.priority_color || '#64748b',
        urgency: Number(p.priority_urgency || 0),
        isPublic: Boolean(p.ispublic),
      })),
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
      attachmentField,
    };
  }

  private async readCoreConfig() {
    const rows = await this.prisma.config.findMany({
      where: {
        namespace: CORE,
        key: { in: [...TASK_CORE_KEYS, 'helpdesk_email', 'admin_email'] },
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
    const normalPriority =
      meta.priorities.find((p) => p.key.toLowerCase() === 'normal') || meta.priorities[0];

    const sequenceId = stringValue(get('task_sequence_id') ?? '0') || '0';
    const selectedSequence = meta.sequences.find((s) => s.id === sequenceId) || null;
    const numberFormat = stringValue(get('task_number_format') || '######').trim() || '######';

    const values = {
      tasksEnabled: boolValue(get('tasks_enabled'), boolValue(legacy.tasksEnabled, true)),
      taskNumberFormat: numberFormat,
      taskSequenceId: selectedSequence ? selectedSequence.id : '0',
      defaultTaskPriorityId: stringValue(
        get('default_task_priority_id') || normalPriority?.id || '2',
      ),
      taskAlertActive: boolValue(get('task_alert_active'), true),
      taskAlertAdmin: boolValue(get('task_alert_admin'), true),
      taskAlertDeptManager: boolValue(get('task_alert_dept_manager'), true),
      taskAlertDeptMembers: boolValue(get('task_alert_dept_members'), false),
      taskActivityAlertActive: boolValue(get('task_activity_alert_active'), true),
      taskActivityAlertLaststaff: boolValue(get('task_activity_alert_laststaff'), true),
      taskActivityAlertAssigned: boolValue(get('task_activity_alert_assigned'), true),
      taskActivityAlertDeptManager: boolValue(get('task_activity_alert_dept_manager'), false),
      taskAssignmentAlertActive: boolValue(get('task_assignment_alert_active'), true),
      taskAssignmentAlertStaff: boolValue(get('task_assignment_alert_staff'), true),
      taskAssignmentAlertTeamLead: boolValue(get('task_assignment_alert_team_lead'), false),
      taskAssignmentAlertTeamMembers: boolValue(get('task_assignment_alert_team_members'), false),
      taskTransferAlertActive: boolValue(get('task_transfer_alert_active'), true),
      taskTransferAlertAssigned: boolValue(get('task_transfer_alert_assigned'), true),
      taskTransferAlertDeptManager: boolValue(get('task_transfer_alert_dept_manager'), true),
      taskTransferAlertDeptMembers: boolValue(get('task_transfer_alert_dept_members'), false),
      taskOverdueAlertActive: boolValue(get('task_overdue_alert_active'), true),
      taskOverdueAlertAssigned: boolValue(get('task_overdue_alert_assigned'), true),
      taskOverdueAlertDeptManager: boolValue(get('task_overdue_alert_dept_manager'), true),
      taskOverdueAlertDeptMembers: boolValue(get('task_overdue_alert_dept_members'), false),
    };

    const previewExample = formatNumberExample(
      values.taskNumberFormat,
      selectedSequence
        ? {
            next: BigInt(selectedSequence.next),
            increment: selectedSequence.increment,
            padding: selectedSequence.padding,
          }
        : null,
    );

    return {
      values,
      previewExample,
      adminEmail: stringValue(get('admin_email') || get('helpdesk_email') || ''),
      priorities: meta.priorities,
      sequences: meta.sequences,
      attachmentField: meta.attachmentField,
      options: {
        attachmentFileSizes: ATTACHMENT_FILE_SIZES,
      },
    };
  }

  async previewNumber(format?: string, sequenceId?: string) {
    const cleanFormat = stringValue(format || '######').trim() || '######';
    if (cleanFormat.length > 32) {
      throw new BadRequestException('Task number format must be 32 characters or fewer.');
    }
    const seqId = stringValue(sequenceId || '0').trim() || '0';
    let seq: { next: bigint; increment: number | null; padding: string | null } | null = null;
    if (seqId !== '0') {
      const found = await this.prisma.sequence
        .findUnique({
          where: { id: BigInt(seqId) },
          select: { next: true, increment: true, padding: true },
        })
        .catch(() => null);
      if (found) seq = found;
    }
    return { example: formatNumberExample(cleanFormat, seq) };
  }

  async saveSettings(body: any) {
    const input = body && typeof body === 'object' ? body : {};
    const existing = await this.getSettings();
    const values: Record<string, any> = { ...existing.values };
    const has = (key: string) => Object.prototype.hasOwnProperty.call(input, key);

    if (has('taskNumberFormat')) {
      const fmt = stringValue(input.taskNumberFormat).trim();
      if (!fmt) throw new BadRequestException('Default Task Number Format is required.');
      if (fmt.length > 32) {
        throw new BadRequestException('Default Task Number Format must be 32 characters or fewer.');
      }
      if (!/(?<!\\)#/.test(fmt)) {
        throw new BadRequestException(
          'Task number format requires at least one unescaped hash character (#).',
        );
      }
      values.taskNumberFormat = fmt;
    }

    if (has('taskSequenceId')) {
      const seqId = stringValue(input.taskSequenceId ?? '0').trim() || '0';
      if (seqId !== '0' && !existing.sequences.some((s) => s.id === seqId)) {
        throw new BadRequestException('Choose a valid Default Task Number Sequence.');
      }
      values.taskSequenceId = seqId;
    }

    if (has('defaultTaskPriorityId')) {
      const prioId = stringValue(input.defaultTaskPriorityId).trim();
      if (!existing.priorities.some((p) => p.id === prioId)) {
        throw new BadRequestException('Choose a valid Default Priority.');
      }
      values.defaultTaskPriorityId = prioId;
    }

    const booleanFields: Array<[string, boolean]> = [
      ['tasksEnabled', true],
      ['taskAlertActive', true],
      ['taskAlertAdmin', true],
      ['taskAlertDeptManager', true],
      ['taskAlertDeptMembers', false],
      ['taskActivityAlertActive', true],
      ['taskActivityAlertLaststaff', true],
      ['taskActivityAlertAssigned', true],
      ['taskActivityAlertDeptManager', false],
      ['taskAssignmentAlertActive', true],
      ['taskAssignmentAlertStaff', true],
      ['taskAssignmentAlertTeamLead', false],
      ['taskAssignmentAlertTeamMembers', false],
      ['taskTransferAlertActive', true],
      ['taskTransferAlertAssigned', true],
      ['taskTransferAlertDeptManager', true],
      ['taskTransferAlertDeptMembers', false],
      ['taskOverdueAlertActive', true],
      ['taskOverdueAlertAssigned', true],
      ['taskOverdueAlertDeptManager', true],
      ['taskOverdueAlertDeptMembers', false],
    ];
    for (const [field, fallback] of booleanFields) {
      if (has(field)) values[field] = boolValue(input[field], fallback);
    }

    // osTicket validation: enabled alerts must have at least one recipient selected
    if (
      values.taskAlertActive &&
      !values.taskAlertAdmin &&
      !values.taskAlertDeptManager &&
      !values.taskAlertDeptMembers
    ) {
      throw new BadRequestException('Select at least one recipient for New Task Alert.');
    }
    if (
      values.taskActivityAlertActive &&
      !values.taskActivityAlertLaststaff &&
      !values.taskActivityAlertAssigned &&
      !values.taskActivityAlertDeptManager
    ) {
      throw new BadRequestException('Select at least one recipient for New Activity Alert.');
    }
    if (
      values.taskAssignmentAlertActive &&
      !values.taskAssignmentAlertStaff &&
      !values.taskAssignmentAlertTeamLead &&
      !values.taskAssignmentAlertTeamMembers
    ) {
      throw new BadRequestException('Select at least one recipient for Task Assignment Alert.');
    }
    if (
      values.taskTransferAlertActive &&
      !values.taskTransferAlertAssigned &&
      !values.taskTransferAlertDeptManager &&
      !values.taskTransferAlertDeptMembers
    ) {
      throw new BadRequestException('Select at least one recipient for Task Transfer Alert.');
    }
    if (
      values.taskOverdueAlertActive &&
      !values.taskOverdueAlertAssigned &&
      !values.taskOverdueAlertDeptManager &&
      !values.taskOverdueAlertDeptMembers
    ) {
      throw new BadRequestException('Select at least one recipient for Overdue Task Alert.');
    }

    const stored: Record<TaskCoreKey, string> = {
      tasks_enabled: values.tasksEnabled ? '1' : '0',
      task_number_format: String(values.taskNumberFormat),
      task_sequence_id: String(values.taskSequenceId),
      default_task_priority_id: String(values.defaultTaskPriorityId),
      task_alert_active: values.taskAlertActive ? '1' : '0',
      task_alert_admin: values.taskAlertAdmin ? '1' : '0',
      task_alert_dept_manager: values.taskAlertDeptManager ? '1' : '0',
      task_alert_dept_members: values.taskAlertDeptMembers ? '1' : '0',
      task_activity_alert_active: values.taskActivityAlertActive ? '1' : '0',
      task_activity_alert_laststaff: values.taskActivityAlertLaststaff ? '1' : '0',
      task_activity_alert_assigned: values.taskActivityAlertAssigned ? '1' : '0',
      task_activity_alert_dept_manager: values.taskActivityAlertDeptManager ? '1' : '0',
      task_assignment_alert_active: values.taskAssignmentAlertActive ? '1' : '0',
      task_assignment_alert_staff: values.taskAssignmentAlertStaff ? '1' : '0',
      task_assignment_alert_team_lead: values.taskAssignmentAlertTeamLead ? '1' : '0',
      task_assignment_alert_team_members: values.taskAssignmentAlertTeamMembers ? '1' : '0',
      task_transfer_alert_active: values.taskTransferAlertActive ? '1' : '0',
      task_transfer_alert_assigned: values.taskTransferAlertAssigned ? '1' : '0',
      task_transfer_alert_dept_manager: values.taskTransferAlertDeptManager ? '1' : '0',
      task_transfer_alert_dept_members: values.taskTransferAlertDeptMembers ? '1' : '0',
      task_overdue_alert_active: values.taskOverdueAlertActive ? '1' : '0',
      task_overdue_alert_assigned: values.taskOverdueAlertAssigned ? '1' : '0',
      task_overdue_alert_dept_manager: values.taskOverdueAlertDeptManager ? '1' : '0',
      task_overdue_alert_dept_members: values.taskOverdueAlertDeptMembers ? '1' : '0',
    };

    const stamp = this.stamp();

    await this.prisma.$transaction(
      TASK_CORE_KEYS.map((key) =>
        this.prisma.config.upsert({
          where: { namespace_key: { namespace: CORE, key } },
          create: { namespace: CORE, key, value: stored[key], updated: stamp },
          update: { value: stored[key], updated: stamp },
        }),
      ),
    );

    // Sync tasksEnabled into react_app_state/settings if it exists
    const legacyRow = await this.prisma.config
      .findUnique({ where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } } })
      .catch(() => null);
    if (legacyRow) {
      const parsed = parseJsonObject(legacyRow.value);
      parsed.tasksEnabled = Boolean(values.tasksEnabled);
      await this.prisma.config
        .update({
          where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } },
          data: { value: JSON.stringify(parsed), updated: stamp },
        })
        .catch(() => undefined);
    }

    this.security.invalidateConfigCache();
    return this.getSettings();
  }

  async createSequence(body: any) {
    const name = stringValue(body?.name).trim();
    if (!name) throw new BadRequestException('Sequence name is required.');
    if (name.length > 64) {
      throw new BadRequestException('Sequence name must be 64 characters or fewer.');
    }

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
    if (!existing) throw new NotFoundException('Task sequence not found.');

    const name = stringValue(body?.name ?? existing.name).trim();
    if (!name) throw new BadRequestException('Sequence name is required.');
    if (name.length > 64) {
      throw new BadRequestException('Sequence name must be 64 characters or fewer.');
    }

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
    if (!existing) throw new NotFoundException('Task sequence not found.');

    const [defaultTaskSeq, defaultTicketSeq, topicCount] = await Promise.all([
      this.prisma.config.findUnique({
        where: { namespace_key: { namespace: CORE, key: 'task_sequence_id' } },
      }),
      this.prisma.config.findUnique({
        where: { namespace_key: { namespace: CORE, key: 'ticket_sequence_id' } },
      }),
      this.prisma.helpTopic.count({ where: { sequence_id: seqId } }),
    ]);

    if (defaultTaskSeq && String(defaultTaskSeq.value) === String(seqId)) {
      throw new BadRequestException(
        'This sequence is currently set as the Default Task Number Sequence and cannot be deleted.',
      );
    }
    if (defaultTicketSeq && String(defaultTicketSeq.value) === String(seqId)) {
      throw new BadRequestException(
        'This sequence is currently set as the Default Ticket Number Sequence and cannot be deleted.',
      );
    }
    if (topicCount > 0) {
      throw new BadRequestException(
        `This sequence is used by ${topicCount} help topic(s) and cannot be deleted.`,
      );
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
      throw new BadRequestException(
        'Maximum uploads per task must be a whole number from 1 to 20.',
      );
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

    const taskForm = await this.prisma.form
      .findFirst({
        where: {
          OR: [{ type: 'A' }, { title: { equals: 'Task Details', mode: 'insensitive' } }],
        },
        orderBy: { id: 'asc' },
        select: { id: true },
      })
      .catch(() => null);

    const descField = taskForm
      ? await this.prisma.formField
          .findFirst({
            where: {
              form_id: taskForm.id,
              OR: [{ name: { in: ['description', 'details'] } }, { type: 'thread' }],
            },
            orderBy: { sort: 'asc' },
          })
          .catch(() => null)
      : null;

    const stamp = this.stamp();
    if (descField) {
      const merged = { ...parseJsonObject(descField.configuration), ...payload };
      await this.prisma.formField.update({
        where: { id: descField.id },
        data: { configuration: JSON.stringify(merged), updated: stamp },
      });
    }

    await this.prisma.config.upsert({
      where: { namespace_key: { namespace: CORE, key: 'task_attachment_settings' } },
      create: { namespace: CORE, key: 'task_attachment_settings', value: JSON.stringify(payload), updated: stamp },
      update: { value: JSON.stringify(payload), updated: stamp },
    });

    this.security.invalidateConfigCache();
    const meta = await this.metadata();
    return { attachmentField: meta.attachmentField };
  }
}

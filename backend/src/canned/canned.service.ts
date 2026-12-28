import {
  Injectable,
  Inject,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';

export type StaffRole = 'agent' | 'admin' | 'superadmin';

export interface CannedActor {
  staffId: number;
  role: StaffRole;
  email?: string;
  deptId?: string;
}

export interface StoredCannedAttachment {
  id: string;
  fileId: string;
  name: string;
  mimeType: string;
  size: number;
}

export interface StoredCannedResponse {
  id: string;
  title: string;
  body: string;
  deptId?: string;
  createdByStaffId?: string;
  createdByRole?: StaffRole | string;
  /** Superadmin-only toggle. Defaults to true for superadmin/legacy responses. */
  sharedWithAll?: boolean;
  attachments?: StoredCannedAttachment[];
}

const NAMESPACE = 'react_app_state';
const KEY = 'canned';
const KB_CANNED_PREFIX = 'kb-can-';
const ATTACHMENT_TYPE_CANNED = 'C';

function parseKbCannedId(id: string): bigint | null {
  const raw = String(id || '');
  if (!raw.startsWith(KB_CANNED_PREFIX)) return null;
  const numeric = raw.slice(KB_CANNED_PREFIX.length);
  if (!/^\d+$/.test(numeric)) return null;
  const parsed = BigInt(numeric);
  return parsed > 0n ? parsed : null;
}

function mapKbCannedRow(row: {
  canned_id: bigint;
  dept_id: bigint;
  title: string;
  response: string;
}): StoredCannedResponse {
  return {
    id: `${KB_CANNED_PREFIX}${row.canned_id}`,
    title: row.title || '',
    body: row.response || '',
    ...(row.dept_id && row.dept_id > 0n ? { deptId: String(row.dept_id) } : {}),
    createdByRole: 'superadmin',
    sharedWithAll: true,
  };
}

function parseList(raw?: string | null): StoredCannedResponse[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function isSuperAdminOwned(item: StoredCannedResponse): boolean {
  return !item.createdByStaffId || item.createdByRole === 'superadmin';
}

export function isGlobalCanned(item: StoredCannedResponse): boolean {
  return isSuperAdminOwned(item) && item.sharedWithAll !== false;
}

export function isVisibleToActor(item: StoredCannedResponse, actor: CannedActor): boolean {
  if (isGlobalCanned(item)) return true;
  if (isSuperAdminOwned(item) && actor.role === 'superadmin') return true;
  if (actor.role === 'admin' && item.createdByRole === 'admin' && item.deptId && actor.deptId && String(item.deptId) === String(actor.deptId)) {
    return true;
  }
  return Boolean(item.createdByStaffId) && String(item.createdByStaffId) === String(actor.staffId);
}

export function canManageCanned(item: StoredCannedResponse, actor: CannedActor): boolean {
  if (item.createdByStaffId && String(item.createdByStaffId) === String(actor.staffId)) {
    return true;
  }
  return actor.role === 'superadmin' && isSuperAdminOwned(item);
}

@Injectable()
export class CannedService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async readAll(tx: any = this.prisma): Promise<StoredCannedResponse[]> {
    const row = await tx.config.findUnique({
      where: { namespace_key: { namespace: NAMESPACE, key: KEY } },
    });
    return parseList(row?.value);
  }

  private async writeAll(items: StoredCannedResponse[], tx: any = this.prisma) {
    await tx.config.upsert({
      where: { namespace_key: { namespace: NAMESPACE, key: KEY } },
      create: {
        namespace: NAMESPACE,
        key: KEY,
        value: JSON.stringify(items),
        updated: new Date(),
      },
      update: {
        value: JSON.stringify(items),
        updated: new Date(),
      },
    });
  }

  async list(actor: CannedActor): Promise<StoredCannedResponse[]> {
    const [all, kbRows] = await Promise.all([
      this.readAll(),
      this.prisma.cannedResponse.findMany({
        where: { isenabled: 1 },
        orderBy: [{ title: 'asc' }, { canned_id: 'desc' }],
      }),
    ]);
    const configItems = all.filter((item) => isVisibleToActor(item, actor));

    const attachmentsByCanned = new Map<string, StoredCannedAttachment[]>();
    if (kbRows.length > 0) {
      const cannedIds = kbRows.map((r) => r.canned_id);
      const attachments = await this.prisma.attachment.findMany({
        where: {
          type: ATTACHMENT_TYPE_CANNED,
          object_id: { in: cannedIds },
        },
        orderBy: { id: 'asc' },
      });
      if (attachments.length > 0) {
        const fileIds = [...new Set(attachments.map((a) => a.file_id))];
        const files = await this.prisma.file.findMany({
          where: { id: { in: fileIds } },
        });
        const fileMap = new Map<string, (typeof files)[number]>(
          files.map((f) => [String(f.id), f] as const),
        );
        for (const att of attachments) {
          const file = fileMap.get(String(att.file_id));
          const key = String(att.object_id);
          const list = attachmentsByCanned.get(key) || [];
          list.push({
            id: String(att.id),
            fileId: String(att.file_id),
            name: att.name || file?.name || 'attachment',
            mimeType: file?.type || 'application/octet-stream',
            size: Number(file?.size ?? 0n),
          });
          attachmentsByCanned.set(key, list);
        }
      }
    }

    const kbItems = kbRows
      .map((row) => ({
        ...mapKbCannedRow(row),
        attachments: attachmentsByCanned.get(String(row.canned_id)) || [],
      }))
      .filter((item) => isVisibleToActor(item, actor));
    return [...kbItems, ...configItems];
  }

  async downloadKbAttachment(cannedIdRaw: string, attachmentIdRaw: string) {
    const raw = String(cannedIdRaw || '').trim();
    const cannedId =
      parseKbCannedId(raw) ?? (/^\d+$/.test(raw) ? BigInt(raw) : null);
    let attachmentId: bigint | null = null;
    if (/^\d+$/.test(String(attachmentIdRaw || '').trim())) {
      attachmentId = BigInt(String(attachmentIdRaw).trim());
    }
    if (!cannedId || cannedId <= 0n || !attachmentId || attachmentId <= 0n) {
      throw new NotFoundException('Attachment not found.');
    }

    const canned = await this.prisma.cannedResponse.findFirst({
      where: { canned_id: cannedId, isenabled: 1 },
    });
    if (!canned) {
      throw new NotFoundException('Canned response not found.');
    }

    const attachment = await this.prisma.attachment.findFirst({
      where: {
        id: attachmentId,
        object_id: cannedId,
        type: ATTACHMENT_TYPE_CANNED,
      },
    });
    if (!attachment) {
      throw new NotFoundException('Attachment not found.');
    }

    const file = await this.prisma.file.findUnique({ where: { id: attachment.file_id } });
    if (!file) {
      throw new NotFoundException('Attachment file not found.');
    }

    const chunks = await this.prisma.fileChunk.findMany({
      where: { file_id: file.id },
      orderBy: { chunk_id: 'asc' },
    });
    const buffer = Buffer.concat(chunks.map((c) => Buffer.from(c.filedata)));

    return {
      filename: attachment.name || file.name || 'attachment',
      mimeType: file.type || 'application/octet-stream',
      size: buffer.length,
      buffer,
    };
  }

  async create(
    input: { title?: string; body?: string; deptId?: string; sharedWithAll?: boolean },
    actor: CannedActor,
  ): Promise<StoredCannedResponse> {
    const title = String(input?.title || '').trim();
    const body = String(input?.body || '').trim();
    const requestedDeptId = input?.deptId ? String(input.deptId).trim() : undefined;
    const sharedWithAll = actor.role === 'superadmin' ? input?.sharedWithAll !== false : false;

    if (!title) throw new BadRequestException('Title is required.');
    if (!body) throw new BadRequestException('Response body is required.');

    let deptId: string | undefined;
    if (actor.role === 'agent') {
      // Agents can only create private canned responses for themselves.
      deptId = undefined;
    } else if (actor.role === 'admin') {
      // Admins can only create canned responses for their own department.
      if (!actor.deptId || actor.deptId === '0') {
        throw new ForbiddenException('You must be assigned to a department to create canned responses.');
      }
      if (requestedDeptId && requestedDeptId !== '0' && requestedDeptId !== String(actor.deptId)) {
        throw new ForbiddenException('Admins can only create canned responses for their own department.');
      }
      deptId = String(actor.deptId);
    } else {
      deptId = requestedDeptId && requestedDeptId !== '0' ? requestedDeptId : undefined;
    }

    return this.prisma.$transaction(async (tx) => {
      const all = await this.readAll(tx);
      const item: StoredCannedResponse = {
        id: `can-${randomUUID()}`,
        title: title.slice(0, 255),
        body,
        ...(deptId ? { deptId } : {}),
        createdByStaffId: String(actor.staffId),
        createdByRole: actor.role,
        sharedWithAll,
      };
      all.push(item);
      await this.writeAll(all, tx);
      return item;
    });
  }

  async update(
    id: string,
    input: { title?: string; body?: string; deptId?: string; sharedWithAll?: boolean },
    actor: CannedActor,
  ): Promise<StoredCannedResponse> {
    const title = String(input?.title || '').trim();
    const body = String(input?.body || '').trim();
    const requestedDeptId = input?.deptId ? String(input.deptId).trim() : undefined;

    if (!title) throw new BadRequestException('Title is required.');
    if (!body) throw new BadRequestException('Response body is required.');

    let deptId: string | undefined;
    if (actor.role === 'agent') {
      deptId = undefined;
    } else if (actor.role === 'admin') {
      if (!actor.deptId || actor.deptId === '0') {
        throw new ForbiddenException('You must be assigned to a department to edit canned responses.');
      }
      if (requestedDeptId && requestedDeptId !== '0' && requestedDeptId !== String(actor.deptId)) {
        throw new ForbiddenException('Admins can only assign canned responses to their own department.');
      }
      deptId = String(actor.deptId);
    } else {
      deptId = requestedDeptId && requestedDeptId !== '0' ? requestedDeptId : undefined;
    }

    const kbId = parseKbCannedId(id);
    if (kbId !== null) {
      if (actor.role !== 'superadmin') {
        throw new ForbiddenException('You do not have permission to edit this canned response.');
      }
      const existing = await this.prisma.cannedResponse.findUnique({ where: { canned_id: kbId } });
      if (!existing) throw new NotFoundException('Canned response not found.');

      const deptBigInt = deptId && /^\d+$/.test(deptId) ? BigInt(deptId) : 0n;
      if (deptBigInt > 0n) {
        const dept = await this.prisma.department.findUnique({ where: { id: deptBigInt } });
        if (!dept) throw new BadRequestException('Selected department does not exist.');
      }

      const updated = await this.prisma.cannedResponse.update({
        where: { canned_id: kbId },
        data: {
          title: title.slice(0, 255),
          response: body,
          dept_id: deptBigInt,
          updated: new Date(),
        },
      });
      return mapKbCannedRow(updated);
    }

    return this.prisma.$transaction(async (tx) => {
      const all = await this.readAll(tx);
      const idx = all.findIndex((item) => String(item.id) === String(id));
      if (idx < 0) throw new NotFoundException('Canned response not found.');

      const existing = all[idx];
      if (!canManageCanned(existing, actor)) {
        throw new ForbiddenException('You do not have permission to edit this canned response.');
      }

      const ownerIsSuperAdmin = isSuperAdminOwned(existing);
      const sharedWithAll = ownerIsSuperAdmin && actor.role === 'superadmin'
        ? (typeof input?.sharedWithAll === 'boolean' ? input.sharedWithAll : existing.sharedWithAll !== false)
        : false;

      const updated: StoredCannedResponse = {
        id: existing.id,
        title: title.slice(0, 255),
        body,
        ...(deptId ? { deptId } : {}),
        ...(existing.createdByStaffId ? { createdByStaffId: String(existing.createdByStaffId) } : {}),
        ...(existing.createdByRole ? { createdByRole: existing.createdByRole } : {}),
        sharedWithAll,
      };
      all[idx] = updated;
      await this.writeAll(all, tx);
      return updated;
    });
  }

  async remove(id: string, actor: CannedActor): Promise<{ deleted: true; id: string }> {
    const kbId = parseKbCannedId(id);
    if (kbId !== null) {
      if (actor.role !== 'superadmin') {
        throw new ForbiddenException('You do not have permission to delete this canned response.');
      }
      return this.prisma.$transaction(async (tx) => {
        const existing = await tx.cannedResponse.findUnique({ where: { canned_id: kbId } });
        if (!existing) throw new NotFoundException('Canned response not found.');

        const attachments = await tx.attachment.findMany({
          where: { type: ATTACHMENT_TYPE_CANNED, object_id: kbId },
        });
        if (attachments.length) {
          await tx.attachment.deleteMany({
            where: { id: { in: attachments.map((a) => a.id) } },
          });
          const fileIds = [...new Set(attachments.map((a) => a.file_id))];
          for (const fileId of fileIds) {
            const remaining = await tx.attachment.count({ where: { file_id: fileId } });
            if (remaining === 0) {
              await tx.fileChunk.deleteMany({ where: { file_id: fileId } });
              await tx.file.deleteMany({ where: { id: fileId } });
            }
          }
        }

        await tx.cannedResponse.delete({ where: { canned_id: kbId } });
        return { deleted: true, id: `${KB_CANNED_PREFIX}${kbId}` };
      });
    }

    return this.prisma.$transaction(async (tx) => {
      const all = await this.readAll(tx);
      const existing = all.find((item) => String(item.id) === String(id));
      if (!existing) throw new NotFoundException('Canned response not found.');

      if (!canManageCanned(existing, actor)) {
        throw new ForbiddenException('You do not have permission to delete this canned response.');
      }

      const next = all.filter((item) => String(item.id) !== String(id));
      await this.writeAll(next, tx);
      return { deleted: true, id: existing.id };
    });
  }
}

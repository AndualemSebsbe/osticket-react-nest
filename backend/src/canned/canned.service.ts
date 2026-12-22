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
}

const NAMESPACE = 'react_app_state';
const KEY = 'canned';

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
    const all = await this.readAll();
    return all.filter((item) => isVisibleToActor(item, actor));
  }

  async create(
    input: { title?: string; body?: string; deptId?: string; sharedWithAll?: boolean },
    actor: CannedActor,
  ): Promise<StoredCannedResponse> {
    const title = String(input?.title || '').trim();
    const body = String(input?.body || '').trim();
    const deptId = input?.deptId ? String(input.deptId).trim() : undefined;
    const sharedWithAll = actor.role === 'superadmin' ? input?.sharedWithAll !== false : false;

    if (!title) throw new BadRequestException('Title is required.');
    if (!body) throw new BadRequestException('Response body is required.');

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
    const deptId = input?.deptId ? String(input.deptId).trim() : undefined;

    if (!title) throw new BadRequestException('Title is required.');
    if (!body) throw new BadRequestException('Response body is required.');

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

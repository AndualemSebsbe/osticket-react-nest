import { ForbiddenException } from '@nestjs/common';

export type ScopeActor = {
  id?: string | number | bigint | null;
  email?: string | null;
  role?: string | null;
};

type PrismaLike = {
  staff: {
    findUnique: (args: any) => Promise<any>;
    findFirst: (args: any) => Promise<any>;
  };
};

export function isSuperAdminActor(actor?: ScopeActor | null) {
  return actor?.role === 'superadmin';
}

/** Superadmins have no department limit; admins are fixed to their primary department. */
export async function scopedDeptId(prisma: PrismaLike, actor?: ScopeActor | null): Promise<number | null> {
  if (!actor) throw new ForbiddenException('Administrator session required.');
  if (isSuperAdminActor(actor)) return null;
  if (actor.role !== 'admin') throw new ForbiddenException('Administrator session required.');
  const staff = actor.id !== undefined && actor.id !== null && actor.id !== ''
    ? await prisma.staff.findUnique({ where: { staff_id: Number(actor.id) } })
    : await prisma.staff.findFirst({ where: { email: { equals: String(actor.email || ''), mode: 'insensitive' } } });
  if (!staff || !Number(staff.isactive)) throw new ForbiddenException('Administrator session required.');
  return Number(staff.dept_id);
}

export async function assertStaffInScope(prisma: PrismaLike, actor: ScopeActor | undefined, staffId: number) {
  const deptId = await scopedDeptId(prisma, actor);
  if (deptId === null) return;
  const staff = await prisma.staff.findUnique({ where: { staff_id: staffId } });
  if (!staff || Number(staff.dept_id) !== deptId) {
    throw new ForbiddenException('That staff member is outside your department jurisdiction.');
  }
}

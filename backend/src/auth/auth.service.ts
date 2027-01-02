import { Inject, BadRequestException, ConflictException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { ApiSecurityService, AccountRole, Session } from '../common/api-security.service';
import { NotificationsService } from '../notifications/notifications.service';

type Extra = Record<string, any>;
type ApiUser = { id: string; name: string; email: string; phone: string; employeeId?: string; branchId?: string; branchName?: string; org: string; title: string; deptId: string; roleId: string; avatar?: string };
type Account = { status: string; role: AccountRole; sessionVersion: number; user: ApiUser };

function parseExtra(value: string | null | undefined): Extra { try { return JSON.parse(value || '{}'); } catch { return {}; } }
function encodePassword(password: string) { const salt = randomBytes(16); return 'scrypt$' + salt.toString('base64url') + '$' + scryptSync(password, salt, 64).toString('base64url'); }
function verifyPassword(encoded: string | null | undefined, password: string) {
  const [algorithm, salt, stored] = String(encoded || '').split('$'); if (algorithm !== 'scrypt' || !salt || !stored) return false;
  const expected = Buffer.from(stored, 'base64url'), actual = scryptSync(password, Buffer.from(salt, 'base64url'), expected.length);
  return expected.length > 0 && actual.length === expected.length && timingSafeEqual(actual, expected);
}
function clientStatus(role: AccountRole, accountStatus: bigint | number, verification: string) {
  if (role === 'client') {
    if (verification === 'pending' || verification === 'rejected') return verification;
    return Number(accountStatus) === 0 ? 'disabled' : 'approved';
  }
  return Number(accountStatus) ? 'approved' : 'disabled';
}

@Injectable()
export class AuthService {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(ApiSecurityService) private readonly security: ApiSecurityService, @Inject(NotificationsService) private readonly notifications: NotificationsService) {}

  async profileFromSession(token: string) {
    const session = await this.security.readSession(token);
    const account = session ? await this.validateClient(session.email) : null;
    if (!this.sessionAccount(account, session, 'client')) throw new UnauthorizedException('Session expired.');
    return account!.user;
  }

  async listAssignableStaff() {
    const [rows, deptAccess] = await Promise.all([
      this.prisma.staff.findMany({ where: { isactive: 1 }, orderBy: [{ firstname: 'asc' }, { lastname: 'asc' }] }),
      this.prisma.staffDeptAccess.findMany(),
    ]);
    const accessByStaff = new Map<string, string[]>();
    for (const access of deptAccess) {
      const key = String(access.staff_id);
      const list = accessByStaff.get(key) || [];
      list.push(String(access.dept_id));
      accessByStaff.set(key, list);
    }
    return rows.map(row => {
      const extra = parseExtra(row.extra);
      const role: AccountRole = row.issuperadmin ? 'superadmin' : row.isadmin ? 'admin' : 'agent';
      const primaryDeptId = String(row.dept_id || '');
      const extraDepts = role === 'agent' ? accessByStaff.get(String(row.staff_id)) || [] : [];
      const deptIds = Array.from(new Set([primaryDeptId, ...extraDepts].filter(Boolean)));
      return { id: String(row.staff_id), name: [row.firstname, row.lastname].filter(Boolean).join(' ') || row.username, email: row.email || '', staffId: row.staff_id, role, deptId: primaryDeptId, deptIds, active: Boolean(row.isactive), avatar: extra.avatar || '' };
    });
  }

  async listStaffDepartments() {
    const rows = await this.prisma.department.findMany({ orderBy: { name: 'asc' } });
    return rows.map(row => ({ id: String(row.id), name: row.name }));
  }

  /**
   * Ensures the "Reopened" ticket status exists so it is selectable from the
   * ticket page status dropdown for every ticket, including as superadmin.
   */
  async ensureReopenedStatus() {
    const existing = await this.prisma.ticketStatus.findFirst({
      where: { name: { equals: 'Reopened', mode: 'insensitive' } },
    });
    if (existing) return existing;
    const last = await this.prisma.ticketStatus.findFirst({
      orderBy: [{ sort: 'desc' }, { id: 'desc' }],
      select: { sort: true },
    });
    const now = new Date();
    try {
      return await this.prisma.ticketStatus.create({
        data: {
          name: 'Reopened',
          state: 'open',
          mode: 3,
          flags: 0,
          sort: BigInt(Number(last?.sort || 0) + 1),
          properties: JSON.stringify({
            reopenable: true,
            description: 'Reopened tickets.',
          }),
          created: now,
          updated: now,
        },
      });
    } catch {
      return this.prisma.ticketStatus.findFirst({
        where: { name: { equals: 'Reopened', mode: 'insensitive' } },
      });
    }
  }

  async ticketOptions() {
    await this.ensureReopenedStatus();
    const [departments, topics, statuses, priorities, slas, teams] = await Promise.all([
      this.prisma.department.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.helpTopic.findMany({ where: { ispublic: 1 }, orderBy: { topic: 'asc' } }),
      this.prisma.ticketStatus.findMany({ orderBy: [{ sort: 'asc' }, { id: 'asc' }] }),
      this.prisma.ticketPriority.findMany({ orderBy: { priority_urgency: 'asc' } }),
      this.prisma.sla.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.team.findMany({ orderBy: { name: 'asc' } }),
    ]);
    return {
      statuses: statuses.map(status => {
        const rawState = String(status.state || status.name || 'open').toLowerCase();
        return {
          id: String(status.id),
          name: status.name || status.state || 'Open',
          state: ['open', 'pending', 'closed'].includes(rawState) ? rawState : 'open',
          sort: Number(status.sort || 0),
        };
      }),
      topics: topics.map(t => ({ id: String(t.topic_id), name: t.topic, deptId: String(t.dept_id || '') })),
      priorities: priorities.map(p => p.priority.toLowerCase()),
      departments: departments.map(d => ({ id: String(d.id), name: d.name })),
      slas: slas
        .filter(sla => Number(sla.flags || 0) & 1)
        .map(sla => ({ id: String(sla.id), name: sla.name, graceHours: Number(sla.grace_period || 0), scheduleId: String(sla.schedule_id || 0) })),
      teams: teams
        .filter(team => Number(team.flags || 0) & 1)
        .map(team => ({ id: String(team.team_id), name: team.name, leadId: String(team.lead_id || 0) })),
    };
  }

  async findClient(email: string): Promise<Account | null> {
    const address = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } }, orderBy: { id: 'asc' } });
    if (!address) return null;
    const [user, account, contact] = await Promise.all([
      this.prisma.user.findUnique({ where: { id: address.user_id } }),
      this.prisma.userAccount.findUnique({ where: { user_id: address.user_id } }),
      this.prisma.userCdata.findUnique({ where: { user_id: address.user_id } }),
    ]);
    if (!user || !account || account.backend !== 'react') return null;
    const extra = parseExtra(account.extra), role: AccountRole = 'client';
    const [org, orgData, verification, branch] = await Promise.all([
      user.org_id ? this.prisma.organization.findUnique({ where: { id: user.org_id } }) : null,
      user.org_id ? this.prisma.organizationCdata.findUnique({ where: { org_id: user.org_id } }) : null,
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_user_verification', key: email.toLowerCase() } } }),
      extra.branchId ? this.prisma.branch.findUnique({ where: { id: BigInt(extra.branchId) } }) : null,
    ]);
    const status = clientStatus(role, account.status, verification?.value || extra.verificationStatus || 'pending');
    return { status, role, sessionVersion: Number(extra.authVersion || 0), user: { id: String(user.id), name: user.name, email: address.address, phone: contact?.phone || '', employeeId: String(extra.employeeId || ''), branchId: String(extra.branchId || ''), branchName: branch?.name || '', org: orgData?.name || org?.name || '', title: extra.title || '', deptId: String(extra.deptId || ''), roleId: String(extra.roleId || ''), avatar: extra.avatar || '' } };
  }

  async findStaff(identifier: string): Promise<(Account & { active: boolean; passwordHash: string | null; staffId: number }) | null> {
    const staff = await this.prisma.staff.findFirst({ where: { OR: [ { email: { equals: identifier, mode: 'insensitive' } }, { username: { equals: identifier, mode: 'insensitive' } } ] }, orderBy: [{ email: 'desc' }, { staff_id: 'asc' }] });
    if (!staff || !staff.email) return null;
    const extra = parseExtra(staff.extra), role: AccountRole = staff.issuperadmin ? 'superadmin' : staff.isadmin ? 'admin' : 'agent';
    const user: ApiUser = { id: String(staff.staff_id), name: [staff.firstname, staff.lastname].filter(Boolean).join(' ') || staff.username, email: staff.email, phone: staff.phone, org: '', title: extra.title || '', deptId: String(staff.dept_id || ''), roleId: String(staff.role_id || ''), avatar: extra.avatar || '' };
    return { status: staff.isactive ? 'approved' : 'disabled', role, sessionVersion: Number(extra.authVersion || 0), user, active: Boolean(staff.isactive), passwordHash: staff.passwd, staffId: staff.staff_id };
  }

  async isEmailBanned(email: string): Promise<boolean> {
    const normalized = String(email || '').trim().toLowerCase();
    if (!normalized) return false;
    const banConfig = await this.prisma.config.findUnique({
      where: { namespace_key: { namespace: 'react_app_state', key: 'banlist' } },
    });
    if (!banConfig?.value) return false;
    try {
      const banlist = JSON.parse(banConfig.value);
      return Array.isArray(banlist) && banlist.some((item: any) => String(item?.email || '').trim().toLowerCase() === normalized);
    } catch {
      return false;
    }
  }

  async validate(email: string): Promise<Account | null> { return await this.findStaff(email) || this.validateClient(email); }
  async validateStaff(email: string) { const staff = await this.findStaff(email); return staff && ['agent', 'admin', 'superadmin'].includes(staff.role) ? staff : null; }
  async validateClient(email: string) {
    if (await this.isEmailBanned(email)) return null;
    const account = await this.findClient(email);
    return account?.role === 'client' ? account : null;
  }
  sessionAccount(account: Account | null, session: Session | null, role?: 'staff' | 'client') {
    if (!account || !session || account.status !== 'approved' || account.sessionVersion !== session.sessionVersion) return false;
    if (role === 'staff') {
      if (session.role && session.role !== 'agent' && session.role !== 'admin' && session.role !== 'superadmin') return false;
      return account.role === 'agent' || account.role === 'admin' || account.role === 'superadmin';
    }
    if (role === 'client') {
      if (session.role && session.role !== 'client') return false;
      return account.role === 'client';
    }
    return true;
  }

  async loginClient(email: string, password: string) {
    const row = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } }, orderBy: { id: 'asc' } });
    if (!row) return { found: false as const };
    const account = await this.prisma.userAccount.findUnique({ where: { user_id: row.user_id } });
    if (!account || account.backend !== 'react') return { found: false as const };
    if (!verifyPassword(account.passwd, password)) return { found: true as const, authenticated: false as const };
    if (await this.isEmailBanned(email)) return { found: true as const, authenticated: true as const, status: 'banned' as const };
    const profile = await this.findClient(email);
    if (!profile) return { found: false as const };
    return { found: true as const, authenticated: true as const, status: profile.status, role: profile.role, sessionVersion: profile.sessionVersion, user: profile.user };
  }

  async getStaffAuthorization(staffId: number) {
    const staff = await this.prisma.staff.findUnique({ where: { staff_id: staffId } });
    if (!staff || !Number(staff.isactive)) return null;
    const [departments, deptAccess, roles, teamMembers] = await Promise.all([
      this.prisma.department.findMany({ orderBy: { name: 'asc' } }),
      this.prisma.staffDeptAccess.findMany({ where: { staff_id: staffId } }),
      this.prisma.role.findMany(),
      this.prisma.teamMember.findMany({ where: { staff_id: BigInt(staffId) }, select: { team_id: true } }),
    ]);
    const deptById = new Map(departments.map((d) => [Number(d.id), d]));
    const roleById = new Map(roles.map((r) => [Number(r.id), r]));
    const parseRolePerms = (raw?: string | null): string[] => {
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed.map(String);
        if (parsed && typeof parsed === 'object') {
          return Object.entries(parsed).filter(([, enabled]) => Boolean(enabled)).map(([key]) => key);
        }
      } catch { /* ignore malformed permissions JSON */ }
      return [];
    };
    const isSuperAdmin = Boolean(Number(staff.issuperadmin));
    const isAdmin = isSuperAdmin || Boolean(Number(staff.isadmin));
    const extra = parseExtra(staff.extra);
    const usePrimaryRoleOnAssignment = extra.def_assn_role === undefined ? true : Boolean(extra.def_assn_role);
    const accessEntries: Array<{ id: string; name: string; roleId: string; roleName: string; permissions: string[]; primary: boolean }> = [];
    const seenDepts = new Set<number>();
    const addEntry = (deptId: number, roleId: number, primary: boolean) => {
      if (!deptId || seenDepts.has(deptId)) return;
      seenDepts.add(deptId);
      const dept = deptById.get(deptId);
      const role = roleById.get(roleId);
      accessEntries.push({
        id: String(deptId),
        name: dept?.name || '',
        roleId: String(roleId || 0),
        roleName: role?.name || '',
        permissions: parseRolePerms(role?.permissions),
        primary,
      });
    };
    addEntry(Number(staff.dept_id), Number(staff.role_id), true);
    for (const access of deptAccess) addEntry(Number(access.dept_id), Number(access.role_id), false);
    const permissions = Array.from(new Set(accessEntries.flatMap((entry) => entry.permissions)));
    return {
      isAdmin,
      isSuperAdmin,
      primaryDeptId: String(staff.dept_id || 0),
      primaryRoleId: String(staff.role_id || 0),
      usePrimaryRoleOnAssignment,
      departments: accessEntries,
      teamIds: teamMembers.map((m) => String(m.team_id)),
      permissions,
    };
  }

  async clientRegistrationMode(): Promise<'public' | 'closed' | 'disabled'> {
    const [coreRow, stateRow] = await Promise.all([
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'core', key: 'client_registration' } } }).catch(() => null),
      this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'react_app_state', key: 'settings' } } }).catch(() => null),
    ]);
    let raw = coreRow?.value;
    if (!raw && stateRow?.value) {
      try { raw = JSON.parse(stateRow.value)?.registrationMode; } catch { /* ignore */ }
    }
    const mode = String(raw || '').trim().toLowerCase();
    return mode === 'disabled' || mode === 'closed' ? mode : 'public';
  }

  async loginStaff(identifier: string, password: string) {
    const result = await this.findStaff(identifier);
    if (!result) return { found: false as const };
    if (!verifyPassword(result.passwordHash, password)) return { found: true as const, authenticated: false as const };
    if (!this.security.validEmail(result.user.email)) return { found: true as const, authenticated: false as const, error: 'A valid email address must be configured for this staff account.' };
    if (result.status === 'approved') {
      await this.prisma.staff.update({ where: { staff_id: result.staffId }, data: { lastlogin: new Date() } }).catch(() => undefined);
    }
    return { found: true as const, authenticated: true as const, status: result.status, role: result.role, sessionVersion: result.sessionVersion, user: result.user };
  }

  async ensureUser(input: { name: string; email: string; phone?: string }) {
    const email = input.email.toLowerCase();
    const existingEmail = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } }, orderBy: { id: 'asc' } });
    if (existingEmail) {
      const userId = existingEmail.user_id;
      await this.prisma.$transaction([
        this.prisma.user.update({ where: { id: userId }, data: { name: input.name, updated: new Date() } }),
        this.prisma.userCdata.upsert({ where: { user_id: userId }, create: { user_id: userId, name: input.name, email, phone: input.phone || null }, update: { name: input.name, email, ...(input.phone ? { phone: input.phone } : {}) } }),
      ]);
      return userId;
    }
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({ data: { name: input.name, created: new Date(), updated: new Date() } });
      const address = await tx.userEmail.create({ data: { user_id: user.id, address: email } });
      await tx.user.update({ where: { id: user.id }, data: { default_email_id: address.id } });
      await tx.userCdata.create({ data: { user_id: user.id, name: input.name, email, phone: input.phone || null } });
      return user.id;
    });
  }

  private async assertEmployeeIdUnique(employeeId: string, excludeUserId?: bigint) {
    const normalized = employeeId.trim().toLowerCase();
    if (!normalized) return;
    const candidates = await this.prisma.userAccount.findMany({
      where: {
        extra: { contains: employeeId.trim(), mode: 'insensitive' },
        ...(excludeUserId !== undefined ? { user_id: { not: excludeUserId } } : {}),
      },
      select: { user_id: true, extra: true },
    });
    const duplicate = candidates.find((row) => {
      const value = String(parseExtra(row.extra).employeeId || '').trim().toLowerCase();
      return value === normalized;
    });
    if (duplicate) {
      throw new ConflictException('An account already exists with this employee ID.');
    }
  }

  async register(input: { name: string; email: string; password: string; phone?: string; employeeId?: string; branchId?: string }) {
    const mode = await this.clientRegistrationMode();
    if (mode === 'disabled') throw new BadRequestException('New client registrations are disabled.');
    if (mode === 'closed') throw new BadRequestException('Registration is closed. Contact an administrator to create your account.');
    const employeeId = String(input.employeeId || '').trim();
    if (!employeeId) throw new BadRequestException('Employee ID is required.');
    await this.assertEmployeeIdUnique(employeeId);
    const branchId = String(input.branchId || '').trim();
    if (branchId && !/^\d+$/.test(branchId)) throw new BadRequestException('Select a valid branch.');
    const branch = branchId ? await this.prisma.branch.findFirst({ where: { id: BigInt(branchId), active: 1 } }) : null;
    if (branchId && !branch) throw new BadRequestException('Selected branch is unavailable.');
    const id = await this.ensureUser(input);
    const existing = await this.prisma.userAccount.findUnique({ where: { user_id: id } });
    if (existing) throw new ConflictException('An account already exists for this email address.');
    const extra = JSON.stringify({ verificationStatus: 'pending', role: 'client', employeeId, branchId: branch ? String(branch.id) : '' });
    await this.prisma.$transaction([
      this.prisma.userAccount.create({ data: { user_id: id, status: 0n, username: input.email.toLowerCase(), passwd: encodePassword(input.password), backend: 'react', extra, registered: new Date() } }),
      this.prisma.config.upsert({ where: { namespace_key: { namespace: 'react_user_verification', key: input.email.toLowerCase() } }, create: { namespace: 'react_user_verification', key: input.email.toLowerCase(), value: 'pending' }, update: { value: 'pending', updated: new Date() } }),
    ]);
    await this.notifications.notifyAccountRegistered(id, input.name, input.email);
    return true;
  }

  async changePassword(email: string, password: string, currentPassword?: string) {
    if (currentPassword) {
      const staff = await this.prisma.staff.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
      const address = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } } });
      const account = address ? await this.prisma.userAccount.findUnique({ where: { user_id: address.user_id } }) : null;
      let valid = false;
      if (staff && staff.passwd && verifyPassword(staff.passwd, currentPassword)) valid = true;
      if (account && account.passwd && verifyPassword(account.passwd, currentPassword)) valid = true;
      if (!valid) throw new BadRequestException('Current password is incorrect.');
    }
    const encoded = encodePassword(password);
    await this.prisma.$transaction(async (tx) => {
      const client = await tx.userEmail.findMany({ where: { address: { equals: email, mode: 'insensitive' } } });
      const userIds = client.map((row) => row.user_id);
      const accounts = await tx.userAccount.findMany({ where: { user_id: { in: userIds }, backend: 'react' } });
      const staffRows = await tx.staff.findMany({ where: { email: { equals: email, mode: 'insensitive' } } });
      if (!accounts.length && !staffRows.length) throw new NotFoundException('Registered account was not found.');
      for (const account of accounts) { const extra = parseExtra(account.extra); await tx.userAccount.update({ where: { user_id: account.user_id }, data: { passwd: encoded, extra: JSON.stringify({ ...extra, authVersion: Number(extra.authVersion || 0) + 1 }) } }); }
      for (const staff of staffRows) { const extra = parseExtra(staff.extra); await tx.staff.update({ where: { staff_id: staff.staff_id }, data: { passwd: encoded, extra: JSON.stringify({ ...extra, authVersion: Number(extra.authVersion || 0) + 1 }), updated: new Date() } }); }
    });
    // A password change invalidates every existing session for the account.
    await this.security.revokeAllForEmail(email);
  }

  async requestReset(email: string) {
    const staff = await this.prisma.staff.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    const address = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } } });
    const account = address ? await this.prisma.userAccount.findUnique({ where: { user_id: address.user_id } }) : null;
    if (!staff && (!account || account.backend !== 'react')) return null;
    const token = randomBytes(32).toString('base64url');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const expiresAt = Date.now() + 30 * 60000;
    await this.prisma.config.upsert({ where: { namespace_key: { namespace: 'react_password_reset', key: tokenHash } }, create: { namespace: 'react_password_reset', key: tokenHash, value: JSON.stringify({ email, expiresAt }) }, update: { value: JSON.stringify({ email, expiresAt }), updated: new Date() } });
    return token;
  }

  async completeReset(tokenHash: string, password: string) {
    let resetEmail = '';
    const updated = await this.prisma.$transaction(async (tx) => {
      const key = await tx.config.findUnique({ where: { namespace_key: { namespace: 'react_password_reset', key: tokenHash } } });
      if (!key) return false;
      let data: { email: string; expiresAt: number }; try { data = JSON.parse(key.value); } catch { await tx.config.delete({ where: { id: key.id } }); return false; }
      if (data.expiresAt < Date.now()) { await tx.config.delete({ where: { id: key.id } }); return false; }
      resetEmail = data.email;
      const clientEmail = await tx.userEmail.findMany({ where: { address: { equals: data.email, mode: 'insensitive' } } });
      const accounts = await tx.userAccount.findMany({ where: { user_id: { in: clientEmail.map((item) => item.user_id) }, backend: 'react' } });
      const staff = await tx.staff.findMany({ where: { email: { equals: data.email, mode: 'insensitive' } } });
      const encoded = encodePassword(password);
      for (const account of accounts) { const extra = parseExtra(account.extra); await tx.userAccount.update({ where: { user_id: account.user_id }, data: { passwd: encoded, extra: JSON.stringify({ ...extra, authVersion: Number(extra.authVersion || 0) + 1 }) } }); }
      for (const item of staff) { const extra = parseExtra(item.extra); await tx.staff.update({ where: { staff_id: item.staff_id }, data: { passwd: encoded, extra: JSON.stringify({ ...extra, authVersion: Number(extra.authVersion || 0) + 1 }), updated: new Date() } }); }
      await tx.config.delete({ where: { id: key.id } });
      return true;
    });
    if (updated && resetEmail) await this.security.revokeAllForEmail(resetEmail);
    return updated;
  }

  async updateProfile(email: string, input: { name: string; phone: string; org: string; title?: string; avatar?: string; branchId?: string }) {
    const address = await this.prisma.userEmail.findFirst({ where: { address: { equals: email, mode: 'insensitive' } } });
    if (!address) throw new NotFoundException('Account was not found.');
    let validatedBranchId: string | undefined = undefined;
    if (input.branchId !== undefined) {
      const rawBranchId = String(input.branchId || '').trim();
      if (!rawBranchId) {
        validatedBranchId = '';
      } else {
        if (!/^\d+$/.test(rawBranchId)) throw new BadRequestException('Select a valid branch.');
        const branch = await this.prisma.branch.findFirst({ where: { id: BigInt(rawBranchId), active: 1 } });
        if (!branch) throw new BadRequestException('Selected branch is unavailable.');
        validatedBranchId = String(branch.id);
      }
    }
    const userId = address.user_id, organizationName = input.org.trim();
    await this.prisma.$transaction(async (tx) => {
      let orgId = 0n;
      if (organizationName) {
        let org = await tx.organization.findFirst({ where: { name: { equals: organizationName, mode: 'insensitive' } } });
        if (!org) org = await tx.organization.create({ data: { name: organizationName, created: new Date(), updated: new Date() } });
        orgId = org.id;
        await tx.organizationCdata.upsert({ where: { org_id: orgId }, create: { org_id: orgId, name: organizationName }, update: { name: organizationName } });
      }
      await tx.user.update({ where: { id: userId }, data: { name: input.name, org_id: orgId, updated: new Date() } });
      await tx.userCdata.upsert({ where: { user_id: userId }, create: { user_id: userId, name: input.name, email, phone: input.phone }, update: { name: input.name, email, phone: input.phone } });
      const account = await tx.userAccount.findUnique({ where: { user_id: userId } });
      if (account) {
        const extra = parseExtra(account.extra);
        await tx.userAccount.update({
          where: { user_id: userId },
          data: {
            extra: JSON.stringify({
              ...extra,
              ...(input.title !== undefined ? { title: input.title } : {}),
              ...(input.avatar !== undefined ? { avatar: input.avatar } : {}),
              ...(validatedBranchId !== undefined ? { branchId: validatedBranchId } : {}),
            }),
          },
        });
      }
    });
  }

  async updateStaffProfile(email: string, input: { name: string; phone: string; title?: string; avatar?: string }) {
    const staff = await this.prisma.staff.findFirst({ where: { email: { equals: email, mode: 'insensitive' } } });
    if (!staff) throw new NotFoundException('Staff account was not found.');
    const parts = (input.name || '').trim().split(/\s+/);
    const firstname = parts[0] || staff.firstname || '';
    const lastname = parts.slice(1).join(' ') || staff.lastname || '';
    const extra = parseExtra(staff.extra);
    const updatedExtra = JSON.stringify({ ...extra, ...(input.title !== undefined ? { title: input.title } : {}), ...(input.avatar !== undefined ? { avatar: input.avatar } : {}) });
    await this.prisma.staff.update({
      where: { staff_id: staff.staff_id },
      data: {
        firstname,
        lastname,
        phone: input.phone,
        extra: updatedExtra,
        updated: new Date(),
      },
    });
  }

  async verifyUser(email: string, name: string, status: 'approved' | 'rejected', actorName: string) {
    if (!['approved', 'rejected'].includes(status)) throw new ConflictException('Invalid account verification status.');
    const userId = await this.ensureUser({ name, email });
    await this.prisma.$transaction(async (tx) => {
      const account = await tx.userAccount.findUnique({ where: { user_id: userId } });
      const extra = parseExtra(account?.extra);
      const updated = JSON.stringify({ ...extra, role: extra.role || 'client', verificationStatus: status, authVersion: Number(extra.authVersion || 0) + 1 });
      if (account) await tx.userAccount.update({ where: { user_id: userId }, data: { status: status === 'approved' ? 1n : 0n, extra: updated } });
      else await tx.userAccount.create({ data: { user_id: userId, status: status === 'approved' ? 1n : 0n, username: email.toLowerCase(), backend: 'react', extra: updated, registered: new Date() } });
      await tx.config.upsert({ where: { namespace_key: { namespace: 'react_user_verification', key: email.toLowerCase() } }, create: { namespace: 'react_user_verification', key: email.toLowerCase(), value: status }, update: { value: status, updated: new Date() } });
      await tx.audit.create({ data: { object_type: 'U', object_id: userId, user_id: userId, data: JSON.stringify({ action: 'verification_' + status, actor: actorName, email }), ip: '127.0.0.1', timestamp: new Date() } });
    });
    if (status === 'rejected') {
      await this.security.revokeAllForAccount('client', String(userId), email);
    }
    await this.notifications.notifyAccountVerification(userId, status);
  }
}

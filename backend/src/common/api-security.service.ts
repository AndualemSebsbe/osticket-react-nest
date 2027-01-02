import { Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { SyslogLogTypeEnum } from '@prisma/client';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { BlockList, isIP } from 'node:net';
import { PrismaService } from '../prisma/prisma.service';
import { clearSessionCookieOptions, SESSION_COOKIE_NAME, sessionCookieMaxAgeMs, sessionCookieOptions } from './session.constants';

export type AccountRole = 'client' | 'agent' | 'admin' | 'superadmin';
export type Session = {
  email: string;
  sessionVersion: number;
  expiresAt: number;
  role?: AccountRole;
  userId?: string;
  sessionId?: string;
};
export type RequestMeta = { ip?: string; userAgent?: string };
type StoredSession = {
  email?: string;
  role?: AccountRole;
  userId?: string;
  sessionVersion?: number;
  issuedAt?: string;
};

const DEFAULT_SESSION_TIMEOUT_MINUTES = 30;
const MAX_SESSION_TIMEOUT_MS = 30 * 24 * 60 * 60 * 1000;
const DEFAULT_MAX_LOGINS = 4;
const DEFAULT_LOGIN_TIMEOUT_MINUTES = 2;

function parseConfigRaw(value: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return undefined;
    try { return JSON.parse(trimmed); } catch { return trimmed; }
  }
  return value;
}

function configNumber(value: unknown, fallback: number, allowZero = false) {
  const parsed = parseConfigRaw(value);
  if (parsed === undefined || parsed === null || parsed === '') return fallback;
  const num = Number(parsed);
  if (!Number.isFinite(num)) return fallback;
  if (allowZero && num === 0) return 0;
  return num > 0 ? num : fallback;
}

function configBool(value: unknown, fallback = false) {
  const parsed = parseConfigRaw(value);
  if (parsed === undefined || parsed === null || parsed === '') return fallback;
  if (typeof parsed === 'boolean') return parsed;
  const normalized = String(parsed).trim().toLowerCase();
  return ['1', 'on', 'true', 'yes', 'enabled'].includes(normalized);
}

function normalizeIp(value: unknown): string {
  const raw = String(value || '').split(',')[0].trim();
  if (!raw) return '';
  const stripped = raw.startsWith('::ffff:') ? raw.slice(7) : raw;
  return stripped === '::1' ? '127.0.0.1' : stripped;
}

function isStaffRole(role?: string) {
  return role === 'agent' || role === 'admin' || role === 'superadmin';
}

function parseStoredSession(raw: string | null | undefined): StoredSession | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as StoredSession) : null;
  } catch {
    return null;
  }
}

@Injectable()
export class ApiSecurityService {
  private readonly attempts = new Map<string, { started: number; count: number }>();
  private readonly loginFailures = new Map<string, { count: number; lockedUntil: number; updatedAt: number }>();
  private readonly secret = process.env.HELPDESK_API_TOKEN || '';
  private readonly ttlCache = new Map<string, { value: number; expiresAt: number }>();
  private readonly boolCache = new Map<string, { value: boolean; expiresAt: number }>();
  private readonly policyCache = new Map<string, { maxLogins: number; lockMinutes: number; expiresAt: number }>();
  private coreConfigCache: { map: Map<string, string>; expiresAt: number } | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  clean(value: unknown, max = 10000) { return String(value ?? '').trim().slice(0, max); }
  email(value: unknown) { return this.clean(value, 254).toLowerCase(); }
  validEmail(value: string) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value); }
  mask(value: string) { const at = value.indexOf('@'); return at > 0 ? value[0] + '***' + value.slice(at) : value.length > 2 ? value[0] + '***' + value.slice(-1) : '***'; }

  clientIp(req: any): string {
    return normalizeIp(req?.headers?.['x-forwarded-for'] || req?.ip || req?.socket?.remoteAddress || '');
  }

  requestMeta(req: any): RequestMeta {
    return {
      ip: this.clientIp(req),
      userAgent: this.clean(req?.headers?.['user-agent'], 255),
    };
  }

  invalidateConfigCache() {
    this.ttlCache.clear();
    this.boolCache.clear();
    this.policyCache.clear();
    this.coreConfigCache = null;
  }

  async getCoreConfigMap(): Promise<Map<string, string>> {
    if (this.coreConfigCache && this.coreConfigCache.expiresAt > Date.now()) {
      return this.coreConfigCache.map;
    }
    const rows = await this.prisma.config
      .findMany({ where: { namespace: 'core' }, select: { key: true, value: true } })
      .catch(() => [] as Array<{ key: string; value: string }>);
    const map = new Map<string, string>(rows.map((row) => [row.key, String(row.value ?? '')]));
    this.coreConfigCache = { map, expiresAt: Date.now() + 60_000 };
    return map;
  }

  async getCoreString(key: string, fallback = ''): Promise<string> {
    const map = await this.getCoreConfigMap();
    return map.has(key) ? (map.get(key) ?? fallback) : fallback;
  }

  async getCoreBool(key: string, fallback = false): Promise<boolean> {
    const map = await this.getCoreConfigMap();
    return map.has(key) ? configBool(map.get(key), fallback) : fallback;
  }

  async getCoreInt(key: string, fallback: number, allowZero = false): Promise<number> {
    const map = await this.getCoreConfigMap();
    return map.has(key) ? configNumber(map.get(key), fallback, allowZero) : fallback;
  }

  async isHelpdeskOnline(): Promise<boolean> {
    return this.getCoreBool('isonline', true);
  }

  async shouldLogSyslog(logType: SyslogLogTypeEnum | 'DEBUG' | 'WARNING' | 'ERROR'): Promise<boolean> {
    const level = await this.getCoreInt('log_level', 2, true);
    if (level <= 0) return false;
    const type = String(logType).toUpperCase();
    if (type === 'ERROR') return level >= 1;
    if (type === 'WARNING') return level >= 2;
    if (type === 'DEBUG') return level >= 3;
    return level >= 2;
  }

  async isIpAllowedForPanel(ip: string, panel: 'client' | 'staff'): Promise<boolean> {
    const map = await this.getCoreConfigMap();
    const backend = String(map.get('acl_backend') || '0').trim();
    const aclRaw = String(map.get('acl') || '').trim();
    if (backend === '0' || !aclRaw) return true;
    if (backend === '2' && panel !== 'client') return true;
    if (backend === '3' && panel !== 'staff') return true;

    const normalized = normalizeIp(ip);
    if (!normalized || !isIP(normalized)) return false;

    const list = new BlockList();
    for (const entry of aclRaw.split(',').map((item) => item.trim()).filter(Boolean)) {
      const [addr, prefixRaw] = entry.split('/');
      const family = isIP(addr);
      if (!family) continue;
      const type = family === 6 ? 'ipv6' : 'ipv4';
      if (prefixRaw !== undefined) {
        const prefix = Number(prefixRaw);
        const maxBits = family === 6 ? 128 : 32;
        if (Number.isInteger(prefix) && prefix >= 0 && prefix <= maxBits) {
          list.addSubnet(addr, prefix, type);
        }
      } else {
        list.addAddress(addr, type);
      }
    }
    const targetFamily = isIP(normalized) === 6 ? 'ipv6' : 'ipv4';
    return list.check(normalized, targetFamily);
  }

  rateLimit(ip: string, key: string, limit: number) {
    const now = Date.now(), bucketKey = key + ':' + (normalizeIp(ip) || 'unknown');
    const bucket = this.attempts.get(bucketKey) || { started: now, count: 0 };
    if (now - bucket.started > 60000) { bucket.started = now; bucket.count = 0; }
    bucket.count += 1; this.attempts.set(bucketKey, bucket);
    return bucket.count <= limit;
  }

  async getLoginPolicy(scope: 'staff' | 'client') {
    const cached = this.policyCache.get(scope);
    if (cached && cached.expiresAt > Date.now()) {
      return { maxLogins: cached.maxLogins, lockMinutes: cached.lockMinutes };
    }
    const maxKey = scope === 'staff' ? 'staff_max_logins' : 'client_max_logins';
    const timeoutKey = scope === 'staff' ? 'staff_login_timeout' : 'client_login_timeout';
    const rows = await this.prisma.config
      .findMany({ where: { namespace: 'core', key: { in: [maxKey, timeoutKey] } } })
      .catch(() => [] as Array<{ key: string; value: string }>);
    const byKey = new Map<string, string>();
    for (const row of rows) byKey.set(row.key, row.value);
    const maxLogins = Math.max(1, Math.floor(configNumber(byKey.get(maxKey), DEFAULT_MAX_LOGINS)));
    const lockMinutes = Math.max(1, Math.floor(configNumber(byKey.get(timeoutKey), DEFAULT_LOGIN_TIMEOUT_MINUTES)));
    this.policyCache.set(scope, { maxLogins, lockMinutes, expiresAt: Date.now() + 60_000 });
    return { maxLogins, lockMinutes };
  }

  private loginBucketKey(scope: 'staff' | 'client', ip: string, identifier: string) {
    return `${scope}:${identifier.trim().toLowerCase() || 'anonymous'}:${normalizeIp(ip) || 'unknown'}`;
  }

  async checkLoginLockout(scope: 'staff' | 'client', ip: string, identifier: string) {
    const key = this.loginBucketKey(scope, ip, identifier);
    const entry = this.loginFailures.get(key);
    if (!entry) return;
    const now = Date.now();
    if (entry.lockedUntil > now) {
      const remainingMin = Math.max(1, Math.ceil((entry.lockedUntil - now) / 60_000));
      throw new UnauthorizedException(
        `Too many failed login attempts. Try again in ${remainingMin} minute${remainingMin === 1 ? '' : 's'}.`,
      );
    }
    if (entry.lockedUntil > 0 && entry.lockedUntil <= now) {
      this.loginFailures.delete(key);
    }
  }

  async recordFailedLogin(scope: 'staff' | 'client', ip: string, identifier: string, details?: { reason?: string; userAgent?: string }) {
    const { maxLogins, lockMinutes } = await this.getLoginPolicy(scope);
    const key = this.loginBucketKey(scope, ip, identifier);
    const now = Date.now();
    const lockMs = lockMinutes * 60_000;
    const current = this.loginFailures.get(key);
    const expiredWindow = !current || (current.lockedUntil > 0 && current.lockedUntil <= now) || now - current.updatedAt > Math.max(lockMs, 15 * 60_000);
    const count = (expiredWindow ? 0 : current.count) + 1;
    const lockedUntil = count >= maxLogins ? now + lockMs : 0;
    this.loginFailures.set(key, { count, lockedUntil, updatedAt: now });

    const normalizedIp = normalizeIp(ip) || 'unknown';
    const who = this.clean(identifier, 254) || 'unknown user';
    const isEmail = this.validEmail(who);
    const locked = lockedUntil > 0;
    const title = locked
      ? `Excessive login attempts for ${who} (${scope})`
      : `Invalid login attempt for ${who} (${scope})`;
    const payload = {
      message: locked
        ? `${who} exceeded the allowed failed login attempts and was temporarily locked out (${lockMinutes}m).`
        : `${who} tried to log in with incorrect credentials.`,
      username: who,
      ...(isEmail ? { email: who.toLowerCase() } : {}),
      scope,
      reason: details?.reason || 'Incorrect credentials',
      attempts: count,
      maxAttempts: maxLogins,
      locked,
      ip: normalizedIp,
      ...(details?.userAgent ? { userAgent: this.clean(details.userAgent, 255) } : {}),
    };
    try {
      await this.prisma.syslog.create({
        data: {
          log_type: SyslogLogTypeEnum.WARNING,
          title: title.slice(0, 255),
          log: JSON.stringify(payload),
          logger: 'api.auth.login',
          ip_address: normalizedIp.slice(0, 64),
          created: new Date(),
          updated: new Date(),
        },
      });
    } catch (error) {
      console.warn('[auth-audit] failed to record failed login warning', error instanceof Error ? error.message : error);
    }
  }

  clearFailedLogins(scope: 'staff' | 'client', ip: string, identifier: string) {
    this.loginFailures.delete(this.loginBucketKey(scope, ip, identifier));
  }

  authorized(given: unknown) {
    const a = Buffer.from(String(given || '')), b = Buffer.from(this.secret);
    return Boolean(this.secret) && a.length === b.length && timingSafeEqual(a, b);
  }

  /** SHA-256 is sufficient here: the token has 256 bits of entropy and is never stored. */
  private sessionId(token: string) {
    return createHash('sha256').update(token).digest('hex');
  }

  /** Non-replayable reference ID for displaying/revoking sessions in UI. */
  private sessionRef(sessionId: string) {
    return createHash('sha256').update('ref:' + sessionId).digest('hex').slice(0, 16);
  }

  private async sessionTimeoutMs(role?: AccountRole) {
    const key = isStaffRole(role) ? 'staff_session_timeout' : 'client_session_timeout';
    const cached = this.ttlCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const row = await this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'core', key } } }).catch(() => null);
    const minutes = configNumber(row?.value, DEFAULT_SESSION_TIMEOUT_MINUTES, true);
    // In osTicket, 0 disables the idle timeout; keep a finite upper bound in ost_session.
    const value = minutes === 0 ? MAX_SESSION_TIMEOUT_MS : Math.min(minutes * 60_000, MAX_SESSION_TIMEOUT_MS);
    this.ttlCache.set(key, { value, expiresAt: Date.now() + 60_000 });
    return value;
  }

  private async staffIpBindingEnabled() {
    const key = 'staff_ip_binding';
    const cached = this.boolCache.get(key);
    if (cached && cached.expiresAt > Date.now()) return cached.value;
    const row = await this.prisma.config.findUnique({ where: { namespace_key: { namespace: 'core', key } } }).catch(() => null);
    const value = configBool(row?.value, false);
    this.boolCache.set(key, { value, expiresAt: Date.now() + 60_000 });
    return value;
  }

  /**
   * Creates a server-side session. Returns the opaque token for the HTTP-only
   * cookie; only its hash is persisted in ost_session.
   */
  async issueSession(
    input: { email: string; role: AccountRole; userId: string | number; sessionVersion?: number },
    meta: RequestMeta = {},
  ) {
    const token = randomBytes(32).toString('base64url');
    const id = this.sessionId(token);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + await this.sessionTimeoutMs(input.role));
    const data: StoredSession = {
      email: input.email.toLowerCase(),
      role: input.role,
      userId: String(input.userId),
      sessionVersion: Number(input.sessionVersion || 0),
      issuedAt: now.toISOString(),
    };
    await this.prisma.session.create({
      data: {
        session_id: id,
        session_data: JSON.stringify(data),
        session_expire: expiresAt,
        session_updated: now,
        user_id: String(input.userId).slice(0, 16),
        user_ip: normalizeIp(meta.ip).slice(0, 64),
        user_agent: String(meta.userAgent || '').slice(0, 255),
      },
    });
    void this.purgeExpiredSessions().catch(() => undefined);
    return { token, expiresAt };
  }

  /**
   * Resolves an opaque cookie/header token against the session store. Expired
   * sessions are removed; active sessions get a sliding idle expiration.
   */
  async resyncClientSessionTimeouts(minutes: number) {
    const safeMinutes = Number.isInteger(minutes) && minutes >= 0 ? minutes : DEFAULT_SESSION_TIMEOUT_MINUTES;
    const timeoutMs = safeMinutes === 0 ? MAX_SESSION_TIMEOUT_MS : Math.min(safeMinutes * 60_000, MAX_SESSION_TIMEOUT_MS);
    const now = new Date();
    const rows = await this.prisma.session.findMany({
      where: { revoked_at: null },
      select: { session_id: true, session_data: true, session_updated: true },
    });
    const updates = rows
      .map((row) => {
        const data = parseStoredSession(row.session_data);
        if (!data || data.role !== 'client') return null;
        const lastActive = row.session_updated ? row.session_updated.getTime() : now.getTime();
        const nextExpire = new Date(lastActive + timeoutMs);
        return this.prisma.session.updateMany({
          where: { session_id: row.session_id, revoked_at: null },
          data: { session_expire: nextExpire },
        });
      })
      .filter((op): op is NonNullable<typeof op> => Boolean(op));
    if (updates.length > 0) {
      await this.prisma.$transaction(updates);
    }
  }

  /**
   * Resolves an opaque cookie/header token against the session store. Expired
   * sessions are removed; active sessions get a sliding idle expiration unless
   * opts.touch is false (used by background polls so idle timeouts trigger).
   */
  async readSession(token: unknown, meta?: RequestMeta, opts?: { touch?: boolean }): Promise<Session | null> {
    const raw = String(token || '').trim();
    if (!raw || raw === 'cookie' || raw === 'null' || raw === 'undefined') return null;
    const id = this.sessionId(raw);
    const row = await this.prisma.session.findUnique({ where: { session_id: id } });
    if (!row || row.revoked_at) return null;

    const now = new Date();
    if (!row.session_expire || row.session_expire.getTime() <= now.getTime()) {
      await this.prisma.session.delete({ where: { session_id: id } }).catch(() => undefined);
      return null;
    }
    let expiresAt = row.session_expire.getTime();

    const data = parseStoredSession(row.session_data);
    if (!data || !data.email || !this.validEmail(data.email)) return null;

    if (isStaffRole(data.role) && meta?.ip && row.user_ip) {
      const bindIp = await this.staffIpBindingEnabled();
      if (bindIp && normalizeIp(meta.ip) !== normalizeIp(row.user_ip)) {
        await this.prisma.session.updateMany({
          where: { session_id: id, revoked_at: null },
          data: { revoked_at: now },
        }).catch(() => undefined);
        return null;
      }
    }

    const timeoutMs = await this.sessionTimeoutMs(data.role);
    const nextExpire = new Date(now.getTime() + timeoutMs);
    // Sliding expiration: throttle DB writes while ensuring short timeouts still slide before expiry.
    const slideIntervalMs = Math.min(60_000, Math.max(1_000, Math.floor(timeoutMs / 2)));
    const shouldSlide = opts?.touch !== false && (!row.session_updated || now.getTime() - row.session_updated.getTime() > slideIntervalMs);
    if (shouldSlide) {
      const updated = await this.prisma.session.update({
        where: { session_id: id },
        data: { session_expire: nextExpire, session_updated: now },
      }).then(() => true).catch(() => false);
      if (updated) expiresAt = nextExpire.getTime();
    }

    return {
      email: data.email.toLowerCase(),
      sessionVersion: Number(data.sessionVersion || 0),
      expiresAt,
      role: data.role,
      userId: data.userId,
      sessionId: id,
    };
  }

  /** Marks a single session revoked (logout). Safe to call for unknown tokens. */
  async revokeSession(token: unknown) {
    const raw = String(token || '').trim();
    if (!raw || raw === 'cookie' || raw === 'null' || raw === 'undefined') return;
    await this.prisma.session.updateMany({
      where: { session_id: this.sessionId(raw), revoked_at: null },
      data: { revoked_at: new Date() },
    });
  }

  private sessionBelongsToSubject(
    sessionDataRaw: string | null | undefined,
    subject: { role?: 'staff' | 'client'; userId?: string | number; email?: string },
  ) {
    const data = parseStoredSession(sessionDataRaw);
    if (!data) return false;
    const rowIsStaff = isStaffRole(data.role);
    if (subject.role === 'staff' && !rowIsStaff) return false;
    if (subject.role === 'client' && rowIsStaff) return false;
    if (subject.userId !== undefined && String(data.userId || '') === String(subject.userId)) {
      return true;
    }
    if (subject.email && String(data.email || '').toLowerCase() === subject.email.trim().toLowerCase()) {
      return true;
    }
    return false;
  }

  /** Revokes every live session belonging to a staff or client account. */
  async revokeAllForAccount(role: 'staff' | 'client', userId: string | number, email?: string) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const idKey = String(userId).slice(0, 16);
    const rows = await this.prisma.session.findMany({
      where: {
        revoked_at: null,
        OR: [
          { user_id: idKey },
          ...(normalizedEmail ? [{ session_data: { contains: normalizedEmail, mode: 'insensitive' as const } }] : []),
        ],
      },
      select: { session_id: true, session_data: true },
    });
    const targetIds = rows
      .filter((row) => this.sessionBelongsToSubject(row.session_data, { role, userId, email: normalizedEmail }))
      .map((row) => row.session_id);
    if (!targetIds.length) return 0;
    const result = await this.prisma.session.updateMany({
      where: { session_id: { in: targetIds }, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    return result.count;
  }

  /** Revokes every live session belonging to an email address (password change/reset). */
  async revokeAllForEmail(email: string) {
    const needle = String(email || '').trim().toLowerCase();
    if (!needle) return 0;
    const rows = await this.prisma.session.findMany({
      where: { revoked_at: null, session_data: { contains: needle, mode: 'insensitive' } },
      select: { session_id: true, session_data: true },
    });
    const targetIds = rows
      .filter((row) => this.sessionBelongsToSubject(row.session_data, { email: needle }))
      .map((row) => row.session_id);
    if (!targetIds.length) return 0;
    const result = await this.prisma.session.updateMany({
      where: { session_id: { in: targetIds }, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    return result.count;
  }

  async listAccountSessions(role: 'staff' | 'client', userId: string | number, email: string, currentSessionId?: string) {
    const now = new Date();
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const rows = await this.prisma.session.findMany({
      where: {
        revoked_at: null,
        session_expire: { gt: now },
        OR: [
          { user_id: String(userId).slice(0, 16) },
          ...(normalizedEmail ? [{ session_data: { contains: normalizedEmail, mode: 'insensitive' as const } }] : []),
        ],
      },
      orderBy: [{ session_updated: 'desc' }, { created: 'desc' }],
    });
    return rows
      .filter((row) => this.sessionBelongsToSubject(row.session_data, { role, userId, email: normalizedEmail }))
      .map((row) => ({
        id: this.sessionRef(row.session_id),
        current: Boolean(currentSessionId && row.session_id === currentSessionId),
        ip: row.user_ip || '',
        userAgent: row.user_agent || '',
        createdAt: row.created.toISOString(),
        lastActivityAt: (row.session_updated || row.created).toISOString(),
        expiresAt: row.session_expire ? row.session_expire.toISOString() : null,
      }));
  }

  async revokeSessionByRef(role: 'staff' | 'client', userId: string | number, email: string, ref: string, currentSessionId?: string) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    const rows = await this.prisma.session.findMany({
      where: {
        revoked_at: null,
        OR: [
          { user_id: String(userId).slice(0, 16) },
          ...(normalizedEmail ? [{ session_data: { contains: normalizedEmail, mode: 'insensitive' as const } }] : []),
        ],
      },
      select: { session_id: true, session_data: true },
    });
    const match = rows.find(
      (row) => this.sessionBelongsToSubject(row.session_data, { role, userId, email: normalizedEmail }) && this.sessionRef(row.session_id) === ref,
    );
    if (!match) return { revoked: false, isCurrent: false };
    await this.prisma.session.updateMany({
      where: { session_id: match.session_id, revoked_at: null },
      data: { revoked_at: new Date() },
    });
    return { revoked: true, isCurrent: Boolean(currentSessionId && match.session_id === currentSessionId) };
  }

  async getSessionStats() {
    const now = new Date();
    const [total, active, revoked] = await Promise.all([
      this.prisma.session.count(),
      this.prisma.session.count({ where: { revoked_at: null, session_expire: { gt: now } } }),
      this.prisma.session.count({ where: { revoked_at: { not: null } } }),
    ]);
    return {
      total,
      active,
      revoked,
      expired: Math.max(0, total - active - revoked),
      table: 'ost_session',
    };
  }

  /** Removes expired sessions and revoked rows that are past their retention. */
  async purgeExpiredSessions() {
    const now = new Date();
    const revokedCutoff = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const result = await this.prisma.session.deleteMany({
      where: { OR: [{ session_expire: { lt: now } }, { revoked_at: { lt: revokedCutoff } }] },
    });
    return { deleted: result.count };
  }

  setSessionCookie(res: any, token: string, _expiresAt?: Date) {
    if (!res?.cookie) return;
    // Use the configured browser-cookie lifetime. The server-side session in
    // ost_session is the real authority (idle timeout + revocation). Tying the
    // browser cookie to the initial server expiry breaks sliding sessions because
    // the browser would drop the cookie before the server session is renewed.
    res.cookie(SESSION_COOKIE_NAME, token, sessionCookieOptions());
  }

  clearSessionCookie(res: any) {
    if (res?.clearCookie) res.clearCookie(SESSION_COOKIE_NAME, clearSessionCookieOptions());
  }

  jsonSafe<T>(value: T): T {
    return JSON.parse(JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item)) as T;
  }
}

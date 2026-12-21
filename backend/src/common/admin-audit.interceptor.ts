import { CallHandler, ExecutionContext, Inject, Injectable, NestInterceptor } from '@nestjs/common';
import { Observable, mergeMap } from 'rxjs';
import { SyslogLogTypeEnum } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService } from '../auth/auth.service';
import { ApiSecurityService } from './api-security.service';
import { ADMIN_ACTION_LOGGER } from './audit-log.constants';
import { AUDIT_ACTOR_KEY, AuditActor } from './audit-actor';

const SENSITIVE_KEYS = new Set([
  'password',
  'currentpassword',
  'newpassword',
  'passwd',
  'token',
  'accesstoken',
  'refreshtoken',
  'session',
  'apikey',
  'secret',
  'authorization',
  'cookie',
]);

function clean(value: any, depth = 0): any {
  if (value === null || value === undefined || depth > 5) return null;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'string') return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  if (typeof value === 'number' || typeof value === 'boolean') return value;
  if (value instanceof Date) return value.toISOString();
  if (Buffer.isBuffer(value)) return '[buffer]';
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => clean(item, depth + 1));
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        SENSITIVE_KEYS.has(key.toLowerCase()) ? '[REDACTED]' : clean(item, depth + 1),
      ]),
    );
  }
  return String(value);
}

function json(value: any) {
  try {
    const serialized = JSON.stringify(clean(value), (_key, item) => typeof item === 'bigint' ? item.toString() : item);
    return serialized.length > 8000 ? `${serialized.slice(0, 8000)}…` : serialized;
  } catch {
    return '[unserializable]';
  }
}

function matchesPath(path: string, ...prefixes: string[]) {
  return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

const ACTION_VERBS: Record<string, string> = {
  POST: 'created/requested',
  PUT: 'updated',
  PATCH: 'updated',
  DELETE: 'deleted',
};

@Injectable()
export class AdminAuditInterceptor implements NestInterceptor {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
  ) {}

  /** Ticket and task controllers are not behind AdminGuard, so resolve the actor here. */
  private async staffActor(req: any): Promise<AuditActor | undefined> {
    try {
      const meta = this.security.requestMeta(req);
      const session = await this.security.readSession(req.headers?.['x-user-session'], meta);
      const account = session ? await this.auth.validateStaff(session.email) : null;
      if (!account || !this.auth.sessionAccount(account, session, 'staff')) return undefined;
      return {
        id: String(account.staffId),
        email: account.user.email,
        name: account.user.name,
        role: account.role,
        ip: meta.ip || '',
        userAgent: meta.userAgent,
      };
    } catch {
      return undefined;
    }
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const req = context.switchToHttp().getRequest();
    const method = String(req.method || 'GET').toUpperCase();
    const path = String(req.route?.path || req.path || '')
      .replace(/^\/?api\/v\d+(?=\/|$)/, '')
      .replace(/^\/+/, '');

    const isMutation = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
    const isAdminRoute = path.startsWith('admin/') || path.startsWith('app-state');
    const isStaffActionRoute = matchesPath(path, 'tickets', 'tasks');
    const actor = req[AUDIT_ACTOR_KEY] as AuditActor | undefined;
    if (!isMutation || (!isAdminRoute && !isStaffActionRoute) || path.startsWith('admin/logs')) return next.handle();

    return next.handle().pipe(
      mergeMap(async (body) => {
        const auditActor = actor || (isStaffActionRoute ? await this.staffActor(req) : undefined);
        if (!auditActor) return body;
        try {
          const details = json({
            method,
            path,
            params: req.params,
            query: req.query,
            body: req.body,
            result: body && typeof body === 'object' ? json(body) : null,
          });
          const label = path.split('/').filter(Boolean).join(' / ');
          const kind = isStaffActionRoute && !actor ? 'Staff action' : 'Admin action';
          const title = `${kind}: ${auditActor.name || auditActor.email || 'Unknown staff'} ${ACTION_VERBS[method] || method} ${label}`;
          await this.prisma.syslog.create({
            data: {
              log_type: SyslogLogTypeEnum.DEBUG,
              title,
              log: `Staff: ${auditActor.name || '(unknown)'} (${auditActor.email || 'no email'})\nStaff ID: ${auditActor.id || '0'}\nRole: ${auditActor.role}\nIP: ${auditActor.ip || 'unknown'}\n\n${details}`,
              logger: ADMIN_ACTION_LOGGER,
              ip_address: auditActor.ip || 'unknown',
              created: new Date(),
              updated: new Date(),
            },
          });
        } catch (error) {
          console.warn('[admin-audit] failed to record staff action', error instanceof Error ? error.message : error);
        }
        return body;
      }),
    );
  }
}

import {
  Inject,
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { ApiSecurityService } from './api-security.service';
import { AUDIT_ACTOR_KEY, AuditActor } from './audit-actor';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(ApiSecurityService) private security: ApiSecurityService,
  ) {}

  private normalizePath(req: any) {
    return String(req.route?.path || req.path || '')
      .replace(/^\/?api\/v\d+(?=\/|$)/, '')
      .replace(/^\/+/, '');
  }

  private matches(path: string, ...prefixes: string[]) {
    return prefixes.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  }

  private isMutation(req: any) {
    return ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(req.method || 'GET').toUpperCase());
  }

  /**
   * An administrator is limited to agent management and read-only system logs.
   * Everything else in the admin API belongs to the superadmin. Superadmin
   * inherits every capability.
   */
  private isSuperAdminOnly(path: string, mutation: boolean) {
    if (mutation && this.matches(path, 'app-state')) return true;
    if (!path.startsWith('admin/')) return false;
    if (this.matches(path, 'admin/agents', 'admin/teams', 'admin/logs', 'admin/directory-users')) return false;
    return true;
  }

  /** System Logs are transparent, read-only records for every role. */
  private isForbiddenLogMutation(path: string, mutation: boolean) {
    return mutation && this.matches(path, 'admin/logs');
  }

  private setActor(req: any, actor: AuditActor) {
    req[AUDIT_ACTOR_KEY] = actor;
  }

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const path = this.normalizePath(req);
    if (
      path === 'health' ||
      path === 'public-state' ||
      path === 'branches' ||
      path === 'help-topics' ||
      path.startsWith('wizard')
    ) {
      return true;
    }

    const mutation = this.isMutation(req);
    if (this.isForbiddenLogMutation(path, mutation)) {
      throw new ForbiddenException('System Logs are read-only and cannot be changed.');
    }

    const rawSession = Array.isArray(req.headers['x-user-session'])
      ? req.headers['x-user-session'][0]
      : req.headers['x-user-session'];
    const sessionToken = String(rawSession || '').trim();
    const hasSession = Boolean(
      sessionToken &&
      sessionToken !== 'cookie' &&
      sessionToken !== 'null' &&
      sessionToken !== 'undefined',
    );

    // Prefer a user session whenever one is present so RBAC, department scoping,
    // and audit logs reflect the actual logged-in user (e.g. when a dev proxy
    // attaches x-api-key to every proxied request).
    if (!hasSession && this.security.authorized(req.headers['x-api-key'])) {
      this.setActor(req, {
        id: '',
        email: '',
        name: 'API key',
        role: 'api-key',
        ip: this.security.requestMeta(req).ip || '',
        userAgent: this.security.requestMeta(req).userAgent,
      });
      return true;
    }

    const session = await this.security.readSession(sessionToken, this.security.requestMeta(req));
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) {
      throw new UnauthorizedException('Administrator session required.');
    }

    const meta = this.security.requestMeta(req);
    const actor: AuditActor = {
      id: String(account!.staffId),
      email: account!.user.email,
      name: account!.user.name,
      role: account!.role,
      ip: meta.ip || '',
      userAgent: meta.userAgent,
    };
    this.setActor(req, actor);

    const agentAllowed = account!.role === 'agent' && !mutation && (
      path.startsWith('admin/directory-users') ||
      this.matches(path, 'admin/logs')
    );

    if (!agentAllowed && this.isSuperAdminOnly(path, mutation) && account!.role !== 'superadmin') {
      throw new ForbiddenException('This action is restricted to the super administrator.');
    }

    if (account!.role === 'superadmin' || account!.role === 'admin') return true;

    if (agentAllowed) return true;

    throw new UnauthorizedException('Administrator session required.');
  }
}

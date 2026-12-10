import {
  Inject,
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import { ApiSecurityService } from './api-security.service';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(
    @Inject(AuthService) private auth: AuthService,
    @Inject(ApiSecurityService) private security: ApiSecurityService,
  ) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    const path = String(req.route?.path || req.path || '').replace(/^\/api\/v\d+(?=\/|$)/, '');
    if (
      path === '/health' ||
      path === '/public-state' ||
      path === '/branches' ||
      path === '/help-topics' ||
      path.startsWith('/wizard')
    ) {
      return true;
    }
    if (this.security.authorized(req.headers['x-api-key'])) return true;
    const session = await this.security.readSession(req.headers['x-user-session'], this.security.requestMeta(req));
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) {
      throw new UnauthorizedException('Administrator session required.');
    }
    if (account?.role === 'admin') return true;
    if (account?.role === 'agent') {
      if (
        path.includes('directory-users') ||
        path.includes('/admin/users') ||
        path.includes('organizations') ||
        path.includes('admin/logs/authorization')
      ) {
        return true;
      }
    }
    throw new UnauthorizedException('Administrator session required.');
  }
}

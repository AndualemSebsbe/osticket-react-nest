import { Inject, Injectable, NestMiddleware } from '@nestjs/common';
import { ApiSecurityService } from './api-security.service';

@Injectable()
export class SystemPolicyMiddleware implements NestMiddleware {
  constructor(@Inject(ApiSecurityService) private readonly security: ApiSecurityService) {}

  async use(req: any, res: any, next: () => void) {
    const path = String(req.originalUrl || req.url || '').split('?')[0];

    // 1. Force HTTPS (proxy-aware; avoids breaking local loopback dev without TLS)
    const forceHttps = await this.security.getCoreBool('force_https', false);
    if (forceHttps) {
      const forwardedProto = String(req.headers?.['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      const host = String(req.headers?.host || '').trim();
      const hostname = host.split(':')[0].toLowerCase();
      const isLoopback = hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
      if (host && (forwardedProto === 'http' || (!req.secure && !forwardedProto && !isLoopback))) {
        return res.redirect(301, `https://${host}${req.originalUrl || req.url || '/'}`);
      }
    }

    // 2. Allow System iFrame (frame-ancestors / X-Frame-Options)
    const allowIframes = (await this.security.getCoreString('allow_iframes', '')).trim();
    if (!allowIframes) {
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
    } else {
      const sources = allowIframes
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${sources.join(' ')}`);
    }

    if (path === '/api/v1/health' || path === '/health') {
      return next();
    }

    // 3. IP Access Control List (ACL)
    const normalized = path.replace(/^\/api\/v\d+(?=\/|$)/, '');
    const isStaffRoute =
      normalized.startsWith('/admin') ||
      normalized.startsWith('/staff') ||
      normalized.startsWith('/tasks') ||
      normalized.startsWith('/canned') ||
      normalized.startsWith('/dashboard') ||
      normalized.startsWith('/app-state');
    const panel: 'staff' | 'client' = isStaffRoute ? 'staff' : 'client';
    const ip = this.security.clientIp(req);
    const ipAllowed = await this.security.isIpAllowedForPanel(ip, panel);
    if (!ipAllowed) {
      return res.status(403).json({
        statusCode: 403,
        message: 'Access denied by IP Access Control List.',
      });
    }

    // 4. Helpdesk Offline (disables client portal; staff panel remains active)
    const isClientPortalMutationOrAuth =
      normalized === '/users/login' ||
      normalized === '/users/register' ||
      normalized === '/users/profile' ||
      normalized === '/users/password' ||
      normalized.startsWith('/users/tickets') ||
      normalized.startsWith('/users/sessions');

    if (isClientPortalMutationOrAuth) {
      const online = await this.security.isHelpdeskOnline();
      if (!online) {
        return res.status(503).json({
          statusCode: 503,
          offline: true,
          message: 'The helpdesk is currently offline for maintenance.',
        });
      }
    }

    return next();
  }
}

import { Inject, BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, NotFoundException, Param, Post, Patch, Req, Res, UnauthorizedException } from '@nestjs/common';
import { AuthService } from './auth.service';
import { ApiSecurityService } from '../common/api-security.service';
import { MailService } from '../mail/mail.service';
import { createHash } from 'node:crypto';

@Controller('users')
export class UsersController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(ApiSecurityService) private security: ApiSecurityService) {}
  @Post('login') @HttpCode(200)
  async login(@Body() body: any, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const email = this.security.email(body.email);
    const meta = this.security.requestMeta(req);
    await this.security.checkLoginLockout('client', meta.ip || '', email);
    const result = await this.auth.loginClient(email, String(body.password || ''));
    if (!result.found || !result.authenticated) {
      await this.security.recordFailedLogin('client', meta.ip || '', email, { reason: !result.found ? 'Account not found' : 'Incorrect password', userAgent: meta.userAgent });
      throw new UnauthorizedException('Invalid email or password.');
    }
    this.security.clearFailedLogins('client', meta.ip || '', email);
    if (result.status !== 'approved') return { found: true, status: result.status };
    const issued = await this.security.issueSession(
      { email: result.user.email, role: 'client', userId: result.user.id, sessionVersion: result.sessionVersion },
      meta,
    );
    this.security.setSessionCookie(res, issued.token, issued.expiresAt);
    return { found: true, status: result.status, user: result.user };
  }
  @Post('register')
  async register(@Body() body: any) {
    const name = this.security.clean(body.name, 128), email = this.security.email(body.email), password = String(body.password || '');
    if (!name || !this.security.validEmail(email) || password.length < 8) throw new BadRequestException('Name, valid email, and password of at least 8 characters are required.');
    const regPhone = this.security.clean(body.phone, 64).replace(/\D/g, '');
    if (regPhone && !/^0[79]\d{8}$/.test(regPhone)) throw new BadRequestException('Phone number must be in the format 0909090909 or 0707070707 (10 digits starting with 09 or 07).');
    const employeeId = this.security.clean(body.employeeId, 64).trim();
    if (!employeeId) throw new BadRequestException('Employee ID is required.');
    await this.auth.register({ name, email, password, phone: regPhone, employeeId, branchId: this.security.clean(body.branchId, 32) });
    return { submitted: true, verificationStatus: 'pending' };
  }
  @Get('session')
  async session(@Req() req: any, @Headers('authorization') authorization: string, @Headers('x-user-session') token: string, @Headers('x-session-token') legacyToken: string) {
    const session = await this.security.readSession(token || legacyToken || authorization?.replace(/^Bearer\s+/i, ''), this.security.requestMeta(req));
    const account = session ? await this.auth.validateClient(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'client')) throw new UnauthorizedException('Session expired.');
    return { status: account!.status, role: account!.role, user: { ...account!.user, role: account!.role } };
  }
  @Get('profile')
  async profile(@Headers('x-user-session') token: string, @Headers('authorization') authorization: string) {
    return { user: await this.auth.profileFromSession(token || authorization?.replace(/^Bearer\s+/i, '')) };
  }
  @Patch('profile')
  async updateProfile(@Req() req: any, @Body() body: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string) {
    const session = await this.security.readSession(token || authorization?.replace(/^Bearer\s+/i, ''), this.security.requestMeta(req));
    const account = session ? await this.auth.validateClient(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'client')) throw new UnauthorizedException('Session expired.');
    const phone = this.security.clean(body.phone, 64).replace(/\D/g, '');
    if (phone && !/^0[79]\d{8}$/.test(phone)) throw new BadRequestException('Phone number must be in the format 0909090909 or 0707070707 (10 digits starting with 09 or 07).');
    const branchId = body.branchId !== undefined ? this.security.clean(body.branchId, 32).trim() : undefined;
    await this.auth.updateProfile(session!.email, { name: this.security.clean(body.name, 128), phone, org: this.security.clean(body.org, 128), title: this.security.clean(body.title, 128), avatar: typeof body.avatar === 'string' ? body.avatar : undefined, branchId });
    return { user: (await this.auth.findClient(session!.email))!.user };
  }
  @Patch('password')
  async password(@Req() req: any, @Body() body: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string, @Res({ passthrough: true }) res: any) {
    const meta = this.security.requestMeta(req);
    const session = await this.security.readSession(token || authorization?.replace(/^Bearer\s+/i, ''), meta);
    const account = session ? await this.auth.validateClient(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'client')) throw new UnauthorizedException('Session expired.');
    if (String(body.password || '').length < 8) throw new BadRequestException('Password must be at least 8 characters.');
    await this.auth.changePassword(session!.email, body.password, body.currentPassword);
    const refreshed = await this.auth.validateClient(session!.email);
    if (refreshed) {
      const issued = await this.security.issueSession(
        { email: refreshed.user.email, role: 'client', userId: refreshed.user.id, sessionVersion: refreshed.sessionVersion },
        meta,
      );
      this.security.setSessionCookie(res, issued.token, issued.expiresAt);
    } else {
      this.security.clearSessionCookie(res);
    }
    return { updated: true };
  }
  @Post('logout') @HttpCode(200)
  async logout(@Headers('x-user-session') token: string, @Headers('authorization') authorization: string, @Res({ passthrough: true }) res: any) {
    await this.security.revokeSession(token || authorization?.replace(/^Bearer\s+/i, ''));
    this.security.clearSessionCookie(res);
    return { loggedOut: true };
  }
}

@Controller('staff')
export class StaffController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(ApiSecurityService) private security: ApiSecurityService) {}

  private async optionScope(token: string) {
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) throw new UnauthorizedException('Active staff session required.');
    return account!.role === 'superadmin' ? null : Number(account!.user.deptId);
  }

  @Post('login') @HttpCode(200)
  async login(@Body() body: any, @Req() req: any, @Res({ passthrough: true }) res: any) {
    const identity = this.security.clean(body.email || body.username, 254);
    const meta = this.security.requestMeta(req);
    await this.security.checkLoginLockout('staff', meta.ip || '', identity);
    const result = await this.auth.loginStaff(identity, String(body.password || ''));
    if (!result.found || !result.authenticated) {
      await this.security.recordFailedLogin('staff', meta.ip || '', identity, { reason: !result.found ? 'Account not found' : (result.error || 'Incorrect password'), userAgent: meta.userAgent });
      throw new UnauthorizedException(result.error || 'Invalid username or password.');
    }
    this.security.clearFailedLogins('staff', meta.ip || '', identity);
    if (result.status !== 'approved') throw new UnauthorizedException('Staff account is disabled.');
    const issued = await this.security.issueSession(
      { email: result.user.email, role: result.role, userId: result.user.id, sessionVersion: result.sessionVersion },
      meta,
    );
    this.security.setSessionCookie(res, issued.token, issued.expiresAt);
    const authorizationInfo = await this.auth.getStaffAuthorization(Number(result.user.id));
    return { user: { ...result.user, role: result.role }, authorization: authorizationInfo };
  }
  @Get('session')
  async session(@Req() req: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string) {
    const session = await this.security.readSession(token || authorization?.replace(/^Bearer\s+/i, ''), this.security.requestMeta(req));
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) throw new UnauthorizedException('Session expired.');
    const authorizationInfo = await this.auth.getStaffAuthorization(account!.staffId);
    return { status: account!.status, role: account!.role, user: { ...account!.user, role: account!.role }, authorization: authorizationInfo };
  }
  @Patch('profile')
  async updateProfile(@Req() req: any, @Body() body: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string) {
    const session = await this.security.readSession(token || authorization?.replace(/^Bearer\s+/i, ''), this.security.requestMeta(req));
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) throw new UnauthorizedException('Session expired.');
    const staffPhone = this.security.clean(body.phone, 64).replace(/\D/g, '');
    if (staffPhone && !/^0[79]\d{8}$/.test(staffPhone)) throw new BadRequestException('Phone number must be in the format 0909090909 or 0707070707 (10 digits starting with 09 or 07).');
    await this.auth.updateStaffProfile(session!.email, {
      name: this.security.clean(body.name, 128),
      phone: staffPhone,
      title: this.security.clean(body.title, 128),
      avatar: typeof body.avatar === 'string' ? body.avatar : undefined,
    });
    return { user: (await this.auth.findStaff(session!.email))!.user };
  }
  @Patch('password')
  async updatePassword(@Req() req: any, @Body() body: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string, @Res({ passthrough: true }) res: any) {
    const meta = this.security.requestMeta(req);
    const session = await this.security.readSession(token || authorization?.replace(/^Bearer\s+/i, ''), meta);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) throw new UnauthorizedException('Session expired.');
    if (String(body.password || '').length < 8) throw new BadRequestException('Password must be at least 8 characters.');
    await this.auth.changePassword(session!.email, body.password, body.currentPassword);
    const refreshed = await this.auth.validateStaff(session!.email);
    if (refreshed) {
      const issued = await this.security.issueSession(
        { email: refreshed.user.email, role: refreshed.role, userId: refreshed.user.id, sessionVersion: refreshed.sessionVersion },
        meta,
      );
      this.security.setSessionCookie(res, issued.token, issued.expiresAt);
    } else {
      this.security.clearSessionCookie(res);
    }
    return { updated: true };
  }
  @Get('assignable') async assignable(@Headers('x-user-session') token: string) {
    await this.optionScope(token);
    const staff = (await this.auth.listAssignableStaff()).filter((row: any) =>
      row.role === 'agent',
    );
    return { staff };
  }
  @Get('departments') async departments(@Headers('x-user-session') token: string) {
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) throw new UnauthorizedException('Active staff session required.');
    // Agents/admins need to see all departments for transfer targets; backend still enforces transfer permission.
    const departments = await this.auth.listStaffDepartments();
    return { departments, slas: [] };
  }
  @Get('ticket-options') async options(@Headers('x-user-session') token: string) {
    const deptId = await this.optionScope(token);
    const options: any = await this.auth.ticketOptions();
    return { ...options, departments: options.departments.filter((row: any) => deptId === null || Number(row.id) === deptId) };
  }
  @Post('logout') @HttpCode(200)
  async logout(@Headers('x-user-session') token: string, @Headers('authorization') authorization: string, @Res({ passthrough: true }) res: any) {
    await this.security.revokeSession(token || authorization?.replace(/^Bearer\s+/i, ''));
    this.security.clearSessionCookie(res);
    return { loggedOut: true };
  }
}

@Controller('auth')
export class AuthSessionController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(ApiSecurityService) private security: ApiSecurityService) {}

  private async resolveCurrent(req: any, token: string, authorization?: string) {
    const rawToken = token || authorization?.replace(/^Bearer\s+/i, '');
    const session = await this.security.readSession(rawToken, this.security.requestMeta(req), {
      touch: req?.headers?.['x-session-passive'] !== '1',
    });
    const account = session
      ? session.role === 'client'
        ? await this.auth.validateClient(session.email)
        : session.role
          ? await this.auth.validateStaff(session.email)
          : await this.auth.validate(session.email)
      : null;
    if (!this.auth.sessionAccount(account, session)) {
      throw new UnauthorizedException('Session expired.');
    }
    return { session: session!, account: account! };
  }

  @Get('session')
  async session(@Req() req: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string) {
    const { account } = await this.resolveCurrent(req, token, authorization);
    const isStaff = account.role === 'agent' || account.role === 'admin' || account.role === 'superadmin';
    const authorizationInfo = isStaff ? await this.auth.getStaffAuthorization(Number(account.user.id)) : null;
    return {
      authenticated: true,
      status: account.status,
      role: account.role,
      user: { ...account.user, role: account.role },
      ...(authorizationInfo ? { authorization: authorizationInfo } : {}),
    };
  }

  @Get('sessions')
  async listSessions(@Req() req: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string) {
    const { session, account } = await this.resolveCurrent(req, token, authorization);
    const subjectRole = account.role === 'client' ? 'client' : 'staff';
    const sessions = await this.security.listAccountSessions(subjectRole, account.user.id, account.user.email, session.sessionId);
    return { sessions };
  }

  @Delete('sessions/:id')
  async revokeOneSession(
    @Req() req: any,
    @Param('id') ref: string,
    @Headers('x-user-session') token: string,
    @Headers('authorization') authorization: string,
    @Res({ passthrough: true }) res: any,
  ) {
    const { session, account } = await this.resolveCurrent(req, token, authorization);
    const subjectRole = account.role === 'client' ? 'client' : 'staff';
    const result = await this.security.revokeSessionByRef(subjectRole, account.user.id, account.user.email, ref, session.sessionId);
    if (!result.revoked) throw new NotFoundException('Session not found.');
    if (result.isCurrent) this.security.clearSessionCookie(res);
    return result;
  }

  @Post('logout') @HttpCode(200)
  async logout(@Headers('x-user-session') token: string, @Headers('authorization') authorization: string, @Res({ passthrough: true }) res: any) {
    await this.security.revokeSession(token || authorization?.replace(/^Bearer\s+/i, ''));
    this.security.clearSessionCookie(res);
    return { loggedOut: true };
  }

  @Post('logout-all') @HttpCode(200)
  async logoutAll(@Req() req: any, @Headers('x-user-session') token: string, @Headers('authorization') authorization: string, @Res({ passthrough: true }) res: any) {
    const { account } = await this.resolveCurrent(req, token, authorization);
    const subjectRole = account.role === 'client' ? 'client' : 'staff';
    const revoked = await this.security.revokeAllForAccount(subjectRole, account.user.id, account.user.email);
    this.security.clearSessionCookie(res);
    return { loggedOut: true, revoked };
  }
}

@Controller('auth/password-reset')
export class PasswordResetController {
  constructor(@Inject(AuthService) private auth: AuthService, @Inject(ApiSecurityService) private security: ApiSecurityService, @Inject(MailService) private mail: MailService) {}
  @Post('request')
  async request(@Body() body: any) {
    const email = this.security.email(body.email);
    if (this.security.validEmail(email)) {
      const token = await this.auth.requestReset(email);
      if (token) await this.mail.sendNotice(email, 'Password reset', 'Use this one-time reset token to set a new password: ' + token);
    }
    return { sent: true };
  }
  @Post('complete')
  async complete(@Body() body: any) {
    const token = String(body.token || ''), password = String(body.password || '');
    if (password.length < 8 || !token) throw new BadRequestException('A reset token and password of at least 8 characters are required.');
    const ok = await this.auth.completeReset(createHash('sha256').update(token).digest('hex'), password);
    if (!ok) throw new UnauthorizedException('Password reset token is invalid or expired.');
    return { updated: true };
  }
}

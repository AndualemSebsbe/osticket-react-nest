import { Controller, Get, Headers, HttpCode, Inject, Param, Post, UnauthorizedException } from '@nestjs/common';
import { NotificationsService, NotificationRecipientType } from './notifications.service';
import { ApiSecurityService } from '../common/api-security.service';
import { AuthService } from '../auth/auth.service';

@Controller('notifications')
export class NotificationsController {
  constructor(
    @Inject(NotificationsService) private readonly notifications: NotificationsService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  private async resolveRecipient(token: string, touch = true): Promise<{ type: NotificationRecipientType; id: bigint }> {
    const session = await this.security.readSession(token, undefined, { touch });
    if (!session) throw new UnauthorizedException('Session expired.');
    if (!session.role || session.role === 'agent' || session.role === 'admin' || session.role === 'superadmin') {
      const staff = await this.auth.validateStaff(session.email);
      if (staff && this.auth.sessionAccount(staff, session, 'staff') && Number(staff.staffId) > 0) {
        return { type: 'staff', id: BigInt(Number(staff.staffId)) };
      }
    }
    if (!session.role || session.role === 'client') {
      const client = await this.auth.validateClient(session.email);
      if (client && this.auth.sessionAccount(client, session, 'client') && /^\d+$/.test(String(client.user.id))) {
        return { type: 'client', id: BigInt(String(client.user.id)) };
      }
    }
    throw new UnauthorizedException('Session expired.');
  }

  @Get()
  async list(@Headers('x-user-session') token: string) {
    const recipient = await this.resolveRecipient(token, false);
    return this.notifications.listFor(recipient.type, recipient.id);
  }

  @Post('read-all')
  @HttpCode(200)
  async readAll(@Headers('x-user-session') token: string) {
    const recipient = await this.resolveRecipient(token, true);
    return this.notifications.markAllRead(recipient.type, recipient.id);
  }

  @Post(':id/read')
  @HttpCode(200)
  async markRead(@Param('id') id: string, @Headers('x-user-session') token: string) {
    const recipient = await this.resolveRecipient(token, true);
    if (!/^\d+$/.test(id)) throw new UnauthorizedException('Notification not found.');
    return this.notifications.markRead(BigInt(id), recipient.type, recipient.id);
  }
}

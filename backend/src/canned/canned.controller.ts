import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  Headers,
  Inject,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { CannedService, type CannedActor, type StaffRole } from './canned.service';
import { ApiSecurityService } from '../common/api-security.service';
import { AuthService } from '../auth/auth.service';

@Controller('canned-responses')
export class CannedController {
  constructor(
    @Inject(CannedService) private readonly canned: CannedService,
    @Inject(ApiSecurityService) private readonly security: ApiSecurityService,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  private async assertStaff(token: string): Promise<CannedActor> {
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!account || !this.auth.sessionAccount(account, session, 'staff')) {
      throw new UnauthorizedException('Active staff session required.');
    }
    return {
      staffId: account.staffId,
      role: account.role as StaffRole,
      email: account.user.email,
      deptId: account.user.deptId ? String(account.user.deptId) : undefined,
    };
  }

  @Get()
  async list(@Headers('x-user-session') token: string) {
    const actor = await this.assertStaff(token);
    return { canned: await this.canned.list(actor) };
  }

  @Get('kb/:id/attachments/:attachmentId')
  async downloadKbAttachment(
    @Headers('x-user-session') token: string,
    @Param('id') id: string,
    @Param('attachmentId') attachmentId: string,
    @Query('inline') inline: string | undefined,
    @Res() res: any,
  ) {
    await this.assertStaff(token);
    const file = await this.canned.downloadKbAttachment(id, attachmentId);
    const safeName = file.filename.replace(/["\r\n]/g, '_');
    const mime = file.mimeType || 'application/octet-stream';
    const mimeLower = mime.toLowerCase().split(';')[0].trim();
    const canInline =
      (inline === '1' || inline === 'true') &&
      ((mimeLower.startsWith('image/') && mimeLower !== 'image/svg+xml') ||
        mimeLower === 'application/pdf' ||
        mimeLower === 'text/plain' ||
        mimeLower === 'text/csv');
    res.setHeader('Content-Type', mime);
    res.setHeader('Content-Length', String(file.size));
    res.setHeader('Content-Disposition', `${canInline ? 'inline' : 'attachment'}; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.end(file.buffer);
  }

  @Post()
  async create(@Headers('x-user-session') token: string, @Body() body: any) {
    const actor = await this.assertStaff(token);
    return { canned: await this.canned.create(body, actor) };
  }

  @Put(':id')
  async update(
    @Headers('x-user-session') token: string,
    @Param('id') id: string,
    @Body() body: any,
  ) {
    const actor = await this.assertStaff(token);
    return { canned: await this.canned.update(id, body, actor) };
  }

  @Delete(':id')
  async remove(@Headers('x-user-session') token: string, @Param('id') id: string) {
    const actor = await this.assertStaff(token);
    return this.canned.remove(id, actor);
  }
}

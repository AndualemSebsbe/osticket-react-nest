import {
  Controller,
  Get,
  Post,
  Query,
  Body,
  Headers,
  Res,
  Inject,
  UnauthorizedException,
} from '@nestjs/common';
import type { Response } from 'express';
import { DashboardService, type DashboardActor } from './dashboard.service';
import { ApiSecurityService } from '../common/api-security.service';
import { AuthService } from '../auth/auth.service';

@Controller('dashboard')
export class DashboardController {
  constructor(
    @Inject(DashboardService) private dashboardService: DashboardService,
    @Inject(ApiSecurityService) private security: ApiSecurityService,
    @Inject(AuthService) private auth: AuthService,
  ) {}

  private async assertStaff(token: string): Promise<DashboardActor> {
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!account || !this.auth.sessionAccount(account, session, 'staff')) {
      throw new UnauthorizedException('Active staff session required.');
    }
    return {
      staffId: account.staffId,
      role: account.role as DashboardActor['role'],
      email: account.user.email,
      deptId: Number(account.user.deptId || 0) || undefined,
    };
  }

  @Get('overview')
  async overview(
    @Headers('x-user-session') token: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
    @Query('period') period?: string,
  ) {
    const actor = await this.assertStaff(token);
    return this.dashboardService.getOverview(start, period, actor, end);
  }

  @Get('agent-report')
  async agentReport(
    @Headers('x-user-session') token: string,
    @Query('preset') preset?: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
    @Query('q') q?: string,
    @Query('deptId') deptId?: string,
    @Query('role') role?: string,
    @Query('staffId') staffId?: string,
  ) {
    const actor = await this.assertStaff(token);
    return this.dashboardService.getAgentReport(
      { preset, start, end, q, deptId, role, staffId },
      actor,
    );
  }

  @Get('agent-report/export')
  async exportAgentReport(
    @Headers('x-user-session') token: string,
    @Query('preset') preset?: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
    @Query('q') q?: string,
    @Query('deptId') deptId?: string,
    @Query('role') role?: string,
    @Query('staffId') staffId?: string,
    @Res() res?: Response,
  ) {
    const actor = await this.assertStaff(token);
    const { filename, csvContent } = await this.dashboardService.exportAgentReportCsv(
      { preset, start, end, q, deptId, role, staffId },
      actor,
    );

    res!.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res!.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res!.send(csvContent);
  }

  @Get('export')
  async exportGet(
    @Headers('x-user-session') token: string,
    @Query('group') group: string,
    @Query('start') start?: string,
    @Query('end') end?: string,
    @Query('period') period?: string,
    @Res() res?: Response,
  ) {
    const actor = await this.assertStaff(token);
    const validGroup = group === 'topic' ? 'topic' : group === 'staff' ? 'staff' : 'dept';
    const { filename, csvContent } = await this.dashboardService.exportCsv(validGroup, start, period, actor, end);

    res!.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res!.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res!.send(csvContent);
  }

  @Post('export')
  async exportPost(
    @Headers('x-user-session') token: string,
    @Body() body: any,
    @Res() res?: Response,
  ) {
    const actor = await this.assertStaff(token);
    const group = String(body?.group || body?.export || 'dept').toLowerCase();
    const validGroup = group === 'topic' ? 'topic' : group === 'staff' ? 'staff' : 'dept';
    const start = body?.start ? String(body.start) : undefined;
    const end = body?.end ? String(body.end) : undefined;
    const period = body?.period ? String(body.period) : undefined;

    const { filename, csvContent } = await this.dashboardService.exportCsv(validGroup, start, period, actor, end);

    res!.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res!.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    return res!.send(csvContent);
  }
}

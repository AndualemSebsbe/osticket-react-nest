import { Inject, Body, Controller, Delete, Get, Param, Patch, Post, Put, Req } from '@nestjs/common';
import { AdminService } from './admin.service';
import { AgentsService } from './agents.service';
import { MailService } from '../mail/mail.service';
import { UseGuards } from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { AUDIT_ACTOR_KEY, AuditActor } from '../common/audit-actor';
import { SchedulesService } from './schedules.service';
import { RolesService } from './roles.service';
import { HelpTopicsService } from './help-topics.service';
import { TeamsService } from './teams.service';

@Controller()
@UseGuards(AdminGuard)
export class AdminController {
  constructor(
    @Inject(AdminService) private admin: AdminService,
    @Inject(MailService) private mail: MailService,
    @Inject(AgentsService) private agents: AgentsService,
    @Inject(SchedulesService) private schedules: SchedulesService,
    @Inject(RolesService) private roles: RolesService,
    @Inject(HelpTopicsService) private helpTopics: HelpTopicsService,
    @Inject(TeamsService) private teams: TeamsService,
  ) {}
  private check(_req:any) { }
  private actor(req: any): AuditActor | undefined {
    return req[AUDIT_ACTOR_KEY] as AuditActor | undefined;
  }
  @Get('health') health() { return { ok: true, mailConfigured: this.mail.isConfigured(), storage: 'postgresql' }; }
  @Get('public-state') async publicState() { return { state: await this.admin.publicState() }; }
  @Get('app-state') async appState() { return { state: await this.admin.appState() }; }
  @Put('app-state') async saveState(@Body() body:any) { await this.admin.saveState(body.state || body); return { saved: true }; }
  @Get('branches') async branches() { return { branches: await this.admin.list('branches') }; }
  @Get('help-topics') async publicHelpTopics() { return await this.helpTopics.publicList(); }
  @Get('admin/mail-log') async mailLog(@Req() req:any) { this.check(req); return { messages: await this.mail.listLog() }; }
  @Post('admin/mail-test') async mailTest(@Req() req:any,@Body() body:any) { this.check(req); const to=String(body.to || process.env.MAIL_TEST_TO || process.env.SUPPORT_EMAIL || ''); const result=await this.mail.sendNotice(to,'SMTP test','SMTP delivery test completed at '+new Date().toISOString()); return { sent:result.status==='sent',to }; }
  @Patch('admin/ticket-settings') async ticketSettings(@Body() body:any) { await this.admin.saveState({ ticketSettings:body }); return { saved:true }; }

  @Get('admin/sla-plans') async slaPlans() { return await this.admin.slaOptions(); }
  @Post('admin/sla-plans') async createSla(@Body() body:any) { return { sla:await this.admin.create('sla-plans',body) }; }
  @Put('admin/sla-plans/:id') async updateSla(@Param('id') id:string,@Body() body:any) { return { sla:await this.admin.update('sla-plans',id,body) }; }
  @Delete('admin/sla-plans/:id') removeSla(@Param('id') id:string) { return this.admin.remove('sla-plans',id); }

  @Get('admin/schedules') schedulesList() { return this.schedules.list(); }
  @Post('admin/schedules') scheduleCreate(@Body() body:any) { return this.schedules.create(body); }
  @Put('admin/schedules/:id') scheduleUpdate(@Param('id') id:string,@Body() body:any) { return this.schedules.update(id,body); }
  @Post('admin/schedules/:id/clone') scheduleClone(@Param('id') id:string,@Body() body:any) { return this.schedules.clone(id,body); }
  @Delete('admin/schedules/:id') scheduleRemove(@Param('id') id:string) { return this.schedules.remove(id); }
  @Put('admin/schedules/default/:id') scheduleDefault(@Param('id') id:string) { return this.schedules.setDefault(id); }

  @Get('admin/departments') async departments() { return await this.admin.departmentOptions(); }
  @Post('admin/departments') async createDepartment(@Body() body:any) { return { department:await this.admin.create('departments',body) }; }
  @Put('admin/departments') async updateDepartmentBody(@Body() body:any) { return { department:await this.admin.update('departments',String(body.id),body) }; }
  @Put('admin/departments/:id') async updateDepartment(@Param('id') id:string,@Body() body:any) { return { department:await this.admin.update('departments',id,body) }; }
  @Delete('admin/departments') removeDepartmentBody(@Body() body:any) { return this.admin.remove('departments',String(body.id)); }
  @Delete('admin/departments/:id') removeDepartment(@Param('id') id:string) { return this.admin.remove('departments',id); }

  @Get('admin/staff') async staff() { return { staff:await this.admin.list('staff'),departments:await this.admin.list('departments'),roles:[] }; }
  @Post('admin/staff') async saveStaff(@Body() body:any) { const row=body.staffId?await this.admin.update('staff',body.staffId,body):await this.admin.create('staff',body); return row?.id ? row : { saved:true,id:String(row?.staff_id) }; }
  @Delete('admin/staff/:id') async deleteStaff(@Param('id') id:string) { return await this.admin.remove('staff',id); }
  @Get('admin/users') async users() { return { users:await this.admin.list('users') }; }
  @Patch('admin/users/verification') verify(@Body() body:any) { return this.admin.updateVerification(body); }
  @Get('admin/directory-users') async directoryUsers() { return { users:await this.admin.list('directory-users') }; }
  @Get('admin/directory-users/:id') async getDirectoryUser(@Param('id') id:string) { return await this.admin.getDirectoryUser(id); }
  @Post('admin/directory-users') async createDirectoryUser(@Body() body:any) { return { user:await this.admin.create('directory-users',body) }; }
  @Post('admin/directory-users/mass-action') async massDirectoryUsers(@Body() body:any) { return await this.admin.massDirectoryUsers(String(body.action||''), body.ids||[], body); }
  @Put('admin/directory-users') async updateDirectoryUser(@Body() body:any) { return { user:await this.admin.update('directory-users',String(body.id || ''),body) }; }
  @Put('admin/directory-users/:id') async updateDirectoryUserById(@Param('id') id:string,@Body() body:any) { return { user:await this.admin.update('directory-users',id,body) }; }
  @Delete('admin/directory-users/:id') async deleteDirectoryUser(@Param('id') id:string) { return await this.admin.remove('directory-users',id); }

  @Get('admin/organizations') async organizations() { return { organizations:await this.admin.list('organizations') }; }
  @Post('admin/organizations') async createOrganization(@Body() body:any) { return { organization:await this.admin.create('organizations',body) }; }
  @Put('admin/organizations') async updateOrganizationBody(@Body() body:any) { return { organization:await this.admin.update('organizations',String(body.id),body) }; }
  @Put('admin/organizations/:id') async updateOrganization(@Param('id') id:string,@Body() body:any) { return { organization:await this.admin.update('organizations',id,body) }; }
  @Delete('admin/organizations/:id') removeOrganization(@Param('id') id:string) { return this.admin.remove('organizations',id); }

  @Get('admin/branches') async adminBranches() { return { branches:await this.admin.list('branches-all') }; }
  @Post('admin/branches') async createBranch(@Body() body:any) { return { branch:await this.admin.create('branches',body) }; }
  @Put('admin/branches/:id') async updateBranch(@Param('id') id:string,@Body() body:any) { return { branch:await this.admin.update('branches',id,body) }; }
  @Delete('admin/branches/:id') removeBranch(@Param('id') id:string) { return this.admin.remove('branches',id); }

  @Get('admin/help-topics') async adminTopics() { return await this.helpTopics.list(); }
  @Post('admin/help-topics/mass-action') async massTopicAction(@Body() body:any) { return await this.helpTopics.massAction(String(body.action || ''), body.ids || []); }
  @Get('admin/help-topics/:id') async adminTopic(@Param('id') id:string) { return await this.helpTopics.get(id); }
  @Post('admin/help-topics') async createTopic(@Body() body:any) { return await this.helpTopics.save(body); }
  @Put('admin/help-topics') async updateTopicBody(@Body() body:any) { return await this.helpTopics.save(body, String(body.id)); }
  @Put('admin/help-topics/:id') async updateTopic(@Param('id') id:string,@Body() body:any) { return await this.helpTopics.save(body, id); }
  @Delete('admin/help-topics') async removeTopicBody(@Body() body:any) { return await this.helpTopics.remove(String(body.id)); }
  @Delete('admin/help-topics/:id') async removeTopic(@Param('id') id:string) { return await this.helpTopics.remove(id); }

  @Get('admin/faq-categories') async faqCategories() { return { categories:await this.admin.list('faq-categories') }; }
  @Post('admin/faq-categories') async createFaqCategory(@Body() body:any) { return { category:await this.admin.create('faq-categories',body) }; }
  @Put('admin/faq-categories/:id') async updateFaqCategory(@Param('id') id:string,@Body() body:any) { return { category:await this.admin.update('faq-categories',id,body) }; }
  @Delete('admin/faq-categories/:id') removeFaqCategory(@Param('id') id:string) { return this.admin.remove('faq-categories',id); }
  @Get('admin/faq-articles') async faqArticles() { return { articles:await this.admin.list('faq-articles') }; }
  @Post('admin/faq-articles') async createFaqArticle(@Body() body:any) { return { article:await this.admin.create('faq-articles',body) }; }
  @Put('admin/faq-articles/:id') async updateFaqArticle(@Param('id') id:string,@Body() body:any) { return { article:await this.admin.update('faq-articles',id,body) }; }
  @Delete('admin/faq-articles/:id') removeFaqArticle(@Param('id') id:string) { return this.admin.remove('faq-articles',id); }

  // ========== AGENTS (full agents page) ==========
  @Get('admin/agents')
  async listAgents(@Req() req: any) { return { agents: await this.agents.listAgents(this.actor(req)) }; }

  @Get('admin/agents/options')
  async agentOptions(@Req() req: any) { return await this.agents.getAgentOptions(this.actor(req)); }

  @Post('admin/agents/mass-action')
  async massAgentAction(@Req() req: any, @Body() body: any) { return await this.agents.massAction(String(body.action || ''), (body.ids || []).map(Number), body.options, this.actor(req)); }

  @Get('admin/agents/:id')
  async getAgent(@Req() req: any, @Param('id') id: string) { return { agent: await this.agents.getAgent(Number(id), this.actor(req)) }; }

  @Post('admin/agents')
  async createAgent(@Req() req: any, @Body() body: any) { return await this.agents.createAgent(body, this.actor(req)); }

  @Put('admin/agents/:id')
  async updateAgent(@Req() req: any, @Param('id') id: string, @Body() body: any) { return await this.agents.updateAgent(Number(id), body, this.actor(req)); }

  @Delete('admin/agents/:id')
  async deleteAgent(@Req() req: any, @Param('id') id: string) { return await this.agents.deleteAgent(Number(id), this.actor(req)); }

  @Post('admin/agents/:id/set-password')
  async setAgentPassword(@Req() req: any, @Param('id') id: string, @Body() body: any) { return await this.agents.setAgentPassword(Number(id), String(body.password || ''), Boolean(body.forceChange), this.actor(req)); }

  // ========== ROLES (role permissions) ==========
  @Get('admin/roles')
  async listRoles() { return await this.roles.list(); }

  @Get('admin/roles/:id')
  async getRole(@Param('id') id: string) { return await this.roles.get(Number(id)); }

  @Post('admin/roles')
  async createRole(@Body() body: any) { return await this.roles.create(body); }

  @Post('admin/roles/mass-action')
  async massRoleAction(@Body() body: any) { return await this.roles.massAction(String(body.action || ''), (body.ids || []).map(Number)); }

  @Put('admin/roles/:id')
  async updateRole(@Param('id') id: string, @Body() body: any) { return await this.roles.update(Number(id), body); }

  @Delete('admin/roles/:id')
  async removeRole(@Param('id') id: string) { return await this.roles.remove(Number(id)); }

  // ========== TEAMS (assignment groups) ==========
  @Get('admin/teams')
  async listTeams(@Req() req: any) { return await this.teams.list(this.actor(req)); }

  @Get('admin/teams/:id')
  async getTeam(@Param('id') id: string, @Req() req: any) { return await this.teams.get(Number(id), this.actor(req)); }

  @Post('admin/teams')
  async createTeam(@Body() body: any, @Req() req: any) { return await this.teams.create(body, this.actor(req)); }

  @Post('admin/teams/mass-action')
  async massTeamAction(@Body() body: any, @Req() req: any) { return await this.teams.massAction(String(body.action || ''), body.ids || [], this.actor(req)); }

  @Put('admin/teams/:id')
  async updateTeam(@Param('id') id: string, @Body() body: any, @Req() req: any) { return await this.teams.update(Number(id), body, this.actor(req)); }

  @Delete('admin/teams/:id')
  async removeTeam(@Param('id') id: string, @Req() req: any) { return await this.teams.remove(Number(id), this.actor(req)); }
}

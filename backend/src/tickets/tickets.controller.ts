import { Inject, Body, Controller, Delete, ForbiddenException, Get, Headers, Param, Patch, Post, Put, Query, Req, Res, ServiceUnavailableException, UploadedFiles, UseInterceptors, UnauthorizedException } from '@nestjs/common';
import { TicketsService } from './tickets.service';
import { AdvancedSearchService } from './advanced-search.service';
import { ApiSecurityService } from '../common/api-security.service';
import { AuthService } from '../auth/auth.service';
import { AnyFilesInterceptor } from '@nestjs/platform-express';

@Controller()
export class TicketsController {
  constructor(@Inject(TicketsService) private tickets: TicketsService, @Inject(AdvancedSearchService) private advancedSearch: AdvancedSearchService, @Inject(ApiSecurityService) private security: ApiSecurityService, @Inject(AuthService) private auth: AuthService) {}

  private async staffAccount(token: string) {
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateStaff(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'staff')) throw new UnauthorizedException('Active staff session required.');
    return account!;
  }
  @Get('users/tickets/status') async clientTicketStatus(@Query('number') number: string, @Headers('x-user-session') token: string) {
    const session = await this.security.readSession(token);
    const account = session ? await this.auth.validateClient(session.email) : null;
    if (!this.auth.sessionAccount(account, session, 'client')) throw new UnauthorizedException('Sign in to check ticket status.');
    if (!number?.trim()) throw new UnauthorizedException('Ticket number is required.');
    return this.tickets.getForClient(number.trim(), String(account!.user.id));
  }
  @Get('users/tickets') async userTickets(@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateClient(session.email):null; if(!this.auth.sessionAccount(account,session,'client')) throw new UnauthorizedException('Session expired.'); const tickets=await this.tickets.listForClient(account!.user.email,account!.user.id); return { tickets, messages:tickets.flatMap((ticket:any)=>(ticket.messages||[]).map((message:any)=>({...message,ticketNumber:ticket.number}))) }; }
  @Get('tickets') async list(@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateStaff(session.email):null; if(!this.auth.sessionAccount(account,session,'staff')) throw new UnauthorizedException('Active staff session required.'); return this.tickets.listApi(account!.staffId).then(tickets=>({tickets})); }
  @Get('tickets/queues') async queues(@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateStaff(session.email):null; if(!this.auth.sessionAccount(account,session,'staff')) throw new UnauthorizedException('Active staff session required.'); return this.tickets.queueDefinitions(); }
  @Post('tickets/queue-counts') async queueCounts(@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.queueCounts(Array.isArray(body?.queueIds) ? body.queueIds : [], account.staffId, body?.deptId ? String(body.deptId) : undefined);
  }
  @Post('tickets/queues/:id/tickets') async queueTickets(@Param('id') id:string,@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.queueSearch(id, body || {}, account.staffId);
  }
  @Post('tickets/advanced-search') async advancedSearchTickets(@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.search(body || {}, account.staffId);
  }
  @Get('tickets/search/options') async searchOptions(@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.options(account.staffId);
  }
  @Post('tickets/search') async searchTickets(@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.search(body || {}, account.staffId);
  }
  @Get('tickets/search/saved') async savedSearches(@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return { searches: await this.advancedSearch.listSaved(account.staffId) };
  }
  @Post('tickets/search/saved') async createSavedSearch(@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return { search: await this.advancedSearch.createSaved(body || {}, account.staffId) };
  }
  @Put('tickets/search/saved/:id') async updateSavedSearch(@Param('id') id:string,@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return { search: await this.advancedSearch.updateSaved(id, body || {}, account.staffId) };
  }
  @Delete('tickets/search/saved/:id') async deleteSavedSearch(@Param('id') id:string,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.deleteSaved(id, account.staffId);
  }
  @Put('tickets/search/settings') async saveSearchSettings(@Body() body:any,@Headers('x-user-session') token:string) {
    const account = await this.staffAccount(token);
    return this.advancedSearch.saveSettings(body || {}, account.staffId);
  }
  @Get('tickets/attachment-settings') async attachmentSettings() { return this.tickets.getTicketAttachmentSettings(); }
  @Post('tickets') @UseInterceptors(AnyFilesInterceptor({limits:{files:20,fileSize:25*1024*1024}})) async create(@Body() body:any,@UploadedFiles() files:any[],@Req() req:any) {
    if(!this.security.rateLimit(req.ip,'ticket-create',12)) throw new UnauthorizedException('Too many ticket requests. Try again later.');
    const data=typeof body.ticket==='string'?JSON.parse(body.ticket):body;
    const sessionToken = req.headers['x-user-session'];
    const session = await this.security.readSession(sessionToken);
    const staff = session ? await this.auth.validateStaff(session.email) : null;
    const client = session ? await this.auth.validateClient(session.email) : null;
    const isStaff = this.auth.sessionAccount(staff, session, 'staff');
    const isClient = this.auth.sessionAccount(client, session, 'client');
    if (!isStaff && !(await this.security.isHelpdeskOnline())) {
      throw new ServiceUnavailableException('The helpdesk is currently offline for maintenance.');
    }
    if (!session) {
      throw new UnauthorizedException('Sign in required. Only registered clients or staff can open tickets.');
    }
    if (!isStaff && !isClient) {
      throw new UnauthorizedException('Only registered clients in ost_user_account or staff in ost_staff can open tickets. Please sign in.');
    }
    if (isStaff) {
      data.requesterEmail = data.requesterEmail || data.email || staff!.user.email;
      data.email = data.email || data.requesterEmail;
      data.name = data.name || data.requesterName || staff!.user.name;
    } else {
      data.requesterEmail = client!.user.email;
      data.email = client!.user.email;
      data.name = data.name || data.requesterName || client!.user.name;
      data.assigneeEmail = '';
      data.collaborators = [];
      data.fromEmail = '';
    }
    return this.tickets.create(data,req.ip,(files||[]).map(file=>({originalname:file.originalname,mimetype:file.mimetype,buffer:file.buffer,size:file.size})), { staffCreated: isStaff, staffId: isStaff ? staff!.staffId : undefined });
  }
  @Get('tickets/:number') async get(@Param('number') number:string, @Query('accessToken') token:string, @Query('email') email:string, @Headers('x-user-session') sessionToken:string) {
    const session = await this.security.readSession(sessionToken);
    const staff = session ? await this.auth.validateStaff(session.email) : null;
    const staffAllowed = this.auth.sessionAccount(staff, session, 'staff');
    if (!staffAllowed && !(await this.security.isHelpdeskOnline())) {
      throw new ServiceUnavailableException('The helpdesk is currently offline for maintenance.');
    }
    const result = await this.tickets.get(number);
    if (staffAllowed) {
      await this.tickets.assertStaffTicketAccess(number, staff!.staffId);
      const { accessHash, ...ticket } = result.view;
      return { ticket, messages: ticket.messages.map((message: any) => ({ ...message, ticketNumber: ticket.number })) };
    }
    const tokenOk = token && result.view.accessHash && result.view.accessHash === (await import('node:crypto')).createHash('sha256').update(token).digest('hex');
    const emailOk = email && (result.view.requesterEmail.toLowerCase() === email.toLowerCase() || result.view.collaborators.some((c: any) => c.email.toLowerCase() === email.toLowerCase() && c.active));
    if (!tokenOk && !emailOk) throw new UnauthorizedException('Ticket access required.');
    const { accessHash, ...ticket } = result.view;
    return { ticket, messages: ticket.messages.filter((m: any) => !m.internal).map((message: any) => ({ ...message, ticketNumber: ticket.number })) };
  }
  @Get('tickets/:number/attachments/:id') async attachment(@Param('number') number:string,@Param('id') id:string,@Query('inline') inline:string|undefined,@Headers('x-user-session') sessionToken:string,@Headers('x-ticket-access') accessToken:string,@Headers('x-ticket-email') email:string,@Res() res:any) {
    const {view}=await this.tickets.get(number);
    const session=await this.security.readSession(sessionToken);
    const staff=session?await this.auth.validateStaff(session.email):null;
    const client=session?await this.auth.validateClient(session.email):null;
    const staffAllowed=this.auth.sessionAccount(staff,session,'staff');
    if(!staffAllowed && !(await this.security.isHelpdeskOnline())) throw new ServiceUnavailableException('The helpdesk is currently offline for maintenance.');
    const clientAllowed=this.auth.sessionAccount(client,session,'client')&&(client!.user.email.toLowerCase()===view.requesterEmail.toLowerCase()||view.collaborators.some((person:any)=>person.active&&person.email.toLowerCase()===client!.user.email.toLowerCase()));
    const filesRequireAuth=await this.security.getCoreBool('files_req_auth', true);
    const accessAllowed=!filesRequireAuth&&Boolean(accessToken&&view.accessHash&&(await import('node:crypto')).createHash('sha256').update(accessToken).digest('hex')===view.accessHash);
    const normalizedEmail=String(email||'').toLowerCase();
    const emailAllowed=!filesRequireAuth&&Boolean(normalizedEmail&&(normalizedEmail===view.requesterEmail.toLowerCase()||view.collaborators.some((person:any)=>person.active&&person.email.toLowerCase()===normalizedEmail)));
    if(!staffAllowed&&!clientAllowed&&!accessAllowed&&!emailAllowed) throw new UnauthorizedException(filesRequireAuth ? 'Sign in required to view attachments.' : 'Ticket access required.');
    const file=await this.tickets.getAttachment(number,id,Boolean(staffAllowed));
    const mime=file.type||'application/octet-stream';
    const mimeLower=mime.toLowerCase().split(';')[0].trim();
    const canInline=(inline==='1'||inline==='true')&&((mimeLower.startsWith('image/')&&mimeLower!=='image/svg+xml')||mimeLower==='application/pdf'||mimeLower==='text/plain'||mimeLower==='text/csv');
    res.setHeader('content-type',mime);
    res.setHeader('content-disposition', `${canInline ? 'inline' : 'attachment'}; filename="` + file.name.replace(/[^a-zA-Z0-9._ -]/g, '_') + '"');
    res.setHeader('x-content-type-options', 'nosniff');
    return res.send(file.data);
  }
  @Post('tickets/:number/replies') @UseInterceptors(AnyFilesInterceptor({limits:{files:20,fileSize:25*1024*1024}})) async reply(@Param('number') number:string,@Body() body:any,@UploadedFiles() files:any[],@Headers('x-user-session') session:string,@Headers('x-ticket-access') access:string) { const data=typeof body.reply==='string'?JSON.parse(body.reply):body; return this.tickets.reply(number,data,session,access,(files||[]).map(file=>({originalname:file.originalname,mimetype:file.mimetype,buffer:file.buffer,size:file.size}))); }
  @Patch('tickets/:number/branch') async branch(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateStaff(session.email):null; if(!this.auth.sessionAccount(account,session,'staff')) throw new UnauthorizedException('Active staff session required.'); return this.tickets.setBranch(number,String(body.branchId||''),account!.staffId); }
  @Patch('users/tickets/:number/branch') async clientBranch(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateClient(session.email):null; if(!this.auth.sessionAccount(account,session,'client')) throw new UnauthorizedException('Approved client session required.'); const {view}=await this.tickets.get(number); if(view.requesterEmail.toLowerCase()!==account!.user.email.toLowerCase()) throw new UnauthorizedException('Only the ticket requester can change this branch.'); return this.tickets.setBranch(number,String(body.branchId||'')); }
  @Post('users/tickets/:number/reopen') async clientReopen(@Param('number') number:string,@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateClient(session.email):null; if(!this.auth.sessionAccount(account,session,'client')) throw new UnauthorizedException('Approved client session required.'); return this.tickets.reopenByClient(number, { id: account!.user.id, email: account!.user.email, name: account!.user.name }); }
  @Patch('tickets/:number') async update(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const session=await this.security.readSession(token); const account=session?await this.auth.validateStaff(session.email):null; if(!this.auth.sessionAccount(account,session,'staff')) throw new UnauthorizedException('Active staff session required.'); return this.tickets.update(number,body,account?.staffId); }
  @Delete('tickets/:number') async delete(@Param('number') number:string,@Headers('x-user-session') token:string,@Req() req:any) { const session=await this.security.readSession(token); const account=session?await this.auth.validateStaff(session.email):null; if(!account||!this.auth.sessionAccount(account,session,'staff')) throw new UnauthorizedException('Active staff session required.'); return this.tickets.delete(number,{ staffId: account.staffId, name: account.user.name, email: account.user.email, role: account.role, ipAddress: this.security.clientIp(req) }); }
  @Post('tickets/:number/ban-email') async banEmail(@Param('number') number:string,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.banEmail(number,account.staffId); }
  @Put('tickets/:number/collaborators') async collaborators(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.setCollaborators(number,body.collaborators,account.staffId); }
  @Get('tickets/:number/staff') async staffDetail(@Param('number') number:string,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.getForStaff(number,account.staffId); }
  @Post('tickets/:number/merge') async merge(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); const secondary = body?.secondaryNumbers ?? body?.secondaryNumber ?? body?.mergeNumber ?? ''; return this.tickets.merge(number, secondary, account.staffId, account.user.name, { participants: body?.participants, mergeType: body?.mergeType, deleteChild: body?.deleteChild, moveTasks: body?.moveTasks, childStatusId: body?.childStatusId, parentStatusId: body?.parentStatusId }); }
  @Post('tickets/:number/unmerge') async unmerge(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.unmerge(number, String(body.secondaryNumber||body.ticketNumber||body.otherNumber||''), account.staffId, account.user.name); }
  @Post('tickets/:number/link') async link(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.link(number,String(body.secondaryNumber||body.ticketNumber||body.otherNumber||''),account.staffId,account.user.name); }
  @Post('tickets/:number/unlink') async unlink(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.unlink(number,account.staffId,account.user.name,String(body.secondaryNumber||body.ticketNumber||body.otherNumber||'')); }
  @Post('tickets/:number/refer') async refer(@Param('number') number:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.refer(number,account.staffId,body); }
  @Patch('tickets/:number/messages/:messageId') async editMessage(@Param('number') number:string,@Param('messageId') messageId:string,@Body() body:any,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.updateThreadEntry(number,messageId,account.staffId,String(body.body||'')); }
  @Post('tickets/:number/lock') async lock(@Param('number') number:string,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.acquireLock(number,account.staffId); }
  @Delete('tickets/:number/lock') async unlock(@Param('number') number:string,@Headers('x-user-session') token:string) { const account=await this.staffAccount(token); return this.tickets.releaseLock(number,account.staffId,account.role==='admin'||account.role==='superadmin'); }
}

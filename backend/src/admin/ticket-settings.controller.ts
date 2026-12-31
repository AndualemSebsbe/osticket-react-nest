import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { TicketSettingsService } from './ticket-settings.service';

@Controller('admin/ticket-settings')
@UseGuards(AdminGuard)
export class TicketSettingsController {
  constructor(@Inject(TicketSettingsService) private readonly ticketSettings: TicketSettingsService) {}

  @Get()
  async getSettings() {
    return this.ticketSettings.getSettings();
  }

  @Put()
  async saveSettings(@Body() body: any) {
    return this.ticketSettings.saveSettings(body);
  }

  @Get('preview-number')
  async previewNumber(@Query('format') format?: string, @Query('sequenceId') sequenceId?: string) {
    return this.ticketSettings.previewNumber(format, sequenceId);
  }

  @Post('sequences')
  async createSequence(@Body() body: any) {
    return this.ticketSettings.createSequence(body);
  }

  @Put('sequences/:id')
  async updateSequence(@Param('id') id: string, @Body() body: any) {
    return this.ticketSettings.updateSequence(id, body);
  }

  @Delete('sequences/:id')
  async deleteSequence(@Param('id') id: string) {
    return this.ticketSettings.deleteSequence(id);
  }

  @Put('attachments')
  async saveAttachmentSettings(@Body() body: any) {
    return this.ticketSettings.saveAttachmentSettings(body);
  }

  @Post('purge-expired-locks')
  async purgeExpiredLocks() {
    return this.ticketSettings.purgeExpiredLocks();
  }
}

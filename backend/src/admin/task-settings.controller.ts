import { Body, Controller, Delete, Get, Inject, Param, Post, Put, Query, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { TaskSettingsService } from './task-settings.service';

@Controller('admin/task-settings')
@UseGuards(AdminGuard)
export class TaskSettingsController {
  constructor(@Inject(TaskSettingsService) private readonly taskSettings: TaskSettingsService) {}

  @Get()
  async getSettings() {
    return this.taskSettings.getSettings();
  }

  @Put()
  async saveSettings(@Body() body: any) {
    return this.taskSettings.saveSettings(body);
  }

  @Get('preview-number')
  async previewNumber(@Query('format') format?: string, @Query('sequenceId') sequenceId?: string) {
    return this.taskSettings.previewNumber(format, sequenceId);
  }

  @Post('sequences')
  async createSequence(@Body() body: any) {
    return this.taskSettings.createSequence(body);
  }

  @Put('sequences/:id')
  async updateSequence(@Param('id') id: string, @Body() body: any) {
    return this.taskSettings.updateSequence(id, body);
  }

  @Delete('sequences/:id')
  async deleteSequence(@Param('id') id: string) {
    return this.taskSettings.deleteSequence(id);
  }

  @Put('attachments')
  async saveAttachmentSettings(@Body() body: any) {
    return this.taskSettings.saveAttachmentSettings(body);
  }
}

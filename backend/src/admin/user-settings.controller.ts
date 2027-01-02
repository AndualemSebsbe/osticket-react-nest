import { Body, Controller, Get, Inject, Param, Put, UseGuards } from '@nestjs/common';
import { AdminGuard } from '../common/admin.guard';
import { UserSettingsService } from './user-settings.service';

@Controller('admin/user-settings')
@UseGuards(AdminGuard)
export class UserSettingsController {
  constructor(@Inject(UserSettingsService) private readonly userSettings: UserSettingsService) {}

  @Get()
  async getSettings() {
    return this.userSettings.getSettings();
  }

  @Put()
  async saveSettings(@Body() body: any) {
    return this.userSettings.saveSettings(body);
  }

  @Put('templates/:type')
  async saveTemplate(@Param('type') type: string, @Body() body: any) {
    return this.userSettings.saveTemplate(type, body);
  }
}

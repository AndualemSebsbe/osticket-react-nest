import { Module, forwardRef } from '@nestjs/common';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { AgentsService } from './agents.service';
import { RolesService } from './roles.service';
import { SchedulesService } from './schedules.service';
import { CompanyController, CompanyPublicController } from './company.controller';
import { CompanyService } from './company.service';
import { SystemSettingsController } from './system-settings.controller';
import { SystemSettingsService } from './system-settings.service';
import { TicketSettingsController } from './ticket-settings.controller';
import { TicketSettingsService } from './ticket-settings.service';
import { TaskSettingsController } from './task-settings.controller';
import { TaskSettingsService } from './task-settings.service';
import { UserSettingsController } from './user-settings.controller';
import { UserSettingsService } from './user-settings.service';
import { SystemLogsController } from './system-logs.controller';
import { SystemLogsService } from './system-logs.service';
import { SystemInfoController } from './system-info.controller';
import { SystemInfoService } from './system-info.service';
import { HelpTopicsService } from './help-topics.service';
import { TeamsService } from './teams.service';
import { FormsController } from './forms.controller';
import { FormsService } from './forms.service';
import { ListsController } from './lists.controller';
import { ListsService } from './lists.service';
import { TicketStatusesController } from './ticket-statuses.controller';
import { TicketStatusesService } from './ticket-statuses.service';
import { QueuesController } from './queues.controller';
import { QueuesService } from './queues.service';
import { FiltersController } from './filters.controller';
import { FiltersService } from './filters.service';
import { KnowledgebaseController } from './knowledgebase.controller';
import { KnowledgebaseService } from './knowledgebase.service';
import { SlaScheduleService } from '../tickets/sla-schedule.service';
import { MailModule } from '../mail/mail.module';
import { AdminGuard } from '../common/admin.guard';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({
  imports: [MailModule, forwardRef(() => AuthModule), PrismaModule, forwardRef(() => NotificationsModule)],
  controllers: [
    AdminController,
    CompanyController,
    CompanyPublicController,
    SystemSettingsController,
    TicketSettingsController,
    TaskSettingsController,
    UserSettingsController,
    SystemLogsController,
    SystemInfoController,
    FormsController,
    ListsController,
    TicketStatusesController,
    QueuesController,
    FiltersController,
    KnowledgebaseController,
  ],
  providers: [
    AdminService,
    AgentsService,
    RolesService,
    SchedulesService,
    CompanyService,
    SystemSettingsService,
    TicketSettingsService,
    TaskSettingsService,
    UserSettingsService,
    SystemLogsService,
    SystemInfoService,
    HelpTopicsService,
    TeamsService,
    FormsService,
    ListsService,
    TicketStatusesService,
    QueuesService,
    FiltersService,
    KnowledgebaseService,
    SlaScheduleService,
    AdminGuard,
  ],
  exports: [FormsService, ListsService, TicketStatusesService, QueuesService, FiltersService, KnowledgebaseService, SlaScheduleService],
})
export class AdminModule {}

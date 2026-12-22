import { Module } from '@nestjs/common';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';
import { AdvancedSearchService } from './advanced-search.service';
import { SlaScheduleService } from './sla-schedule.service';
import { TicketOverdueService } from './ticket-overdue.service';
import { AuthModule } from '../auth/auth.module';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminModule } from '../admin/admin.module';
@Module({ imports:[MailModule,AuthModule,NotificationsModule,AdminModule], controllers:[TicketsController], providers:[TicketsService,AdvancedSearchService,SlaScheduleService,TicketOverdueService], exports:[TicketsService,AdvancedSearchService] })
export class TicketsModule {}

import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from './prisma/prisma.module';
import { AuthModule } from './auth/auth.module';
import { TicketsModule } from './tickets/tickets.module';
import { AdminModule } from './admin/admin.module';
import { MailModule } from './mail/mail.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { WizardModule } from './wizard/wizard.module';
import { TasksModule } from './tasks/tasks.module';
import { NotificationsModule } from './notifications/notifications.module';
import { CannedModule } from './canned/canned.module';
import { AdminAuditInterceptor } from './common/admin-audit.interceptor';
import { SystemPolicyMiddleware } from './common/system-policy.middleware';

@Module({
  imports: [PrismaModule, MailModule, AuthModule, NotificationsModule, TicketsModule, AdminModule, DashboardModule, TasksModule, CannedModule, WizardModule],
  providers: [{ provide: APP_INTERCEPTOR, useClass: AdminAuditInterceptor }],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(SystemPolicyMiddleware).forRoutes('*');
  }
}

import { Module, forwardRef } from '@nestjs/common';
import { AuthService } from './auth.service';
import { ApiSecurityService } from '../common/api-security.service';
import { UsersController, StaffController, AuthSessionController, PasswordResetController } from './auth.controller';
import { MailModule } from '../mail/mail.module';
import { NotificationsModule } from '../notifications/notifications.module';

@Module({ imports: [MailModule, forwardRef(() => NotificationsModule)], controllers: [UsersController, StaffController, AuthSessionController, PasswordResetController], providers: [AuthService, ApiSecurityService], exports: [AuthService, ApiSecurityService] })
export class AuthModule {}

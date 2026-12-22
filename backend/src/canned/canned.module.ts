import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { CannedService } from './canned.service';
import { CannedController } from './canned.controller';

@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [CannedController],
  providers: [CannedService],
  exports: [CannedService],
})
export class CannedModule {}

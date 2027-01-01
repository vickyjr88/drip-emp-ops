import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { EmailLogModule } from '../email-log/email-log.module';
import { DailyReportController } from './daily-report.controller';
import { DailyReportQueueService } from './daily-report-queue.service';
import { DailyReportService } from './daily-report.service';
import { WhatsAppService } from './whatsapp.service';
import { WhatsappLimitService } from './whatsapp-limit.service';

@Module({
  imports: [PrismaModule, EmailLogModule],
  controllers: [DailyReportController],
  providers: [DailyReportService, DailyReportQueueService, WhatsAppService, WhatsappLimitService],
  exports: [WhatsAppService, WhatsappLimitService],
})
export class DailyReportModule {}

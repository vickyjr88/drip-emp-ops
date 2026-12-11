import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SalesPostingModule } from '../sales-posting/sales-posting.module';
import { EmailLogModule } from '../email-log/email-log.module';
import { ConsignmentService } from './consignment.service';
import { ConsignmentController } from './consignment.controller';

@Module({
  imports: [PrismaModule, SalesPostingModule, EmailLogModule],
  controllers: [ConsignmentController],
  providers: [ConsignmentService],
  exports: [ConsignmentService],
})
export class ConsignmentModule {}

import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { InventoryModule } from '../inventory/inventory.module';
import { SourcingController } from './sourcing.controller';
import { SourcingService } from './sourcing.service';

@Module({
  imports: [PrismaModule, InventoryModule],
  controllers: [SourcingController],
  providers: [SourcingService],
})
export class SourcingModule {}

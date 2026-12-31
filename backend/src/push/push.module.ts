import { Global, Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { CustomerPortalModule } from '../customer-portal/customer-portal.module';
import { FcmService } from './fcm.service';
import { PushController } from './push.controller';
import { PushService } from './push.service';

/** Global so order and checkout code can push order updates without importing this module. */
@Global()
@Module({
  // CustomerPortalModule provides the customer-jwt strategy behind OptionalCustomerAuthGuard.
  imports: [PrismaModule, CustomerPortalModule],
  controllers: [PushController],
  providers: [PushService, FcmService],
  exports: [PushService],
})
export class PushModule {}

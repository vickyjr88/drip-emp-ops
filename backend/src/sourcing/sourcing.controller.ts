import { Body, Controller, Get, Param, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { BulkSourcingDto, SourcingQueryDto, UpdateSourcingDto } from './dto/sourcing.dto';
import { SourcingService } from './sourcing.service';

@ApiBearerAuth()
@ApiTags('sourcing')
@Controller('sourcing')
export class SourcingController {
  constructor(private readonly service: SourcingService) {}

  @Get()
  @Permissions(buildPermissionKey('LineSourcing', 'read'))
  list(@Query() query: SourcingQueryDto) {
    return this.service.list(query);
  }

  @Get('summary')
  @Permissions(buildPermissionKey('LineSourcing', 'read'))
  summary() {
    return this.service.summary();
  }

  @Get('suppliers')
  @Permissions(buildPermissionKey('LineSourcing', 'read'))
  suppliers(@Query('q') q?: string) {
    return this.service.suppliers(q);
  }

  /** Bulk first, so 'bulk' is never read as a line id. */
  @Post('bulk')
  @Permissions(buildPermissionKey('LineSourcing', 'update'))
  bulk(@Body() dto: BulkSourcingDto, @Req() request: any) {
    return this.service.bulk(dto, request?.user?.email || 'system');
  }

  @Put('lines/:lineId')
  @Permissions(buildPermissionKey('LineSourcing', 'update'))
  update(@Param('lineId') lineId: string, @Body() dto: UpdateSourcingDto, @Req() request: any) {
    return this.service.update(lineId, dto, request?.user?.email || 'system');
  }
}

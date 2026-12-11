import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { ConsignmentService } from './consignment.service';
import { CreateConsignmentDto, ReturnConsignmentDto, SellConsignmentDto } from './dto/consignment.dto';
import { ConsignmentAnalyticsQueryDto } from './dto/consignment-analytics-query.dto';
import { ConsignmentQueryDto } from './dto/consignment-query.dto';

@ApiBearerAuth()
@ApiTags('consignments')
@Controller('consignments')
export class ConsignmentController {
  constructor(private readonly service: ConsignmentService) {}

  @Post()
  @Permissions(buildPermissionKey('Consignment', 'create'))
  create(@Body() dto: CreateConsignmentDto, @Req() request: any) {
    return this.service.create(dto, request?.user?.email || 'system');
  }

  @Get()
  @Permissions(buildPermissionKey('Consignment', 'read'))
  findAll(@Query() query: ConsignmentQueryDto) {
    return this.service.findAll(query);
  }

  // Declared before ":id" so the literal path is not read as a consignment id.
  @Get('stats')
  @Permissions(buildPermissionKey('Consignment', 'read'))
  stats() {
    return this.service.stats();
  }

  @Get('activity')
  @Permissions(buildPermissionKey('Consignment', 'read'))
  activity(
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('storeId') storeId?: string,
  ) {
    return this.service.activity(from, to, storeId);
  }

  @Get('analytics')
  @Permissions(buildPermissionKey('Consignment', 'read'))
  analytics(@Query() query: ConsignmentAnalyticsQueryDto) {
    return this.service.analytics(query);
  }

  @Get(':id')
  @Permissions(buildPermissionKey('Consignment', 'read'))
  findOne(@Param('id') id: string) { return this.service.findOne(id); }

  // Creates an order, so it needs the right to do that as well as to change a pickup. Money taken with it needs the right to record payments.
  @Post(':id/sell')
  @Permissions(buildPermissionKey('Consignment', 'update'), buildPermissionKey('Order', 'create'))
  sell(@Param('id') id: string, @Body() dto: SellConsignmentDto, @Req() request: any) {
    const canPay = (request?.user?.permissions ?? []).includes(buildPermissionKey('OrderPayment', 'create'));
    return this.service.sell(id, dto, request?.user?.email || 'system', canPay);
  }

  // Pairs back unsold; with no lines, the whole pickup is called off.
  @Post(':id/return')
  @Permissions(buildPermissionKey('Consignment', 'update'))
  returnPairs(@Param('id') id: string, @Body() dto: ReturnConsignmentDto, @Req() request: any) {
    return this.service.returnPairs(id, dto, request?.user?.email || 'system');
  }

  @Patch(':id/write-off')
  @Permissions(buildPermissionKey('Consignment', 'update'))
  writeOff(@Param('id') id: string, @Body() body: { reason: string }, @Req() request: any) {
    return this.service.writeOff(id, body?.reason || 'Not returned', request?.user?.email || 'system');
  }
}

import { Controller, Get, Post, Body, Param, Patch, Delete, Query, Req } from '@nestjs/common';
import { CustomerService } from './customer.service';
import { CustomerAnalyticsService } from './customer-analytics.service';
import { CustomerAnalyticsQueryDto } from './dto/customer-analytics-query.dto';
import { CreateCustomerDto } from './dto/create-customer.dto';
import { UpdateCustomerDto } from './dto/update-customer.dto';
import { SetCustomerPortalAccessDto } from '../customer-portal/dto/customer-portal.dto';
import { CustomerQueryDto } from './dto/customer-query.dto';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';

@ApiBearerAuth()
@ApiTags('customers')
@Controller('customers')
export class CustomerController {
  constructor(private readonly service: CustomerService, private readonly analyticsService: CustomerAnalyticsService) {}

  @Post()
  @Permissions(buildPermissionKey('Customer', 'create'))
  create(@Body() dto: CreateCustomerDto) {
    return this.service.create(dto);
  }

  @Get()
  @Permissions(buildPermissionKey('Customer', 'read'))
  findAll(@Query() query: CustomerQueryDto) {
    return this.service.findAll(query);
  }

  /** The till's customer box: one field for a name, a mobile number (any format) or an email. Before ':id'. */
  @Get('lookup')
  @Permissions(buildPermissionKey('Customer', 'read'))
  lookup(@Query('q') q?: string, @Query('limit') limit?: string) {
    return this.service.lookup(q ?? '', limit ? Number(limit) : 8);
  }

  // Before ':id', or "stats" would be read as a customer id.
  @Get('stats')
  @Permissions(buildPermissionKey('Customer', 'read'))
  stats() {
    return this.service.stats();
  }

  @Get(':id')
  @Permissions(buildPermissionKey('Customer', 'read'))
  findOne(@Param('id') id: string) {
    return this.service.findOne(id);
  }

  /** What they have bought, over all time or a chosen period. Needs the right to see orders; profit also the right to see the books. */
  @Get(':id/analytics')
  @Permissions(buildPermissionKey('Customer', 'read'), buildPermissionKey('Order', 'read'))
  analytics(@Param('id') id: string, @Query() query: CustomerAnalyticsQueryDto, @Req() request: any) {
    const withMargin = (request?.user?.permissions ?? []).includes(buildPermissionKey('JournalEntry', 'read'));
    return this.analyticsService.analytics(id, query, { withMargin });
  }

  @Patch(':id')
  @Permissions(buildPermissionKey('Customer', 'update'))
  update(@Param('id') id: string, @Body() dto: UpdateCustomerDto) {
    return this.service.update(id, dto);
  }

  /** Issues or resets this customer's portal password, and enables access. */
  @Post(':id/portal-password')
  @Permissions(buildPermissionKey('Customer', 'update'))
  setPortalPassword(@Param('id') id: string, @Body() dto: SetCustomerPortalAccessDto) {
    return this.service.setPortalPassword(id, dto.password);
  }

  @Patch(':id/portal-access')
  @Permissions(buildPermissionKey('Customer', 'update'))
  setPortalEnabled(@Param('id') id: string, @Body() body: { enabled: boolean }) {
    return this.service.setPortalEnabled(id, Boolean(body?.enabled));
  }

  @Delete(':id')
  @Permissions(buildPermissionKey('Customer', 'delete'))
  remove(@Param('id') id: string) {
    return this.service.remove(id);
  }
}

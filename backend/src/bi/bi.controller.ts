import { Controller, Get, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { BiExplorerQueryDto, BiQueryDto } from './bi.dto';
import { BiService } from './bi.service';

@ApiBearerAuth()
@ApiTags('bi')
@Controller('bi')
export class BiController {
  constructor(private readonly service: BiService) {}

  private perms(request: any): string[] {
    return request?.user?.permissions ?? [];
  }

  private hasFinancials(request: any) {
    return this.perms(request).includes(buildPermissionKey('JournalEntry', 'read'));
  }

  @Get('options')
  @Permissions(buildPermissionKey('Order', 'read'))
  options() {
    return this.service.options();
  }

  @Get('executive')
  @Permissions(buildPermissionKey('Order', 'read'))
  executive(@Query() query: BiQueryDto, @Req() request: any) {
    return this.service.executive(query, this.hasFinancials(request));
  }

  @Get('customers')
  @Permissions(buildPermissionKey('Customer', 'read'), buildPermissionKey('Order', 'read'))
  customers(@Query() query: BiQueryDto) {
    return this.service.customers(query);
  }

  @Get('merchandising')
  @Permissions(buildPermissionKey('Product', 'read'), buildPermissionKey('Order', 'read'))
  merchandising(@Query() query: BiQueryDto, @Req() request: any) {
    return this.service.merchandising(query, this.hasFinancials(request));
  }

  @Get('operations')
  @Permissions(buildPermissionKey('Order', 'read'))
  operations(@Query() query: BiQueryDto, @Req() request: any) {
    const perms = this.perms(request);
    return this.service.operations(
      query,
      perms.includes(buildPermissionKey('JournalEntry', 'read')),
      perms.includes(buildPermissionKey('Consignment', 'read')),
    );
  }

  @Get('explorer')
  @Permissions(buildPermissionKey('Order', 'read'))
  explorer(@Query() query: BiExplorerQueryDto, @Req() request: any) {
    return this.service.explorer(query, this.hasFinancials(request));
  }

  @Get('forecast')
  @Permissions(buildPermissionKey('Order', 'read'), buildPermissionKey('StockLevel', 'read'))
  forecast(@Query() query: BiQueryDto) {
    return this.service.forecast(query);
  }
}

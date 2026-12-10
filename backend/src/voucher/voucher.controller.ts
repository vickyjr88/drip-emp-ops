import { Body, Controller, Get, Param, Patch } from '@nestjs/common';
import { ApiBearerAuth, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { VoucherService } from './voucher.service';

export class UpdateVoucherDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  showOnSite?: boolean;
}

// Voucher codes sit with the offers: whoever may see or change offers may see or switch off a code. Using one needs only to take an order.
@ApiBearerAuth()
@ApiTags('vouchers')
@Controller('vouchers')
export class VoucherController {
  constructor(private readonly service: VoucherService) {}

  @Get()
  @Permissions(buildPermissionKey('Offer', 'read'))
  findAll() {
    return this.service.findAll();
  }

  @Patch(':id')
  @Permissions(buildPermissionKey('Offer', 'update'))
  update(@Param('id') id: string, @Body() dto: UpdateVoucherDto) {
    return this.service.update(id, dto);
  }
}

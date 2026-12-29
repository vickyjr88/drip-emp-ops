import { Body, Controller, Get, Param, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { InventoryService } from './inventory.service';
import { AdjustStockDto, RecordMovementDto, SetReorderLevelDto, StockValueQueryDto } from './dto/stock.dto';
import { StockMovementQueryDto } from './dto/stock-movement-query.dto';

@ApiBearerAuth()
@ApiTags('inventory')
@Controller('inventory')
export class InventoryController {
  constructor(private readonly service: InventoryService) {}

  @Get('levels')
  @Permissions(buildPermissionKey('StockLevel', 'read'))
  levels(
    @Query('storeId') storeId?: string,
    @Query('variantId') variantId?: string,
    @Query('lowOnly') lowOnly?: string,
  ) {
    return this.service.levels({ storeId, variantId, lowOnly });
  }

  @Get('movements')
  @Permissions(buildPermissionKey('StockMovement', 'read'))
  movements(@Query() query: StockMovementQueryDto) {
    return this.service.movements(query);
  }

  @Post('movements')
  @Permissions(buildPermissionKey('StockMovement', 'create'))
  record(@Body() dto: RecordMovementDto, @Req() request: any) {
    return this.service.record(dto, request?.user?.email || 'system');
  }

  /** Sold-but-unrecorded, arrivals, restocks and count corrections. Never a sale: no order, no revenue, no ledger. */
  @Post('adjustments')
  @Permissions(buildPermissionKey('StockMovement', 'create'))
  adjust(@Body() dto: AdjustStockDto, @Req() request: any) {
    return this.service.adjust(dto, request?.user?.email || 'system');
  }

  /** What the stock in each shop is worth, now or at the end of an earlier day. */
  @Get('value')
  @Permissions(buildPermissionKey('StockLevel', 'read'))
  value(@Query() query: StockValueQueryDto) {
    return this.service.value(query);
  }

  @Patch('levels/:variantId/:storeId/reorder')
  @Permissions(buildPermissionKey('StockLevel', 'update'))
  setReorder(
    @Param('variantId') variantId: string,
    @Param('storeId') storeId: string,
    @Body() dto: SetReorderLevelDto,
  ) {
    return this.service.setReorderLevel(variantId, storeId, dto.reorderAt);
  }
}

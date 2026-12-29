import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsEnum, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, MaxLength, Min } from 'class-validator';
import { StockAdjustmentReason, StockMovementType } from '@prisma/client';

export class RecordMovementDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  storeId!: string;

  @ApiProperty({ enum: StockMovementType })
  @IsEnum(StockMovementType)
  type!: StockMovementType;

  @ApiProperty({
    description:
      'Always positive. The type decides the direction, so a sale of two is quantity 2 with type SALE.',
  })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional({ description: 'Order number, delivery note, or similar.' })
  @IsOptional()
  @IsString()
  reference?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ description: 'The order behind a sale or return.' })
  @IsOptional()
  @IsString()
  orderId?: string;

  @ApiPropertyOptional({ description: 'What one unit cost, for a PURCHASE. Defaults to the variant cost.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitCostKes?: number;
}

export class AdjustStockDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  storeId!: string;

  @ApiProperty({ enum: StockAdjustmentReason })
  @IsEnum(StockAdjustmentReason)
  reason!: StockAdjustmentReason;

  @ApiPropertyOptional({ description: 'How many to add or remove. Always positive. Not for a count correction.' })
  @IsOptional()
  @IsInt()
  @Min(1)
  quantity?: number;

  @ApiPropertyOptional({ description: 'For COUNT_CORRECTION: the quantity physically counted.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  countedQuantity?: number;

  @ApiPropertyOptional({ enum: ['in', 'out'], description: 'For OTHER only.' })
  @IsOptional()
  @IsIn(['in', 'out'])
  direction?: 'in' | 'out';

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(120)
  reference?: string;

  @ApiPropertyOptional({ description: 'What one unit cost, for a new arrival or restock. Defaults to the variant cost.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitCostKes?: number;
}

export class StockValueQueryDto {
  @ApiPropertyOptional({ description: 'A day, e.g. 2026-12-01: value as at the end of it. Omit for now.' })
  @IsOptional()
  @IsDateString()
  asOf?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  storeId?: string;
}

export class SetReorderLevelDto {
  @ApiProperty()
  @IsInt()
  @Min(0)
  reorderAt!: number;
}

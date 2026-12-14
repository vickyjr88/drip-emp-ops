import { ApiPropertyOptional } from '@nestjs/swagger';
import { PriceTier } from '@prisma/client';
import { IsEnum, IsIn, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import type { ExplorerDimension, ExplorerMetric } from './bi.metrics';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const EXPLORER_METRICS: ExplorerMetric[] = [
  'revenue',
  'grossProfit',
  'orders',
  'units',
  'aov',
  'discounts',
  'unpaid',
];

export const EXPLORER_DIMENSIONS: ExplorerDimension[] = [
  'day',
  'week',
  'month',
  'store',
  'channel',
  'priceTier',
  'line',
  'category',
  'brand',
  'paymentMethod',
  'staff',
  'source',
];

export class BiQueryDto {
  @ApiPropertyOptional({ description: 'First day (Nairobi), YYYY-MM-DD. Defaults to 30 days ago.' })
  @IsOptional()
  @Matches(DAY, { message: 'from must be a day, as YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ description: 'Last day (Nairobi), inclusive. Defaults to today.' })
  @IsOptional()
  @Matches(DAY, { message: 'to must be a day, as YYYY-MM-DD' })
  to?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  storeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  channel?: string;

  @IsOptional()
  @IsEnum(PriceTier)
  priceTier?: PriceTier;
}

export class BiExplorerQueryDto extends BiQueryDto {
  @ApiPropertyOptional({ enum: EXPLORER_METRICS })
  @IsOptional()
  @IsIn(EXPLORER_METRICS)
  metric?: ExplorerMetric;

  @ApiPropertyOptional({ enum: EXPLORER_DIMENSIONS })
  @IsOptional()
  @IsIn(EXPLORER_DIMENSIONS)
  dimension?: ExplorerDimension;
}

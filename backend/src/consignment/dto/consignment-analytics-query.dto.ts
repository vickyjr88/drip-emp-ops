import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';

export class ConsignmentAnalyticsQueryDto {
  @ApiPropertyOptional({ description: 'Pickups taken from this shop day (Nairobi).' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  from?: string;

  @ApiPropertyOptional({ description: 'Pickups taken up to and including this shop day.' })
  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  to?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  storeId?: string;

  @ApiPropertyOptional({ enum: ['RESELLER', 'WHOLESALE'] })
  @IsOptional()
  @IsIn(['RESELLER', 'WHOLESALE'])
  priceTier?: 'RESELLER' | 'WHOLESALE';
}

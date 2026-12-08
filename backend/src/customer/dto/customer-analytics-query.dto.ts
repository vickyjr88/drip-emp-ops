import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsOptional, Matches } from 'class-validator';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class CustomerAnalyticsQueryDto {
  @ApiPropertyOptional({ enum: ['all', 'day', 'week', 'month', 'range'], description: 'Defaults to all time, or to a range when days are given.' })
  @IsOptional() @IsIn(['all', 'day', 'week', 'month', 'range'])
  period?: 'all' | 'day' | 'week' | 'month' | 'range';

  @ApiPropertyOptional({ description: 'First day (Nairobi), YYYY-MM-DD.' })
  @IsOptional() @Matches(DAY, { message: 'from must be a day, as YYYY-MM-DD' })
  from?: string;

  @ApiPropertyOptional({ description: 'Last day (Nairobi), inclusive.' })
  @IsOptional() @Matches(DAY, { message: 'to must be a day, as YYYY-MM-DD' })
  to?: string;
}

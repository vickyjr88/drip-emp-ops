import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { ExpenseCategory } from '@prisma/client';
import { IsEnum, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min } from 'class-validator';
import { PagedQueryDto } from '../../common/dto/paged-query.dto';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export class CreateExpenseDto {
  @ApiProperty({ example: '2026-12-12', description: 'The day the money was spent (Nairobi). Not in the future.' })
  @Matches(DAY, { message: 'Choose the date.' })
  spentOn!: string;

  @ApiProperty({ enum: ExpenseCategory })
  @IsEnum(ExpenseCategory, { message: 'Choose a category.' })
  category!: ExpenseCategory;

  @ApiProperty({ example: 1500 })
  @IsNumber({ maxDecimalPlaces: 2 }, { message: 'Enter the amount in KES.' })
  @Min(1, { message: 'The amount must be at least KES 1.' })
  @Max(10_000_000, { message: 'That amount looks too big. Check the zeros.' })
  amountKes!: number;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MaxLength(200, { message: 'Keep the note under 200 characters.' })
  note?: string;

  @ApiPropertyOptional({ description: 'The bank or M-Pesa account it was paid from. Left out with pettyCashBoxId: the main cash and bank account.' })
  @IsOptional()
  @IsString()
  bankAccountId?: string | null;

  @ApiPropertyOptional({ description: 'The petty cash box it was paid from, instead of a bank account.' })
  @IsOptional()
  @IsString()
  pettyCashBoxId?: string | null;

  @ApiPropertyOptional({ description: 'The shop it was for. Left out: the petty cash box\'s shop, if it has one.' })
  @IsOptional()
  @IsString()
  storeId?: string | null;
}

export class UpdateExpenseDto extends PartialType(CreateExpenseDto) {}

export class ExpenseSummaryQueryDto {
  @ApiPropertyOptional({ description: 'First day, YYYY-MM-DD. Defaults to the Monday seven weeks before this one.' })
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional({ description: 'Last day, inclusive. Defaults to today.' })
  @IsOptional()
  @Matches(DAY)
  to?: string;
}

export class ExpenseQueryDto extends PagedQueryDto {
  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DAY)
  from?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @Matches(DAY)
  to?: string;

  @ApiPropertyOptional({ enum: ExpenseCategory })
  @IsOptional()
  @IsEnum(ExpenseCategory)
  category?: ExpenseCategory;
}

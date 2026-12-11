import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize, IsArray, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional,
  IsString, Matches, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { PriceTier } from '@prisma/client';

export class ConsignmentLineDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional({
    description: "Agreed price per pair. Defaults to the reseller's tier price.",
  })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitPrice?: number;
}

export class CreateConsignmentDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  customerId!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  storeId!: string;

  @ApiPropertyOptional({ enum: PriceTier, description: "Defaults to the reseller's tier." })
  @IsOptional()
  @IsEnum(PriceTier)
  priceTier?: PriceTier;

  @ApiPropertyOptional({ description: 'YYYY-MM-DD or a date-time. Defaults to three days from pickup.' })
  @IsOptional()
  @IsString()
  dueDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;

  @ApiProperty({ type: [ConsignmentLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ConsignmentLineDto)
  lines!: ConsignmentLineDto[];
}

export class SellLineDto {
  @ApiProperty({ description: 'The consignment line being reported on.' })
  @IsString()
  @IsNotEmpty()
  lineId!: string;

  @ApiPropertyOptional({ description: 'How many of these the reseller sold: they become an order.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  sold?: number;

  @ApiPropertyOptional({ description: 'How many came back unsold. The rest stay with the reseller.' })
  @IsOptional()
  @IsInt()
  @Min(0)
  returned?: number;

  @ApiPropertyOptional({ description: 'Price per pair sold, if it differs from the one agreed at pickup.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitPrice?: number;
}

export class SalePaymentDto {
  @ApiProperty()
  @IsNumber()
  @Min(0)
  amount!: number;

  @ApiPropertyOptional({ example: 'MPESA' })
  @IsOptional()
  @Matches(/^(MPESA|CASH|CARD|BANK_TRANSFER)$/)
  method?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(100)
  reference?: string;
}

export class SellConsignmentDto {
  @ApiPropertyOptional({ type: [SellLineDto], description: 'Left out: everything still out was sold.' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => SellLineDto)
  lines?: SellLineDto[];

  @ApiPropertyOptional({ type: SalePaymentDto, description: 'Money taken for the pairs sold. Left out: the order is unpaid.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => SalePaymentDto)
  payment?: SalePaymentDto;
}

export class ReturnLineDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  lineId!: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  quantity!: number;
}

export class ReturnConsignmentDto {
  @ApiPropertyOptional({ type: [ReturnLineDto], description: 'Left out: everything still out came back.' })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => ReturnLineDto)
  lines?: ReturnLineDto[];

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;
}

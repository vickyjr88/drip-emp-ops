import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEnum, IsIn, IsInt, IsNumber, IsOptional, IsString, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { SupplierKind } from '@prisma/client';

export class SourcingQueryDto {
  @ApiPropertyOptional({ enum: ['open', 'needs-source', 'not-delivered', 'unpaid', 'with-customer', 'all'] })
  @IsOptional()
  @IsIn(['open', 'needs-source', 'not-delivered', 'unpaid', 'with-customer', 'all'])
  status?: string;

  @ApiPropertyOptional() @IsOptional() @IsString() search?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() supplierId?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(0) skip?: number;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) take?: number;
}

export class NewSupplierDto {
  @ApiProperty() @IsString() @MaxLength(120) name!: string;
  @ApiPropertyOptional({ enum: SupplierKind }) @IsOptional() @IsEnum(SupplierKind) kind?: SupplierKind;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(30) phone?: string;
}

export class UpdateSourcingDto {
  @ApiPropertyOptional({ description: 'An existing shop or supplier.' }) @IsOptional() @IsString() supplierId?: string;

  @ApiPropertyOptional({ type: NewSupplierDto, description: 'Or a new one by name (reused if the name exists).' })
  @IsOptional() @ValidateNested() @Type(() => NewSupplierDto) newSupplier?: NewSupplierDto;

  @ApiPropertyOptional({ description: 'What the whole line cost from them. Null clears it.' })
  @IsOptional() @IsNumber() @Min(0) costKes?: number | null;

  @ApiPropertyOptional({ description: 'Or the cost of one pair; multiplied by the quantity.' })
  @IsOptional() @IsNumber() @Min(0) unitCostKes?: number;

  @ApiPropertyOptional() @IsOptional() @IsBoolean() delivered?: boolean;

  @ApiPropertyOptional({ description: "'full', 'none', or the total amount paid so far." })
  @IsOptional() paid?: 'full' | 'none' | number;

  @ApiPropertyOptional({ description: 'The customer has it.' }) @IsOptional() @IsBoolean() handedOver?: boolean;

  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) notes?: string;
}

export class BulkSourcingDto extends UpdateSourcingDto {
  @ApiProperty({ type: [String] })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @IsString({ each: true })
  lineIds!: string[];
}

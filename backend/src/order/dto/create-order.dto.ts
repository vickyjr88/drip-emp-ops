import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize, IsArray, IsEmail, IsEnum, IsInt, IsNotEmpty, IsNumber, IsOptional,
  IsString, Min, ValidateNested, MaxLength, IsIn
} from 'class-validator';
import { OrderLineFulfillmentStatus, OrderLineFulfillmentType, OrderStatus, PriceTier } from '@prisma/client';

export class CreateOrderLineDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional({ description: "Defaults to the variant's current price." })
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitPrice?: number;

  @ApiPropertyOptional({ description: 'Amount off this line, not a percentage.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discount?: number;

  @ApiPropertyOptional({
    enum: OrderLineFulfillmentType,
    default: 'STOCK',
    description: 'STOCK reserves from the shop floor. SUPPLIER_ORDER is charged the same but sourced from the supplier afterwards, so it does not touch stock.',
  })
  @IsOptional()
  @IsEnum(OrderLineFulfillmentType)
  fulfillmentType?: OrderLineFulfillmentType;
}

export class CreateOrderDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  storeId!: string;

  @ApiPropertyOptional({ description: 'Existing customer. Omit for a walk-in.' })
  @IsOptional()
  @IsString()
  customerId?: string;

  @ApiPropertyOptional({
    enum: PriceTier,
    description: 'Which price list to use. A walk-in is RETAIL; a shop buying outright is RESELLER or WHOLESALE.',
  })
  @IsOptional()
  @IsEnum(PriceTier)
  priceTier?: PriceTier;

  @ApiPropertyOptional({ example: 'IN_STORE', description: 'IN_STORE, WHATSAPP, INSTAGRAM, WEBSITE.' })
  @IsOptional()
  @IsString()
  channel?: string;

  @ApiPropertyOptional({ description: 'For a walk-in with no customer record.' })
  @IsOptional()
  @IsString()
  customerName?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  customerPhone?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  customerEmail?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  shippingAddress?: string;

  @ApiPropertyOptional({ description: 'Order-level discount, applied after line totals.' })
  @IsOptional()
  @IsNumber()
  @Min(0)
  discount?: number;

  @ApiPropertyOptional({ description: 'A discount voucher code, e.g. JAMHURI500. The server works out what it is worth.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  voucherCode?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsNumber()
  @Min(0)
  shipping?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ description: 'The code from the WhatsApp message ("WA-7K3QX"), linking this sale to the website visit that started it.' })
  @IsOptional()
  @IsString()
  @MaxLength(20)
  whatsappOrderCode?: string;

  @ApiProperty({ type: [CreateOrderLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderLineDto)
  lines!: CreateOrderLineDto[];
}

export class UpdateOrderStatusDto {
  @ApiProperty({ enum: OrderStatus })
  @IsEnum(OrderStatus)
  status!: OrderStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string;

  @ApiPropertyOptional({ description: 'Why the order is being cancelled or refunded.' })
  @IsOptional()
  @IsString()
  @MaxLength(300)
  reason?: string;

  @ApiPropertyOptional({ enum: ['MPESA', 'CASH', 'CARD', 'BANK_TRANSFER'], description: 'Marking Paid: how the balance was collected. MPESA (the till) if left out.' })
  @IsOptional()
  @IsIn(['MPESA', 'CASH', 'CARD', 'BANK_TRANSFER'])
  paymentMethod?: string;
}

export class UpdateOrderLineFulfillmentDto {
  @ApiProperty({ enum: OrderLineFulfillmentStatus })
  @IsEnum(OrderLineFulfillmentStatus)
  status!: OrderLineFulfillmentStatus;

  @ApiPropertyOptional({
    description: 'The supplier invoice this line was actually bought in against, once ORDERED_FROM_SUPPLIER or later. Drives cost-of-goods for this line instead of the variant\'s default cost.',
  })
  @IsOptional()
  @IsString()
  supplierInvoiceId?: string;
}

export class RecordOrderPaymentDto {
  @ApiProperty()
  @IsNumber()
  @Min(0.01)
  amount!: number;

  @ApiProperty({ example: 'MPESA', description: 'MPESA, CASH, CARD, BANK_TRANSFER.' })
  @IsString()
  @IsNotEmpty()
  method!: string;

  @ApiPropertyOptional({ description: 'M-Pesa code, slip number, or similar.' })
  @IsOptional()
  @IsString()
  reference?: string;
}

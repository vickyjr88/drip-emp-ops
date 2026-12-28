import { GA_CLIENT_ID_PATTERN, GA_SESSION_ID_PATTERN, ORDER_CODE_PATTERN } from '../../whatsapp-order/whatsapp-order-code';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsEmail, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';
import { CartLeadSource } from '@prisma/client';
import { IsValidPhoneNumber } from '../../common/phone.util';

export class CartLeadLineDto {
  // Optional: a line for a customer-typed size with no matching variant
  // ("My size isn't listed") has neither a real variantId nor a SKU to
  // report -- there is nothing in the catalogue it corresponds to yet. Every
  // other line (the overwhelming majority) still sends both.
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() variantId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @IsNotEmpty() sku?: string;
  @ApiProperty() @IsString() @IsNotEmpty() name!: string;
  @ApiProperty() @IsString() @IsNotEmpty() size!: string;
  @ApiProperty({ example: 1 }) @IsInt() @Min(1) quantity!: number;
  @ApiProperty() @IsInt() @Min(0) priceKes!: number;
  @ApiPropertyOptional({ description: "True for a customer-typed size with no matching variant." })
  @IsOptional() isCustomSize?: boolean;
}

/**
 * Recorded from the storefront cart, either when a shopper takes the WhatsApp
 * route instead of paying online, or by a periodic sync so a cart that is
 * left with contact details filled in can be flagged abandoned later.
 *
 * Always requires a name, phone or email -- a cart with no way to reach the
 * shopper is not a lead, just browsing, and is not worth a row.
 */
export class RecordCartLeadDto {
  @ApiProperty({ enum: CartLeadSource })
  @IsIn(['WHATSAPP_ORDER', 'ABANDONED_CART'])
  source!: CartLeadSource;

  @ApiProperty({ type: [CartLeadLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CartLeadLineDto)
  lines!: CartLeadLineDto[];

  @ApiPropertyOptional() @IsOptional() @IsString() customerName?: string;
  @ApiPropertyOptional({ example: '+254727206415' })
  @IsOptional() @IsValidPhoneNumber() customerPhone?: string;
  @ApiPropertyOptional() @IsOptional() @IsEmail() customerEmail?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() shippingAddress?: string;

  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) shipping?: number;

  /** The WhatsApp message actually sent. Omitted for an abandoned-cart sync. */
  @ApiPropertyOptional() @IsOptional() @IsString() message?: string;

  @ApiPropertyOptional({
    description: "The referring reseller's public code, captured from a shared link -- same field checkout accepts, so a WhatsApp sale attributes the same way an online one does once staff convert it.",
  })
  @IsOptional() @IsString() referralCode?: string;

  @ApiPropertyOptional({ description: 'A paid-marketing campaign code, captured from a shared link. Mutually exclusive with referralCode in practice.' })
  @IsOptional() @IsString() campaignCode?: string;

  @ApiPropertyOptional({ description: 'The browsing session (see StorefrontEvent).' })
  @IsOptional() @IsString() @Matches(/^[A-Za-z0-9]{12,40}$/) sessionId?: string;
}

/**
 * Recorded the moment a shopper taps any WhatsApp link on the storefront --
 * the floating chat button, "ask about sizes", or the cart's WhatsApp
 * checkout button -- regardless of whether they go on to type their name
 * into anything. Most of this shop's actual sales close in that chat, not
 * at online checkout, so this is what makes a campaign or reseller link's
 * real reach visible instead of just its online-checkout slice.
 */
export class RecordWhatsAppClickDto {
  @ApiProperty({ description: 'Which button was tapped, e.g. "product-page", "cart", "float".' })
  @IsString() @IsNotEmpty() source!: string;

  @ApiPropertyOptional() @IsOptional() @IsString() referralCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() campaignCode?: string;

  /** The order code written into the message ("WA-7K3QX"), on an "Order on WhatsApp" tap. Stored with the GA ids below. */
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(ORDER_CODE_PATTERN) orderCode?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(GA_CLIENT_ID_PATTERN) gaClientId?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(GA_SESSION_ID_PATTERN) gaSessionId?: string;
  /** The GA4 event's items; cleaned and cut to size on the server (sanitiseOrderCodeItems). */
  @ApiPropertyOptional() @IsOptional() @IsArray() @ArrayMaxSize(20) items?: unknown[];
  @ApiPropertyOptional() @IsOptional() @IsNumber() @Min(0) @Max(10_000_000) valueKes?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) productSlug?: string;
}

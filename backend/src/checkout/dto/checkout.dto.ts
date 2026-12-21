import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize, IsArray, IsEmail, IsInt, IsNotEmpty, IsOptional, IsString, Matches, Min, MinLength, ValidateNested, MaxLength,
} from 'class-validator';
import { IsValidPhoneNumber } from '../../common/phone.util';

export class CheckoutLineDto {
  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @ApiProperty({ example: 1 })
  @IsInt()
  @Min(1)
  quantity!: number;

  @ApiPropertyOptional({
    description: 'A personalised shirt: the token of the design saved in the design center. The print fee is added by the server, never taken from the request.',
  })
  @IsOptional()
  @IsString()
  designToken?: string;
}

export class CheckoutDto {
  @ApiProperty({ type: [CheckoutLineDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => CheckoutLineDto)
  lines!: CheckoutLineDto[];

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  firstName!: string;

  @ApiProperty()
  @IsString()
  @IsNotEmpty()
  lastName!: string;

  @ApiPropertyOptional({
    description: 'Optional. A shopper may check out with a phone number alone; an email, when given, is used for the receipt and the account, and is added to the customer record.',
  })
  // A blank box in the form arrives as "", which is "no email" rather than an invalid one.
  @Transform(({ value }) => (typeof value === 'string' && value.trim() === '' ? undefined : value))
  @IsOptional()
  @IsEmail()
  email?: string;

  @ApiProperty({ example: '+254113206481' })
  @IsValidPhoneNumber()
  phone!: string;

  @ApiPropertyOptional({
    description: 'Where to deliver. Omit for collection at a shop.',
  })
  @IsOptional()
  @IsString()
  shippingAddress?: string;

  @ApiPropertyOptional({
    description: 'Sets a password so the buyer can sign in and see their orders. Optional: buying should not require an account.',
  })
  @IsOptional()
  @IsString()
  @MinLength(8)
  password?: string;

  @ApiPropertyOptional({ description: 'A discount voucher code. What it is worth comes from the server, never from the request.' })
  @IsOptional()
  @IsString()
  @MaxLength(40)
  voucherCode?: string;

  @ApiPropertyOptional({ description: 'Which shop fulfils this. Defaults to the first active store.' })
  @IsOptional()
  @IsString()
  storeId?: string;

  @ApiPropertyOptional({
    description: "The referring reseller's public code, captured from a shared link. Ignored if unknown or if it would attribute the order to the person placing it.",
  })
  @IsOptional()
  @IsString()
  referralCode?: string;

  @ApiPropertyOptional({
    description: 'A paid-marketing campaign code, captured from a shared link (?camp=). Mutually exclusive with referralCode in practice -- attribution is last-click-wins across both, so the client only ever sends whichever was clicked most recently.',
  })
  @IsOptional()
  @IsString()
  campaignCode?: string;

  @ApiPropertyOptional({ description: 'The browsing session (see StorefrontEvent): how an order is traced back to the visit and ad that brought the shopper.' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Za-z0-9]{12,40}$/)
  sessionId?: string;

  @ApiPropertyOptional({ description: "The shopper's Google Analytics client id, from the _ga cookie (\"123456789.1700000000\"). The server's GA4 purchase is sent under it." })
  @IsOptional()
  @IsString()
  @Matches(/^\d{1,20}\.\d{1,20}$/)
  gaClientId?: string;
}

export class CustomerSignupDto {
  @ApiProperty() @IsString() @IsNotEmpty() firstName!: string;
  @ApiProperty() @IsString() @IsNotEmpty() lastName!: string;
  @ApiProperty() @IsEmail() email!: string;
  @ApiProperty({ example: '+254113206481' }) @IsValidPhoneNumber() phone!: string;

  @ApiProperty({ minLength: 8 })
  @IsString()
  @MinLength(8)
  password!: string;
}

export class CheckVoucherDto {
  @ApiProperty({ example: 'JAMHURI500' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  code!: string;
}

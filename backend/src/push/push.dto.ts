import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, MaxLength, ValidateIf } from 'class-validator';
import { BODY_MAX, TITLE_MAX } from './push-rules';

export class RegisterPushDeviceDto {
  @ApiProperty({ description: 'The Firebase Cloud Messaging registration token' })
  @IsString()
  @Length(20, 4096)
  token!: string;

  @ApiPropertyOptional({ enum: ['ANDROID', 'IOS'] })
  @IsOptional()
  @IsIn(['ANDROID', 'IOS'])
  platform?: 'ANDROID' | 'IOS';

  @ApiPropertyOptional({ example: '1.0.1' })
  @IsOptional()
  @IsString()
  @MaxLength(32)
  appVersion?: string;

  /**
   * Accepted for older builds and ignored: the customer link comes from the Bearer session only, so nobody can claim someone else's
   * order updates by sending their email.
   */
  @ApiPropertyOptional({ description: 'Ignored; the signed-in customer is taken from the Bearer token' })
  @IsOptional()
  @IsString()
  @MaxLength(254)
  email?: string;
}

export class PushContentDto {
  @ApiProperty({ example: 'New Jordan 4s just landed' })
  @IsString()
  @Length(1, TITLE_MAX)
  title!: string;

  @ApiProperty({ example: 'Sizes 40 to 45, while they last.' })
  @IsString()
  @Length(1, BODY_MAX)
  body!: string;

  @ApiPropertyOptional({ example: 'https://media.dripemporium.store/jordan-4.jpg' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  imageUrl?: string;

  @ApiPropertyOptional({ example: 'https://dripemporium.store/shop/collection/jordan-4' })
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  link?: string;
}

export class SendPushDto extends PushContentDto {
  @ApiProperty({ example: 'all', description: '"all" or a segment key from GET /push/audiences' })
  @IsString()
  @MaxLength(40)
  audience!: string;
}

export class UpdatePushSettingsDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  orderUpdates?: boolean;

  @ApiPropertyOptional({ description: 'Whose phones get test pushes; empty for OWNER_EMAIL', nullable: true })
  @IsOptional()
  @ValidateIf((_, v) => v !== null && v !== '')
  @IsEmail()
  testEmail?: string | null;
}

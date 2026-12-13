import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsEmail, IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { PagedQueryDto } from '../../common/dto/paged-query.dto';
import { OUTREACH_KINDS, type OutreachKind } from '../whatsapp-outreach.kinds';

export class SendOutreachDto {
  @ApiProperty({ enum: OUTREACH_KINDS })
  @IsIn(OUTREACH_KINDS)
  kind!: OutreachKind;

  @ApiProperty({ type: [String], description: 'Customers to message, at most 50 per call.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  customerIds!: string[];

  @ApiPropertyOptional({ description: 'Send even to a customer who already received this message.' })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class SendContactOutreachDto {
  @ApiProperty({ enum: OUTREACH_KINDS })
  @IsIn(OUTREACH_KINDS)
  kind!: OutreachKind;

  @ApiProperty({ type: [String], description: 'Subscribed WhatsApp contacts to message, at most 50 per call.' })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @IsString({ each: true })
  contactIds!: string[];

  @ApiPropertyOptional({ description: 'Send even to a contact who already received this message.' })
  @IsOptional()
  @IsBoolean()
  force?: boolean;
}

export class OutreachRecipientsQueryDto extends PagedQueryDto {
  @ApiPropertyOptional({ enum: OUTREACH_KINDS })
  @IsOptional()
  @IsIn(OUTREACH_KINDS)
  kind?: OutreachKind;
}

export class OutreachUnsentQueryDto {
  @ApiProperty({ enum: OUTREACH_KINDS })
  @IsIn(OUTREACH_KINDS)
  kind!: OutreachKind;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;
}

export class OutreachAnalyticsQueryDto {
  @ApiPropertyOptional({ description: 'One message kind (including the automatic ones such as REVIEW_REQUEST), or ALL. Default ALL.' })
  @IsOptional()
  @IsString()
  @Matches(/^[A-Z_]{1,40}$/)
  kind?: string;

  @ApiPropertyOptional({ description: 'Today (1), the last 7 or 30 days, or all. Default 7.' })
  @IsOptional()
  @IsIn(['1', '7', '30', '90', 'all'])
  days?: string;
}

/** What a Mautic campaign's "Send a webhook" step posts: which message, and which contact (by email). */
export class OutreachHookDto {
  @ApiProperty({ enum: OUTREACH_KINDS })
  @IsIn(OUTREACH_KINDS)
  kind!: OutreachKind;

  @ApiProperty()
  @IsEmail()
  email!: string;
}

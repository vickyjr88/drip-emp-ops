import { Body, Controller, Get, Param, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/decorators/public.decorator';
import { Permissions } from '../auth/decorators/permissions.decorator';
import { buildPermissionKey } from '../auth/permissions/permission.util';
import { OptionalCustomerAuthGuard } from '../customer-portal/optional-customer-auth.guard';
import { RateLimiter } from '../kits/kit-rate-limit';
import { PushService } from './push.service';
import { PushContentDto, RegisterPushDeviceDto, SendPushDto, UpdatePushSettingsDto } from './push.dto';

const clientIp = (request: any) =>
  String(request.headers['cf-connecting-ip'] || request.headers['x-forwarded-for'] || request.ip || 'unknown').split(',')[0].trim();

@ApiTags('push')
@Controller('push')
export class PushController {
  /** The app registers on start, on sign-in and sign-out, and when its token changes: a handful an hour per phone at most. */
  private readonly registrations = new RateLimiter(30, 10 * 60 * 1000);

  constructor(private readonly service: PushService) {}

  /** Called by the app. Public; a customer Bearer token, when sent and valid, links the device to that customer. */
  @Public()
  @UseGuards(OptionalCustomerAuthGuard)
  @Post('devices')
  register(@Body() dto: RegisterPushDeviceDto, @Req() request: any) {
    this.registrations.check(clientIp(request));
    const customer = request.user && request.user.id && request.user.email ? { id: request.user.id, email: request.user.email } : null;
    return this.service.register(dto, customer);
  }

  @ApiBearerAuth()
  @Get('settings')
  @Permissions(buildPermissionKey('PushCampaign', 'read'))
  settings() {
    return this.service.getSettings();
  }

  /** The order-updates switch lives on the Notifications page, with the other alert settings. */
  @ApiBearerAuth()
  @Put('settings')
  @Permissions(buildPermissionKey('PushSetting', 'update'))
  updateSettings(@Body() dto: UpdatePushSettingsDto, @Req() request: any) {
    return this.service.updateSettings(dto, request?.user?.email ?? 'unknown');
  }

  @ApiBearerAuth()
  @Get('audiences')
  @Permissions(buildPermissionKey('PushCampaign', 'read'))
  audiences() {
    return this.service.audiences();
  }

  @ApiBearerAuth()
  @Get('history')
  @Permissions(buildPermissionKey('PushCampaign', 'read'))
  async history(@Query('limit') limit?: string) {
    const [items, orderUpdates] = await Promise.all([this.service.history(limit ? Number(limit) : 50), this.service.orderUpdatesSince(7)]);
    return { items, orderUpdates };
  }

  /** Whether this exact content has a confirmed test, so the page can show the group send as unlocked. */
  @ApiBearerAuth()
  @Post('unlock-status')
  @Permissions(buildPermissionKey('PushCampaign', 'read'))
  async unlockStatus(@Body() dto: PushContentDto) {
    const test = await this.service.unlockingTest(dto);
    return { unlocked: Boolean(test), testId: test?.id ?? null, confirmedAt: test?.confirmedAt ?? null };
  }

  @ApiBearerAuth()
  @Post('test')
  @Permissions(buildPermissionKey('PushCampaign', 'create'))
  test(@Body() dto: PushContentDto, @Req() request: any) {
    return this.service.sendTest(dto, request?.user?.email ?? 'unknown');
  }

  @ApiBearerAuth()
  @Post('test/:id/confirm')
  @Permissions(buildPermissionKey('PushCampaign', 'create'))
  confirm(@Param('id') id: string, @Req() request: any) {
    return this.service.confirmTest(id, request?.user?.email ?? 'unknown');
  }

  @ApiBearerAuth()
  @Post('send')
  @Permissions(buildPermissionKey('PushCampaign', 'create'))
  send(@Body() dto: SendPushDto, @Req() request: any) {
    return this.service.sendGroup(dto, dto.audience, request?.user?.email ?? 'unknown');
  }
}

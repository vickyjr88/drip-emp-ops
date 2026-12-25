import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PushKind, PushPlatform } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { storefrontOrigin } from '../common/storefront-origin';
import { FcmService } from './fcm.service';
import { PUSH_SEGMENTS, PushSegmentKey, isSegmentKey, segmentWhere } from './push-segments';
import { PushContent, contentHash, contentProblems, normaliseContent, orderUpdateMessage, testUnlocks } from './push-rules';

export type RegisterInput = { token: string; platform?: 'ANDROID' | 'IOS'; appVersion?: string | null };
export type SessionCustomer = { id: string; email: string } | null | undefined;

const DEFAULT_TEST_EMAIL = () => (process.env.OWNER_EMAIL || '').trim().toLowerCase() || null;

/**
 * App push notifications (docs/PUSH-NOTIFICATIONS.md): devices registering, group sends from the portal, and order updates to the
 * customer who placed the order. A push never fails the thing that caused it: errors are logged and kept on the PushCampaign row.
 */
@Injectable()
export class PushService {
  private readonly logger = new Logger(PushService.name);

  constructor(private readonly prisma: PrismaService, private readonly fcm: FcmService) {}

  // --- devices ------------------------------------------------------------------

  /**
   * Records an install's token. The customer link comes only from the session the app sent (a valid customer token), so nobody can
   * attach their phone to someone else's orders by typing an email. A registration without a session unlinks the device: the app
   * re-registers on sign-out.
   */
  async register(input: RegisterInput, customer: SessionCustomer) {
    const token = input.token.trim();
    const platform = input.platform === 'IOS' ? PushPlatform.IOS : PushPlatform.ANDROID;
    const data = {
      platform,
      appVersion: input.appVersion?.trim().slice(0, 32) || null,
      customerId: customer?.id ?? null,
      email: customer?.email?.trim().toLowerCase() || null,
      active: true,
      failureReason: null,
      lastSeenAt: new Date(),
    };
    await this.prisma.pushDevice.upsert({ where: { token }, create: { token, ...data }, update: data });
    return { ok: true, linked: Boolean(customer?.id) };
  }

  // --- settings -----------------------------------------------------------------

  async getSettings() {
    const row = await this.prisma.pushSetting.findUnique({ where: { id: 'singleton' } });
    const testEmail = row?.testEmail || DEFAULT_TEST_EMAIL();
    const [devices, signedIn, testDevices] = await Promise.all([
      this.prisma.pushDevice.count({ where: { active: true } }),
      this.prisma.pushDevice.count({ where: { active: true, customerId: { not: null } } }),
      testEmail ? this.prisma.pushDevice.count({ where: { active: true, email: testEmail } }) : Promise.resolve(0),
    ]);
    return {
      orderUpdates: row?.orderUpdates ?? true,
      testEmail,
      testEmailIsDefault: !row?.testEmail,
      testDevices,
      devices,
      signedIn,
      configured: this.fcm.isConfigured,
      configurationProblem: this.fcm.configurationProblem,
    };
  }

  async updateSettings(patch: { orderUpdates?: boolean; testEmail?: string | null }, updatedBy: string) {
    const testEmail = patch.testEmail === undefined ? undefined : patch.testEmail?.trim().toLowerCase() || null;
    await this.prisma.pushSetting.upsert({
      where: { id: 'singleton' },
      create: { orderUpdates: patch.orderUpdates ?? true, testEmail: testEmail ?? null, updatedBy },
      update: { ...(patch.orderUpdates === undefined ? {} : { orderUpdates: patch.orderUpdates }), ...(testEmail === undefined ? {} : { testEmail }), updatedBy },
    });
    return this.getSettings();
  }

  // --- audiences ----------------------------------------------------------------

  async audiences() {
    const counts = await Promise.all(PUSH_SEGMENTS.map((s) => this.prisma.pushDevice.count({ where: segmentWhere(s.key) })));
    return PUSH_SEGMENTS.map((s, i) => ({ ...s, devices: counts[i] }));
  }

  // --- tests and group sends ------------------------------------------------------

  /** Sends the message to every active phone signed in with the test email (the owner's, unless changed). */
  async sendTest(content: PushContent, actor: string) {
    this.assertContent(content);
    const { testEmail } = await this.getSettings();
    if (!testEmail) throw new BadRequestException('No test email: set OWNER_EMAIL on the server or a test email on this page.');
    const devices = await this.prisma.pushDevice.findMany({ where: { active: true, email: testEmail }, select: { token: true } });
    if (!devices.length) {
      throw new BadRequestException(`No phone is signed in to the app as ${testEmail}. Sign in to the Drip Emporium app with that email, then try again.`);
    }
    return this.deliverToTokens(PushKind.TEST, 'test', devices.map((d) => d.token), content, actor);
  }

  /** The person who sent a test says it arrived on their phone. Only then can the same content go to a group. */
  async confirmTest(id: string, actor: string) {
    const test = await this.prisma.pushCampaign.findUnique({ where: { id } });
    if (!test || test.kind !== PushKind.TEST) throw new NotFoundException('No such test push.');
    if (test.sent < 1) throw new BadRequestException('That test did not reach any phone, so it cannot be confirmed.');
    return this.prisma.pushCampaign.update({ where: { id }, data: { confirmedAt: test.confirmedAt ?? new Date(), confirmedBy: test.confirmedBy ?? actor } });
  }

  /** The newest confirmed test of exactly this content, if it still unlocks a group send. */
  async unlockingTest(content: PushContent) {
    const test = await this.prisma.pushCampaign.findFirst({
      where: { kind: PushKind.TEST, contentHash: contentHash(content), confirmedAt: { not: null }, sent: { gt: 0 } },
      orderBy: { createdAt: 'desc' },
    });
    return testUnlocks(test) ? test : null;
  }

  async sendGroup(content: PushContent, audience: string, actor: string) {
    this.assertContent(content);
    if (!isSegmentKey(audience)) throw new BadRequestException('Pick who to send to.');
    if (!(await this.unlockingTest(content))) {
      throw new ForbiddenException('Send this exact message as a test first, and confirm it arrived on the phone, before sending it to a group.');
    }
    if (audience === 'all') return this.deliverToAll(content, actor);
    const devices = await this.prisma.pushDevice.findMany({ where: segmentWhere(audience as PushSegmentKey), select: { token: true } });
    if (!devices.length) throw new BadRequestException('Nobody is in that group yet.');
    return this.deliverToTokens(PushKind.BROADCAST, audience, devices.map((d) => d.token), content, actor);
  }

  async history(limit = 50) {
    return this.prisma.pushCampaign.findMany({
      where: { kind: { in: [PushKind.TEST, PushKind.BROADCAST] } },
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 200),
    });
  }

  async orderUpdatesSince(days = 7) {
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.pushCampaign.aggregate({ where: { kind: PushKind.ORDER, createdAt: { gte: since } }, _count: true, _sum: { sent: true } });
    return { pushes: rows._count, phones: rows._sum.sent ?? 0 };
  }

  // --- order updates -------------------------------------------------------------

  /**
   * Tells the customer their order moved on, on every phone signed in to their account. Called after the status change is saved and
   * never awaited by it; a failure is logged, not thrown.
   */
  async notifyOrderStatus(order: { orderNumber: string; customerId: string | null; status: string }) {
    try {
      if (!order.customerId) return;
      const message = orderUpdateMessage(order.status, order.orderNumber);
      if (!message) return;
      const setting = await this.prisma.pushSetting.findUnique({ where: { id: 'singleton' } });
      if (setting && !setting.orderUpdates) return;
      const devices = await this.prisma.pushDevice.findMany({ where: { active: true, customerId: order.customerId }, select: { token: true } });
      if (!devices.length) return;
      const content = { ...message, link: `${storefrontOrigin()}/account` };
      await this.deliverToTokens(PushKind.ORDER, `order:${order.orderNumber}`, devices.map((d) => d.token), content, 'system', {
        type: 'order',
        orderNumber: order.orderNumber,
        status: order.status,
      });
    } catch (error) {
      this.logger.warn(`Order push for ${order.orderNumber} failed: ${(error as Error).message}`);
    }
  }

  // --- delivery ------------------------------------------------------------------

  private assertContent(content: PushContent) {
    const problems = contentProblems(content);
    if (problems.length) throw new BadRequestException(problems.join(' '));
  }

  private async deliverToAll(content: PushContent, actor: string) {
    const c = normaliseContent(content);
    const targeted = await this.prisma.pushDevice.count({ where: { active: true } });
    const result = await this.fcm.sendToAll(c);
    return this.prisma.pushCampaign.create({
      data: {
        kind: PushKind.BROADCAST, audience: 'all', ...c, contentHash: contentHash(c), targeted,
        sent: result.ok ? targeted : 0, failed: result.ok ? 0 : targeted, error: result.error ?? null, createdBy: actor,
      },
    });
  }

  private async deliverToTokens(kind: PushKind, audience: string, tokens: string[], content: PushContent, actor: string, data?: Record<string, string>) {
    const c = normaliseContent(content);
    const { results, error } = await this.fcm.sendToTokens(tokens, c, data);
    const dead = results.filter((r) => r.dead);
    if (dead.length) {
      await this.prisma.pushDevice.updateMany({ where: { token: { in: dead.map((d) => d.token) } }, data: { active: false, failureReason: dead[0].error ?? 'not registered' } });
    }
    const sent = results.filter((r) => r.ok).length;
    const failed = results.length - sent;
    const firstError = error ?? results.find((r) => !r.ok)?.error ?? null;
    return this.prisma.pushCampaign.create({
      data: { kind, audience, ...c, contentHash: contentHash(c), targeted: tokens.length, sent, failed, error: failed ? firstError : null, createdBy: actor },
    });
  }
}

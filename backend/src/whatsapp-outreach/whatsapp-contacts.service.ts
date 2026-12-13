import { Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../daily-report/whatsapp.service';
import { paginate } from '../common/pagination.util';
import { OwnerNotificationService } from '../email-log/owner-notification.service';
import {
  InboundMessage, DeliveryStatus, NOTICE_TEXT, RESUBSCRIBED_TEXT, STOPPED_TEXT, SEQUENCE,
  NOTICE_RETRY_HOURS, NOTICE_WINDOW_HOURS, SHOP_SIDE_ERRORS, classifyKeyword, pickDelivery, sequenceDelaysHours,
} from './whatsapp-subscription';

const HOUR_MS = 3_600_000;

/** Switch for the whole automatic subscription. Off, nobody new is subscribed or messaged; STOP and START still work. */
export const autoSubscribeEnabled = () => (process.env.WHATSAPP_AUTO_SUBSCRIBE || 'true') !== 'false';

/**
 * People who message the shop's WhatsApp number (usually from an ad). The first time someone writes, they are told they will
 * receive updates and that STOP opts out, then put through the onboarding messages (WhatsappSequenceService). STOP removes
 * them at once and for good: nothing the shop sends reaches that number again until they reply START.
 *
 * Not subscribed, only recorded: resellers, wholesalers and suppliers, who write to the shop for other reasons.
 */
@Injectable()
export class WhatsappContactsService {
  private readonly logger = new Logger(WhatsappContactsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsAppService,
    @Optional() private readonly owner?: OwnerNotificationService,
  ) {}

  /** A reseller, a wholesaler or a supplier: someone who writes to the shop for business, not a shopper to market to. */
  private async isTradeNumber(phone: string): Promise<boolean> {
    const last9 = phone.slice(-9);
    const [customer, supplier] = await Promise.all([
      this.prisma.customer.findFirst({ where: { phone: { contains: last9 }, priceTier: { not: 'RETAIL' } }, select: { id: true } }),
      this.prisma.supplier.findFirst({ where: { phone: { contains: last9 } }, select: { id: true } }),
    ]);
    return Boolean(customer || supplier);
  }

  /** Sends the notice once. The claim is atomic, so Meta delivering the same webhook twice (it does) cannot send it twice. */
  private async sendNotice(contactId: string, phone: string, now = new Date()): Promise<boolean> {
    const claimed = await this.prisma.whatsappContact.updateMany({ where: { id: contactId, noticeSentAt: null }, data: { noticeSentAt: now, noticeTriedAt: now } });
    if (claimed.count !== 1) return false;
    const sent = await this.whatsapp.sendText(phone, NOTICE_TEXT);
    if (!sent.delivered) {
      // Not told, so not subscribed in practice: the sequence waits for a notice. retryNotices tries again hourly while WhatsApp
      // still allows a free-form reply, and the next message they send tries again too.
      await this.prisma.whatsappContact.update({ where: { id: contactId }, data: { noticeSentAt: null } });
      this.logger.warn(`Could not send the subscription notice to ${phone}: ${sent.error}`);
      return false;
    }
    // A notice that went out late must not be followed at once by an onboarding message that fell due while it was failing.
    const firstAt = new Date(now.getTime() + sequenceDelaysHours()[0] * HOUR_MS);
    await this.prisma.whatsappContact.updateMany({ where: { id: contactId, nextStep: 0, nextStepAt: { lt: firstAt } }, data: { nextStepAt: firstAt } });
    return true;
  }

  /**
   * Sends the notice again to people it failed for, at most hourly each, while their last message is under 23 hours old: after 24
   * WhatsApp refuses a free-form text, and the notice can then only go when they write again. Claimed per person first, so the
   * two backend slots never both send it.
   */
  async retryNotices(now = new Date()): Promise<{ tried: number; sent: number }> {
    const due = await this.prisma.whatsappContact.findMany({
      where: {
        subscribed: true,
        noticeSentAt: null,
        lastMessageAt: { gt: new Date(now.getTime() - NOTICE_WINDOW_HOURS * HOUR_MS) },
        OR: [{ noticeTriedAt: null }, { noticeTriedAt: { lte: new Date(now.getTime() - NOTICE_RETRY_HOURS * HOUR_MS) } }],
      },
      orderBy: { lastMessageAt: 'asc' },
      select: { id: true, phone: true, noticeTriedAt: true },
      take: 25,
    });
    let tried = 0;
    let sent = 0;
    for (const contact of due) {
      const claimed = await this.prisma.whatsappContact.updateMany({ where: { id: contact.id, noticeSentAt: null, noticeTriedAt: contact.noticeTriedAt }, data: { noticeTriedAt: now } });
      if (claimed.count !== 1) continue;
      tried += 1;
      if (await this.sendNotice(contact.id, contact.phone, now)) sent += 1;
    }
    return { tried, sent };
  }

  /**
   * Puts people the sequence stopped for (five failures, or no due date left while a message is still owed) back in line, so they
   * get their next message at the next check. One person, or everyone stopped. Returns how many.
   */
  async requeue(id?: string, now = new Date()): Promise<{ requeued: number }> {
    const out = await this.prisma.whatsappContact.updateMany({
      where: { ...(id ? { id } : {}), subscribed: true, noticeSentAt: { not: null }, nextStep: { lt: SEQUENCE.length }, nextStepAt: null },
      data: { failures: 0, nextStepAt: now },
    });
    return { requeued: out.count };
  }

  /** What to do with one message someone sent the shop. */
  async handleMessage(message: InboundMessage) {
    const phone = message.from;
    // The shop's people hear that a customer wrote, whatever else is done with the message (including STOP).
    void this.owner?.notifyWhatsAppMessage({
      id: message.id, from: phone, name: message.name, text: message.text, type: message.type, adHeadline: message.referral?.headline, at: message.timestamp ?? new Date(),
    });
    const keyword = classifyKeyword(message.text);
    const now = new Date();
    const existing = await this.prisma.whatsappContact.findUnique({ where: { phone } });
    const delays = sequenceDelaysHours();

    if (keyword === 'STOP') {
      await this.prisma.whatsappContact.upsert({
        where: { phone },
        create: { phone, name: message.name, subscribed: false, unsubscribedReason: 'STOP', unsubscribedAt: now, nextStepAt: null, lastMessageAt: now },
        update: { subscribed: false, unsubscribedReason: 'STOP', unsubscribedAt: now, nextStepAt: null, lastMessageAt: now },
      });
      await this.whatsapp.sendText(phone, STOPPED_TEXT);
      return 'STOPPED';
    }

    if (keyword === 'START') {
      if (existing?.unsubscribedReason === 'TRADE') return 'IGNORED';
      if (!autoSubscribeEnabled()) return 'IGNORED';
      const step = existing?.nextStep ?? 0;
      await this.prisma.whatsappContact.upsert({
        where: { phone },
        create: { phone, name: message.name, subscribed: true, nextStepAt: new Date(now.getTime() + delays[0] * HOUR_MS), lastMessageAt: now },
        update: { subscribed: true, unsubscribedReason: null, unsubscribedAt: null, failures: 0, lastMessageAt: now, nextStepAt: step < SEQUENCE.length ? new Date(now.getTime() + delays[Math.min(step, delays.length - 1)] * HOUR_MS) : null },
      });
      await this.whatsapp.sendText(phone, RESUBSCRIBED_TEXT);
      return 'RESUBSCRIBED';
    }

    if (!existing) {
      if (!autoSubscribeEnabled()) return 'IGNORED';
      const trade = await this.isTradeNumber(phone);
      const created = await this.prisma.whatsappContact.create({
        data: {
          phone, name: message.name,
          adSourceId: message.referral?.sourceId, adHeadline: message.referral?.headline, adClickId: message.referral?.clickId,
          subscribed: !trade, unsubscribedReason: trade ? 'TRADE' : null, unsubscribedAt: trade ? now : null,
          nextStepAt: trade ? null : new Date(now.getTime() + delays[0] * HOUR_MS),
          firstMessageAt: message.timestamp ?? now, lastMessageAt: now,
        },
      });
      if (!trade) await this.sendNotice(created.id, phone);
      return trade ? 'RECORDED_TRADE' : 'SUBSCRIBED';
    }

    await this.prisma.whatsappContact.update({
      where: { id: existing.id },
      data: {
        lastMessageAt: now,
        ...(existing.name ? {} : { name: message.name }),
        ...(!existing.adSourceId && message.referral ? { adSourceId: message.referral.sourceId, adHeadline: message.referral.headline, adClickId: message.referral.clickId } : {}),
      },
    });
    // A contact whose notice never went out (the send failed) is told on the next message, inside the window it opens.
    if (existing.subscribed && !existing.noticeSentAt && autoSubscribeEnabled()) await this.sendNotice(existing.id, phone);
    return 'SEEN';
  }

  /** Records what Meta says happened to a message we sent, and keeps the freshest state on the row it belongs to. */
  async recordStatus(status: DeliveryStatus) {
    await this.prisma.whatsappMessageStatus
      .upsert({
        where: { messageId_status: { messageId: status.id, status: status.status } },
        create: { messageId: status.id, recipient: status.recipient, status: status.status, errorCode: status.errorCode, errorTitle: status.errorTitle, occurredAt: status.timestamp ?? new Date() },
        update: {},
      })
      .catch((error) => this.logger.warn(`Could not record status ${status.status} for ${status.id}: ${error.message}`));

    for (const model of ['dailyReportRun', 'whatsappOutreach'] as const) {
      const delegate: any = (this.prisma as any)[model];
      const row = await delegate.findFirst({ where: { messageId: status.id }, select: { id: true, delivery: true, ...(model === 'whatsappOutreach' ? { contactId: true, kind: true } : {}) } });
      if (!row) continue;
      const next = pickDelivery(row.delivery, status.status);
      await delegate.update({
        where: { id: row.id },
        data: { delivery: next, deliveryError: next === 'failed' ? [status.errorCode, status.errorTitle].filter(Boolean).join(': ').slice(0, 500) || null : null },
      });
      if (model === 'whatsappOutreach' && next === 'failed' && row.delivery !== 'failed' && row.contactId) {
        await this.reopenStep(row.contactId, row.kind, status.errorCode);
      }
    }
  }

  /**
   * The sequence moves on as soon as WhatsApp accepts a message, but acceptance is not arrival: the failure report comes later.
   * When one of the onboarding messages is reported failed, the person goes back to that step so they are not left without it.
   * A failure that is the account's fault (payment, a lock) is retried in six hours without counting against them; any other
   * is retried in a day and counts, so a number that is not on WhatsApp is given up on after five.
   */
  async reopenStep(contactId: string, kind: string, errorCode: string | null) {
    const index = SEQUENCE.indexOf(kind as (typeof SEQUENCE)[number]);
    if (index < 0) return;
    const contact = await this.prisma.whatsappContact.findUnique({ where: { id: contactId } });
    // Only the step they were just moved past: if they have moved further on, that message is not what is owed.
    if (!contact || !contact.subscribed || contact.nextStep !== index + 1) return;
    const accountLevel = Boolean(errorCode && SHOP_SIDE_ERRORS.has(errorCode));
    const failures = accountLevel ? contact.failures : contact.failures + 1;
    await this.prisma.whatsappContact.update({
      where: { id: contactId },
      data: {
        nextStep: index,
        failures,
        nextStepAt: failures >= 5 ? null : new Date(Date.now() + (accountLevel ? 6 : 24) * HOUR_MS),
      },
    });
  }

  async stats() {
    const now = new Date();
    const owed = { subscribed: true, nextStep: { lt: SEQUENCE.length } };
    const [subscribed, stopped, trade, waiting, finished, inMautic, mauticFailing, stuck, notToldRetrying, notToldWaiting] = await Promise.all([
      this.prisma.whatsappContact.count({ where: { subscribed: true } }),
      this.prisma.whatsappContact.count({ where: { unsubscribedReason: 'STOP' } }),
      this.prisma.whatsappContact.count({ where: { unsubscribedReason: 'TRADE' } }),
      // Still getting messages means told, owed a message and with a date for it: not stopped, not waiting for the notice.
      this.prisma.whatsappContact.count({ where: { ...owed, noticeSentAt: { not: null }, nextStepAt: { not: null } } }),
      this.prisma.whatsappContact.count({ where: { subscribed: true, nextStep: { gte: SEQUENCE.length } } }),
      this.prisma.whatsappContact.count({ where: { mauticContactId: { not: null } } }),
      this.prisma.whatsappContact.count({ where: { mauticError: { not: null } } }),
      // Owed a message but with nothing due: the sequence stopped for them (five failures, or an unusable number).
      this.prisma.whatsappContact.count({ where: { ...owed, noticeSentAt: { not: null }, nextStepAt: null } }),
      // Never told: still inside WhatsApp's 24 h reply window (retried hourly), or past it (told when they next write).
      this.prisma.whatsappContact.count({ where: { subscribed: true, noticeSentAt: null, lastMessageAt: { gt: new Date(now.getTime() - NOTICE_WINDOW_HOURS * HOUR_MS) } } }),
      this.prisma.whatsappContact.count({ where: { subscribed: true, noticeSentAt: null, lastMessageAt: { lte: new Date(now.getTime() - NOTICE_WINDOW_HOURS * HOUR_MS) } } }),
    ]);
    return {
      subscribed, stopped, trade, inSequence: waiting, finished, inMautic, mauticFailing, autoSubscribe: autoSubscribeEnabled(),
      stuck, notToldRetrying, notToldWaiting,
    };
  }

  list(query: { skip?: number; take?: number; search?: string }) {
    const where: Prisma.WhatsappContactWhereInput = query.search?.trim()
      ? { OR: [{ phone: { contains: query.search.replace(/\D/g, '') || query.search } }, { name: { contains: query.search.trim(), mode: 'insensitive' } }] }
      : {};
    return paginate(
      (args) => this.prisma.whatsappContact.findMany({ where, orderBy: { lastMessageAt: 'desc' }, ...args }),
      () => this.prisma.whatsappContact.count({ where }),
      query.skip,
      query.take,
    );
  }

  /** Staff unsubscribing someone who asked another way (a call, a visit). Same effect as the STOP reply, without a message to them. */
  async unsubscribe(id: string) {
    return this.prisma.whatsappContact.update({
      where: { id },
      data: { subscribed: false, unsubscribedReason: 'STOP', unsubscribedAt: new Date(), nextStepAt: null },
    });
  }
}

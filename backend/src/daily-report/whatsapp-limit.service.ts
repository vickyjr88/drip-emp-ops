import { Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from './whatsapp.service';
import { countPeople, effectiveLimit, MessagingLimit, remaining, windowStart } from './whatsapp-limit';

/** Meta's tier changes rarely (after days of good quality, or verification): ask at most hourly, and retry a failed read sooner. */
const FRESH_MS = 60 * 60 * 1000;
const RETRY_MS = 5 * 60 * 1000;

export type LimitStatus = MessagingLimit & { used: number; remaining: number; windowStart: string };

/**
 * One place that knows how many more people the shop may start a WhatsApp conversation with right now, shared by every sender
 * of templates (outreach batches, the onboarding sequence, review requests, cart follow-ups). See whatsapp-limit.ts for the rules.
 *
 * "Used" is every different person who was sent a template that Meta accepted in the last 24 hours: marketing and follow-ups
 * (WhatsappOutreach), the owner's daily report (DailyReportRun) and staff alerts sent as a template (AdminAlert). A message Meta
 * later reports as failed is still counted, and so is someone who wrote to the shop first: that can only make the count higher
 * than Meta's, so a send never goes over the real limit. On 1 Jan 2027 it counted about 195 where WhatsApp Manager showed 165.
 */
@Injectable()
export class WhatsappLimitService {
  private cached: { tier: string | null; at: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly whatsapp?: WhatsAppService,
  ) {}

  /** The limit in force, from Meta's tier (cached), else WHATSAPP_MESSAGING_LIMIT (default 250). */
  async limit(now: Date = new Date()): Promise<MessagingLimit> {
    const age = this.cached ? now.getTime() - this.cached.at : Infinity;
    const stale = !this.cached || age > (this.cached.tier ? FRESH_MS : RETRY_MS);
    if (stale && typeof this.whatsapp?.messagingLimitTier === 'function') this.cached = { tier: await this.whatsapp.messagingLimitTier(), at: now.getTime() };
    return effectiveLimit(this.cached?.tier ?? null);
  }

  /** Different people sent a template Meta accepted in the 24 hours before `now`. */
  async used(now: Date = new Date()): Promise<number> {
    const since = windowStart(now);
    const [outreach, reports, alerts] = await Promise.all([
      this.prisma.whatsappOutreach.findMany({ where: { status: 'SENT', createdAt: { gt: since, lte: now } }, select: { phone: true } }),
      this.prisma.dailyReportRun.findMany({ where: { channel: 'WHATSAPP', status: 'SENT', createdAt: { gt: since, lte: now } }, select: { recipient: true } }),
      this.prisma.adminAlert.findMany({ where: { createdAt: { gt: since, lte: now } }, select: { results: true } }),
    ]);
    const alertPhones = alerts.flatMap((a) => {
      const entries = (a.results as { whatsapp?: { to?: string; status?: string; how?: string }[] } | null)?.whatsapp ?? [];
      return entries.filter((e) => e?.status === 'SENT' && e?.how === 'TEMPLATE').map((e) => e.to ?? null);
    });
    return countPeople([...outreach.map((o) => o.phone), ...reports.map((r) => r.recipient), ...alertPhones]);
  }

  /** The limit, what the last 24 hours used, and how many more may go now while keeping `reserve` back for another sender. */
  async status(now: Date = new Date(), reserve = 0): Promise<LimitStatus> {
    const [limit, used] = await Promise.all([this.limit(now), this.used(now)]);
    return { ...limit, used, remaining: remaining(limit.limit, used, reserve), windowStart: windowStart(now).toISOString() };
  }

  /** How many more may go now (see status). */
  async allowance(now: Date = new Date(), reserve = 0): Promise<number> {
    return (await this.status(now, reserve)).remaining;
  }
}

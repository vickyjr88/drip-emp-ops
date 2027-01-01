import { BadRequestException, Injectable, Logger, Optional } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { WhatsappLimitService } from '../daily-report/whatsapp-limit.service';
import { followUpReserve } from '../daily-report/whatsapp-limit';
import { PrismaService } from '../prisma/prisma.service';
import { WhatsAppService } from '../daily-report/whatsapp.service';
import { PageContentService } from '../page-content/page-content.service';
import { containsAny, paginate, searchOr } from '../common/pagination.util';
import {
  DEFAULT_APP_URL,
  KIND_LABELS,
  NAME_ONLY_KINDS,
  OFFER_VOUCHER,
  isCampaign,
  OUTREACH_KINDS,
  safeUrl,
  templateFor,
  templateParams,
  hasVariables,
  needsLink,
  type OutreachKind,
} from './whatsapp-outreach.kinds';
import { inSendWindow, startOfNairobiDay } from './whatsapp-subscription';
import {
  ATTRIBUTION_DAYS, type AnalyticsMessage, type AnalyticsOrder, byDay, bySender, failureReasons, funnel, medianMinutesToRead, recentAttributed, voucherUse,
} from './whatsapp-outreach.analytics';

export type OutreachResult = {
  customerId: string;
  name: string;
  phone: string | null;
  outcome: 'SENT' | 'FAILED' | 'SKIPPED';
  detail?: string;
};

/** One message to one subscribed WhatsApp contact (someone who messaged the shop), as reported back to the screen. */
export type ContactOutreachResult = { contactId: string; name: string; phone: string | null; outcome: 'SENT' | 'FAILED' | 'SKIPPED'; detail?: string };

const MAX_UNSENT_IDS = 1000;
/** A short pause between sends keeps a batch well inside the API's rate limits and its request time bounded. */
const PAUSE_MS = 150;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Manual WhatsApp outreach: staff pick customers and one of three approved templates, and this sends it through the
 * Cloud API. A customer who already received a given message is skipped unless the caller forces it.
 */
/**
 * A message counts as received when WhatsApp accepted it and has not reported that it failed. Accepted is not arrived: Meta
 * accepts a message and later reports it undeliverable (a number not on WhatsApp, an account payment problem). Counting those
 * as received would mean the person is never sent it again, however many times the cause is fixed. A message with no report
 * yet counts as received, so it is not sent twice while the report is still on its way.
 */
export const RECEIVED: Prisma.WhatsappOutreachWhereInput = { status: 'SENT', OR: [{ delivery: null }, { delivery: { not: 'failed' } }] };

/**
 * Meta delivery failures where sending the same message to the same number again does not help: 131026 (the number cannot
 * receive it, usually not on WhatsApp) and 131049 (Meta held back a marketing message to that person). In Dec 2026 the
 * Christmas offer was resent up to eight times to such numbers, each send accepted and paid for, none delivered. These
 * numbers are left out of "everyone who has not had it" and skipped in a batch unless staff force it.
 */
export const NO_RESEND_CODES = ['131026', '131049'] as const;
export const UNDELIVERABLE: Prisma.WhatsappOutreachWhereInput = {
  status: 'SENT',
  delivery: 'failed',
  OR: NO_RESEND_CODES.map((code) => ({ deliveryError: { startsWith: code } })),
};
/** Received, or failed in a way that a resend will not fix: either way, not picked again for the same message. */
export const SETTLED: Prisma.WhatsappOutreachWhereInput = { OR: [RECEIVED, UNDELIVERABLE] };

/** The code of a no-resend failure (131026 or 131049), or null when the row counts as received. */
export function noResendCode(row: { delivery?: string | null; deliveryError?: string | null }): string | null {
  if (row.delivery !== 'failed') return null;
  return NO_RESEND_CODES.find((code) => row.deliveryError?.startsWith(code)) ?? null;
}

/** Why a settled message is not sent again, as shown in the batch results. */
export function settledDetail(code: string | null): string {
  if (code === '131026') return "Meta can't deliver to this number (131026); not resent";
  if (code === '131049') return 'Meta held it back to limit marketing to this number (131049); not resent';
  return 'Already sent';
}

/** Adds rows to a phone-or-id map of settled messages; a received row (code null) wins over a failed one. */
function addSettled(out: Map<string, string | null>, key: string | null, row: { delivery?: string | null; deliveryError?: string | null }) {
  if (!key) return;
  const code = noResendCode(row);
  if (!out.has(key) || code === null) out.set(key, code);
}

@Injectable()
export class WhatsAppOutreachService {
  private readonly logger = new Logger(WhatsAppOutreachService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly whatsapp: WhatsAppService,
    private readonly pages: PageContentService,
    @Optional() limits?: WhatsappLimitService,
  ) {
    this.limits = limits ?? new WhatsappLimitService(prisma, whatsapp);
  }

  private readonly limits: WhatsappLimitService;

  /**
   * The link each message carries. The group and review links are the ones edited under Site content > Footer. They are
   * read the way the website reads them, with the built-in defaults filling anything not yet edited: the live footer
   * shows the default links, so the messages must carry the same ones.
   */
  private async links(): Promise<Record<OutreachKind, string | null>> {
    const footer = await this.pages.findOne('footer');
    const community = ((footer.content as any)?.community ?? {}) as Record<string, unknown>;
    return {
      APP: safeUrl(process.env.APP_DOWNLOAD_URL) ?? DEFAULT_APP_URL,
      GROUP: safeUrl(community.whatsappGroupUrl),
      REVIEW: safeUrl(community.googleProfileUrl),
      // Fixed-text templates carry their own link or number inside the approved text.
      GOOGLE_REVIEW: null,
      SHOE_RANGE: null,
      LOCATION: null,
      // The offer text is complete in the template apart from the name.
      JAMHURI: null,
      CHRISTMAS: null,
      NEW_YEAR: null,
    };
  }

  /** The voucher an offer message names, and whether it can be used right now. Null for messages that are not offers. */
  private async offer(kind: OutreachKind, now = new Date()): Promise<{ code: string; endsAt: Date | null; live: boolean } | null> {
    const code = OFFER_VOUCHER[kind];
    if (!code) return null;
    const voucher = await this.prisma.voucher.findUnique({ where: { code }, select: { isActive: true, startsAt: true, endsAt: true } });
    const live = Boolean(voucher?.isActive && (!voucher.startsAt || voucher.startsAt <= now) && voucher.endsAt > now);
    return { code, endsAt: voucher?.endsAt ?? null, live };
  }

  /**
   * The rules for a marketing batch (offers and greetings): an offer goes out only while its voucher is live, and nothing goes out outside 08:00-20:00
   * Nairobi. Returns how many more template messages may be sent today under the daily cap (shared with the onboarding sequence).
   */
  private async campaignAllowance(kind: OutreachKind, now: Date = new Date()): Promise<number> {
    const offer = await this.offer(kind, now);
    if (offer && !offer.live) throw new BadRequestException(`The ${offer.code} offer is not live, so "${KIND_LABELS[kind]}" is not sent.`);
    if (!inSendWindow(now)) throw new BadRequestException('Marketing messages go out between 08:00 and 20:00 Nairobi time. Try again then.');
    // Meta's messaging limit over the last 24 hours, shared with every other template sender; cart follow-ups keep their reserve.
    return this.limits.allowance(now, followUpReserve());
  }

  private async limitStatus() {
    const reserve = followUpReserve();
    const l = await this.limits.status(new Date(), reserve);
    return {
      dailyCap: Number.isFinite(l.limit) ? l.limit : null,
      sentToday: l.used,
      capLeft: Number.isFinite(l.remaining) ? l.remaining : null,
      capReserve: reserve,
      limitTier: l.tier,
      limitSource: l.source,
    };
  }

  async status() {
    const links = await this.links();
    return {
      configured: this.whatsapp.isConfigured,
      kinds: OUTREACH_KINDS.map((kind) => ({
        kind,
        label: KIND_LABELS[kind],
        template: templateFor(kind),
        link: links[kind],
        // A fixed-text template needs nothing from the site content, so it is always ready.
        linkReady: needsLink(kind) ? Boolean(links[kind]) : true,
        fixedText: !hasVariables(kind),
        nameOnly: NAME_ONLY_KINDS.includes(kind),
      })),
      offers: Object.fromEntries(
        await Promise.all(OUTREACH_KINDS.filter((k) => OFFER_VOUCHER[k]).map(async (k) => [k, await this.offer(k)] as const)),
      ),
      sendWindowOpen: inSendWindow(new Date()),
      // Meta's messaging limit (people per rolling 24 hours) and how many it has left for a marketing batch now. The names
      // dailyCap and sentToday are kept for the screen: they now mean the limit and the people messaged in the last 24 hours.
      ...(await this.limitStatus()),
    };
  }

  /** Customers with a phone number, each with when they last received each message. */
  async recipients(query: { skip?: number; take?: number; search?: string }) {
    const where: Prisma.CustomerWhereInput = {
      isActive: true,
      phone: { not: '' },
      ...searchOr(query.search, (term) => containsAny(['firstName', 'lastName', 'email', 'phone'], term)),
    };
    const page = await paginate(
      (args) =>
        this.prisma.customer.findMany({
          where,
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          select: { id: true, firstName: true, lastName: true, email: true, phone: true, createdAt: true },
          ...args,
        }),
      () => this.prisma.customer.count({ where }),
      query.skip,
      query.take,
    );

    const sent = await this.prisma.whatsappOutreach.groupBy({
      by: ['customerId', 'kind'],
      where: { customerId: { in: page.items.map((c) => c.id) }, ...RECEIVED },
      _max: { createdAt: true },
    });
    const lastSent = new Map<string, Partial<Record<OutreachKind, Date>>>();
    for (const row of sent) {
      if (!row.customerId || !row._max.createdAt) continue;
      const entry = lastSent.get(row.customerId) ?? {};
      entry[row.kind as OutreachKind] = row._max.createdAt;
      lastSent.set(row.customerId, entry);
    }
    const blocked = await this.undeliverableBy('customerId', { customerId: { in: page.items.map((c) => c.id) } });
    return { ...page, items: page.items.map((c) => ({ ...c, sent: lastSent.get(c.id) ?? {}, undeliverable: blocked.get(c.id) ?? {} })) };
  }

  /**
   * For each record on the page, the messages that failed with a no-resend code (131026, 131049), with that code. A message
   * later received shows as received instead: the screen checks `sent` first.
   */
  private async undeliverableBy(key: 'customerId' | 'phone', where: Prisma.WhatsappOutreachWhereInput) {
    const rows = await this.prisma.whatsappOutreach.findMany({
      where: { ...where, ...UNDELIVERABLE },
      select: { customerId: true, phone: true, kind: true, delivery: true, deliveryError: true },
    });
    const out = new Map<string, Partial<Record<OutreachKind, string>>>();
    for (const row of rows) {
      const id = row[key];
      const code = noResendCode(row);
      if (!id || !code) continue;
      const entry = out.get(id) ?? {};
      entry[row.kind as OutreachKind] = code;
      out.set(id, entry);
    }
    return out;
  }

  /**
   * Every matching customer who has not yet received `kind`, so staff can message "everyone who hasn't had it". A customer
   * whose message failed with 131026 or 131049 is left out: a resend would be paid for and fail the same way.
   */
  async unsentIds(kind: OutreachKind, search?: string) {
    const where: Prisma.CustomerWhereInput = {
      isActive: true,
      phone: { not: '' },
      whatsappOutreach: { none: { kind, ...SETTLED } },
      ...searchOr(search, (term) => containsAny(['firstName', 'lastName', 'email', 'phone'], term)),
    };
    const rows = await this.prisma.customer.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      select: { id: true },
      take: MAX_UNSENT_IDS,
    });
    return { ids: rows.map((r) => r.id), capped: rows.length === MAX_UNSENT_IDS };
  }

  async send(params: { kind: OutreachKind; customerIds: string[]; force?: boolean; triggeredBy: string; now?: Date }): Promise<{ sent: number; failed: number; skipped: number; results: OutreachResult[] }> {
    if (!this.whatsapp.isConfigured) throw new BadRequestException('WhatsApp is not configured on this server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).');
    const link = (await this.links())[params.kind];
    // Offers and seasonal greetings are marketing campaigns: the window must be open and the daily cap is respected; an offer's
    // voucher must also be live.
    const isOffer = isCampaign(params.kind);
    let allowance = isOffer ? await this.campaignAllowance(params.kind, params.now) : Number.POSITIVE_INFINITY;
    if (needsLink(params.kind) && !link) {
      throw new BadRequestException(
        `There is no link for "${KIND_LABELS[params.kind]}" yet. Add it in Site content > Footer > Google reviews and WhatsApp group.`,
      );
    }
    const template = templateFor(params.kind);
    const ids = [...new Set(params.customerIds)];
    const customers = await this.prisma.customer.findMany({
      where: { id: { in: ids } },
      select: { id: true, firstName: true, lastName: true, phone: true, isActive: true, priceTier: true },
    });
    const byId = new Map(customers.map((c) => [c.id, c]));
    // Who already has it, or failed in a way a resend will not fix (131026, 131049), with the reason to show.
    const already = new Map<string, string | null>();
    if (!params.force) {
      const rows = await this.prisma.whatsappOutreach.findMany({
        where: { customerId: { in: ids }, kind: params.kind, ...SETTLED },
        select: { customerId: true, delivery: true, deliveryError: true },
      });
      for (const r of rows) addSettled(already, r.customerId, r);
    }

    const results: OutreachResult[] = [];
    for (const id of ids) {
      const customer = byId.get(id);
      if (!customer) {
        results.push({ customerId: id, name: 'Unknown customer', phone: null, outcome: 'SKIPPED', detail: 'Customer not found' });
        continue;
      }
      const name = `${customer.firstName} ${customer.lastName}`.trim();
      const phone = this.whatsapp.normalisePhone(customer.phone);
      if (!customer.isActive) {
        results.push({ customerId: id, name, phone: customer.phone, outcome: 'SKIPPED', detail: 'Customer is inactive' });
        continue;
      }
      if (!phone) {
        results.push({ customerId: id, name, phone: customer.phone, outcome: 'SKIPPED', detail: 'No usable phone number' });
        continue;
      }
      if (already.has(id)) {
        results.push({ customerId: id, name, phone, outcome: 'SKIPPED', detail: settledDetail(already.get(id) ?? null) });
        continue;
      }
      // Someone who replied STOP is not messaged by anything, including a batch picked here.
      if (await this.repliedStop(phone)) {
        results.push({ customerId: id, name, phone, outcome: 'SKIPPED', detail: 'Replied STOP' });
        continue;
      }
      if (isOffer && customer.priceTier && customer.priceTier !== 'RETAIL') {
        results.push({ customerId: id, name, phone, outcome: 'SKIPPED', detail: 'Trade customer (marketing messages are for retail)' });
        continue;
      }
      if (allowance <= 0) {
        results.push({ customerId: id, name, phone, outcome: 'SKIPPED', detail: "Today's WhatsApp limit is reached; send the rest tomorrow" });
        continue;
      }

      const outcome = await this.whatsapp.sendTemplate(phone, templateParams(params.kind, customer.firstName, link), template);
      if (outcome.delivered) allowance -= 1;
      await this.prisma.whatsappOutreach
        .create({
          data: {
            customerId: id,
            phone,
            kind: params.kind,
            template,
            status: outcome.delivered ? 'SENT' : 'FAILED',
            messageId: outcome.messageId,
            error: outcome.error?.slice(0, 500),
            triggeredBy: params.triggeredBy,
          },
        })
        .catch((error) => this.logger.warn(`Could not record outreach to ${phone}: ${error instanceof Error ? error.message : error}`));
      results.push({ customerId: id, name, phone, outcome: outcome.delivered ? 'SENT' : 'FAILED', detail: outcome.error });
      await sleep(PAUSE_MS);
    }

    const count = (outcome: OutreachResult['outcome']) => results.filter((r) => r.outcome === outcome).length;
    return { sent: count('SENT'), failed: count('FAILED'), skipped: count('SKIPPED'), results };
  }

  /**
   * One message for one Mautic contact, found by email. Only people with a customer record are messaged: the welcome
   * campaign also holds cart leads and inquirers who never signed up, and they are not part of this sequence.
   */
  async sendForContact(params: { kind: OutreachKind; email: string }): Promise<OutreachResult> {
    const customer = await this.prisma.customer.findFirst({
      where: { email: { equals: params.email.trim(), mode: 'insensitive' } },
      select: { id: true },
    });
    if (!customer) {
      return { customerId: '', name: params.email, phone: null, outcome: 'SKIPPED', detail: 'Not a customer' };
    }
    const out = await this.send({ kind: params.kind, customerIds: [customer.id], triggeredBy: 'mautic' });
    return out.results[0];
  }

  /** True when the number replied STOP (or the shop unsubscribed it on request). Applies to every message, whoever starts it. */
  async repliedStop(phone: string): Promise<boolean> {
    const digits = phone.replace(/\D/g, '');
    const row = await this.prisma.whatsappContact.findFirst({
      where: { phone: digits, subscribed: false, unsubscribedReason: 'STOP' },
      select: { id: true },
    });
    return Boolean(row);
  }

  /**
   * One message to a phone number rather than a customer: the onboarding messages for people who messaged the shop. The same
   * rules as everywhere else: nobody who replied STOP, nobody who already received this message (whoever sent it), and a
   * message with no link is not sent. Recorded in the same log.
   */
  async sendToPhone(params: { kind: OutreachKind; phone: string; name?: string | null; contactId?: string; triggeredBy: string }): Promise<{ outcome: 'SENT' | 'FAILED' | 'SKIPPED'; detail?: string; errorCode?: string }> {
    if (!this.whatsapp.isConfigured) return { outcome: 'FAILED', detail: 'WhatsApp is not configured on this server.', errorCode: 'NOT_CONFIGURED' };
    const phone = this.whatsapp.normalisePhone(params.phone);
    if (!phone) return { outcome: 'SKIPPED', detail: 'No usable phone number' };
    if (await this.repliedStop(phone)) return { outcome: 'SKIPPED', detail: 'Replied STOP' };
    if (await this.prisma.whatsappOutreach.findFirst({ where: { phone, kind: params.kind, ...RECEIVED }, select: { id: true } })) {
      return { outcome: 'SKIPPED', detail: 'Already sent' };
    }
    const link = needsLink(params.kind) ? (await this.links())[params.kind] : null;
    if (needsLink(params.kind) && !link) return { outcome: 'FAILED', detail: `There is no link for "${KIND_LABELS[params.kind]}" yet.`, errorCode: 'NO_LINK' };

    const template = templateFor(params.kind);
    const sent = await this.whatsapp.sendTemplate(phone, templateParams(params.kind, params.name, link), template);
    await this.prisma.whatsappOutreach
      .create({
        data: {
          phone, kind: params.kind, template, contactId: params.contactId,
          status: sent.delivered ? 'SENT' : 'FAILED', messageId: sent.messageId, error: sent.error?.slice(0, 500), triggeredBy: params.triggeredBy,
        },
      })
      .catch((error) => this.logger.warn(`Could not record outreach to ${phone}: ${error instanceof Error ? error.message : error}`));
    // Meta's error code goes back with the failure: the sequence uses it to tell the shop's problems from the person's.
    return sent.delivered ? { outcome: 'SENT' } : { outcome: 'FAILED', detail: sent.error, errorCode: sent.errorCode };
  }

  // -------------------------------------------------------------------------------------------------------------------
  // The second audience: subscribed WhatsApp contacts (people who messaged the shop), not only customer records.
  // -------------------------------------------------------------------------------------------------------------------

  private contactWhere(search?: string): Prisma.WhatsappContactWhereInput {
    // Subscribed only: that excludes everyone who replied STOP and every trade number (recorded with subscribed false).
    return { subscribed: true, ...searchOr(search, (term) => containsAny(['name', 'phone'], term)) };
  }

  /**
   * Phone numbers (WhatsApp digits) not to pick again for `kind`, whoever sent it and to whichever record: those that received
   * it, and those where it failed with 131026 or 131049. The value is that code, or null when the number received it.
   */
  private async settledPhones(kind: OutreachKind, phones?: string[]): Promise<Map<string, string | null>> {
    const rows = await this.prisma.whatsappOutreach.findMany({
      where: { kind, ...SETTLED, ...(phones ? { phone: { in: phones } } : {}) },
      select: { phone: true, delivery: true, deliveryError: true },
    });
    const out = new Map<string, string | null>();
    for (const r of rows) addSettled(out, r.phone, r);
    return out;
  }

  /** Last-9-digit keys of resellers, wholesalers and suppliers: never sent marketing, even if their contact row says subscribed. */
  private async tradeKeys(): Promise<Set<string>> {
    const [customers, suppliers] = await Promise.all([
      this.prisma.customer.findMany({ where: { priceTier: { not: 'RETAIL' }, phone: { not: '' } }, select: { phone: true } }),
      this.prisma.supplier.findMany({ where: { phone: { not: null } }, select: { phone: true } }),
    ]);
    const keys = new Set<string>();
    for (const row of [...customers, ...suppliers]) {
      const digits = String(row.phone ?? '').replace(/\D/g, '');
      if (digits.length >= 9) keys.add(digits.slice(-9));
    }
    return keys;
  }

  /** Subscribed WhatsApp contacts, each with when they last received each message. */
  async contactRecipients(query: { skip?: number; take?: number; search?: string }) {
    const where = this.contactWhere(query.search);
    const page = await paginate(
      (args) =>
        this.prisma.whatsappContact.findMany({
          where,
          orderBy: [{ subscribedAt: 'desc' }, { id: 'asc' }],
          select: { id: true, phone: true, name: true, subscribedAt: true, lastMessageAt: true },
          ...args,
        }),
      () => this.prisma.whatsappContact.count({ where }),
      query.skip,
      query.take,
    );
    const sent = await this.prisma.whatsappOutreach.groupBy({
      by: ['phone', 'kind'],
      where: { phone: { in: page.items.map((c) => c.phone) }, ...RECEIVED },
      _max: { createdAt: true },
    });
    const lastSent = new Map<string, Partial<Record<OutreachKind, Date>>>();
    for (const row of sent) {
      if (!row._max.createdAt) continue;
      const entry = lastSent.get(row.phone) ?? {};
      entry[row.kind as OutreachKind] = row._max.createdAt;
      lastSent.set(row.phone, entry);
    }
    const blocked = await this.undeliverableBy('phone', { phone: { in: page.items.map((c) => c.phone) } });
    return { ...page, items: page.items.map((c) => ({ ...c, sent: lastSent.get(c.phone) ?? {}, undeliverable: blocked.get(c.phone) ?? {} })) };
  }

  /** Every subscribed contact who has not received `kind`, for "select everyone who has not received it". */
  async contactUnsentIds(kind: OutreachKind, search?: string) {
    const [rows, received] = await Promise.all([
      this.prisma.whatsappContact.findMany({ where: this.contactWhere(search), orderBy: [{ subscribedAt: 'desc' }, { id: 'asc' }], select: { id: true, phone: true } }),
      this.settledPhones(kind),
    ]);
    const ids = rows.filter((r) => !received.has(r.phone)).map((r) => r.id);
    return { ids: ids.slice(0, MAX_UNSENT_IDS), capped: ids.length > MAX_UNSENT_IDS };
  }

  /**
   * Sends one message to chosen WhatsApp contacts. The same rules as the onboarding sequence: only subscribed people (no STOP,
   * no trade numbers), 08:00-20:00 Nairobi, the shared daily cap, and nobody gets a message twice unless forced. An offer
   * message also needs its voucher to be live.
   */
  async sendToContacts(params: { kind: OutreachKind; contactIds: string[]; force?: boolean; triggeredBy: string; now?: Date }) {
    if (!this.whatsapp.isConfigured) throw new BadRequestException('WhatsApp is not configured on this server (WHATSAPP_PHONE_NUMBER_ID / WHATSAPP_ACCESS_TOKEN).');
    const link = (await this.links())[params.kind];
    if (needsLink(params.kind) && !link) {
      throw new BadRequestException(`There is no link for "${KIND_LABELS[params.kind]}" yet. Add it in Site content > Footer > Google reviews and WhatsApp group.`);
    }
    let allowance = await this.campaignAllowance(params.kind, params.now);
    const template = templateFor(params.kind);
    const ids = [...new Set(params.contactIds)];
    const contacts = await this.prisma.whatsappContact.findMany({
      where: { id: { in: ids } },
      select: { id: true, phone: true, name: true, subscribed: true, unsubscribedReason: true },
    });
    const byId = new Map(contacts.map((c) => [c.id, c]));
    const already = params.force ? new Map<string, string | null>() : await this.settledPhones(params.kind, contacts.map((c) => c.phone));
    const trade = await this.tradeKeys();

    const results: ContactOutreachResult[] = [];
    for (const id of ids) {
      const contact = byId.get(id);
      if (!contact) {
        results.push({ contactId: id, name: 'Unknown contact', phone: null, outcome: 'SKIPPED', detail: 'Contact not found' });
        continue;
      }
      const name = contact.name?.trim() || contact.phone;
      const phone = this.whatsapp.normalisePhone(contact.phone);
      if (!contact.subscribed) {
        results.push({ contactId: id, name, phone: contact.phone, outcome: 'SKIPPED', detail: contact.unsubscribedReason === 'TRADE' ? 'Trade contact' : 'Replied STOP' });
        continue;
      }
      if (!phone) {
        results.push({ contactId: id, name, phone: contact.phone, outcome: 'SKIPPED', detail: 'No usable phone number' });
        continue;
      }
      if (trade.has(phone.slice(-9))) {
        results.push({ contactId: id, name, phone, outcome: 'SKIPPED', detail: 'Trade number (reseller, wholesaler or supplier)' });
        continue;
      }
      if (already.has(phone) || already.has(contact.phone)) {
        const code = already.has(phone) ? already.get(phone) : already.get(contact.phone);
        results.push({ contactId: id, name, phone, outcome: 'SKIPPED', detail: settledDetail(code ?? null) });
        continue;
      }
      if (await this.repliedStop(phone)) {
        results.push({ contactId: id, name, phone, outcome: 'SKIPPED', detail: 'Replied STOP' });
        continue;
      }
      if (allowance <= 0) {
        results.push({ contactId: id, name, phone, outcome: 'SKIPPED', detail: "Today's WhatsApp limit is reached; send the rest tomorrow" });
        continue;
      }

      const outcome = await this.whatsapp.sendTemplate(phone, templateParams(params.kind, contact.name, link), template);
      if (outcome.delivered) allowance -= 1;
      await this.prisma.whatsappOutreach
        .create({
          data: {
            phone, kind: params.kind, template, contactId: id,
            status: outcome.delivered ? 'SENT' : 'FAILED', messageId: outcome.messageId, error: outcome.error?.slice(0, 500), triggeredBy: params.triggeredBy,
          },
        })
        .catch((error) => this.logger.warn(`Could not record outreach to ${phone}: ${error instanceof Error ? error.message : error}`));
      results.push({ contactId: id, name, phone, outcome: outcome.delivered ? 'SENT' : 'FAILED', detail: outcome.error });
      await sleep(PAUSE_MS);
    }
    const count = (outcome: ContactOutreachResult['outcome']) => results.filter((r) => r.outcome === outcome).length;
    return { sent: count('SENT'), failed: count('FAILED'), skipped: count('SKIPPED'), results };
  }

  /**
   * The dashboard figures for one message (or every WhatsApp message the shop sends, when `kind` is left out) over a period:
   * today, the last 7 or 30 days, or all time. See whatsapp-outreach.analytics.ts for what each figure means.
   */
  async analytics(query: { kind?: string; days?: string }, now = new Date()) {
    const kind = query.kind && query.kind !== 'ALL' ? query.kind : null;
    const days = query.days === 'all' ? null : Math.max(1, Math.min(365, Number(query.days) || 7));
    const from = days ? new Date(startOfNairobiDay(now).getTime() - (days - 1) * 86_400_000) : null;

    const rows: AnalyticsMessage[] = await this.prisma.whatsappOutreach.findMany({
      where: { ...(kind ? { kind } : {}), ...(from ? { createdAt: { gte: from } } : {}) },
      select: { id: true, phone: true, kind: true, status: true, delivery: true, error: true, deliveryError: true, triggeredBy: true, messageId: true, createdAt: true },
      orderBy: { createdAt: 'asc' },
      take: 50_000,
    });
    const start = from ?? rows[0]?.createdAt ?? startOfNairobiDay(now);
    // Orders up to the attribution window after the period start are what a message in the period could have led to.
    const [contacts, orderRows, readRows] = await Promise.all([
      this.prisma.whatsappContact.findMany({
        where: { lastMessageAt: { gte: start } },
        select: { phone: true, lastMessageAt: true, unsubscribedReason: true, unsubscribedAt: true },
      }),
      this.prisma.order.findMany({
        where: { placedAt: { gte: start }, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
        select: {
          id: true, orderNumber: true, total: true, voucherCode: true, voucherDiscount: true, customerPhone: true, customerName: true, channel: true, placedAt: true,
          customer: { select: { phone: true, firstName: true, lastName: true } },
        },
        take: 50_000,
      }),
      this.readTimes(rows.filter((r) => r.delivery === 'read' && r.messageId).map((r) => r.messageId as string)),
    ]);
    const orders: AnalyticsOrder[] = orderRows.map((o) => ({
      id: o.id, orderNumber: o.orderNumber, total: Number(o.total), voucherCode: o.voucherCode, voucherDiscount: Number(o.voucherDiscount),
      phone: o.customerPhone || o.customer?.phone || null,
      name: o.customerName || (o.customer ? `${o.customer.firstName} ${o.customer.lastName}`.trim() : null),
      channel: o.channel, placedAt: o.placedAt,
    }));

    const kinds = [...new Set(rows.map((r) => r.kind))];
    const code = kind ? OFFER_VOUCHER[kind as OutreachKind] ?? null : null;
    return {
      kind: kind ?? 'ALL',
      label: kind ? KIND_LABELS[kind as OutreachKind] ?? kind : 'Every WhatsApp message',
      period: { days, from: start.toISOString(), to: now.toISOString() },
      attributionDays: ATTRIBUTION_DAYS,
      totals: funnel(rows, contacts, orders),
      medianMinutesToRead: medianMinutesToRead(rows, readRows),
      byDay: byDay(rows, start, now),
      failureReasons: failureReasons(rows),
      senders: bySender(rows),
      byKind: kind ? [] : kinds
        .map((k) => ({ kind: k, ...funnel(rows.filter((r) => r.kind === k), contacts, orders) }))
        .sort((a, b) => b.accepted - a.accepted),
      offer: code ? { ...(await this.offer(kind as OutreachKind, now)), ...voucherUse(code, rows, orders) } : null,
      orders: recentAttributed(rows, orders, code),
      coverage: kind && OUTREACH_KINDS.includes(kind as OutreachKind) ? await this.coverage(kind as OutreachKind) : null,
    };
  }

  /** When each message was first read, from the delivery reports Meta sent. */
  private async readTimes(messageIds: string[]): Promise<Map<string, Date>> {
    const out = new Map<string, Date>();
    for (let i = 0; i < messageIds.length; i += 1000) {
      const reports = await this.prisma.whatsappMessageStatus.findMany({
        where: { messageId: { in: messageIds.slice(i, i + 1000) }, status: 'read' },
        select: { messageId: true, occurredAt: true },
      });
      for (const r of reports) out.set(r.messageId, r.occurredAt);
    }
    return out;
  }

  /**
   * How many of each audience have this message, how many could still be sent it (the same rules as "select everyone who has
   * not"), and how many are not sent it again because it failed with 131026 or 131049.
   */
  private async coverage(kind: OutreachKind) {
    const customerBase: Prisma.CustomerWhereInput = { isActive: true, phone: { not: '' } };
    const [customers, customersNotReached, customersLeft, contacts, settled] = await Promise.all([
      this.prisma.customer.count({ where: customerBase }),
      this.prisma.customer.count({ where: { ...customerBase, whatsappOutreach: { none: { kind, ...RECEIVED } } } }),
      this.prisma.customer.count({ where: { ...customerBase, whatsappOutreach: { none: { kind, ...SETTLED } } } }),
      this.prisma.whatsappContact.findMany({ where: this.contactWhere(), select: { phone: true } }),
      this.settledPhones(kind),
    ]);
    const contactsReached = contacts.filter((c) => settled.has(c.phone) && settled.get(c.phone) === null).length;
    const contactsLeft = contacts.filter((c) => !settled.has(c.phone)).length;
    return {
      customers: { total: customers, reached: customers - customersNotReached, left: customersLeft, undeliverable: customersNotReached - customersLeft },
      contacts: { total: contacts.length, reached: contactsReached, left: contactsLeft, undeliverable: contacts.length - contactsReached - contactsLeft },
    };
  }

  history(query: { skip?: number; take?: number }) {
    return paginate(
      (args) =>
        this.prisma.whatsappOutreach.findMany({
          orderBy: { createdAt: 'desc' },
          include: { customer: { select: { firstName: true, lastName: true } } },
          ...args,
        }),
      () => this.prisma.whatsappOutreach.count(),
      query.skip,
      query.take,
    );
  }
}

import { BadRequestException, Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { Customer, OrderLineFulfillmentStatus, OrderLineFulfillmentType, OrderStatus, PriceTier, Prisma } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { SalesPostingService } from '../sales-posting/sales-posting.service';
import { PaystackService } from '../paystack/paystack.service';
import { OwnerNotificationService } from '../email-log/owner-notification.service';
import { CommissionService } from '../commission/commission.service';
import { CampaignService } from '../campaign/campaign.service';
import { XConversionService } from '../x-conversion/x-conversion.service';
import { Ga4ConversionService } from '../ga4-conversion/ga4-conversion.service';
import { PushService } from '../push/push.service';
import { TikTokConversionService } from '../tiktok-conversion/tiktok-conversion.service';
import { MauticService } from '../mautic/mautic.service';
import { KitsService } from '../kits/kits.service';
import { CheckoutDto, CustomerSignupDto } from './dto/checkout.dto';
import { nextReference, retryOnDuplicateReference } from '../common/next-reference';
import { priceForTier } from '../common/price-for-tier';
import { normalizePhoneNumber } from '../common/phone.util';
import { payerEmail, phoneTail, placeholderEmailFor, realEmail } from '../common/contact-email';
import { findPhoneOnlyCustomer } from '../common/phone-only-customer';
import { AlertsService } from '../alerts/alerts.service';
import { applyVoucher, normaliseVoucherCode, voucherProblem } from '../voucher/voucher.rules';

/**
 * Delivery is not charged at checkout.
 *
 * It is arranged and billed separately after the order is placed -- a distinct
 * service, often subcontracted, at a price that depends on where the parcel is
 * going. Charging a flat fee here also put it through the till: payment.amount
 * is the order total, and sales posting credits that whole figure to revenue,
 * so every delivered order booked income with no cost against it and reported a
 * margin the shop never earned.
 *
 * The column stays on the order so historic figures are unchanged and a manual
 * order can still carry one; the storefront simply never sets it.
 */
const STOREFRONT_DELIVERY_FEE = 0;

/**
 * The order a payment reference belongs to.
 *
 * References are "DE-2026-00007-M1A2B3": the order number plus a per-attempt
 * suffix, because Paystack will not accept the same reference twice. Anything
 * without a suffix is an older reference and is already an order number.
 */
export function orderNumberFromReference(reference: string): string {
  const match = /^([A-Z]+-\d{4}-\d{5})(?:-.+)?$/.exec(reference.trim());
  return match ? match[1] : reference.trim();
}

/** The storefront's own host, for the payer address handed to the payment provider. */
function hostOf(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return '';
  }
}

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly posting: SalesPostingService,
    private readonly paystack: PaystackService,
    private readonly ownerNotification: OwnerNotificationService,
    private readonly commission: CommissionService,
    private readonly campaign: CampaignService,
    private readonly xConversion: XConversionService,
    private readonly tiktokConversion: TikTokConversionService,
    private readonly mautic: MauticService,
    private readonly kits: KitsService,
    @Optional() private readonly alerts?: AlertsService,
    @Optional() private readonly ga4?: Ga4ConversionService,
    @Optional() private readonly push?: PushService,
  ) {}

  /**
   * Creates the customer, or attaches to the one who is already known.
   *
   * An email is optional. With one, the customer is keyed by it, as always. Without one, the customer is keyed by their phone number (a stand-in
   * address built from it, see common/contact-email.ts), so the same number buying again is the same customer, and nothing is lost by not having
   * asked. When an email turns up later (typed at a later checkout, or an account made) the same record gains it and keeps its orders.
   *
   * An email already in use is not an error here: the shop knows this person, and refusing the purchase to protect a password they may not have
   * set would cost a sale for nothing. A password is only ever set when the account has none, and only with a real email: an account signs in by it.
   */
  private async upsertCustomer(
    tx: Prisma.TransactionClient,
    details: { firstName: string; lastName: string; email?: string | null; phone: string; password?: string },
  ): Promise<{ customer: Customer; created: boolean; emailAdded: boolean }> {
    const email = realEmail(details.email);
    // Stored in one canonical shape (E.164) regardless of how it was typed --
    // 0722..., 254722... and +254722... must not be treated as different
    // numbers by anything matching on Customer.phone later. Safe to assume
    // it parses: CheckoutDto/CustomerSignupDto's IsValidPhoneNumber already
    // rejected anything that wouldn't.
    const phone = normalizePhoneNumber(details.phone) ?? details.phone.trim();
    if (details.password && !email) {
      throw new BadRequestException('An account needs an email address to sign in with. Add one, or leave the account out.');
    }

    if (!email) {
      const known = await findPhoneOnlyCustomer(tx, phone);
      if (known) return { customer: known, created: false, emailAdded: false };
      const created = await tx.customer.create({
        data: { firstName: details.firstName.trim(), lastName: details.lastName.trim(), email: placeholderEmailFor(phone), phone },
      });
      return { customer: created, created: true, emailAdded: false };
    }

    const existing = await tx.customer.findUnique({ where: { email } });

    if (existing) {
      const setPassword = details.password && !existing.portalPassword;
      if (setPassword) {
        const updated = await tx.customer.update({
          where: { id: existing.id },
          data: {
            portalPassword: await bcrypt.hash(details.password!, 10),
            portalEnabled: true,
            phone: phone || existing.phone,
          },
        });
        // A password being set is the actual "signed up" moment -- a bare
        // customer record from an earlier guest checkout was never that.
        void this.ownerNotification.notifySignup(updated);
        void this.mautic.syncSignup({ email: updated.email, firstName: updated.firstName, lastName: updated.lastName, phone: updated.phone });
        return { customer: updated, created: false, emailAdded: false };
      }
      return { customer: existing, created: false, emailAdded: false };
    }

    // Nobody is known by this address. A record for the same phone number with no address is the same person: it keeps its name, its history and
    // its orders, and gains the address.
    const phoneOnly = await findPhoneOnlyCustomer(tx, phone);
    if (phoneOnly) {
      const updated = await tx.customer.update({
        where: { id: phoneOnly.id },
        data: {
          email,
          // A name typed at the counter may be a nickname; the one typed with a real email is the shopper's own.
          firstName: details.firstName.trim() || phoneOnly.firstName,
          lastName: details.lastName.trim() || phoneOnly.lastName,
          ...(details.password ? { portalPassword: await bcrypt.hash(details.password, 10), portalEnabled: true } : {}),
        },
      });
      if (details.password) {
        void this.ownerNotification.notifySignup(updated);
        void this.mautic.syncSignup({ email: updated.email, firstName: updated.firstName, lastName: updated.lastName, phone: updated.phone });
      }
      return { customer: updated, created: false, emailAdded: true };
    }

    const created = await tx.customer.create({
      data: {
        firstName: details.firstName.trim(),
        lastName: details.lastName.trim(),
        email,
        phone,
        ...(details.password
          ? { portalPassword: await bcrypt.hash(details.password, 10), portalEnabled: true }
          : {}),
      },
    });
    // Same distinction as above: only a password makes this a real signup,
    // not just a new guest-checkout customer row.
    if (details.password) {
      void this.ownerNotification.notifySignup(created);
      void this.mautic.syncSignup({ email: created.email, firstName: created.firstName, lastName: created.lastName, phone: created.phone });
    }
    return { customer: created, created: true, emailAdded: false };
  }

  /** Signup on its own, for someone creating an account before buying. */
  async signup(dto: CustomerSignupDto) {
    const email = dto.email.trim().toLowerCase();
    const existing = await this.prisma.customer.findUnique({ where: { email } });
    if (existing?.portalPassword) {
      // Says an account exists only for an address that can already sign in,
      // which the sign-in page would reveal anyway.
      throw new BadRequestException('An account with that email already exists. Sign in instead.');
    }

    const { customer } = await this.prisma.$transaction((tx) => this.upsertCustomer(tx, dto));
    return { id: customer.id, email: customer.email, firstName: customer.firstName };
  }

  /** What a typed code would take off, for the cart and the till to show before the order is placed. Placing the order checks again. */
  async checkVoucher(typed: string, priceTier: PriceTier = 'RETAIL') {
    const voucher = await this.prisma.voucher.findUnique({ where: { code: normaliseVoucherCode(typed) } });
    // No basket here, so ask about one larger than any voucher: what it takes off a smaller one is worked out when the order is placed.
    const result = applyVoucher(voucher, { goods: Number.MAX_SAFE_INTEGER, priceTier });
    if (!result.ok) throw new BadRequestException(result.message);
    return { code: voucher!.code, name: voucher!.name, amountKes: Number(voucher!.amountKes), endsAt: voucher!.endsAt };
  }

  /** The code the website announces, if one is running. */
  async currentVoucher() {
    const now = new Date();
    const found = await this.prisma.voucher.findMany({ where: { isActive: true, showOnSite: true, endsAt: { gte: now } }, orderBy: { endsAt: 'asc' } });
    const voucher = found.find((v) => !voucherProblem(v, now));
    return { voucher: voucher ? { code: voucher.code, name: voucher.name, amountKes: Number(voucher.amountKes), endsAt: voucher.endsAt } : null };
  }

  private async nextOrderNumber(tx: Prisma.TransactionClient) {
    return nextReference(tx.order, 'orderNumber', 'DE');
  }

  /**
   * Places an online order and starts the payment.
   *
   * The order is written before Paystack is called so an abandoned payment
   * leaves a PENDING order the shop can follow up, rather than nothing at all.
   * Stock moves with it, for the same reason a counter sale does: two people
   * must not be sold the last pair while one of them is still typing a card
   * number.
   *
   * Prices come from the database, never from the request. A checkout that
   * trusted a posted price would let anyone buy at whatever they sent.
   *
   * Tier pricing comes exclusively from `authedCustomer` -- the customer
   * resolved server-side from a verified JWT (OptionalCustomerAuthGuard),
   * never from `dto.email`. A guest who types a known reseller's email must
   * still pay retail: the tier follows the session, not the form, or anyone
   * could buy at trade price just by knowing an email address.
   */
  async start(dto: CheckoutDto, origin: string, authedCustomer?: { id: string; priceTier: PriceTier }) {
    // Checked before anything is written. Without this the order was created
    // and the stock taken, and only then did Paystack reject the request --
    // so every attempt on an unconfigured shop quietly drained inventory.
    if (!this.paystack.configured) {
      throw new BadRequestException(
        'Online payment is not available right now. Message us on WhatsApp to reserve your pair.',
      );
    }

    // Retried as a whole: the order number is read inside the transaction, and
    // a unique violation rolls the transaction back, so re-running the create
    // alone is not possible -- the stock reservation goes with it.
    const { order, customer, emailAdded } = await retryOnDuplicateReference(() =>
      this.prisma.$transaction(async (tx) => {
      const store = dto.storeId
        ? await tx.store.findUnique({ where: { id: dto.storeId } })
        : await tx.store.findFirst({ where: { isActive: true }, orderBy: { name: 'asc' } });
      if (!store) throw new NotFoundException('No shop is available to fulfil this order.');

      const { customer, emailAdded } = await this.upsertCustomer(tx, dto);

      // See the doc comment on start(): the tier is the authenticated
      // session's, never derived from the posted email/customer record.
      const tier: PriceTier = authedCustomer?.priceTier ?? 'RETAIL';

      const variants = await tx.productVariant.findMany({
        where: { id: { in: dto.lines.map((line) => line.variantId) }, isActive: true },
        include: { product: { select: { name: true } } },
      });
      const byId = new Map(variants.map((variant) => [variant.id, variant]));

      // What is actually on the shelf at this store, for the variants in this
      // basket -- the storefront shows "order from supplier" for anything
      // with nothing sellable, but the basket is client-side and cannot be
      // trusted to have got that right, so it is re-checked here the same
      // way the till re-checks isDropShip rather than trusting the request.
      const stockLevels = await tx.stockLevel.findMany({
        where: { storeId: store.id, variantId: { in: dto.lines.map((line) => line.variantId) } },
      });
      const sellableByVariant = new Map(stockLevels.map((row) => [row.variantId, row.quantity - row.reserved]));

      // A live offer is the price the shopper was shown, so it is the price
      // they are charged. Read here rather than taken from the request: the
      // basket is client-side and cannot be trusted to name its own discount.
      const now = new Date();
      const offerLines = await tx.offerLine.findMany({
        where: {
          variantId: { in: dto.lines.map((line) => line.variantId) },
          offer: {
            status: 'ACTIVE',
            AND: [
              { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
              { OR: [{ endsAt: null }, { endsAt: { gte: now } }] },
            ],
          },
        },
      });
      const offerByVariant = new Map<string, number>();
      for (const offerLine of offerLines) {
        const price = Number(offerLine.offerPriceKes);
        const seen = offerByVariant.get(offerLine.variantId);
        if (seen === undefined || price < seen) offerByVariant.set(offerLine.variantId, price);
      }

      // A personalised shirt arrives with the token of a design saved in the design center. It is re-validated against
      // the shirt it is for and priced here, from the stored design and the current fees: the request's own idea of
      // the price is never read.
      const designs = new Map<number, Awaited<ReturnType<KitsService['designForCheckout']>>>();
      for (const [index, line] of dto.lines.entries()) {
        if (!line.designToken) continue;
        const variant = byId.get(line.variantId);
        if (!variant) throw new NotFoundException(`That item is no longer available.`);
        designs.set(index, await this.kits.designForCheckout(line.designToken, variant.productId));
      }

      const lines = dto.lines.map((line, index) => {
        const variant = byId.get(line.variantId);
        if (!variant) throw new NotFoundException(`That item is no longer available.`);
        const design = designs.get(index);
        // The print fee is added to both the price charged and the list price, so a personalised shirt does not read
        // as a discount (or a surcharge) in the margin reports; printFee below records it for staff.
        const printFeeEach = design?.fee ?? 0;
        const listPrice = Number(variant.priceKes) + printFeeEach;
        // Offers are retail-only by design (see the Offer model's own doc
        // comment): a reseller's or wholesaler's tier price is never further
        // discounted, or bypassed, by a storefront-wide markdown meant for
        // retail shoppers. At RETAIL, an active offer still wins over list
        // price exactly as before this tier resolution existed.
        const unitPrice = (tier === 'RETAIL' ? (offerByVariant.get(variant.id) ?? Number(variant.priceKes)) : priceForTier(variant, tier)) + printFeeEach;
        // A drop-ship listing is never held on the shelf, so every order
        // against it is sourced from the supplier -- same rule as the till.
        // A normal listing that has run out gets the same treatment: there is
        // nothing on the shelf to reserve, so it is sourced from the supplier
        // instead of failing the order outright. Each line's quantity is
        // drawn down from the running sellable total so a basket with two
        // lines against the same low-stock variant doesn't let both claim
        // the same last unit.
        const remaining = sellableByVariant.get(variant.id) ?? 0;
        const fulfillmentType: OrderLineFulfillmentType =
          variant.isDropShip || remaining < line.quantity ? 'SUPPLIER_ORDER' : 'STOCK';
        sellableByVariant.set(variant.id, remaining - line.quantity);
        return {
          variantId: variant.id,
          description: `${variant.product.name} — ${variant.name}${design ? ' (personalised)' : ''}`,
          quantity: line.quantity,
          unitPrice: new Prisma.Decimal(unitPrice),
          // Kept apart so the markdown is visible on the order and totals
          // into the discount reported by the margin reports. Now reads as
          // "how far below retail this line went, for any reason" -- an
          // offer markdown or a reseller/wholesale tier price, whichever
          // actually applied to this line.
          listPrice: new Prisma.Decimal(listPrice),
          discount: new Prisma.Decimal((listPrice - unitPrice) * line.quantity),
          lineTotal: new Prisma.Decimal(unitPrice * line.quantity),
          fulfillmentType,
          fulfillmentStatus: fulfillmentType === 'SUPPLIER_ORDER' ? OrderLineFulfillmentStatus.AWAITING_SUPPLIER : null,
          ...(design
            ? {
                designId: design.designId,
                customisation: design.spec as unknown as Prisma.InputJsonValue,
                printFee: new Prisma.Decimal(printFeeEach * line.quantity),
                printStatus: 'AWAITING_REVIEW' as const,
              }
            : {}),
        };
      });

      const subtotal = lines.reduce((sum, line) => sum + Number(line.lineTotal), 0);
      // Always zero: see STOREFRONT_DELIVERY_FEE. An address still means the
      // buyer wants delivery -- it is what the shop calls them about -- it just
      // no longer adds anything to what they pay online.
      const shipping = STOREFRONT_DELIVERY_FEE;

      // Unlike a referral code below, a voucher that cannot be used does stop the checkout: the shopper was shown a price with it off.
      const code = normaliseVoucherCode(dto.voucherCode);
      const voucher = code
        ? applyVoucher(await tx.voucher.findUnique({ where: { code } }), { goods: subtotal, priceTier: tier })
        : null;
      if (voucher && !voucher.ok) throw new BadRequestException(voucher.message);
      const voucherDiscount = voucher?.ok ? voucher.amount : 0;

      // A code that matches nothing simply attributes nothing -- it must
      // never fail the checkout. Self-referral guard: comparing against
      // customer.id (the row this order is actually being placed under, from
      // upsertCustomer) covers both a logged-in reseller checking out with
      // their own referral cookie still set, and a reseller checking out as
      // a guest with their own email.
      let referredByCustomerId: string | null = null;
      if (dto.referralCode) {
        const referrer = await tx.customer.findUnique({
          where: { referralCode: dto.referralCode },
          select: { id: true },
        });
        if (referrer && referrer.id !== customer.id) referredByCustomerId = referrer.id;
      }

      // The campaign equivalent of the block above. The two are mutually
      // exclusive in practice -- the client only ever carries one attribution
      // slot at a time (see de_attr / readCapturedAttribution) -- but this is
      // written defensively rather than assuming that: an inactive/unknown
      // code simply attributes nothing, same tolerance as a bad referral code.
      let attributedCampaignId: string | null = null;
      if (dto.campaignCode) {
        attributedCampaignId = await this.campaign.resolveActiveCampaignId(dto.campaignCode);
      }

      const order = await tx.order.create({
        data: {
          orderNumber: await this.nextOrderNumber(tx),
          storeId: store.id,
          customerId: customer.id,
          referredByCustomerId,
          attributedCampaignId,
          sessionId: dto.sessionId ?? null,
          gaClientId: dto.gaClientId ?? null,
          channel: 'WEBSITE',
          priceTier: tier,
          customerName: `${customer.firstName} ${customer.lastName}`.trim(),
          customerPhone: customer.phone,
          // The person's own address, or none: a stand-in for a phone-only customer must not be shown, mailed or reported as one.
          customerEmail: realEmail(customer.email),
          shippingAddress: dto.shippingAddress?.trim() || null,
          subtotal: new Prisma.Decimal(subtotal),
          discount: new Prisma.Decimal(voucherDiscount),
          voucherCode: voucher?.ok ? voucher.code : undefined,
          voucherDiscount: new Prisma.Decimal(voucherDiscount),
          shipping: new Prisma.Decimal(shipping),
          total: new Prisma.Decimal(subtotal - voucherDiscount + shipping),
          createdBy: 'storefront',
          lines: { create: lines },
        },
        include: { lines: true },
      });

      for (const line of lines) {
        // A SUPPLIER_ORDER line was never on the shelf, so there is nothing
        // to draw down here -- its cost is booked separately once the
        // supplier bill that fulfils it is approved.
        if (line.fulfillmentType !== 'STOCK') continue;
        await this.inventory.record(
          {
            variantId: line.variantId,
            storeId: store.id,
            type: 'SALE',
            quantity: line.quantity,
            reference: order.orderNumber,
            orderId: order.id,
          },
          'storefront',
          tx,
        );
      }

      // The same shopper placing this order may have an outstanding
      // abandoned-cart lead on file -- converting it here, the same way
      // staff convert a WhatsApp-order lead, stops it looking outstanding
      // and stops its 24h reminder (which only fires while status is NEW)
      // without losing it from conversion-rate history the way deleting
      // would. findFirst + a single update, not updateMany: orderId is
      // unique on CartLead, so this keeps a hypothetical multi-match from
      // ever hitting that constraint.
      const abandonedLead = await tx.cartLead.findFirst({
        where: {
          status: 'NEW',
          source: 'ABANDONED_CART',
          OR: [
            { customerId: customer.id },
            ...(realEmail(customer.email) ? [{ customerEmail: realEmail(customer.email)! }] : []),
            // A lead left by phone alone is converted by an order from the same number.
            ...(phoneTail(customer.phone).length >= 7 ? [{ customerPhone: { contains: phoneTail(customer.phone) } }] : []),
          ],
        },
      });
      if (abandonedLead) {
        await tx.cartLead.update({
          where: { id: abandonedLead.id },
          data: { status: 'CONVERTED', orderId: order.id },
        });
      }

      return { order, customer, emailAdded };
      }),
    );

    // A phone-only customer who has now given an email: Mautic's contact for that number gains it (and the contact is enrolled), whether or not
    // this order is ever paid. Fire and forget, like every Mautic call.
    if (emailAdded) {
      void this.mautic.syncContact({ email: customer.email, firstName: customer.firstName, lastName: customer.lastName, phone: customer.phone });
    }

    // The shop's people hear about the order now, not only if and when it is paid: a shopper who stalls at the payment is one to call.
    void this.ownerNotification.notifyOrderPlaced({
      orderNumber: order.orderNumber,
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      customerEmail: order.customerEmail,
      total: Number(order.total),
      items: order.lines.map((l) => `${l.quantity} x ${l.description}`).join(', '),
    });
    for (const line of order.lines) {
      if (line.fulfillmentType === 'STOCK') void this.alerts?.checkLowStock(line.variantId, order.storeId);
    }

    // Paystack is called outside the transaction: an external call inside one
    // holds a database lock for as long as the network takes.
    // The payment reference is per attempt, not per order.
    //
    // Paystack keeps every reference it has ever seen, including abandoned
    // ones, and refuses a repeat with "Duplicate Transaction Reference". Using
    // the order number directly meant an order whose first payment was
    // abandoned could never be paid at all -- and a retry would strand a
    // second order row with stock held against it.
    const paymentReference = `${order.orderNumber}-${Date.now().toString(36).toUpperCase()}`;

    const init = await this.paystack.initialise({
      // Paystack insists on an address. A customer with none is paid for under one made from their number, which receives nothing.
      email: payerEmail({ email: customer.email, phone: customer.phone, host: hostOf(origin) }),
      amountKes: Number(order.total),
      reference: paymentReference,
      callbackUrl: `${origin}/checkout/complete?ref=${paymentReference}`,
      metadata: { orderId: order.id, orderNumber: order.orderNumber },
    });

    return {
      orderNumber: order.orderNumber,
      total: Number(order.total),
      authorizationUrl: init.authorization_url,
      reference: init.reference,
    };
  }

  /**
   * A fresh Paystack authorization URL for an order that already exists but
   * was never paid -- the checkout page was closed, the payment sheet was
   * abandoned, or an earlier attempt simply failed. Reuses the exact
   * reference-and-initialise mechanics `start()` ends with, against the
   * order's own stored total rather than re-pricing the cart: the order was
   * already priced and its stock already reserved, so this only needs to
   * ask Paystack for a new way to pay the same bill.
   *
   * Scoped to the customer who placed the order (customerId must match) so
   * one signed-in shopper cannot pay -- or be tricked into paying -- for
   * someone else's order by guessing an id.
   */
  async resumePayment(orderId: string, customerId: string, origin: string) {
    const order = await this.prisma.order.findUnique({ where: { id: orderId } });
    if (!order || order.customerId !== customerId) {
      throw new NotFoundException(`Order ${orderId} not found`);
    }
    if (order.status !== OrderStatus.PENDING) {
      throw new BadRequestException(`Order ${order.orderNumber} is not awaiting payment.`);
    }
    // Same per-attempt reference scheme as start(): Paystack refuses a
    // repeat of a reference it has already seen, including an abandoned one,
    // so resuming needs its own fresh reference rather than reusing the
    // order number or an earlier attempt's reference.
    const paymentReference = `${order.orderNumber}-${Date.now().toString(36).toUpperCase()}`;

    const init = await this.paystack.initialise({
      email: payerEmail({ email: order.customerEmail, phone: order.customerPhone ?? '', host: hostOf(origin) }),
      amountKes: Number(order.total) - Number(order.amountPaid),
      reference: paymentReference,
      callbackUrl: `${origin}/checkout/complete?ref=${paymentReference}`,
      metadata: { orderId: order.id, orderNumber: order.orderNumber },
    });

    return {
      orderNumber: order.orderNumber,
      total: Number(order.total) - Number(order.amountPaid),
      authorizationUrl: init.authorization_url,
      reference: init.reference,
    };
  }

  /**
   * Settles an order against what Paystack says happened.
   *
   * Used by both the browser callback and the webhook, and safe to run twice:
   * the payment is keyed on the provider reference, so a webhook arriving
   * after the customer has already landed on the confirmation page records
   * nothing new.
   */
  async settle(reference: string) {
    const verified = await this.paystack.verify(reference);

    // A payment reference is "<orderNumber>-<attempt>"; older ones are the
    // bare order number, so both have to resolve.
    const order = await this.prisma.order.findFirst({
      where: { orderNumber: orderNumberFromReference(reference) },
      include: { payments: true },
    });
    if (!order) throw new NotFoundException(`No order for reference ${reference}`);

    if (verified.status !== 'success') {
      return { orderNumber: order.orderNumber, status: order.status, paid: false };
    }

    const already = await this.prisma.orderPayment.findUnique({
      where: { providerRef: verified.reference },
    });
    if (already) {
      return { orderNumber: order.orderNumber, status: order.status, paid: true, duplicate: true };
    }

    // Paystack reports in the smallest unit; convert back before recording.
    const amount = verified.amount / 100;

    const updated = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.orderPayment.create({
        data: {
          orderId: order.id,
          amount: new Prisma.Decimal(amount),
          method: 'PAYSTACK',
          reference: verified.reference,
          providerRef: verified.reference,
          providerStatus: verified.status,
          receivedBy: 'paystack',
        },
      });

      await this.posting.postOrderPayment(payment.id, tx);

      const paid = Number(order.amountPaid) + amount;
      const settling = paid >= Number(order.total) - 0.001;
      const updatedOrder = await tx.order.update({
        where: { id: order.id },
        data: {
          amountPaid: new Prisma.Decimal(paid),
          ...(settling ? { status: OrderStatus.PAID } : {}),
        },
      });

      // Only on the actual transition into PAID, not a webhook replay against
      // an order that was already settled.
      if (settling && order.status !== OrderStatus.PAID) {
        await this.commission.accrue(order.id, tx);
      }

      return updatedOrder;
    });

    // Only on the transition into PAID, not every settle() call this order
    // will ever see -- a part-payment or a webhook replay must not re-notify.
    if (updated.status === OrderStatus.PAID && order.status !== OrderStatus.PAID) {
      void this.push?.notifyOrderStatus({ orderNumber: updated.orderNumber, customerId: updated.customerId, status: updated.status });
      void this.ownerNotification.notifyOrderPaid({
        orderNumber: updated.orderNumber,
        channel: updated.channel,
        customerName: updated.customerName,
        customerPhone: updated.customerPhone,
        customerEmail: updated.customerEmail,
        total: Number(updated.total),
      });
      // Complements the browser pixel's own Purchase event (which an ad
      // blocker can drop) with a server-side report of the same sale.
      // orderNumber as the conversion_id means a webhook replay against an
      // already-settled order (which this branch already excludes) or any
      // other duplicate call reports the same id, letting X's own
      // deduplication collapse it rather than double-counting the sale.
      void this.xConversion.trackPurchase({
        orderNumber: updated.orderNumber,
        email: updated.customerEmail,
        phone: updated.customerPhone,
      });
      // GA4 too: the browser sends `purchase` only from the confirmation page, which a shopper who closes the tab never sees.
      // Same transaction_id and client id as the browser's, so GA keeps one when both arrive.
      void this.sendGa4Purchase(updated.id);
      void this.tiktokConversion.trackPurchase({
        orderNumber: updated.orderNumber,
        email: updated.customerEmail,
        phone: updated.customerPhone,
        value: Number(updated.total),
      });
      // Syncs the contact (creating one if this order's email is new to
      // Mautic) and enrolls it in the welcome campaign -- a paid order is as
      // strong a signal as a signup that this is a real customer worth
      // following up with.
      void this.mautic.syncOrder({
        email: updated.customerEmail,
        firstName: updated.customerName?.split(/\s+/)[0],
        lastName: updated.customerName?.split(/\s+/).slice(1).join(' ') || undefined,
        phone: updated.customerPhone,
      });
    }

    return { orderNumber: updated.orderNumber, status: updated.status, paid: true };
  }

  /** The paid order, with its lines, as a GA4 purchase. Never throws: a payment does not wait on Google. */
  private async sendGa4Purchase(orderId: string) {
    if (!this.ga4?.configured) return;
    try {
      const order = await this.prisma.order.findUnique({
        where: { id: orderId },
        include: { lines: { include: { variant: { select: { sku: true } } } } },
      });
      if (!order) return;
      await this.ga4.trackPurchase({
        orderNumber: order.orderNumber,
        amountPaid: Number(order.amountPaid),
        voucherCode: order.voucherCode,
        gaClientId: order.gaClientId,
        lines: order.lines.map((line) => ({ sku: line.variant.sku, description: line.description, quantity: line.quantity, lineTotal: Number(line.lineTotal) })),
      });
    } catch (error) {
      this.logger.warn(`GA4 purchase for order ${orderId} not sent: ${(error as Error).message}`);
    }
  }

  /** What the confirmation page shows. Safe to expose: no pricing internals. */
  async lookup(reference: string) {
    const order = await this.prisma.order.findFirst({
      where: { orderNumber: orderNumberFromReference(reference) },
      include: {
        lines: { include: { variant: { select: { sku: true } } } },
        store: { select: { name: true, location: true } },
      },
    });
    if (!order) throw new NotFoundException('Order not found');

    return {
      orderNumber: order.orderNumber,
      status: order.status,
      total: Number(order.total),
      amountPaid: Number(order.amountPaid),
      voucherCode: order.voucherCode,
      voucherDiscount: Number(order.voucherDiscount),
      customerName: order.customerName,
      shippingAddress: order.shippingAddress,
      store: order.store,
      lines: order.lines.map((line) => ({
        description: line.description,
        quantity: line.quantity,
        lineTotal: Number(line.lineTotal),
        // The variant SKU, matching catalog.csv's `id` column -- lets the
        // storefront's Purchase pixel event report content_ids that line up
        // with Meta's catalog for dynamic-ads and ROAS attribution.
        sku: line.variant.sku,
      })),
    };
  }
}

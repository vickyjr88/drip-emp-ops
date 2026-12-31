import { BadRequestException, Injectable, NotFoundException, Optional, ForbiddenException } from '@nestjs/common';
import { OrderLineFulfillmentStatus, OrderLineFulfillmentType, OrderStatus, PriceTier, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { SalesPostingService } from '../sales-posting/sales-posting.service';
import { OwnerNotificationService } from '../email-log/owner-notification.service';
import { CommissionService } from '../commission/commission.service';
import { XConversionService } from '../x-conversion/x-conversion.service';
import { TikTokConversionService } from '../tiktok-conversion/tiktok-conversion.service';
import { CreateOrderDto, RecordOrderPaymentDto, UpdateOrderLineFulfillmentDto } from './dto/create-order.dto';
import { OrderQueryDto } from './dto/order-query.dto';
import { nextReference } from '../common/next-reference';
import { paginate, searchOr, containsAny } from '../common/pagination.util';
import { priceForTier } from '../common/price-for-tier';
import { buildFollowUp, FollowUp, productPath } from '../common/follow-up';
import { storefrontOrigin } from '../common/storefront-origin';
import { buildReceipt, Receipt } from '../common/receipt';
import { realEmail } from '../common/contact-email';
import { AlertsService } from '../alerts/alerts.service';
import { PushService } from '../push/push.service';
import { applyVoucher, normaliseVoucherCode } from '../voucher/voucher.rules';
import { releaseFromConsignment } from '../consignment/consignment.release';
import { Ga4ConversionService } from '../ga4-conversion/ga4-conversion.service';
import { describeOrderCode, normaliseOrderCode, sanitiseOrderCodeItems } from '../whatsapp-order/whatsapp-order-code';

/** What an order is read with wherever it is shown or messaged about. */
export const ORDER_INCLUDE = {
  store: { select: { id: true, code: true, name: true } },
  customer: { select: { id: true, firstName: true, lastName: true, phone: true, email: true } },
  lines: {
    include: {
      variant: {
        select: {
          id: true, sku: true, name: true, costKes: true,
          product: {
            select: { id: true, name: true, slug: true, line: true, brand: true, featuredImageUrl: true, imageUrls: true },
          },
        },
      },
      // Who is actually sourcing a SUPPLIER_ORDER line, once bought in --
      // the detail page names the bill and the supplier, not just a status.
      supplierInvoice: {
        select: {
          id: true, invoiceNumber: true, status: true,
          supplier: { select: { id: true, name: true, phone: true, email: true } },
        },
      },
    },
  },
  payments: { orderBy: { receivedAt: 'asc' } },
  consignment: { select: { id: true, reference: true } },
} satisfies Prisma.OrderInclude;
const INCLUDE = ORDER_INCLUDE;

/**
 * Which statuses may follow which.
 *
 * Written down rather than left to the caller because the sequence is the
 * business rule: goods cannot ship before they are packed, and a delivered
 * order is refunded rather than cancelled.
 */
const NEXT: Record<OrderStatus, OrderStatus[]> = {
  PENDING: ['PAID', 'CANCELLED'],
  PAID: ['PACKED', 'REFUNDED', 'CANCELLED'],
  PACKED: ['SHIPPED', 'REFUNDED'],
  SHIPPED: ['DELIVERED', 'REFUNDED'],
  DELIVERED: ['REFUNDED'],
  CANCELLED: [],
  REFUNDED: [],
};

type OrderForFollowUp = Prisma.OrderGetPayload<{ include: typeof INCLUDE }>;

/** What the customer calls the item: the product, not the stored "EUR 42 (UX-P1-42)" description (which has the size and SKU but not the name). */
function lineName(line: OrderForFollowUp['lines'][number]): string {
  return line.variant?.product?.name ?? line.description;
}
/** The size, unless the variant is just the product again (a watch has one variant named after itself). */
function lineSize(line: OrderForFollowUp['lines'][number]): string | null {
  const variant = line.variant?.name?.trim();
  return variant && variant.toLowerCase() !== (line.variant?.product?.name ?? '').trim().toLowerCase() ? variant : null;
}

/** The WhatsApp follow-up for an order: its items with a link to each product, worded for where the order has got to. */
export function orderFollowUp(order: OrderForFollowUp): FollowUp | null {
  return buildFollowUp({
    kind: 'ORDER',
    name: order.customerName || (order.customer ? `${order.customer.firstName} ${order.customer.lastName}` : null),
    phone: order.customerPhone || order.customer?.phone,
    lines: order.lines.map((line) => ({
      name: lineName(line),
      size: lineSize(line),
      quantity: line.quantity,
      unitPrice: Number(line.unitPrice),
      path: line.variant?.product ? productPath(line.variant.product) : null,
    })),
    total: Number(order.total),
    orderNumber: order.orderNumber,
    orderStatus: order.status,
    balance: Number(order.total) - Number(order.amountPaid),
    origin: storefrontOrigin(),
  });
}

/** The receipt for an order, as a WhatsApp message to send the customer: what they bought, paid and still owe. */
function orderReceipt(order: OrderForFollowUp): Receipt | null {
  return buildReceipt({
    orderNumber: order.orderNumber,
    storeName: order.store.name,
    placedAt: order.placedAt,
    name: order.customerName || (order.customer ? `${order.customer.firstName} ${order.customer.lastName}` : null),
    phone: order.customerPhone || order.customer?.phone,
    lines: order.lines.map((line) => ({
      name: lineName(line),
      size: lineSize(line),
      quantity: line.quantity,
      lineTotal: Number(line.lineTotal),
    })),
    discount: Number(order.discount),
    voucherCode: order.voucherCode,
    voucherDiscount: Number(order.voucherDiscount),
    shipping: Number(order.shipping),
    total: Number(order.total),
    paid: Number(order.amountPaid),
    payments: order.payments.map((payment) => ({ method: payment.method, amount: Number(payment.amount) })),
  });
}

@Injectable()
export class OrderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly posting: SalesPostingService,
    private readonly ownerNotification: OwnerNotificationService,
    private readonly commission: CommissionService,
    private readonly xConversion: XConversionService,
    private readonly tiktokConversion: TikTokConversionService,
    @Optional() private readonly alerts?: AlertsService,
    @Optional() private readonly ga4?: Ga4ConversionService,
    @Optional() private readonly push?: PushService,
  ) {}

  private async nextOrderNumber(tx: Prisma.TransactionClient) {
    return nextReference(tx.order, 'orderNumber', 'DE');
  }

  /**
   * Places an order and takes the stock with it.
   *
   * Both happen in one transaction: an order that reserved nothing would let
   * the same pair of shoes be sold twice, and stock removed without an order
   * behind it is unexplainable later.
   */
  async create(dto: CreateOrderDto, actor = 'system') {
    // A code that was typed but cannot be one is a typo worth stopping for: the field is optional, so an empty one is fine.
    const waCode = dto.whatsappOrderCode?.trim() ? normaliseOrderCode(dto.whatsappOrderCode) : null;
    if (dto.whatsappOrderCode?.trim() && !waCode) {
      throw new BadRequestException(`"${dto.whatsappOrderCode.trim()}" is not a WhatsApp order code. Codes look like WA-7K3QX. Check the chat, or leave it empty.`);
    }
    const placed = await this.prisma.$transaction(async (tx) => {
      const tapped = waCode ? await this.usableOrderCode(tx, waCode) : null;
      const store = await tx.store.findUnique({ where: { id: dto.storeId } });
      if (!store) throw new NotFoundException(`Store ${dto.storeId} not found`);

      const variantIds = dto.lines.map((line) => line.variantId);
      const variants = await tx.productVariant.findMany({ where: { id: { in: variantIds } } });
      const byId = new Map(variants.map((variant) => [variant.id, variant]));

      const missing = variantIds.filter((id) => !byId.has(id));
      if (missing.length) throw new NotFoundException(`Unknown variant(s): ${missing.join(', ')}`);

      const tier = dto.priceTier ?? PriceTier.RETAIL;

      const lines = dto.lines.map((line) => {
        const variant = byId.get(line.variantId)!;
        // The marked price for this tier, kept beside what was actually
        // charged: a walk-in can be talked up or down, and "sold at 3,200"
        // means little without knowing it was marked at 3,499.
        const listPrice = priceForTier(variant, tier);
        // Price is copied now: repricing the variant later must not rewrite
        // what this order says was charged.
        const unitPrice = line.unitPrice ?? listPrice;
        const discount = line.discount ?? 0;
        const lineTotal = unitPrice * line.quantity - discount;
        if (lineTotal < 0) {
          throw new BadRequestException(`Discount on ${variant.sku} is more than the line is worth.`);
        }
        // A drop-ship variant is never on the shop floor, so a line against
        // it can only ever be sourced from the supplier -- the caller's
        // choice is honoured for everything else, defaulting to STOCK.
        const fulfillmentType: OrderLineFulfillmentType = variant.isDropShip
          ? 'SUPPLIER_ORDER'
          : line.fulfillmentType ?? 'STOCK';
        return {
          variantId: variant.id,
          description: `${variant.name} (${variant.sku})`,
          quantity: line.quantity,
          unitPrice: new Prisma.Decimal(unitPrice),
          listPrice: new Prisma.Decimal(listPrice),
          discount: new Prisma.Decimal(discount),
          lineTotal: new Prisma.Decimal(lineTotal),
          fulfillmentType,
          // Charged the same as any line, but there is nothing to hand over
          // yet -- this is what the operations worklist chases.
          fulfillmentStatus: fulfillmentType === 'SUPPLIER_ORDER' ? OrderLineFulfillmentStatus.AWAITING_SUPPLIER : null,
        };
      });

      const subtotal = lines.reduce((sum, line) => sum + Number(line.lineTotal), 0);
      const discount = dto.discount ?? 0;
      // A walk-in carries their shoes out of the shop, so shipping on an
      // in-store sale is always a mistake rather than a choice.
      const walkIn = (dto.channel || 'IN_STORE') === 'IN_STORE';
      if (walkIn && dto.shipping) {
        throw new BadRequestException('There is no shipping on an in-store sale.');
      }
      const shipping = walkIn ? 0 : dto.shipping ?? 0;
      if (subtotal - discount + shipping < 0) throw new BadRequestException('The order discount is more than the order is worth.');
      // A code that cannot be used stops the order: silently charging full price would be found out at the counter.
      const code = normaliseVoucherCode(dto.voucherCode);
      const voucher = code
        ? applyVoucher(await tx.voucher.findUnique({ where: { code } }), { goods: subtotal - discount, priceTier: tier })
        : null;
      if (voucher && !voucher.ok) throw new BadRequestException(voucher.message);
      const voucherDiscount = voucher?.ok ? voucher.amount : 0;
      const total = subtotal - discount - voucherDiscount + shipping;

      // An order for a customer on file carries that customer's name, number and email unless the caller gave others, so lists and receipts
      // never call a known customer a walk-in just because the client sent only the id.
      const known = dto.customerId
        ? await tx.customer.findUnique({ where: { id: dto.customerId }, select: { firstName: true, lastName: true, phone: true, email: true } })
        : null;
      const order = await tx.order.create({
        data: {
          orderNumber: await this.nextOrderNumber(tx),
          storeId: dto.storeId,
          customerId: dto.customerId,
          channel: dto.channel || 'IN_STORE',
          priceTier: tier,
          customerName: dto.customerName || (known ? `${known.firstName} ${known.lastName}`.trim() : undefined),
          customerPhone: dto.customerPhone || known?.phone || undefined,
          customerEmail: dto.customerEmail || (known ? realEmail(known.email) ?? undefined : undefined),
          shippingAddress: dto.shippingAddress,
          notes: dto.notes,
          // The shopper's GA ids from their WhatsApp tap, so this sale's GA4 purchase is credited to that visit.
          ...(tapped ? { gaClientId: tapped.gaClientId, gaSessionId: tapped.gaSessionId } : {}),
          subtotal: new Prisma.Decimal(subtotal),
          discount: new Prisma.Decimal(discount + voucherDiscount),
          voucherCode: voucher?.ok ? voucher.code : undefined,
          voucherDiscount: new Prisma.Decimal(voucherDiscount),
          shipping: new Prisma.Decimal(shipping),
          total: new Prisma.Decimal(total),
          createdBy: actor,
          lines: { create: lines },
        },
        include: INCLUDE,
      });

      // Only a STOCK line takes anything off the shop floor. A SUPPLIER_ORDER
      // line is charged the same but has nothing to reserve -- it is not
      // physically ours yet, so StockLevel is left untouched and the
      // operations worklist is what tracks getting it in.
      for (const line of lines) {
        if (line.fulfillmentType !== 'STOCK') continue;
        await this.inventory.record(
          {
            variantId: line.variantId,
            storeId: dto.storeId,
            type: 'SALE',
            quantity: line.quantity,
            reference: order.orderNumber,
            orderId: order.id,
          },
          actor,
          tx,
        );
      }

      // One code, one order: claimed in the same transaction, so two tills entering the same code cannot both have it.
      if (tapped) {
        const claimed = await tx.whatsAppOrderCode.updateMany({ where: { id: tapped.id, orderId: null }, data: { orderId: order.id, attachedAt: new Date() } });
        if (claimed.count !== 1) throw new BadRequestException(`${tapped.code} was just attached to another order.`);
      }

      return order;
    });

    // A sale that takes a size to its reorder level is worth hearing about while there is still time to restock.
    for (const line of placed.lines) {
      if (line.fulfillmentType === 'STOCK') void this.alerts?.checkLowStock(line.variantId, dto.storeId);
    }
    return placed;
  }

  async findAll(query: OrderQueryDto) {
    const { skip, take, search, storeId, status, customerId, from, to, awaitingSupplier, channel, priceTier, tradeOnly } = query;
    const where: Prisma.OrderWhereInput = {
      ...(storeId ? { storeId } : {}),
      ...(status ? { status } : {}),
      ...(customerId ? { customerId } : {}),
      ...(channel ? { channel } : {}),
      ...(priceTier ? { priceTier } : tradeOnly ? { priceTier: { not: 'RETAIL' as const } } : {}),
      ...(from || to
        ? {
            placedAt: {
              ...(from ? { gte: new Date(from) } : {}),
              ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}),
            },
          }
        : {}),
      // The operations worklist: any order still holding a supplier line
      // that has not reached the customer yet.
      ...(awaitingSupplier
        ? {
            lines: {
              some: {
                fulfillmentType: 'SUPPLIER_ORDER',
                fulfillmentStatus: { not: OrderLineFulfillmentStatus.HANDED_TO_CUSTOMER },
              },
            },
          }
        : {}),
      ...searchOr(search, (term) => containsAny(['orderNumber', 'customerName', 'customerPhone'], term)),
    };
    const orderBy: Prisma.OrderOrderByWithRelationInput[] = [{ placedAt: 'desc' }, { id: 'asc' }];
    const page = await paginate(
      (args) => this.prisma.order.findMany({ where, include: INCLUDE, orderBy, ...args }),
      () => this.prisma.order.count({ where }),
      skip,
      take,
    );
    return { ...page, items: page.items.map((order) => ({ ...order, followUp: orderFollowUp(order) })) };
  }

  async findOne(id: string) {
    const order = await this.prisma.order.findUnique({ where: { id }, include: INCLUDE });
    if (!order) throw new NotFoundException(`Order ${id} not found`);
    return { ...order, balance: Number(order.total) - Number(order.amountPaid), followUp: orderFollowUp(order), receipt: orderReceipt(order) };
  }

  /**
   * Moves an order along, refusing a jump the sequence does not allow.
   *
   * `collect` is how the money came in and who says so, given only for someone allowed to record payments. An order is marked Paid
   * once the money has been collected, so marking it records whatever was still to come in.
   */
  /** A WhatsApp order code that exists and is not on another order yet, else a message staff can act on. */
  private async usableOrderCode(tx: Prisma.TransactionClient, code: string) {
    const found = await tx.whatsAppOrderCode.findUnique({ where: { code }, include: { order: { select: { orderNumber: true } } } });
    if (!found) throw new BadRequestException(`No WhatsApp tap with the code ${code} is on record. Check the code in the chat, or leave it empty.`);
    if (found.order) throw new BadRequestException(`${code} is already on order ${found.order.orderNumber}.`);
    return found;
  }

  /**
   * What New order shows as staff type a code: whether it is known, still free, and what the shopper tapped on, so they can tell it is
   * this chat's code before saving. Never the GA ids: those are not for the till.
   */
  async lookupOrderCode(input: string) {
    const code = normaliseOrderCode(input);
    if (!code) return { code: null, found: false, message: 'Codes look like WA-7K3QX.' };
    const found = await this.prisma.whatsAppOrderCode.findUnique({ where: { code }, include: { order: { select: { id: true, orderNumber: true } } } });
    if (!found) return { code, found: false, message: `No WhatsApp tap with the code ${code} is on record.` };
    return {
      code,
      found: true,
      usedBy: found.order ? { id: found.order.id, orderNumber: found.order.orderNumber } : null,
      items: sanitiseOrderCodeItems(found.items),
      valueKes: found.valueKes != null ? Number(found.valueKes) : null,
      tappedAt: found.createdAt,
      message: found.order ? `Already on order ${found.order.orderNumber}.` : describeOrderCode(found),
    };
  }

  /**
   * The GA4 purchase for a sale staff recorded, when the order is tied to a website visitor (a WhatsApp order code gave it their GA ids).
   * A sale with no visitor behind it (a walk-in, a phone call) is not sent: GA would count it as a website sale from nowhere. Website
   * checkouts are sent by CheckoutService when Paystack confirms them. Never throws: recording a payment does not wait on Google.
   */
  private async sendGa4Purchase(orderId: string) {
    if (!this.ga4?.configured) return;
    try {
      const order = await this.prisma.order.findUnique({ where: { id: orderId }, include: INCLUDE });
      if (!order?.gaClientId || order.channel === 'WEBSITE') return;
      await this.ga4.trackPurchase({
        orderNumber: order.orderNumber,
        amountPaid: Number(order.amountPaid),
        voucherCode: order.voucherCode,
        gaClientId: order.gaClientId,
        gaSessionId: order.gaSessionId,
        // Named like the website's items: the product, then the size, so a WhatsApp sale lines up with the views and carts before it.
        lines: order.lines.map((line) => {
          const size = lineSize(line);
          return {
            sku: line.variant?.sku ?? line.description,
            description: size ? `${lineName(line)} — ${size}` : lineName(line),
            quantity: line.quantity,
            lineTotal: Number(line.lineTotal),
          };
        }),
      });
    } catch {
      // Logged nowhere on purpose: the conversion services already warn about their own failures, and a missing order is not one.
    }
  }

  async setStatus(id: string, status: OrderStatus, notes?: string, reason?: string, collect?: { method: string; actor: string }) {
    const order = await this.findOne(id);
    if (order.status === status) return order;

    if (!NEXT[order.status].includes(status)) {
      throw new BadRequestException(
        `An order that is ${order.status} cannot become ${status}. Allowed: ${
          NEXT[order.status].join(', ') || 'nothing — this order is closed'
        }.`,
      );
    }

    // "Paid" is a statement about money, so it goes through recordPayment like any other: moving the label on its own left the
    // customer showing as owing and the takings missing from the books.
    const outstanding = Number(order.total) - Number(order.amountPaid);
    if (status === 'PAID' && outstanding > 0.001) {
      if (!collect) {
        throw new ForbiddenException(`${order.orderNumber} still has ${outstanding.toLocaleString()} to come in: marking it paid needs permission to record payments.`);
      }
      await this.recordPayment(id, { amount: outstanding, method: collect.method }, collect.actor);
      if (notes) await this.prisma.order.update({ where: { id }, data: { notes } });
      return this.findOne(id);
    }

    // Cancelling or refunding puts the goods back; they never left the shop.
    // A SUPPLIER_ORDER line never took stock in the first place -- there is
    // nothing to return -- so it is simply left as-is; per-line cancellation
    // for a supplier line not yet fulfilled is handled separately.
    if (status === 'CANCELLED' || status === 'REFUNDED') {
      await this.prisma.$transaction(async (tx) => {
        for (const line of order.lines) {
          if (line.fulfillmentType !== 'STOCK') continue;
          await this.inventory.record(
            {
              variantId: line.variantId,
              storeId: order.storeId,
              type: 'RETURN',
              quantity: line.quantity,
              reference: order.orderNumber,
              orderId: order.id,
              notes: `Order ${status.toLowerCase()}`,
            },
            'system',
            tx,
          );
        }
        // Pairs sold from a pickup were not sold after all.
        if (order.consignmentId) await releaseFromConsignment(tx, order.consignmentId, order.lines);
      });

      // Their cost was booked when the pickup was reported sold, so it comes back off the books.
      if (order.consignmentId) await this.posting.reverseOrderCost(id);

      // Outside the transaction above: LedgerService.reverseJournal opens its
      // own internal $transaction and cannot be nested inside another one. A
      // commission already PAID out is left alone -- see CommissionService's
      // own doc comment on why that clawback is out of scope.
      await this.commission.reverseForOrder(id);
    }

    // The goods leave the balance sheet once they are actually handed over.
    if (status === 'DELIVERED') {
      await this.posting.postOrderCost(id);
    }

    const saved = await this.prisma.order.update({
      where: { id },
      data: {
        status,
        ...(notes ? { notes } : {}),
        ...(status === 'DELIVERED' ? { fulfilledAt: new Date() } : {}),
        ...(status === 'CANCELLED' ? { cancelledAt: new Date() } : {}),
        // Why it ended this way, for whoever reads the sales report later.
        ...((status === 'CANCELLED' || status === 'REFUNDED') && reason?.trim() ? { closeReason: reason.trim() } : {}),
      },
      include: INCLUDE,
    });
    // Tell the customer on their phone, if they use the app signed in. Never awaited: a push must not hold up or fail the change.
    void this.push?.notifyOrderStatus({ orderNumber: saved.orderNumber, customerId: saved.customerId, status: saved.status });
    return saved;
  }

  /**
   * Sequence a SUPPLIER_ORDER line moves through, same idea as order status:
   * chasing the supplier, then the customer, are different jobs and neither
   * should be skippable by accident.
   */
  private static readonly NEXT_LINE_STATUS: Record<OrderLineFulfillmentStatus, OrderLineFulfillmentStatus[]> = {
    AWAITING_SUPPLIER: ['ORDERED_FROM_SUPPLIER'],
    ORDERED_FROM_SUPPLIER: ['RECEIVED'],
    RECEIVED: ['HANDED_TO_CUSTOMER'],
    HANDED_TO_CUSTOMER: [],
  };

  /**
   * Advances one SUPPLIER_ORDER line -- ordered from the supplier, received,
   * then handed over. This is the operations worklist's counterpart to
   * setStatus: it tracks a promise to source an item rather than a stock
   * movement, so it never touches StockLevel.
   */
  async updateLineFulfillment(orderId: string, lineId: string, dto: UpdateOrderLineFulfillmentDto, actor = 'system') {
    const line = await this.prisma.orderLine.findUnique({
      where: { id: lineId },
      include: { order: { select: { orderNumber: true, storeId: true } }, sourcing: { include: { supplier: { select: { name: true } } } } },
    });
    if (!line || line.orderId !== orderId) throw new NotFoundException(`Line ${lineId} not found on order ${orderId}`);
    if (line.fulfillmentType !== 'SUPPLIER_ORDER') {
      throw new BadRequestException('Only a SUPPLIER_ORDER line has a fulfillment sequence to advance.');
    }
    const current = line.fulfillmentStatus ?? OrderLineFulfillmentStatus.AWAITING_SUPPLIER;
    if (current === dto.status) return line;
    if (!OrderService.NEXT_LINE_STATUS[current].includes(dto.status)) {
      throw new BadRequestException(
        `A line that is ${current} cannot become ${dto.status}. Allowed: ${
          OrderService.NEXT_LINE_STATUS[current].join(', ') || 'nothing — already handed over'
        }.`,
      );
    }
    // Either a supplier bill or the quick sourcing record (which shop or supplier) says where it is coming from.
    if (dto.status === 'ORDERED_FROM_SUPPLIER' && !dto.supplierInvoiceId && !line.supplierInvoiceId && !line.sourcing) {
      throw new BadRequestException('Say which shop or supplier this is coming from (Sourcing), or link the supplier invoice, before marking it ordered.');
    }

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.orderLine.update({
        where: { id: lineId },
        data: {
          fulfillmentStatus: dto.status,
          ...(dto.supplierInvoiceId ? { supplierInvoiceId: dto.supplierInvoiceId } : {}),
        },
      });
      // Arriving and being handed over are logged as pass-through movements, never on the shop's own count.
      const unit = line.sourcing?.costKes ? Number(line.sourcing.costKes) / line.quantity : null;
      const log = (direction: 'IN' | 'OUT') => this.inventory.logSourced(tx, {
        variantId: line.variantId, storeId: line.order.storeId, quantity: line.quantity, direction, orderId,
        reference: line.order.orderNumber, source: line.sourcing?.supplier.name, unitCostKes: unit, actor,
      });
      if (dto.status === 'RECEIVED') {
        await log('IN');
        if (line.sourcing && !line.sourcing.deliveredAt) {
          await tx.lineSourcing.update({ where: { id: line.sourcing.id }, data: { deliveredAt: new Date(), updatedBy: actor } });
        }
      }
      if (dto.status === 'HANDED_TO_CUSTOMER') await log('OUT');
      return updated;
    });
  }

  /**
   * Records money against an order.
   *
   * Overpayment is refused rather than absorbed: it is nearly always a
   * mis-keyed amount, and silently accepting it makes the day's takings wrong.
   */
  async recordPayment(id: string, dto: RecordOrderPaymentDto, actor = 'system') {
    const order = await this.findOne(id);
    if (order.status === 'CANCELLED' || order.status === 'REFUNDED') {
      throw new BadRequestException(`Order ${order.orderNumber} is ${order.status.toLowerCase()}.`);
    }

    const outstanding = Number(order.total) - Number(order.amountPaid);
    if (dto.amount > outstanding + 0.001) {
      throw new BadRequestException(
        `That is more than the ${outstanding.toLocaleString()} outstanding on this order.`,
      );
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const payment = await tx.orderPayment.create({
        data: {
          orderId: id,
          amount: new Prisma.Decimal(dto.amount),
          method: dto.method,
          reference: dto.reference,
          receivedBy: actor,
        },
      });

      // The takings reach the ledger in the same transaction as the payment,
      // so the books cannot disagree with the till about what came in.
      await this.posting.postOrderPayment(payment.id, tx);

      const paid = Number(order.amountPaid) + dto.amount;
      const settled = paid >= Number(order.total) - 0.001;
      const transitioningToPaid = settled && order.status === 'PENDING';
      // Sold from a pickup: the customer has had the goods all along, so paying it off finishes it. There is nothing to pack or send.
      const handedOver = transitioningToPaid && Boolean(order.consignmentId);

      const updated = await tx.order.update({
        where: { id },
        data: {
          amountPaid: new Prisma.Decimal(paid),
          // Settling in full moves a pending order on; a part payment leaves
          // it where it is.
          ...(transitioningToPaid ? { status: handedOver ? OrderStatus.DELIVERED : OrderStatus.PAID } : {}),
          ...(handedOver ? { fulfilledAt: new Date() } : {}),
        },
        include: INCLUDE,
      });

      if (transitioningToPaid) {
        await this.commission.accrue(id, tx);
      }

      return updated;
    });

    // A pickup sale goes straight to Delivered and is not a website conversion, so it is not counted here.
    const transitionedToPaid = updated.status === 'PAID' && order.status !== 'PAID';

    // A pickup sale (straight to Delivered at the till) is not pushed: the customer is standing in the shop.
    if (transitionedToPaid) {
      void this.push?.notifyOrderStatus({ orderNumber: updated.orderNumber, customerId: updated.customerId, status: updated.status });
    }

    // WhatsApp orders specifically, per the notification scope -- an in-store
    // walk-in settling at the till is not one of the events worth an email.
    if (transitionedToPaid && updated.channel === 'WHATSAPP') {
      void this.ownerNotification.notifyOrderPaid({
        orderNumber: updated.orderNumber,
        channel: updated.channel,
        customerName: updated.customerName,
        customerPhone: updated.customerPhone,
        customerEmail: updated.customerEmail,
        total: Number(updated.total),
      });
    }

    // Every channel here, not just WhatsApp -- unlike the owner-notification
    // email above (deliberately scoped to one channel), a sale is a real ad
    // conversion regardless of how staff recorded the payment. Complements
    // checkout.service.ts's own call for the online-checkout path; this one
    // covers a payment staff record by hand (WhatsApp order, in-store
    // walk-in, or completing a part-payment).
    if (transitionedToPaid) {
      void this.xConversion.trackPurchase({
        orderNumber: updated.orderNumber,
        email: updated.customerEmail,
        phone: updated.customerPhone,
      });
      void this.tiktokConversion.trackPurchase({
        orderNumber: updated.orderNumber,
        email: updated.customerEmail,
        phone: updated.customerPhone,
        value: Number(updated.total),
      });
      // GA4 only for a sale tied to a website visitor (a WhatsApp order code); see sendGa4Purchase.
      void this.sendGa4Purchase(updated.id);
    }

    return updated;
  }

  /**
   * What sold, over a period.
   *
   * "Sold" means confirmed: PENDING is an order rung up but not yet paid, and
   * counting it as revenue overstates takings by whatever is still sitting
   * unconfirmed at the till. It gets its own `unconfirmed` figure instead of
   * being folded into (or silently excluded from) the headline numbers, so
   * staff can see it without it inflating revenue/collected/outstanding.
   *
   * `byStatus`/`byChannel` are a distribution, not a revenue figure -- they
   * still include PENDING (alongside every other live status) so the shop can
   * see how many orders are stuck unconfirmed, which the confirmed-only
   * totals below cannot show.
   */
  async salesSummary(query: { storeId?: string; from?: string; to?: string }) {
    const dateWhere: Prisma.OrderWhereInput = {
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(query.from || query.to
        ? {
            placedAt: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(`${query.to}T23:59:59.999Z`) } : {}),
            },
          }
        : {}),
    };
    const liveWhere: Prisma.OrderWhereInput = { ...dateWhere, status: { notIn: ['CANCELLED', 'REFUNDED'] } };
    const confirmedWhere: Prisma.OrderWhereInput = {
      ...dateWhere,
      status: { notIn: ['CANCELLED', 'REFUNDED', 'PENDING'] },
    };

    const [totals, unconfirmed, byStatus, byChannel, byTier] = await Promise.all([
      this.prisma.order.aggregate({ where: confirmedWhere, _count: true, _sum: { total: true, amountPaid: true } }),
      this.prisma.order.aggregate({ where: { ...dateWhere, status: 'PENDING' }, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['status'], where: liveWhere, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['channel'], where: confirmedWhere, _count: true, _sum: { total: true } }),
      this.prisma.order.groupBy({ by: ['priceTier'], where: confirmedWhere, _count: true, _sum: { total: true } }),
    ]);

    const revenue = Number(totals._sum.total ?? 0);
    const collected = Number(totals._sum.amountPaid ?? 0);

    return {
      orderCount: totals._count,
      revenue,
      collected,
      outstanding: revenue - collected,
      averageOrderValue: totals._count ? revenue / totals._count : 0,
      // Not sales -- orders placed but not yet paid, shown separately so
      // they can be chased without inflating the figures above.
      unconfirmed: {
        count: unconfirmed._count,
        value: Number(unconfirmed._sum.total ?? 0),
      },
      byStatus: byStatus.map((row) => ({
        status: row.status,
        count: row._count,
        value: Number(row._sum.total ?? 0),
      })),
      // Which route the sale actually came through -- card checkout, a
      // WhatsApp order rung up at the till, or a walk-in -- since the same
      // revenue figure says nothing about where the demand is coming from.
      byChannel: byChannel.map((row) => ({
        channel: row.channel,
        count: row._count,
        value: Number(row._sum.total ?? 0),
      })),
      // Which price list the sale was made at: retail shoppers against resellers and wholesale buyers.
      byTier: byTier.map((row) => ({
        tier: row.priceTier,
        count: row._count,
        value: Number(row._sum.total ?? 0),
      })),
    };
  }
}

import { BadRequestException, ForbiddenException, Injectable, NotFoundException, Optional } from '@nestjs/common';
import { ConsignmentStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SalesPostingService } from '../sales-posting/sales-posting.service';
import { AlertsService } from '../alerts/alerts.service';
import { CreateConsignmentDto, ReturnConsignmentDto, SellConsignmentDto } from './dto/consignment.dto';
import { ConsignmentQueryDto } from './dto/consignment-query.dto';
import { ConsignmentAnalyticsQueryDto } from './dto/consignment-analytics-query.dto';
import { PickupFact, aging, byProduct, byReseller, figures, heldOn, pickupMoney } from './consignment.metrics';
import { customerDisplayName } from '../customer/customer-name';
import { nextReference, retryOnDuplicateReference } from '../common/next-reference';
import { containsAny, paginate, searchOr } from '../common/pagination.util';
import { priceForTier } from '../common/price-for-tier';
import { buildPickupSlip } from '../common/pickup-slip';
import { realEmail } from '../common/contact-email';
import { windowForDate } from '../daily-report/daily-report.window';

/** The agreed holding period before unsold stock is due back. */
export const HOLDING_DAYS = 3;

const ORDERS_SELECT = {
  select: {
    id: true, orderNumber: true, status: true, total: true, amountPaid: true, placedAt: true,
    lines: { select: { variantId: true, quantity: true, unitPrice: true, lineTotal: true } },
  },
  orderBy: { placedAt: 'asc' },
} satisfies Prisma.Consignment$ordersArgs;

const INCLUDE = {
  customer: {
    select: {
      id: true, code: true, businessName: true, firstName: true, lastName: true,
      phone: true, priceTier: true,
    },
  },
  store: { select: { id: true, code: true, name: true } },
  lines: {
    include: {
      variant: {
        select: {
          id: true, sku: true, name: true,
          product: { select: { id: true, name: true, brand: true, featuredImageUrl: true, imageUrls: true } },
        },
      },
    },
  },
  payments: { orderBy: { receivedAt: 'asc' } },
  orders: ORDERS_SELECT,
} satisfies Prisma.ConsignmentInclude;

type Row = Prisma.ConsignmentGetPayload<{ include: typeof INCLUDE }>;

const num = (v: Prisma.Decimal | number | null | undefined) => Number(v ?? 0);

function imageOf(product: { featuredImageUrl: string | null; imageUrls: Prisma.JsonValue | string[] }): string | null {
  const gallery = Array.isArray(product.imageUrls) ? (product.imageUrls as string[]) : [];
  return product.featuredImageUrl || gallery[0] || null;
}

const moneyOf = (row: { soldValue: Prisma.Decimal; amountPaid: Prisma.Decimal; orders: Array<{ status: string; total: Prisma.Decimal; amountPaid: Prisma.Decimal; placedAt?: Date }> }) => ({
  soldValue: num(row.soldValue),
  amountPaid: num(row.amountPaid),
  orders: row.orders.map((o) => ({ status: o.status, total: num(o.total), amountPaid: num(o.amountPaid), placedAt: o.placedAt })),
});

@Injectable()
export class ConsignmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: SalesPostingService,
    @Optional() private readonly alerts?: AlertsService,
  ) {}

  /**
   * Hands goods to a reseller to show or sell.
   *
   * Nothing is sold yet, so no order is made: the stock moves off the shop floor into the consignment bucket (still owned, not sellable
   * over the counter) until the reseller reports it sold, which makes the order, or brings it back, which cancels the pickup.
   */
  async create(dto: CreateConsignmentDto, actor = 'system') {
    // The same size entered twice is one line.
    const wanted = new Map<string, { variantId: string; quantity: number; unitPrice?: number }>();
    for (const line of dto.lines) {
      const seen = wanted.get(line.variantId);
      if (seen) seen.quantity += line.quantity;
      else wanted.set(line.variantId, { ...line });
    }

    const created = await retryOnDuplicateReference(() => this.prisma.$transaction(async (tx) => {
      const [customer, store] = await Promise.all([
        tx.customer.findUnique({ where: { id: dto.customerId } }),
        tx.store.findUnique({ where: { id: dto.storeId } }),
      ]);
      if (!customer) throw new NotFoundException(`Customer ${dto.customerId} not found`);
      if (!store) throw new NotFoundException(`Store ${dto.storeId} not found`);
      if (!customer.isActive) {
        throw new BadRequestException(`${customerDisplayName(customer)} is not active.`);
      }
      // Stock only goes out on consignment to a trade account. A retail
      // customer taking stock away unpaid is not a consignment, it is a debt.
      if (customer.priceTier === 'RETAIL') {
        throw new BadRequestException(
          `${customerDisplayName(customer)} is a retail customer. Set them to reseller or wholesale first.`,
        );
      }

      const tier = dto.priceTier ?? customer.priceTier;
      const variants = await tx.productVariant.findMany({
        where: { id: { in: [...wanted.keys()] } },
        include: { product: { select: { name: true } } },
      });
      const byId = new Map(variants.map((variant) => [variant.id, variant]));

      const lines = [...wanted.values()].map((line) => {
        const variant = byId.get(line.variantId);
        if (!variant) throw new NotFoundException(`Variant ${line.variantId} not found`);
        // Fixed now: a price rise next month does not change what is owed on
        // stock already sitting in their shop.
        const unitPrice = line.unitPrice ?? priceForTier(variant, tier);
        return {
          variantId: variant.id,
          description: `${variant.name} (${variant.sku})`,
          quantityOut: line.quantity,
          unitPrice: new Prisma.Decimal(unitPrice),
        };
      });

      const totalValue = lines.reduce(
        (sum, line) => sum + Number(line.unitPrice) * line.quantityOut,
        0,
      );

      if (Number(customer.creditLimit) > 0) {
        const outstanding = await this.outstandingFor(customer.id, tx);
        if (outstanding + totalValue > Number(customer.creditLimit)) {
          throw new BadRequestException(
            `${customerDisplayName(customer)} would be holding ${(outstanding + totalValue).toLocaleString()} against a limit of ${Number(customer.creditLimit).toLocaleString()}.`,
          );
        }
      }

      // A date on its own means "by the end of that day" in the shop.
      const due = dto.dueDate
        ? /^\d{4}-\d{2}-\d{2}$/.test(dto.dueDate)
          ? new Date(windowForDate(dto.dueDate).end.getTime() - 1)
          : new Date(dto.dueDate)
        : new Date(Date.now() + HOLDING_DAYS * 24 * 60 * 60 * 1000);
      if (Number.isNaN(due.getTime())) throw new BadRequestException(`${dto.dueDate} is not a date.`);

      const consignment = await tx.consignment.create({
        data: {
          reference: await nextReference(tx.consignment, 'reference', 'CON'),
          customerId: dto.customerId,
          storeId: dto.storeId,
          priceTier: tier,
          totalValue: new Prisma.Decimal(totalValue),
          dueDate: due,
          notes: dto.notes,
          createdBy: actor,
          lines: { create: lines },
        },
      });

      for (const line of wanted.values()) {
        const variant = byId.get(line.variantId)!;
        await this.moveStock(tx, {
          variantId: line.variantId,
          storeId: dto.storeId,
          quantity: line.quantity,
          direction: 'OUT',
          reference: consignment.reference,
          actor,
          label: `${variant.product.name} ${variant.name}`,
        });
      }

      return consignment;
    }));

    for (const variantId of wanted.keys()) void this.alerts?.checkLowStock(variantId, dto.storeId);
    return this.findOne(created.id);
  }

  /**
   * Moves stock between the shop floor and the consignment bucket.
   *
   * Both counts change together and a movement is written for each, so the
   * running totals and the audit trail can never disagree about where a pair
   * of shoes is.
   */
  private async moveStock(
    tx: Prisma.TransactionClient,
    params: {
      variantId: string; storeId: string; quantity: number;
      direction: 'OUT' | 'RETURN' | 'SOLD';
      reference: string; actor: string; label?: string;
    },
  ) {
    const key = { variantId_storeId: { variantId: params.variantId, storeId: params.storeId } };
    const level = await tx.stockLevel.findUnique({ where: key });
    const variant = await tx.productVariant.findUnique({ where: { id: params.variantId }, select: { costKes: true } });
    // Each row carries the count it changed before and after: the floor for OUT and RETURN, the consignment count for SOLD.
    const movement = (type: 'CONSIGNMENT_OUT' | 'CONSIGNMENT_RETURN' | 'CONSIGNMENT_SOLD', quantity: number, after: number) =>
      tx.stockMovement.create({
        data: {
          variantId: params.variantId, storeId: params.storeId, type, quantity, reference: params.reference, createdBy: params.actor,
          bucket: type === 'CONSIGNMENT_SOLD' ? 'CONSIGNMENT' : 'FLOOR',
          quantityBefore: after - quantity, quantityAfter: after,
          unitCostKes: variant?.costKes ?? undefined,
        },
      });

    if (params.direction === 'OUT') {
      const onFloor = level?.quantity ?? 0;
      if (onFloor < params.quantity) {
        throw new BadRequestException(
          `Only ${onFloor} of ${params.label ?? 'this item'} on the shop floor; cannot send out ${params.quantity}.`,
        );
      }
      const updated = await tx.stockLevel.update({ where: key, data: { quantity: { decrement: params.quantity }, onConsignment: { increment: params.quantity } } });
      await movement('CONSIGNMENT_OUT', -params.quantity, updated.quantity);
      return;
    }

    const held = level?.onConsignment ?? 0;
    if (held < params.quantity) {
      throw new BadRequestException(
        `Only ${held} recorded as out with resellers; cannot account for ${params.quantity}.`,
      );
    }

    if (params.direction === 'RETURN') {
      // Comes back to the shop floor, so it is sellable again.
      const updated = await tx.stockLevel.update({ where: key, data: { quantity: { increment: params.quantity }, onConsignment: { decrement: params.quantity } } });
      await movement('CONSIGNMENT_RETURN', params.quantity, updated.quantity);
      return;
    }

    // SOLD: it leaves for good, so only the consignment bucket drops.
    const updated = await tx.stockLevel.update({ where: key, data: { onConsignment: { decrement: params.quantity } } });
    await movement('CONSIGNMENT_SOLD', -params.quantity, updated.onConsignment);
  }

  /** Value a reseller is holding that is neither paid for nor returned. */
  private async outstandingFor(customerId: string, tx: Prisma.TransactionClient) {
    const open = await tx.consignment.findMany({
      where: { customerId, status: 'OPEN' },
      include: { lines: true },
    });
    return open.reduce(
      (sum, consignment) => sum + consignment.lines.reduce((n, line) => n + heldOn(line) * Number(line.unitPrice), 0),
      0,
    );
  }

  /** The pickup, held against anyone else changing it until this is done: two taps must not sell the same pair twice. */
  private async lockOpen(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id FROM "Consignment" WHERE id = ${id} FOR UPDATE`;
    const consignment = await tx.consignment.findUnique({
      where: { id },
      include: { lines: { include: { variant: { include: { product: { select: { name: true } } } } } }, customer: true },
    });
    if (!consignment) throw new NotFoundException(`Consignment ${id} not found`);
    if (consignment.status !== 'OPEN') {
      const how: Record<ConsignmentStatus, string> = { OPEN: 'open', SETTLED: 'closed as sold', CANCELLED: 'cancelled', WRITTEN_OFF: 'written off' };
      throw new BadRequestException(`${consignment.reference} is already ${how[consignment.status]}.`);
    }
    return consignment;
  }

  /** Closes a pickup once nothing is out: sold if anything sold, otherwise cancelled. */
  private async closeIfDone(tx: Prisma.TransactionClient, id: string, reason?: string) {
    const lines = await tx.consignmentLine.findMany({ where: { consignmentId: id } });
    const stillOut = lines.reduce((sum, line) => sum + heldOn(line), 0);
    if (stillOut === 0) {
      const sold = lines.some((line) => line.quantitySold > 0);
      await tx.consignment.update({
        where: { id },
        data: { status: sold ? ConsignmentStatus.SETTLED : ConsignmentStatus.CANCELLED, closedAt: new Date(), ...(reason ? { closeReason: reason } : {}) },
      });
    }
    return stillOut;
  }

  /**
   * The reseller sold some or all of what they were holding: those pairs become an order, and any that came back go on the shelf.
   *
   * Nothing is counted twice:
   *  - stock: the pairs leave the consignment bucket as sold. The order takes nothing off the shop floor, because they are not on it;
   *  - cost of goods: booked once, as the order's own cost entry;
   *  - money: lives on the order. Paid in full it is Delivered (they already have the goods); otherwise it is Unpaid until it is.
   */
  async sell(id: string, dto: SellConsignmentDto, actor = 'system', canPay = false) {
    const paying = Number(dto.payment?.amount ?? 0);
    if (paying > 0 && !canPay) throw new ForbiddenException('Recording the money needs permission to record payments. Create the order without a payment.');

    const result = await retryOnDuplicateReference(() => this.prisma.$transaction(async (tx) => {
      const consignment = await this.lockOpen(tx, id);

      const entries = dto.lines ?? consignment.lines.filter((l) => heldOn(l) > 0).map((l) => ({ lineId: l.id, sold: heldOn(l), returned: 0, unitPrice: undefined }));
      if (new Set(entries.map((e) => e.lineId)).size !== entries.length) throw new BadRequestException('Each item can only be reported once.');

      const reported = entries.map((entry) => {
        const line = consignment.lines.find((item) => item.id === entry.lineId);
        if (!line) throw new NotFoundException(`Line ${entry.lineId} is not on ${consignment.reference}`);
        const sold = entry.sold ?? 0;
        const returned = entry.returned ?? 0;
        if (sold + returned > heldOn(line)) {
          throw new BadRequestException(`${line.variant.product.name} ${line.variant.name}: only ${heldOn(line)} still with them, but ${sold + returned} reported.`);
        }
        return { line, sold, returned, unitPrice: entry.unitPrice ?? Number(line.unitPrice) };
      });

      const sales = reported.filter((r) => r.sold > 0);
      if (!sales.length) throw new BadRequestException('Nothing is marked as sold. To take pairs back, use "Came back".');

      const total = sales.reduce((sum, r) => sum + r.unitPrice * r.sold, 0);
      if (paying > total + 0.001) throw new BadRequestException(`That is more than the ${total.toLocaleString()} for what was sold.`);
      const settled = paying >= total - 0.001;
      const customer = consignment.customer;
      const now = new Date();

      const order = await tx.order.create({
        data: {
          orderNumber: await nextReference(tx.order, 'orderNumber', 'DE'),
          storeId: consignment.storeId,
          customerId: consignment.customerId,
          consignmentId: consignment.id,
          channel: 'CONSIGNMENT',
          priceTier: consignment.priceTier,
          customerName: customerDisplayName(customer),
          customerPhone: customer.phone || undefined,
          customerEmail: realEmail(customer.email) ?? undefined,
          notes: `Sold from pickup ${consignment.reference}.`,
          subtotal: new Prisma.Decimal(total),
          total: new Prisma.Decimal(total),
          status: settled ? 'DELIVERED' : 'PENDING',
          fulfilledAt: settled ? now : null,
          amountPaid: new Prisma.Decimal(paying),
          createdBy: actor,
          lines: {
            create: sales.map(({ line, sold, unitPrice }) => ({
              variantId: line.variantId,
              description: line.description,
              quantity: sold,
              unitPrice: new Prisma.Decimal(unitPrice),
              listPrice: line.unitPrice,
              discount: new Prisma.Decimal(0),
              lineTotal: new Prisma.Decimal(unitPrice * sold),
              fulfillmentType: 'STOCK' as const,
            })),
          },
        },
      });

      for (const { line, sold, returned } of reported) {
        const move = { variantId: line.variantId, storeId: consignment.storeId, reference: consignment.reference, actor };
        if (sold > 0) await this.moveStock(tx, { ...move, quantity: sold, direction: 'SOLD' });
        if (returned > 0) await this.moveStock(tx, { ...move, quantity: returned, direction: 'RETURN' });
        if (sold > 0 || returned > 0) {
          await tx.consignmentLine.update({ where: { id: line.id }, data: { quantitySold: { increment: sold }, quantityReturned: { increment: returned } } });
        }
      }

      // The pairs have left for good: their cost goes now, as the order's own entry.
      await this.posting.postOrderCost(order.id, tx);

      if (paying > 0) {
        const payment = await tx.orderPayment.create({
          data: { orderId: order.id, amount: new Prisma.Decimal(paying), method: dto.payment!.method || 'MPESA', reference: dto.payment!.reference, receivedBy: actor },
        });
        await this.posting.postOrderPayment(payment.id, tx);
      }

      const stillOut = await this.closeIfDone(tx, consignment.id);

      return {
        orderId: order.id,
        orderNumber: order.orderNumber,
        total,
        paid: paying,
        pairs: sales.reduce((n, r) => n + r.sold, 0),
        returned: reported.reduce((n, r) => n + r.returned, 0),
        stillOut,
      };
    }));

    return result;
  }

  /**
   * Pairs that came back unsold. With no lines, everything still out: the pickup is cancelled (or closed as sold, if some of it had
   * already sold). No order is ever made for these.
   */
  async returnPairs(id: string, dto: ReturnConsignmentDto, actor = 'system') {
    await this.prisma.$transaction(async (tx) => {
      const consignment = await this.lockOpen(tx, id);
      const entries = dto.lines ?? consignment.lines.filter((l) => heldOn(l) > 0).map((l) => ({ lineId: l.id, quantity: heldOn(l) }));
      if (!entries.length) throw new BadRequestException(`Nothing is still out on ${consignment.reference}.`);
      if (new Set(entries.map((e) => e.lineId)).size !== entries.length) throw new BadRequestException('Each item can only be reported once.');

      for (const entry of entries) {
        const line = consignment.lines.find((item) => item.id === entry.lineId);
        if (!line) throw new NotFoundException(`Line ${entry.lineId} is not on ${consignment.reference}`);
        if (entry.quantity > heldOn(line)) {
          throw new BadRequestException(`${line.variant.product.name} ${line.variant.name}: only ${heldOn(line)} still with them.`);
        }
        await this.moveStock(tx, {
          variantId: line.variantId, storeId: consignment.storeId, quantity: entry.quantity,
          direction: 'RETURN', reference: consignment.reference, actor,
        });
        await tx.consignmentLine.update({ where: { id: line.id }, data: { quantityReturned: { increment: entry.quantity } } });
      }

      await this.closeIfDone(tx, id, dto.reason?.trim() || undefined);
    });
    return this.findOne(id);
  }

  async findAll(query: ConsignmentQueryDto) {
    const { skip, take, search, customerId, storeId, status, overdueOnly } = query;
    const where: Prisma.ConsignmentWhereInput = {
      ...(customerId ? { customerId } : {}),
      ...(storeId ? { storeId } : {}),
      ...(status ? { status } : {}),
      // Overdue is derived (OPEN + past due date), so it is expressed directly
      // as a where clause rather than filtered after the fact -- that way it
      // composes with skip/take instead of being applied to a full in-memory
      // fetch.
      ...(overdueOnly ? { status: ConsignmentStatus.OPEN, dueDate: { lt: new Date() } } : {}),
      ...searchOr(search, (term) =>
        containsAny(['reference', 'customer.businessName', 'customer.firstName', 'customer.lastName', 'customer.phone', 'store.name'], term),
      ),
    };

    const page = await paginate(
      (args) => this.prisma.consignment.findMany({ where, include: INCLUDE, orderBy: [{ issuedAt: 'desc' }, { id: 'asc' }], ...args }),
      () => this.prisma.consignment.count({ where }),
      skip,
      take,
    );

    return { ...page, items: page.items.map((row) => this.decorate(row)) };
  }

  /** Totals for the cards at the top of the screen: what is out and owed right now. */
  async stats() {
    const now = new Date();
    const [open, overdueCount, money] = await Promise.all([
      this.prisma.consignment.findMany({
        where: { status: ConsignmentStatus.OPEN },
        select: { lines: { select: { quantityOut: true, quantitySold: true, quantityReturned: true, unitPrice: true } } },
      }),
      this.prisma.consignment.count({
        where: { status: ConsignmentStatus.OPEN, dueDate: { lt: now } },
      }),
      // Per pickup and per order, the same way the analytics count it, so an overpaid order never hides another that is owing.
      this.prisma.consignment.findMany({
        select: { soldValue: true, amountPaid: true, orders: { select: { status: true, total: true, amountPaid: true } } },
      }),
    ]);

    const lines = open.flatMap((row) => row.lines);
    return {
      openPickups: open.length,
      unitsHeld: lines.reduce((sum, line) => sum + heldOn(line), 0),
      valueOut: lines.reduce((sum, line) => sum + heldOn(line) * num(line.unitPrice), 0),
      owed: Math.round(money.reduce((sum, row) => sum + pickupMoney(moneyOf(row)).owed, 0) * 100) / 100,
      overdue: overdueCount,
    };
  }

  /**
   * What happened with resellers in a window, as opposed to stats() above,
   * which is always "what is out right now" regardless of period.
   */
  async activity(from?: string, to?: string, storeId?: string) {
    const between = from || to
      ? { ...(from ? { gte: new Date(from) } : {}), ...(to ? { lte: new Date(`${to}T23:59:59.999Z`) } : {}) }
      : undefined;

    const [issued, onPickups, onOrders] = await Promise.all([
      this.prisma.consignment.aggregate({
        where: { ...(storeId ? { storeId } : {}), ...(between ? { issuedAt: between } : {}) },
        _count: { _all: true },
        _sum: { totalValue: true },
      }),
      this.prisma.consignmentPayment.aggregate({
        where: { ...(storeId ? { consignment: { storeId } } : {}), ...(between ? { receivedAt: between } : {}) },
        _sum: { amount: true },
      }),
      this.prisma.orderPayment.aggregate({
        where: { order: { consignmentId: { not: null }, ...(storeId ? { storeId } : {}) }, ...(between ? { receivedAt: between } : {}) },
        _sum: { amount: true },
      }),
    ]);

    return {
      pickupsIssued: issued._count._all,
      valueIssued: num(issued._sum.totalValue),
      collected: num(onPickups._sum.amount) + num(onOrders._sum.amount),
    };
  }

  /**
   * How consignments turn out, for the pickups taken in a stretch of time: across resellers and wholesalers, or for one of them.
   * "Of what they took then, how much sold, came back or is still out, and what has it earned."
   */
  async analytics(query: ConsignmentAnalyticsQueryDto, now = new Date()) {
    const { from, to, customerId, storeId, priceTier } = query;
    for (const key of [from, to]) {
      if (key && new Date(`${key}T00:00:00Z`).toISOString().slice(0, 10) !== key) throw new BadRequestException(`${key} is not a real date.`);
    }
    if (from && to && to < from) throw new BadRequestException('The end date is before the start date.');

    const rows = await this.prisma.consignment.findMany({
      where: {
        ...(customerId ? { customerId } : {}),
        ...(storeId ? { storeId } : {}),
        ...(priceTier ? { priceTier } : {}),
        ...(from || to ? { issuedAt: { ...(from ? { gte: windowForDate(from).start } : {}), ...(to ? { lt: windowForDate(to).end } : {}) } } : {}),
      },
      include: INCLUDE,
      orderBy: { issuedAt: 'desc' },
    });

    const facts: PickupFact[] = rows.map((row) => ({
      id: row.id, status: row.status, issuedAt: row.issuedAt, closedAt: row.closedAt, dueDate: row.dueDate,
      ...moneyOf(row),
      customer: {
        id: row.customer.id, name: customerDisplayName(row.customer), code: row.customer.code,
        priceTier: row.customer.priceTier, phone: row.customer.phone,
      },
      lines: row.lines.map((l) => ({
        quantityOut: l.quantityOut, quantitySold: l.quantitySold, quantityReturned: l.quantityReturned, unitPrice: num(l.unitPrice),
        productId: l.variant.product.id, name: l.variant.product.name, imageUrl: imageOf(l.variant.product),
      })),
    }));

    return {
      from: from ?? null,
      to: to ?? null,
      summary: figures(facts, now),
      aging: aging(facts, now),
      resellers: byReseller(facts, now),
      products: byProduct(facts),
      pickups: customerId ? rows.slice(0, 100).map((row) => this.decorate(row, now)) : [],
    };
  }

  /** Adds the figures every caller wants: what is still out, and the money. */
  private decorate(row: Row, now = new Date()) {
    const count = (of: (l: Row['lines'][number]) => number) => row.lines.reduce((sum, line) => sum + of(line), 0);
    const money = pickupMoney(moneyOf(row));
    return {
      ...row,
      // The screens and the CSV show who has the stock; the customer record only holds the pieces of that name.
      customer: { ...row.customer, name: customerDisplayName(row.customer) },
      unitsOut: count((l) => l.quantityOut),
      unitsSold: count((l) => l.quantitySold),
      unitsReturned: count((l) => l.quantityReturned),
      // Written-off pairs are gone: nothing is still out on a closed pickup.
      unitsStillOut: row.status === 'OPEN' ? count(heldOn) : 0,
      valueOut: row.status === 'OPEN' ? count((l) => heldOn(l) * num(l.unitPrice)) : 0,
      soldTotal: money.sold,
      paidTotal: money.paid,
      balance: money.owed,
      isOverdue: row.status === 'OPEN' && !!row.dueDate && row.dueDate.getTime() < now.getTime(),
    };
  }

  async findOne(id: string) {
    const consignment = await this.prisma.consignment.findUnique({ where: { id }, include: INCLUDE });
    if (!consignment) throw new NotFoundException(`Consignment ${id} not found`);
    const slip = consignment.status === 'OPEN'
      ? buildPickupSlip({
          reference: consignment.reference,
          storeName: consignment.store.name,
          issuedAt: consignment.issuedAt,
          dueDate: consignment.dueDate,
          name: customerDisplayName(consignment.customer),
          phone: consignment.customer.phone,
          lines: consignment.lines.filter((l) => heldOn(l) > 0).map((l) => ({
            name: l.variant.product.name,
            size: l.variant.name.trim().toLowerCase() === l.variant.product.name.trim().toLowerCase() ? null : l.variant.name,
            quantity: heldOn(l),
            unitPrice: num(l.unitPrice),
          })),
        })
      : null;
    return { ...this.decorate(consignment), slip };
  }

  /** Writes off what a reseller never returned or paid for. */
  async writeOff(id: string, reason: string, actor = 'system') {
    await this.prisma.$transaction(async (tx) => {
      const consignment = await this.lockOpen(tx, id);

      for (const line of consignment.lines) {
        const stillOut = heldOn(line);
        if (stillOut <= 0) continue;
        // The goods are gone: drop them from the consignment bucket and record
        // it as damage so the loss is visible rather than silently vanishing.
        const updated = await tx.stockLevel.update({
          where: { variantId_storeId: { variantId: line.variantId, storeId: consignment.storeId } },
          data: { onConsignment: { decrement: stillOut } },
        });
        await tx.stockMovement.create({
          data: {
            variantId: line.variantId, storeId: consignment.storeId,
            type: 'DAMAGE', quantity: -stillOut, bucket: 'CONSIGNMENT',
            quantityBefore: updated.onConsignment + stillOut, quantityAfter: updated.onConsignment,
            reference: consignment.reference, notes: `Written off: ${reason}`, createdBy: actor,
          },
        });
        // A loss, not a sale: it goes to shrinkage so margin stays readable.
        await this.posting.postShrinkage(
          { variantId: line.variantId, storeId: consignment.storeId, quantity: stillOut,
            reference: consignment.reference, reason: `written off: ${reason}` },
          tx,
        );
      }

      await tx.consignment.update({
        where: { id },
        data: { status: ConsignmentStatus.WRITTEN_OFF, closedAt: new Date(), closeReason: reason },
      });
    });
    return this.findOne(id);
  }
}

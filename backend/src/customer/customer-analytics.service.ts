import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { localDateKey } from '../daily-report/daily-report.window';
import { daysInRange } from '../sales-report/sales-report.metrics';
import { phoneKey } from './customer-lookup';
import { AnalyticsPeriod, BoughtLine, CustomerOrderFact, PickupSaleFact, analyse } from './customer-analytics.metrics';
import type { CustomerAnalyticsQueryDto } from './dto/customer-analytics-query.dto';

const MAX_CUSTOM_DAYS = 3660;

const VARIANT_SELECT = {
  name: true, sku: true, costKes: true,
  product: { select: { id: true, name: true, brand: true, featuredImageUrl: true, imageUrls: true, category: { select: { name: true } } } },
} satisfies Prisma.ProductVariantSelect;

type Variant = Prisma.ProductVariantGetPayload<{ select: typeof VARIANT_SELECT }>;

const num = (v: Prisma.Decimal | number | null | undefined) => Number(v ?? 0);

function boughtLine(variant: Variant, quantity: number, unitPrice: number, amount: number, discount: number): BoughtLine {
  const gallery = Array.isArray(variant.product.imageUrls) ? (variant.product.imageUrls as string[]) : [];
  return {
    productId: variant.product.id, name: variant.product.name, brand: variant.product.brand || null, category: variant.product.category?.name ?? null,
    imageUrl: variant.product.featuredImageUrl || gallery[0] || null,
    size: variant.name, sku: variant.sku, quantity, unitPrice, amount, discount,
    unitCost: variant.costKes === null || variant.costKes === undefined ? null : Number(variant.costKes),
  };
}

@Injectable()
export class CustomerAnalyticsService {
  constructor(private readonly prisma: PrismaService) {}

  private range(query: CustomerAnalyticsQueryDto, now: Date): { period: AnalyticsPeriod; from: string; to: string } {
    const period: AnalyticsPeriod = query.period ?? (query.from || query.to ? 'range' : 'all');
    const from = query.from ?? query.to ?? localDateKey(now);
    const to = query.to ?? from;
    if (period === 'all') return { period, from, to };
    for (const key of [from, to]) {
      if (new Date(`${key}T00:00:00Z`).toISOString().slice(0, 10) !== key) throw new BadRequestException(`${key} is not a real date.`);
    }
    if (to < from) throw new BadRequestException('The end date is before the start date.');
    if (daysInRange(from, to) > MAX_CUSTOM_DAYS) throw new BadRequestException('That is more than ten years: choose All time instead.');
    return { period, from, to };
  }

  /**
   * Orders rung up with this customer's number but never linked to their record (a walk-in who gave a phone number). The last nine digits
   * are compared, so 0712... and +254712... match. A filler number such as 0700000000 is not matched to anyone.
   */
  private async unlinkedOrderIds(phone: string): Promise<string[]> {
    const key = phoneKey(phone);
    if (!key || new Set(key).size < 3) return [];
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT o.id FROM "Order" o
      WHERE o."customerId" IS NULL AND right(regexp_replace(coalesce(o."customerPhone", ''), '[^0-9]', '', 'g'), 9) = ${key}`);
    return rows.map((r) => r.id);
  }

  private async orders(customerId: string, unlinked: string[]) {
    const rows = await this.prisma.order.findMany({
      where: { OR: [{ customerId }, ...(unlinked.length ? [{ id: { in: unlinked } }] : [])] },
      select: {
        id: true, orderNumber: true, status: true, channel: true, placedAt: true, customerId: true, closeReason: true,
        total: true, amountPaid: true, shipping: true, taxAmount: true, discount: true,
        store: { select: { name: true } },
        lines: { select: { quantity: true, unitPrice: true, lineTotal: true, discount: true, variant: { select: VARIANT_SELECT } } },
        payments: { select: { amount: true, method: true, receivedAt: true } },
      },
    });
    const orders: CustomerOrderFact[] = rows.map((o) => ({
      id: o.id, number: o.orderNumber, status: o.status, channel: o.channel, storeName: o.store.name, at: o.placedAt,
      total: num(o.total), amountPaid: num(o.amountPaid), shipping: num(o.shipping), tax: num(o.taxAmount), discount: num(o.discount),
      closeReason: o.closeReason, linkedByPhone: o.customerId === null,
      lines: o.lines.map((l) => boughtLine(l.variant, l.quantity, num(l.unitPrice), num(l.lineTotal), num(l.discount))),
    }));
    const payments = rows.flatMap((o) => o.payments.map((p) => ({ amount: num(p.amount), method: p.method, at: p.receivedAt })));
    return { orders, payments };
  }

  /**
   * A reseller's pickups: what they reported sold (dated from the stock record written at the time), what they paid and what is still out.
   * Pairs turned into an order are left to that order, so nothing is counted twice.
   */
  private async pickups(customerId: string) {
    const consignments = await this.prisma.consignment.findMany({
      where: { customerId },
      select: {
        id: true, reference: true, status: true, notes: true, soldValue: true, amountPaid: true,
        store: { select: { name: true } },
        lines: { select: { variantId: true, quantityOut: true, quantitySold: true, quantityReturned: true, unitPrice: true, variant: { select: VARIANT_SELECT } } },
        payments: { select: { amount: true, method: true, receivedAt: true } },
      },
    });
    if (!consignments.length) return { sales: [] as PickupSaleFact[], payments: [], balances: [] };

    const convertedNumbers = new Map<string, string>();
    for (const c of consignments) {
      const number = /Converted to order (\S+)/.exec(c.notes ?? '')?.[1];
      if (number) convertedNumbers.set(c.id, number);
    }
    const [movements, convertedOrders] = await Promise.all([
      this.prisma.stockMovement.findMany({
        where: { type: 'CONSIGNMENT_SOLD', reference: { in: consignments.map((c) => c.reference) } },
        select: { reference: true, variantId: true, quantity: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
      }),
      convertedNumbers.size
        ? this.prisma.order.findMany({ where: { orderNumber: { in: [...convertedNumbers.values()] } }, select: { orderNumber: true, lines: { select: { variantId: true, quantity: true } } } })
        : Promise.resolve([]),
    ]);

    const sales: PickupSaleFact[] = [];
    for (const c of consignments) {
      // The conversion is the last thing that happens to a pickup, so its pairs are the newest "sold" records.
      const converted = new Map<string, number>();
      const order = convertedOrders.find((o) => o.orderNumber === convertedNumbers.get(c.id));
      for (const l of order?.lines ?? []) converted.set(l.variantId, (converted.get(l.variantId) ?? 0) + l.quantity);

      const byDay = new Map<string, PickupSaleFact>();
      for (const m of movements.filter((row) => row.reference === c.reference)) {
        let quantity = Math.abs(m.quantity);
        const taken = Math.min(quantity, converted.get(m.variantId) ?? 0);
        if (taken) { converted.set(m.variantId, converted.get(m.variantId)! - taken); quantity -= taken; }
        const line = c.lines.find((l) => l.variantId === m.variantId);
        if (!quantity || !line) continue;
        const price = num(line.unitPrice);
        const day = localDateKey(m.createdAt);
        const sale = byDay.get(day) ?? { consignmentId: c.id, reference: c.reference, storeName: c.store.name, at: m.createdAt, total: 0, lines: [] };
        sale.lines.push(boughtLine(line.variant, quantity, price, price * quantity, 0));
        sale.total += price * quantity;
        byDay.set(day, sale);
      }
      sales.push(...byDay.values());
    }

    return {
      sales,
      payments: consignments.flatMap((c) => c.payments.map((p) => ({ amount: num(p.amount), method: p.method, at: p.receivedAt }))),
      balances: consignments.map((c) => {
        const out = c.status === 'OPEN' ? c.lines.map((l) => ({ units: l.quantityOut - l.quantitySold - l.quantityReturned, price: num(l.unitPrice) })) : [];
        return {
          soldValue: num(c.soldValue), amountPaid: num(c.amountPaid),
          unitsOut: out.reduce((n, l) => n + l.units, 0), valueOut: out.reduce((n, l) => n + l.units * l.price, 0),
        };
      }),
    };
  }

  async analytics(customerId: string, query: CustomerAnalyticsQueryDto, options: { withMargin: boolean }, now = new Date()) {
    const range = this.range(query, now);
    const customer = await this.prisma.customer.findUnique({ where: { id: customerId }, select: { phone: true } });
    if (!customer) throw new NotFoundException(`Customer ${customerId} not found`);
    const [own, pickups] = await Promise.all([
      this.unlinkedOrderIds(customer.phone).then((ids) => this.orders(customerId, ids)),
      this.pickups(customerId),
    ]);
    return analyse({
      orders: own.orders, pickups: pickups.sales, payments: [...own.payments, ...pickups.payments], balances: pickups.balances,
      ...range, withMargin: options.withMargin, now,
    });
  }
}

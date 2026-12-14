import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CONFIRMED_STATUSES } from '../daily-report/daily-report.metrics';
import { localDateKey, shiftDateKey, windowForDate } from '../daily-report/daily-report.window';
import { daysInRange, MAX_RANGE_DAYS, previousRange } from '../sales-report/sales-report.metrics';
import type { BiExplorerQueryDto, BiQueryDto } from './bi.dto';
import {
  BiAdSpendFact,
  BiCommissionFact,
  BiConsignmentFact,
  BiExpenseFact,
  BiOrderFact,
  BiPayrollFact,
  BiProductSnapshot,
  BiRefundFact,
  computeCustomerBi,
  payrollOverlapFactor,
  computeExecutiveBi,
  computeExplorer,
  computeForecast,
  computeMerchandisingBi,
  computeOperationsBi,
} from './bi.metrics';

const ORDER_SELECT = {
  id: true,
  orderNumber: true,
  status: true,
  channel: true,
  priceTier: true,
  storeId: true,
  createdBy: true,
  customerId: true,
  customerName: true,
  customerPhone: true,
  customerEmail: true,
  sessionId: true,
  subtotal: true,
  discount: true,
  voucherDiscount: true,
  shipping: true,
  taxAmount: true,
  total: true,
  amountPaid: true,
  closeReason: true,
  placedAt: true,
  store: { select: { name: true } },
  customer: { select: { firstName: true, lastName: true, phone: true, email: true } },
  payments: { select: { method: true, receivedAt: true }, orderBy: { receivedAt: 'asc' } },
  lines: {
    select: {
      quantity: true,
      lineTotal: true,
      discount: true,
      description: true,
      variantId: true,
      variant: {
        select: {
          id: true,
          name: true,
          costKes: true,
          product: {
            select: {
              id: true,
              name: true,
              slug: true,
              line: true,
              brand: true,
              category: { select: { name: true } },
            },
          },
        },
      },
    },
  },
} satisfies Prisma.OrderSelect;

type OrderRow = Prisma.OrderGetPayload<{ select: typeof ORDER_SELECT }>;

const num = (v: Prisma.Decimal | number | null | undefined) => Number(v ?? 0);

/** How far before the chosen period the Customers tab looks for each buyer's history (LTV, first order). */
const CUSTOMER_HISTORY_DAYS = 730;

@Injectable()
export class BiService {
  constructor(private readonly prisma: PrismaService) {}

  resolveRange(query: BiQueryDto, now = new Date()) {
    const todayKey = localDateKey(now);
    const to = query.to ?? todayKey;
    const from = query.from ?? shiftDateKey(to, -29);
    for (const key of [from, to]) {
      if (new Date(`${key}T00:00:00Z`).toISOString().slice(0, 10) !== key) {
        throw new BadRequestException(`${key} is not a real date.`);
      }
    }
    if (to < from) throw new BadRequestException('The end date is before the start date.');
    if (daysInRange(from, to) > MAX_RANGE_DAYS) {
      throw new BadRequestException(`Choose a period of at most ${MAX_RANGE_DAYS} days.`);
    }
    const prev = previousRange('range', from, to);
    return { from, to, prevFrom: prev.from, prevTo: prev.to, todayKey };
  }

  private between(from: string, to: string) {
    return { gte: windowForDate(from).start, lt: windowForDate(to).end };
  }

  private orderWhere(query: BiQueryDto): Prisma.OrderWhereInput {
    return {
      ...(query.storeId ? { storeId: query.storeId } : {}),
      ...(query.channel ? { channel: query.channel } : {}),
      ...(query.priceTier ? { priceTier: query.priceTier } : {}),
    };
  }

  private async fetchOrders(
    from: string,
    to: string,
    query: BiQueryDto,
    extraWhere: Prisma.OrderWhereInput = {},
  ): Promise<BiOrderFact[]> {
    const rows = await this.prisma.order.findMany({
      where: { ...this.orderWhere(query), ...extraWhere, placedAt: this.between(from, to) },
      orderBy: { placedAt: 'asc' },
      select: ORDER_SELECT,
    });
    return this.mapOrders(rows);
  }

  private async mapOrders(rows: OrderRow[]): Promise<BiOrderFact[]> {
    const sessionIds = [...new Set(rows.map((r) => r.sessionId).filter((s): s is string => Boolean(s)))];
    const sessions = sessionIds.length
      ? await this.prisma.storefrontEvent.findMany({
          where: { type: 'SESSION_START', sessionId: { in: sessionIds } },
          select: { sessionId: true, source: true, medium: true },
        })
      : [];
    const sessionMap = new Map(sessions.map((s) => [s.sessionId, s]));

    return rows.map((o) => {
      const sess = o.sessionId ? sessionMap.get(o.sessionId) : undefined;
      const customerName =
        o.customerName || (o.customer ? `${o.customer.firstName} ${o.customer.lastName}`.trim() : null);
      return {
        id: o.id,
        orderNumber: o.orderNumber,
        status: o.status,
        channel: o.channel,
        priceTier: o.priceTier,
        storeId: o.storeId,
        storeName: o.store.name,
        createdBy: o.createdBy,
        customerId: o.customerId,
        customerName,
        customerPhone: o.customerPhone ?? o.customer?.phone ?? null,
        customerEmail: o.customerEmail ?? o.customer?.email ?? null,
        sessionId: o.sessionId,
        source: sess?.source ?? null,
        medium: sess?.medium ?? null,
        subtotal: num(o.subtotal),
        discount: num(o.discount),
        voucherDiscount: num(o.voucherDiscount),
        shipping: num(o.shipping),
        tax: num(o.taxAmount),
        total: num(o.total),
        amountPaid: num(o.amountPaid),
        closeReason: o.closeReason,
        placedAt: o.placedAt,
        firstPaymentAt: o.payments[0]?.receivedAt ?? null,
        paymentMethods: o.payments.map((p) => p.method),
        lines: o.lines.map((l) => ({
          productId: l.variant?.product?.id ?? l.description,
          productName: l.variant?.product?.name ?? l.description,
          productSlug: l.variant?.product?.slug ?? '',
          line: l.variant?.product?.line ?? 'SHOP',
          categoryName: l.variant?.product?.category?.name ?? 'Uncategorised',
          brand: l.variant?.product?.brand?.trim() || 'Unbranded',
          variantId: l.variantId,
          variantName: l.variant?.name ?? 'Standard',
          quantity: l.quantity,
          lineTotal: num(l.lineTotal),
          discount: num(l.discount),
          unitCost: l.variant?.costKes === null || l.variant?.costKes === undefined ? null : Number(l.variant.costKes),
        })),
      };
    });
  }

  private async fetchFinancialInputs(from: string, to: string, storeId?: string) {
    const dayRange = { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) };
    const monthStart = new Date(`${from.slice(0, 7)}-01T00:00:00.000Z`);
    const monthEnd = new Date(`${to.slice(0, 7)}-01T00:00:00.000Z`);

    const [expenses, adSpend, commissions, payrollRuns, refunds] = await Promise.all([
      this.prisma.expense.findMany({
        where: { voidedAt: null, spentOn: dayRange, ...(storeId ? { storeId } : {}) },
        select: { spentOn: true, category: true, amountKes: true, storeId: true },
      }),
      this.prisma.adSpend.findMany({
        where: { day: dayRange },
        select: { day: true, source: true, amountKes: true },
      }),
      this.prisma.commission.findMany({
        where: {
          accruedAt: this.between(from, to),
          ...(storeId ? { order: { storeId } } : {}),
        },
        select: { orderId: true, amount: true, status: true, accruedAt: true, resellerId: true },
      }),
      this.prisma.payrollRun.findMany({
        where: {
          status: { in: ['APPROVED', 'PAID'] },
          periodMonth: { gte: monthStart, lte: monthEnd },
        },
        select: { periodMonth: true, grossTotal: true, employerCostTotal: true },
      }),
      this.prisma.refund.findMany({
        where: { status: 'PROCESSED', processedAt: this.between(from, to) },
        select: {
          amount: true,
          processedAt: true,
          receipt: {
            select: {
              allocations: { select: { invoice: { select: { sourceType: true, sourceId: true, storeId: true } } } },
            },
          },
        },
      }),
    ]);

    // A refund is tied to shop orders through receipt -> allocation -> invoice (sourceType ORDER).
    // Look up those orders' status and store, so a refund on an order already marked REFUNDED or
    // CANCELLED (whose revenue is already out of the figures) is not taken off a second time.
    const refundOrderIds = [
      ...new Set(
        refunds.flatMap((r) =>
          r.receipt.allocations
            .map((a) => (a.invoice.sourceType === 'ORDER' ? a.invoice.sourceId : null))
            .filter((id): id is string => Boolean(id)),
        ),
      ),
    ];
    const refundOrders = refundOrderIds.length
      ? await this.prisma.order.findMany({
          where: { id: { in: refundOrderIds } },
          select: { id: true, status: true, storeId: true },
        })
      : [];
    const refundOrderById = new Map(refundOrders.map((o) => [o.id, o]));

    // Charge each month's payroll only for the days of that month inside the window, so a 7-day view
    // doesn't carry a full month, and a 30-day view spanning two months doesn't carry two.
    const payroll: BiPayrollFact[] = storeId
      ? [] // Payroll is company-wide rather than per-store.
      : payrollRuns.map((p) => {
          const factor = payrollOverlapFactor(p.periodMonth, from, to);
          return {
            periodMonth: p.periodMonth,
            grossTotal: Math.round(num(p.grossTotal) * factor * 100) / 100,
            employerCostTotal: Math.round(num(p.employerCostTotal) * factor * 100) / 100,
          };
        });

    return {
      expenses: expenses.map<BiExpenseFact>((e) => ({
        spentOn: e.spentOn,
        category: e.category,
        amountKes: num(e.amountKes),
        storeId: e.storeId,
      })),
      adSpend: adSpend.map<BiAdSpendFact>((a) => ({
        day: a.day,
        source: a.source,
        amountKes: num(a.amountKes),
      })),
      commissions: commissions.map<BiCommissionFact>((c) => ({
        orderId: c.orderId,
        amount: num(c.amount),
        status: c.status,
        accruedAt: c.accruedAt,
        resellerId: c.resellerId,
      })),
      payroll,
      refunds: refunds
        .filter((r): r is typeof r & { processedAt: Date } => r.processedAt !== null)
        .map<BiRefundFact>((r) => {
          const linked = r.receipt.allocations.map((a) => a.invoice);
          const orders = linked
            .map((inv) => (inv.sourceType === 'ORDER' && inv.sourceId ? refundOrderById.get(inv.sourceId) : undefined))
            .filter((o): o is NonNullable<typeof o> => Boolean(o));
          const storeIds = [...new Set([...orders.map((o) => o.storeId), ...linked.map((inv) => inv.storeId)].filter((x): x is string => Boolean(x)))];
          return {
            amount: num(r.amount),
            processedAt: r.processedAt,
            orderStatuses: orders.map((o) => o.status),
            storeIds,
          };
        })
        .filter((r) => !storeId || (r.storeIds ?? []).includes(storeId)),
    };
  }

  private async fetchProductSnapshots(from: string, to: string, storeId?: string): Promise<BiProductSnapshot[]> {
    const window = this.between(from, to);
    const [products, lastSoldRows, eventRows] = await Promise.all([
      this.prisma.product.findMany({
        where: { isActive: true },
        select: {
          id: true,
          name: true,
          slug: true,
          line: true,
          brand: true,
          createdAt: true,
          category: { select: { name: true } },
          variants: {
            where: { isActive: true },
            select: {
              id: true,
              name: true,
              priceKes: true,
              costKes: true,
              stock: {
                where: storeId ? { storeId } : undefined,
                select: { quantity: true, reserved: true, onConsignment: true },
              },
            },
          },
        },
      }),
      this.prisma.$queryRaw<Array<{ productId: string; lastSold: Date }>>(Prisma.sql`
        SELECT v."productId" AS "productId", max(o."placedAt") AS "lastSold"
        FROM "OrderLine" l
        JOIN "Order" o ON o.id = l."orderId"
        JOIN "ProductVariant" v ON v.id = l."variantId"
        WHERE o.status IN ('PAID', 'PACKED', 'SHIPPED', 'DELIVERED')
        GROUP BY v."productId"
      `),
      this.prisma.$queryRaw<Array<{ slug: string; views: number; whatsapp: number }>>(Prisma.sql`
        SELECT "productSlug" AS slug,
          count(DISTINCT "sessionId") FILTER (WHERE type = 'VIEW_PRODUCT')::int AS views,
          count(DISTINCT "sessionId") FILTER (WHERE type = 'WHATSAPP_CLICK')::int AS whatsapp
        FROM "StorefrontEvent"
        WHERE "productSlug" IS NOT NULL
          AND "createdAt" BETWEEN ${window.gte} AND ${window.lt}
        GROUP BY "productSlug"
      `),
    ]);

    const lastSoldBy = new Map(lastSoldRows.map((r) => [r.productId, r.lastSold]));
    const eventsBy = new Map(eventRows.map((e) => [e.slug, e]));

    return products.map((p) => {
      const ev = eventsBy.get(p.slug);
      return {
        id: p.id,
        name: p.name,
        slug: p.slug,
        line: p.line,
        brand: p.brand?.trim() || 'Unbranded',
        categoryName: p.category?.name ?? 'Uncategorised',
        createdAt: p.createdAt,
        lastSoldAt: lastSoldBy.get(p.id) ?? null,
        views: ev?.views ?? 0,
        whatsappTaps: ev?.whatsapp ?? 0,
        variants: p.variants.map((v) => {
          const onHand = v.stock.reduce((s, st) => s + st.quantity, 0);
          const reserved = v.stock.reduce((s, st) => s + st.reserved, 0);
          const onConsignment = v.stock.reduce((s, st) => s + st.onConsignment, 0);
          return {
            id: v.id,
            name: v.name,
            priceKes: num(v.priceKes),
            costKes: v.costKes === null ? null : num(v.costKes),
            sellable: Math.max(0, onHand - reserved),
            onHand,
            onConsignment,
          };
        }),
      };
    });
  }

  // --- Endpoints ------------------------------------------------------------

  async executive(query: BiQueryDto, withFinancials: boolean) {
    const r = this.resolveRange(query);
    const [orders, prevOrders, finCur, finPrev] = await Promise.all([
      this.fetchOrders(r.from, r.to, query),
      this.fetchOrders(r.prevFrom, r.prevTo, query),
      withFinancials ? this.fetchFinancialInputs(r.from, r.to, query.storeId) : null,
      withFinancials ? this.fetchFinancialInputs(r.prevFrom, r.prevTo, query.storeId) : null,
    ]);

    return computeExecutiveBi({
      ...r,
      orders,
      prevOrders,
      expenses: finCur?.expenses ?? [],
      prevExpenses: finPrev?.expenses ?? [],
      adSpend: finCur?.adSpend ?? [],
      prevAdSpend: finPrev?.adSpend ?? [],
      commissions: finCur?.commissions ?? [],
      prevCommissions: finPrev?.commissions ?? [],
      payroll: finCur?.payroll ?? [],
      prevPayroll: finPrev?.payroll ?? [],
      refunds: finCur?.refunds ?? [],
      prevRefunds: finPrev?.refunds ?? [],
      withFinancials,
    });
  }

  async customers(query: BiQueryDto) {
    // Customer figures are read "as at" the end of the chosen period: orders after `to` are left out,
    // and recency is measured from then. Lifetime value needs history from before `from`, so the look-back
    // reaches CUSTOMER_HISTORY_DAYS before the start rather than every order ever placed.
    const r = this.resolveRange(query);
    const historyFrom = shiftDateKey(r.from, -CUSTOMER_HISTORY_DAYS);
    const window = this.between(historyFrom, r.to);
    const asOf = new Date(Math.min(Date.now(), window.lt.getTime() - 1));

    const rows = await this.prisma.order.findMany({
      where: {
        ...this.orderWhere(query),
        priceTier: 'RETAIL',
        status: { in: CONFIRMED_STATUSES as any },
        placedAt: window,
      },
      orderBy: { placedAt: 'asc' },
      // Only what the customer figures read: no order lines or payments.
      select: {
        id: true,
        channel: true,
        customerId: true,
        customerName: true,
        customerPhone: true,
        customerEmail: true,
        sessionId: true,
        total: true,
        placedAt: true,
        customer: { select: { firstName: true, lastName: true, phone: true, email: true } },
      },
    });

    const sessionIds = [...new Set(rows.map((o) => o.sessionId).filter((x): x is string => Boolean(x)))];
    const [sessions, adSpend] = await Promise.all([
      sessionIds.length
        ? this.prisma.storefrontEvent.findMany({
            where: { type: 'SESSION_START', sessionId: { in: sessionIds } },
            select: { sessionId: true, source: true, medium: true },
          })
        : Promise.resolve([]),
      this.prisma.adSpend.findMany({
        where: { day: { gte: new Date(`${historyFrom}T00:00:00.000Z`), lte: new Date(`${r.to}T23:59:59.999Z`) } },
        select: { day: true, source: true, amountKes: true },
      }),
    ]);
    const sessionMap = new Map(sessions.map((x) => [x.sessionId, x]));

    const orders = rows.map((o) => {
      const sess = o.sessionId ? sessionMap.get(o.sessionId) : undefined;
      return {
        id: o.id,
        channel: o.channel,
        customerId: o.customerId,
        customerName: o.customerName || (o.customer ? `${o.customer.firstName} ${o.customer.lastName}`.trim() : null),
        customerPhone: o.customerPhone ?? o.customer?.phone ?? null,
        customerEmail: o.customerEmail ?? o.customer?.email ?? null,
        source: sess?.source ?? null,
        medium: sess?.medium ?? null,
        total: num(o.total),
        placedAt: o.placedAt,
      };
    });

    return {
      period: { from: r.from, to: r.to, historyFrom, asOf: localDateKey(asOf) },
      ...computeCustomerBi(
        orders,
        adSpend.map((a) => ({ day: a.day, source: a.source, amountKes: num(a.amountKes) })),
        asOf,
        { from: r.from, to: r.to },
      ),
    };
  }


  async merchandising(query: BiQueryDto, withFinancials: boolean) {
    const r = this.resolveRange(query);
    const now = new Date();
    const [orders, products] = await Promise.all([
      this.fetchOrders(r.from, r.to, query, { status: { in: CONFIRMED_STATUSES as any } }),
      this.fetchProductSnapshots(r.from, r.to, query.storeId),
    ]);

    return {
      period: { from: r.from, to: r.to },
      ...computeMerchandisingBi(orders, products, daysInRange(r.from, r.to), now, withFinancials),
    };
  }

  async operations(query: BiQueryDto, withFinancials: boolean, withConsignments: boolean) {
    const r = this.resolveRange(query);
    const now = new Date();
    const [orders, consignments, commissions] = await Promise.all([
      this.fetchOrders(r.from, r.to, query),
      withConsignments
        ? this.prisma.consignment.findMany({
            where: {
              ...(query.storeId ? { storeId: query.storeId } : {}),
              issuedAt: this.between(r.from, r.to),
            },
            select: {
              id: true,
              customerId: true,
              status: true,
              totalValue: true,
              soldValue: true,
              amountPaid: true,
              issuedAt: true,
              dueDate: true,
              closedAt: true,
              customer: { select: { firstName: true, lastName: true, businessName: true, phone: true } },
              lines: { select: { quantityOut: true, quantitySold: true, quantityReturned: true } },
            },
          })
        : Promise.resolve([]),
      withFinancials
        ? this.prisma.commission.findMany({
            where: { accruedAt: this.between(r.from, r.to) },
            select: { orderId: true, amount: true, status: true, accruedAt: true, resellerId: true },
          })
        : Promise.resolve([]),
    ]);

    const mappedConsignments: BiConsignmentFact[] = consignments.map((c) => ({
      id: c.id,
      resellerId: c.customerId,
      resellerName:
        c.customer.businessName?.trim() || `${c.customer.firstName} ${c.customer.lastName}`.trim() || 'Reseller',
      resellerPhone: c.customer.phone,
      status: c.status,
      totalValue: num(c.totalValue),
      soldValue: num(c.soldValue),
      amountPaid: num(c.amountPaid),
      issuedAt: c.issuedAt,
      dueDate: c.dueDate,
      closedAt: c.closedAt,
      unitsOut: c.lines.reduce((s, l) => s + l.quantityOut, 0),
      unitsSold: c.lines.reduce((s, l) => s + l.quantitySold, 0),
      unitsReturned: c.lines.reduce((s, l) => s + l.quantityReturned, 0),
    }));

    return {
      period: { from: r.from, to: r.to },
      ...computeOperationsBi(
        orders,
        mappedConsignments,
        commissions.map((c) => ({ ...c, amount: num(c.amount) })),
        now,
        withFinancials,
        withConsignments,
      ),
    };
  }

  async explorer(query: BiExplorerQueryDto, withFinancials: boolean) {
    const r = this.resolveRange(query);
    const [orders, prevOrders] = await Promise.all([
      this.fetchOrders(r.from, r.to, query),
      this.fetchOrders(r.prevFrom, r.prevTo, query),
    ]);
    return {
      period: { from: r.from, to: r.to, prevFrom: r.prevFrom, prevTo: r.prevTo },
      ...computeExplorer(
        orders,
        prevOrders,
        query.metric ?? 'revenue',
        query.dimension ?? 'channel',
        withFinancials,
      ),
    };
  }

  async forecast(query: BiQueryDto) {
    const now = new Date();
    const todayKey = localDateKey(now);
    const trailingDays = 56;
    const fromKey = shiftDateKey(todayKey, -(trailingDays - 1));
    const [orders, products] = await Promise.all([
      this.fetchOrders(fromKey, todayKey, query, { status: { in: CONFIRMED_STATUSES as any } }),
      this.fetchProductSnapshots(fromKey, todayKey, query.storeId),
    ]);

    return computeForecast(orders, products, todayKey, trailingDays, 30);
  }

  async options() {
    const [stores, channels] = await Promise.all([
      this.prisma.store.findMany({ where: { isActive: true }, orderBy: { name: 'asc' }, select: { id: true, code: true, name: true } }),
      this.prisma.order.findMany({ distinct: ['channel'], select: { channel: true } }),
    ]);
    return {
      today: localDateKey(new Date()),
      stores,
      channels: channels.map((c) => c.channel).sort(),
    };
  }
}

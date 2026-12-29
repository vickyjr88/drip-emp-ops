import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, StockAdjustmentReason, StockMovementType } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SalesPostingService } from '../sales-posting/sales-posting.service';
import { AdjustStockDto, RecordMovementDto, StockValueQueryDto } from './dto/stock.dto';
import { DIRECTION, REASONS, adjustmentDelta, countsAt, valueRows, Counts } from './stock-rules';
import { StockMovementQueryDto } from './dto/stock-movement-query.dto';
import { containsAny, paginate, searchOr } from '../common/pagination.util';

/**
 * Which way each movement pushes the shop-floor count lives in stock-rules.ts. The consignment types are absent
 * there on purpose: they move stock between the floor and the consignment bucket and must go through the
 * consignment service, which writes the paperwork alongside. Adjustments go through adjust(), which needs a reason.
 */
type Client = Prisma.TransactionClient;

@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: SalesPostingService,
  ) {}

  /**
   * Stock across stores, newest movement first.
   *
   * `sellable` is quantity less what unpaid orders are holding, because the
   * number that matters when someone asks "can I buy this" is not the number
   * on the shelf.
   */
  async levels(query: { storeId?: string; variantId?: string; lowOnly?: string }) {
    const rows = await this.prisma.stockLevel.findMany({
      where: {
        ...(query.storeId ? { storeId: query.storeId } : {}),
        ...(query.variantId ? { variantId: query.variantId } : {}),
      },
      include: {
        store: { select: { id: true, code: true, name: true } },
        variant: {
          select: {
            id: true, sku: true, name: true, priceKes: true,
            product: { select: { id: true, name: true, brand: true, featuredImageUrl: true, imageUrls: true } },
          },
        },
      },
      orderBy: [{ store: { name: 'asc' } }, { variant: { sku: 'asc' } }],
    });

    const mapped = rows.map((row) => ({
      ...row,
      sellable: row.quantity - row.reserved,
      needsReorder: row.quantity <= row.reorderAt,
    }));

    return query.lowOnly === 'true' ? mapped.filter((row) => row.needsReorder) : mapped;
  }

  movements(query: StockMovementQueryDto) {
    const { skip, take, search, storeId, variantId, type, reason } = query;
    const where: Prisma.StockMovementWhereInput = {
      ...(storeId ? { storeId } : {}),
      ...(variantId ? { variantId } : {}),
      ...(type ? { type } : {}),
      ...(reason ? { reason } : {}),
      ...searchOr(search, (term) =>
        containsAny(['reference', 'notes', 'variant.sku', 'variant.name'], term),
      ),
    };
    return paginate(
      (args) =>
        this.prisma.stockMovement.findMany({
          where,
          include: {
            store: { select: { id: true, code: true, name: true } },
            variant: { select: { id: true, sku: true, name: true, product: { select: { name: true } } } },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
          ...args,
        }),
      () => this.prisma.stockMovement.count({ where }),
      skip,
      take,
    );
  }

  /**
   * Records a movement and moves the running total with it, in one transaction.
   *
   * The movement is the record of what happened; StockLevel.quantity is a
   * cache of their sum, kept so a product list does not have to add up a
   * history per row. Writing one without the other is what makes the two
   * disagree, so they are never written apart.
   */
  async record(dto: RecordMovementDto, actor = 'system', tx?: Client) {
    const run = async (client: Client) => {
      const direction = DIRECTION[dto.type];
      if (!direction) {
        throw new BadRequestException(
          dto.type === 'ADJUSTMENT'
            ? 'An adjustment needs a reason: record it on the stock adjustment screen.'
            : `${dto.type} is recorded by issuing or settling a consignment, not as a manual movement.`,
        );
      }
      const { level } = await this.write(client, {
        variantId: dto.variantId, storeId: dto.storeId, type: dto.type, delta: direction * dto.quantity,
        reference: dto.reference, notes: dto.notes, orderId: dto.orderId, unitCostKes: dto.unitCostKes, actor,
      });

      // Stock arriving is an asset gained and owed for; stock damaged is a
      // loss. Both belong in the ledger, and neither has an order behind it.
      if (dto.type === 'PURCHASE') {
        await this.posting.postStockReceipt(
          { variantId: dto.variantId, storeId: dto.storeId, quantity: dto.quantity,
            reference: dto.reference || 'Stock received' },
          client,
        );
      } else if (dto.type === 'DAMAGE') {
        await this.posting.postShrinkage(
          { variantId: dto.variantId, storeId: dto.storeId, quantity: dto.quantity,
            reference: dto.reference || 'Damage', reason: dto.notes || 'damaged stock' },
          client,
        );
      }

      return level;
    };

    return tx ? run(tx) : this.prisma.$transaction(run);
  }

  /**
   * A stock adjustment: stock sold but never entered, a new arrival or restock, a count that was wrong.
   *
   * Never a sale. It makes no order, books no revenue and, for now, posts nothing to the ledger, so the books
   * stay exactly as they are. It is still a movement in the log, with who, when, why and the count before and after.
   */
  async adjust(dto: AdjustStockDto, actor = 'system') {
    return this.prisma.$transaction(async (client) => {
      const level = await client.stockLevel.findUnique({
        where: { variantId_storeId: { variantId: dto.variantId, storeId: dto.storeId } },
      });
      let delta: number;
      try {
        delta = adjustmentDelta(dto, level?.quantity ?? 0);
      } catch (error) {
        throw new BadRequestException((error as Error).message);
      }
      const { movement, level: updated } = await this.write(client, {
        variantId: dto.variantId, storeId: dto.storeId, type: 'ADJUSTMENT', delta,
        reason: dto.reason, reference: dto.reference, notes: dto.notes?.trim() || undefined,
        unitCostKes: dto.unitCostKes, actor,
      });
      return { movement, level: updated, label: REASONS[dto.reason].label };
    });
  }

  /**
   * The one place a floor movement is written. The count is moved first with an atomic increment, so the before and
   * after on the movement are exact even when two tills sell the same size at once; a count that would go below zero
   * throws, which rolls the whole transaction back.
   */
  private async write(
    client: Client,
    m: {
      variantId: string; storeId: string; type: StockMovementType; delta: number; actor: string;
      reference?: string; notes?: string; reason?: StockAdjustmentReason; orderId?: string; unitCostKes?: number;
    },
  ) {
    const [variant, store] = await Promise.all([
      client.productVariant.findUnique({ where: { id: m.variantId }, select: { id: true, costKes: true } }),
      client.store.findUnique({ where: { id: m.storeId }, select: { id: true, name: true } }),
    ]);
    if (!variant) throw new NotFoundException(`Variant ${m.variantId} not found`);
    if (!store) throw new NotFoundException(`Store ${m.storeId} not found`);

    const level = await client.stockLevel.upsert({
      where: { variantId_storeId: { variantId: m.variantId, storeId: m.storeId } },
      create: { variantId: m.variantId, storeId: m.storeId, quantity: m.delta },
      update: { quantity: { increment: m.delta } },
    });
    const after = level.quantity;
    const before = after - m.delta;
    // Stock is never allowed below zero: a negative count is always a
    // mis-keyed movement, and letting it through hides the mistake.
    if (after < 0) {
      throw new BadRequestException(
        `Only ${before} in stock at ${store.name}; cannot remove ${Math.abs(m.delta)}.`,
      );
    }

    const unitCost = m.unitCostKes ?? (variant.costKes !== null ? Number(variant.costKes) : undefined);
    const movement = await client.stockMovement.create({
      data: {
        variantId: m.variantId, storeId: m.storeId, type: m.type, quantity: m.delta, bucket: 'FLOOR',
        quantityBefore: before, quantityAfter: after, reason: m.reason, orderId: m.orderId,
        unitCostKes: unitCost !== undefined ? new Prisma.Decimal(unitCost) : undefined,
        reference: m.reference, notes: m.notes, createdBy: m.actor,
      },
    });
    return { movement, level };
  }

  /**
   * A sourced item passing through for a customer who has already bought it: in when it reaches the shop, out when
   * it is handed over. Logged so the movement history is complete, but never counted on the floor, so it cannot be
   * sold to someone else and does not change the stock value. Before and after count this one line's pairs.
   */
  async logSourced(
    client: Client,
    m: { variantId: string; storeId: string; quantity: number; direction: 'IN' | 'OUT' | 'UNDO_IN'; orderId: string;
      reference: string; source?: string; unitCostKes?: number | null; actor: string },
  ) {
    const [type, quantity, before, after, note] =
      m.direction === 'IN' ? ['SOURCED_IN', m.quantity, 0, m.quantity, m.source ? `From ${m.source}` : undefined] as const
      : m.direction === 'OUT' ? ['SOURCED_OUT', -m.quantity, m.quantity, 0, 'Handed to the customer'] as const
      : ['SOURCED_IN', -m.quantity, m.quantity, 0, 'Delivery undone'] as const;
    return client.stockMovement.create({
      data: {
        variantId: m.variantId, storeId: m.storeId, type, quantity, bucket: 'SOURCED',
        quantityBefore: before, quantityAfter: after, orderId: m.orderId, reference: m.reference, notes: note,
        unitCostKes: m.unitCostKes !== null && m.unitCostKes !== undefined ? new Prisma.Decimal(m.unitCostKes) : undefined,
        createdBy: m.actor,
      },
    });
  }

  /**
   * What the stock in each shop is worth, now or at the end of any earlier day.
   *
   * Valued at each variant's current cost, because that is the only cost the data holds for older stock: a variant
   * has one cost field, overwritten when edited, and deliveries before Dec 2026 carry no cost of their own. Stock
   * whose variant has no cost is counted apart rather than valued at zero, and the variants are listed so someone can
   * fill them in.
   */
  async value(query: StockValueQueryDto) {
    const asOf = query.asOf ? endOfDay(query.asOf) : null;
    if (asOf && Number.isNaN(asOf.getTime())) throw new BadRequestException('asOf must be a date, e.g. 2026-12-01.');

    const [stores, levels, firstCosted, activeWithoutCost] = await Promise.all([
      this.prisma.store.findMany({ select: { id: true, code: true, name: true }, orderBy: { name: 'asc' } }),
      this.prisma.stockLevel.findMany({ select: { variantId: true, storeId: true, quantity: true, onConsignment: true } }),
      this.prisma.stockMovement.findFirst({ where: { unitCostKes: { not: null } }, orderBy: { createdAt: 'asc' }, select: { createdAt: true } }),
      this.prisma.productVariant.count({ where: { isActive: true, costKes: null } }),
    ]);

    let counts = new Map<string, Counts>(levels.map((l) => [`${l.variantId}|${l.storeId}`, { quantity: l.quantity, onConsignment: l.onConsignment }]));
    if (asOf) {
      const since = await this.prisma.stockMovement.findMany({
        where: { createdAt: { gt: asOf } },
        select: { variantId: true, storeId: true, type: true, bucket: true, quantity: true },
      });
      counts = countsAt(counts, since);
    }
    if (query.storeId) for (const k of [...counts.keys()]) if (!k.endsWith(`|${query.storeId}`)) counts.delete(k);

    const variantIds = [...new Set([...counts.entries()].filter(([, c]) => c.quantity > 0 || c.onConsignment > 0).map(([k]) => k.split('|')[0]))];
    const variants = await this.prisma.productVariant.findMany({
      where: { id: { in: variantIds } },
      select: {
        id: true, sku: true, name: true, costKes: true, priceKes: true,
        product: { select: { name: true, category: { select: { name: true } } } },
      },
    });
    const byId = new Map(variants.map((v) => [v.id, v]));
    const rows = [...counts.entries()].flatMap(([k, c]) => {
      const [variantId, storeId] = k.split('|');
      const v = byId.get(variantId);
      if (!v) return [];
      return [{ storeId, variantId, quantity: c.quantity, onConsignment: c.onConsignment,
        costKes: v.costKes !== null ? Number(v.costKes) : null, priceKes: Number(v.priceKes) }];
    });

    const perStore = valueRows(rows);
    const perCategory = new Map<string, { category: string; units: number; valueAtCost: number; valueAtRetail: number }>();
    for (const r of rows) {
      if (r.quantity <= 0) continue;
      const name = byId.get(r.variantId)?.product.category?.name ?? 'Uncategorised';
      const c = perCategory.get(name) ?? { category: name, units: 0, valueAtCost: 0, valueAtRetail: 0 };
      c.units += r.quantity;
      c.valueAtRetail += r.quantity * r.priceKes;
      if (r.costKes) c.valueAtCost += r.quantity * r.costKes;
      perCategory.set(name, c);
    }
    const missing = rows
      .filter((r) => r.quantity > 0 && !(r.costKes && r.costKes > 0))
      .map((r) => {
        const v = byId.get(r.variantId)!;
        return { variantId: r.variantId, storeId: r.storeId, sku: v.sku, product: v.product.name, size: v.name, quantity: r.quantity, priceKes: r.priceKes };
      });

    const storeRows = stores
      .filter((s) => !query.storeId || s.id === query.storeId)
      .map((s) => ({ ...s, ...(perStore.get(s.id) ?? emptyValue()) }));
    const totals = storeRows.reduce((t, s) => {
      for (const key of Object.keys(t) as (keyof ReturnType<typeof emptyValue>)[]) t[key] += s[key];
      return t;
    }, emptyValue());

    return {
      asOf: (asOf ?? new Date()).toISOString(),
      basis: {
        method: 'CURRENT_COST' as const,
        label: 'Current cost per variant',
        explanation:
          'Each variant holds one cost, replaced when it is edited, and deliveries before ' +
          (firstCosted ? firstCosted.createdAt.toISOString().slice(0, 10) : 'this change') +
          ' carry no cost of their own. So stock is valued at today\'s cost, including for earlier dates. ' +
          'A weighted average or first-in-first-out cost is not possible for that stock.',
        unitCostRecordedFrom: firstCosted?.createdAt.toISOString() ?? null,
      },
      stores: storeRows,
      totals,
      byCategory: [...perCategory.values()].sort((a, b) => b.valueAtCost - a.valueAtCost),
      withoutCost: { inStock: missing.length, activeVariants: activeWithoutCost, items: missing.slice(0, 100) },
    };
  }

  async setReorderLevel(variantId: string, storeId: string, reorderAt: number) {
    return this.prisma.stockLevel.upsert({
      where: { variantId_storeId: { variantId, storeId } },
      create: { variantId, storeId, reorderAt },
      update: { reorderAt },
    });
  }
}

function emptyValue() {
  return {
    units: 0, valueAtCost: 0, valueAtRetail: 0, unitsWithoutCost: 0, variantsWithoutCost: 0,
    retailWithoutCost: 0, onConsignmentUnits: 0, onConsignmentAtCost: 0,
  };
}

/** The end of a day in Nairobi (UTC+3), so "as of 1 Dec" includes everything recorded that day. */
function endOfDay(date: string) {
  return new Date(`${date.slice(0, 10)}T23:59:59.999+03:00`);
}

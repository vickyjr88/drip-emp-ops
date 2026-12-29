import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { OrderLineFulfillmentStatus, Prisma, SupplierKind } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { BulkSourcingDto, SourcingQueryDto, UpdateSourcingDto } from './dto/sourcing.dto';
import { Resolved, owed, paidStatus, resolve, todo } from './sourcing-rules';

/** A line counts as sourcing when it is a SUPPLIER_ORDER line on a live order. */
const LIVE: Prisma.OrderLineWhereInput = {
  fulfillmentType: 'SUPPLIER_ORDER',
  order: { status: { notIn: ['CANCELLED', 'REFUNDED'] } },
};

const LINE_INCLUDE = {
  order: {
    select: {
      id: true, orderNumber: true, status: true, placedAt: true, channel: true, total: true, amountPaid: true, storeId: true,
      customerName: true, customerPhone: true,
      customer: { select: { firstName: true, lastName: true, phone: true } },
      store: { select: { id: true, name: true } },
    },
  },
  variant: { select: { id: true, sku: true, name: true, costKes: true, product: { select: { name: true, featuredImageUrl: true } } } },
  sourcing: { include: { supplier: { select: { id: true, name: true, kind: true, phone: true } } } },
} satisfies Prisma.OrderLineInclude;
type Line = Prisma.OrderLineGetPayload<{ include: typeof LINE_INCLUDE }>;

/**
 * Sourcing: for each item sold but not held (a SUPPLIER_ORDER line), which shop or supplier it came from, what it
 * cost, whether it reached the shop, whether they were paid, and whether the customer has it.
 *
 * Made for a phone at the counter, one line or many at once. Delivery and handover are logged as stock movements in
 * the pass-through SOURCED bucket, so they appear in the movement history without touching the shop's own count. No
 * journal entry is written; what is owed to each source is shown from these records.
 */
@Injectable()
export class SourcingService {
  constructor(private readonly prisma: PrismaService, private readonly inventory: InventoryService) {}

  private where(query: SourcingQueryDto): Prisma.OrderLineWhereInput {
    const open: Prisma.OrderLineWhereInput = { fulfillmentStatus: { not: 'HANDED_TO_CUSTOMER' } };
    const byStatus: Record<string, Prisma.OrderLineWhereInput> = {
      open,
      'needs-source': { ...open, sourcing: { is: null } },
      'not-delivered': { ...open, OR: [{ sourcing: { is: null } }, { sourcing: { deliveredAt: null } }] },
      unpaid: { OR: [{ sourcing: { is: null } }, { sourcing: { costKes: null } }, { sourcing: { paidKes: { lt: this.prisma.lineSourcing.fields.costKes } } }] },
      'with-customer': { fulfillmentStatus: 'HANDED_TO_CUSTOMER' },
      all: {},
    };
    const term = query.search?.trim();
    return {
      ...LIVE,
      ...(byStatus[query.status ?? 'open'] ?? open),
      ...(query.supplierId ? { sourcing: { supplierId: query.supplierId } } : {}),
      ...(term ? {
        AND: [{
          OR: [
            { order: { orderNumber: { contains: term, mode: 'insensitive' } } },
            { order: { customerName: { contains: term, mode: 'insensitive' } } },
            { order: { customerPhone: { contains: term } } },
            { description: { contains: term, mode: 'insensitive' } },
            { variant: { sku: { contains: term, mode: 'insensitive' } } },
            { sourcing: { supplier: { name: { contains: term, mode: 'insensitive' } } } },
          ],
        }],
      } : {}),
    };
  }

  async list(query: SourcingQueryDto) {
    const where = this.where(query);
    const take = Math.min(100, query.take ?? 30);
    const [rows, total] = await Promise.all([
      this.prisma.orderLine.findMany({ where, include: LINE_INCLUDE, orderBy: [{ order: { placedAt: 'asc' } }, { id: 'asc' }], skip: query.skip ?? 0, take }),
      this.prisma.orderLine.count({ where }),
    ]);
    return { items: rows.map(shape), total, skip: query.skip ?? 0, take };
  }

  /** The counts at the top of the screen, and what is owed to each source. */
  async summary() {
    const lines = await this.prisma.orderLine.findMany({
      where: LIVE,
      select: {
        quantity: true, lineTotal: true, fulfillmentStatus: true,
        sourcing: { select: { costKes: true, paidKes: true, deliveredAt: true, supplier: { select: { id: true, name: true, kind: true } } } },
      },
    });
    const open = lines.filter((l) => l.fulfillmentStatus !== 'HANDED_TO_CUSTOMER');
    const bySupplier = new Map<string, { id: string; name: string; kind: SupplierKind; lines: number; owed: number; noCost: number }>();
    for (const l of lines) {
      if (!l.sourcing) continue;
      const s = l.sourcing.supplier;
      const row = bySupplier.get(s.id) ?? { id: s.id, name: s.name, kind: s.kind, lines: 0, owed: 0, noCost: 0 };
      row.lines += 1;
      const cost = l.sourcing.costKes === null ? null : Number(l.sourcing.costKes);
      if (cost === null) row.noCost += 1;
      row.owed += owed(cost, Number(l.sourcing.paidKes));
      bySupplier.set(s.id, row);
    }
    return {
      open: open.length,
      openSalesKes: open.reduce((n, l) => n + Number(l.lineTotal), 0),
      needsSource: open.filter((l) => !l.sourcing).length,
      notDelivered: open.filter((l) => !l.sourcing?.deliveredAt).length,
      unpaid: lines.filter((l) => !l.sourcing || paidStatus(l.sourcing.costKes === null ? null : Number(l.sourcing.costKes), Number(l.sourcing.paidKes)) !== 'PAID').length,
      owedKes: [...bySupplier.values()].reduce((n, s) => n + s.owed, 0),
      suppliers: [...bySupplier.values()].sort((a, b) => b.owed - a.owed),
    };
  }

  suppliers(q?: string) {
    return this.prisma.supplier.findMany({
      where: { isActive: true, ...(q?.trim() ? { name: { contains: q.trim(), mode: 'insensitive' } } : {}) },
      select: { id: true, name: true, kind: true, phone: true, _count: { select: { sourcings: true } } },
      orderBy: [{ sourcings: { _count: 'desc' } }, { name: 'asc' }],
      take: 20,
    });
  }

  /** A shop or supplier by name, reusing one that already exists with that name. */
  private async supplierFor(tx: Prisma.TransactionClient, dto: { supplierId?: string; newSupplier?: { name: string; kind?: SupplierKind; phone?: string } }) {
    if (dto.supplierId) {
      const found = await tx.supplier.findUnique({ where: { id: dto.supplierId }, select: { id: true, name: true } });
      if (!found) throw new NotFoundException('That shop or supplier no longer exists.');
      return found;
    }
    const name = dto.newSupplier?.name?.trim();
    if (!name) return null;
    const existing = await tx.supplier.findFirst({ where: { name: { equals: name, mode: 'insensitive' } }, select: { id: true, name: true } });
    if (existing) return existing;
    return tx.supplier.create({
      data: { name, kind: dto.newSupplier?.kind ?? 'SHOP', phone: dto.newSupplier?.phone?.trim() || undefined, paymentTermsDays: 0 },
      select: { id: true, name: true },
    });
  }

  async update(lineId: string, dto: UpdateSourcingDto, actor = 'system') {
    return this.prisma.$transaction(async (tx) => shape(await this.apply(tx, lineId, dto, actor)));
  }

  /** The same change to many lines at once, all or nothing: the bulk tool for the backlog. */
  async bulk(dto: BulkSourcingDto, actor = 'system') {
    const ids = [...new Set(dto.lineIds)];
    if (!ids.length) throw new BadRequestException('Pick at least one line.');
    if (ids.length > 200) throw new BadRequestException('At most 200 lines at a time.');
    const { lineIds: _ids, ...change } = dto;
    return this.prisma.$transaction(async (tx) => {
      // One new shop for the whole batch, not one per line.
      const supplier = await this.supplierFor(tx, change);
      const updated = [];
      for (const id of ids) {
        updated.push(shape(await this.apply(tx, id, { ...change, supplierId: supplier?.id ?? change.supplierId, newSupplier: undefined }, actor)));
      }
      return { updated: updated.length, items: updated };
    }, { timeout: 60_000 });
  }

  private async apply(tx: Prisma.TransactionClient, lineId: string, dto: UpdateSourcingDto, actor: string): Promise<Line> {
    const line = await tx.orderLine.findUnique({ where: { id: lineId }, include: LINE_INCLUDE });
    if (!line) throw new NotFoundException(`Line ${lineId} not found`);
    if (line.fulfillmentType !== 'SUPPLIER_ORDER') throw new BadRequestException(`${line.order.orderNumber}: this item came off the shelf; nothing to source.`);
    if (line.order.status === 'CANCELLED' || line.order.status === 'REFUNDED') {
      throw new BadRequestException(`${line.order.orderNumber} is ${line.order.status.toLowerCase()}.`);
    }

    const supplier = (await this.supplierFor(tx, dto)) ?? (line.sourcing ? line.sourcing.supplier : null);
    const touchesSourcing = dto.costKes !== undefined || dto.unitCostKes !== undefined || dto.paid !== undefined || dto.delivered !== undefined || dto.handedOver !== undefined;
    if (!supplier && touchesSourcing) throw new BadRequestException(`${line.order.orderNumber}: say which shop or supplier it came from first.`);
    if (!supplier) return line;

    const status = line.fulfillmentStatus ?? 'AWAITING_SUPPLIER';
    const current: Resolved = {
      costKes: line.sourcing?.costKes === null || line.sourcing?.costKes === undefined ? null : Number(line.sourcing.costKes),
      paidKes: Number(line.sourcing?.paidKes ?? 0),
      // A line moved to received through the order screen counts as delivered even without a sourcing record.
      delivered: Boolean(line.sourcing?.deliveredAt) || status === 'RECEIVED' || status === 'HANDED_TO_CUSTOMER',
      handedOver: status === 'HANDED_TO_CUSTOMER',
    };
    let next: Resolved;
    try {
      next = resolve(current, dto, line.quantity);
    } catch (error) {
      throw new BadRequestException(`${line.order.orderNumber}: ${(error as Error).message}`);
    }

    const now = new Date();
    await tx.lineSourcing.upsert({
      where: { orderLineId: line.id },
      create: {
        orderLineId: line.id, supplierId: supplier.id, costKes: next.costKes ?? undefined, paidKes: next.paidKes,
        paidAt: next.paidKes > 0 ? now : undefined, deliveredAt: next.delivered ? now : undefined,
        notes: dto.notes?.trim() || undefined, createdBy: actor, updatedBy: actor,
      },
      update: {
        supplierId: supplier.id, costKes: next.costKes, paidKes: next.paidKes,
        ...(next.paidKes !== current.paidKes ? { paidAt: next.paidKes > 0 ? now : null } : {}),
        ...(next.delivered !== current.delivered ? { deliveredAt: next.delivered ? now : null } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes.trim() || null } : {}),
        updatedBy: actor,
      },
    });

    // The line's own status follows: a source named is ordered, delivered is received, handed over is with the customer.
    const target: OrderLineFulfillmentStatus = next.handedOver ? 'HANDED_TO_CUSTOMER' : next.delivered ? 'RECEIVED' : 'ORDERED_FROM_SUPPLIER';
    if (target !== status) await tx.orderLine.update({ where: { id: line.id }, data: { fulfillmentStatus: target } });

    const unit = next.costKes !== null ? next.costKes / line.quantity : null;
    const move = (direction: 'IN' | 'OUT' | 'UNDO_IN') => this.inventory.logSourced(tx, {
      variantId: line.variantId, storeId: line.order.storeId, quantity: line.quantity, direction, orderId: line.order.id,
      reference: line.order.orderNumber, source: supplier.name, unitCostKes: unit, actor,
    });
    if (next.delivered && !current.delivered) await move('IN');
    if (!next.delivered && current.delivered) await move('UNDO_IN');
    if (next.handedOver && !current.handedOver) await move('OUT');

    return tx.orderLine.findUniqueOrThrow({ where: { id: line.id }, include: LINE_INCLUDE });
  }
}

function shape(line: Line) {
  const s = line.sourcing;
  const cost = s?.costKes === null || s?.costKes === undefined ? null : Number(s.costKes);
  const paid = Number(s?.paidKes ?? 0);
  const status = line.fulfillmentStatus ?? 'AWAITING_SUPPLIER';
  const delivered = Boolean(s?.deliveredAt) || status === 'RECEIVED' || status === 'HANDED_TO_CUSTOMER';
  const customer = line.order.customerName
    || [line.order.customer?.firstName, line.order.customer?.lastName].filter(Boolean).join(' ')
    || null;
  return {
    lineId: line.id,
    order: {
      id: line.order.id, orderNumber: line.order.orderNumber, status: line.order.status, placedAt: line.order.placedAt,
      channel: line.order.channel, store: line.order.store.name, customer,
      customerPaidInFull: Number(line.order.amountPaid) + 0.001 >= Number(line.order.total),
    },
    item: {
      product: line.variant.product.name, size: line.variant.name, sku: line.variant.sku, quantity: line.quantity,
      imageUrl: line.variant.product.featuredImageUrl, soldForKes: Number(line.lineTotal),
      catalogueCostKes: line.variant.costKes === null ? null : Number(line.variant.costKes) * line.quantity,
    },
    fulfillmentStatus: status,
    source: s ? { id: s.supplier.id, name: s.supplier.name, kind: s.supplier.kind, phone: s.supplier.phone } : null,
    costKes: cost,
    paidKes: paid,
    owedKes: owed(cost, paid),
    paid: paidStatus(cost, paid),
    delivered,
    deliveredAt: s?.deliveredAt ?? null,
    handedOver: status === 'HANDED_TO_CUSTOMER',
    notes: s?.notes ?? null,
    todo: todo({ supplierId: s?.supplierId ?? null, costKes: cost, paidKes: paid, delivered, handedOver: status === 'HANDED_TO_CUSTOMER' }),
  };
}

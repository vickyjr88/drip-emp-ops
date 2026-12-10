import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { voucherProblem } from './voucher.rules';

/** The portal's view of the codes: what each has been used on, and the two switches. */
@Injectable()
export class VoucherService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll() {
    const [vouchers, used] = await Promise.all([
      this.prisma.voucher.findMany({ orderBy: { createdAt: 'desc' } }),
      this.prisma.order.groupBy({
        by: ['voucherCode', 'status'],
        where: { voucherCode: { not: null }, status: { notIn: ['CANCELLED', 'REFUNDED'] } },
        _count: { _all: true },
        _sum: { voucherDiscount: true },
      }),
    ]);
    const now = new Date();
    return vouchers.map((voucher) => {
      const rows = used.filter((row) => row.voucherCode === voucher.code);
      return {
        id: voucher.id,
        code: voucher.code,
        name: voucher.name,
        amountKes: Number(voucher.amountKes),
        startsAt: voucher.startsAt,
        endsAt: voucher.endsAt,
        isActive: voucher.isActive,
        showOnSite: voucher.showOnSite,
        isLive: voucherProblem(voucher, now) === null,
        orders: rows.reduce((n, row) => n + row._count._all, 0),
        // An order still PENDING has used the code but not yet been paid for.
        unpaidOrders: rows.filter((row) => row.status === 'PENDING').reduce((n, row) => n + row._count._all, 0),
        given: rows.reduce((n, row) => n + Number(row._sum.voucherDiscount ?? 0), 0),
      };
    });
  }

  async update(id: string, changes: { isActive?: boolean; showOnSite?: boolean }) {
    const found = await this.prisma.voucher.findUnique({ where: { id } });
    if (!found) throw new NotFoundException('Voucher not found');
    return this.prisma.voucher.update({ where: { id }, data: { isActive: changes.isActive, showOnSite: changes.showOnSite } });
  }
}

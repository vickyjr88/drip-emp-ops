import { Prisma } from '@prisma/client';

/**
 * An order made from a pickup was cancelled or refunded, so those pairs were not sold after all. The order's own handling puts the
 * stock back on the shelf; this puts the pickup right, so it does not go on claiming a sale: the pairs move from "sold" to "returned",
 * and a pickup left with nothing sold and nothing out reads "Not sold".
 */
export async function releaseFromConsignment(
  tx: Prisma.TransactionClient,
  consignmentId: string,
  orderLines: Array<{ variantId: string; quantity: number }>,
) {
  await tx.$queryRaw`SELECT id FROM "Consignment" WHERE id = ${consignmentId} FOR UPDATE`;
  const consignment = await tx.consignment.findUnique({ where: { id: consignmentId }, include: { lines: true } });
  if (!consignment) return;

  for (const sold of orderLines) {
    let left = sold.quantity;
    for (const line of consignment.lines.filter((l) => l.variantId === sold.variantId)) {
      const take = Math.min(left, line.quantitySold);
      if (!take) continue;
      line.quantitySold -= take;
      line.quantityReturned += take;
      left -= take;
      await tx.consignmentLine.update({ where: { id: line.id }, data: { quantitySold: line.quantitySold, quantityReturned: line.quantityReturned } });
    }
  }

  const nothingSold = consignment.lines.every((l) => l.quantitySold === 0);
  if (consignment.status === 'SETTLED' && nothingSold) {
    await tx.consignment.update({
      where: { id: consignmentId },
      data: { status: 'CANCELLED', closeReason: consignment.closeReason ?? 'The order made from it was cancelled or refunded' },
    });
  }
}

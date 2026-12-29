-- Sourcing: which shop or supplier a sold item came from, delivered or not, paid or not.
CREATE TYPE "SupplierKind" AS ENUM ('SUPPLIER', 'SHOP');
ALTER TABLE "Supplier" ADD COLUMN "kind" "SupplierKind" NOT NULL DEFAULT 'SUPPLIER';

ALTER TYPE "StockMovementType" ADD VALUE 'SOURCED_IN';
ALTER TYPE "StockMovementType" ADD VALUE 'SOURCED_OUT';
ALTER TYPE "StockBucket" ADD VALUE 'SOURCED';

CREATE TABLE "LineSourcing" (
    "id" TEXT NOT NULL,
    "orderLineId" TEXT NOT NULL,
    "supplierId" TEXT NOT NULL,
    "costKes" DECIMAL(65,30),
    "paidKes" DECIMAL(65,30) NOT NULL DEFAULT 0,
    "paidAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "notes" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LineSourcing_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LineSourcing_orderLineId_key" ON "LineSourcing"("orderLineId");
CREATE INDEX "LineSourcing_supplierId_idx" ON "LineSourcing"("supplierId");
CREATE INDEX "LineSourcing_deliveredAt_idx" ON "LineSourcing"("deliveredAt");
ALTER TABLE "LineSourcing" ADD CONSTRAINT "LineSourcing_orderLineId_fkey" FOREIGN KEY ("orderLineId") REFERENCES "OrderLine"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LineSourcing" ADD CONSTRAINT "LineSourcing_supplierId_fkey" FOREIGN KEY ("supplierId") REFERENCES "Supplier"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

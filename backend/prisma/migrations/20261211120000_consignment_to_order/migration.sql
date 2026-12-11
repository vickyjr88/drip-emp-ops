-- A pickup that comes back unsold is CANCELLED; one that sells becomes an order that points back at it.
ALTER TYPE "ConsignmentStatus" ADD VALUE IF NOT EXISTS 'CANCELLED' BEFORE 'WRITTEN_OFF';

ALTER TABLE "Consignment" ADD COLUMN "closeReason" TEXT;

ALTER TABLE "Order" ADD COLUMN "consignmentId" TEXT;
CREATE INDEX "Order_consignmentId_idx" ON "Order"("consignmentId");
ALTER TABLE "Order" ADD CONSTRAINT "Order_consignmentId_fkey" FOREIGN KEY ("consignmentId") REFERENCES "Consignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Orders already made from a pickup were only noted in its text.
UPDATE "Order" o SET "consignmentId" = c."id"
FROM "Consignment" c
WHERE o."channel" = 'CONSIGNMENT' AND o."consignmentId" IS NULL AND c."customerId" = o."customerId"
  AND c."notes" LIKE '%Converted to order ' || o."orderNumber" || ' %';

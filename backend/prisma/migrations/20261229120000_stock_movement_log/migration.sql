-- Stock movement log: who, when, why, and the count before and after.
CREATE TYPE "StockBucket" AS ENUM ('FLOOR', 'CONSIGNMENT');
CREATE TYPE "StockAdjustmentReason" AS ENUM ('SOLD_UNRECORDED', 'NEW_ARRIVAL', 'RESTOCK', 'COUNT_CORRECTION', 'FOUND', 'LOST', 'OTHER');

ALTER TABLE "StockMovement"
  ADD COLUMN "bucket" "StockBucket" NOT NULL DEFAULT 'FLOOR',
  ADD COLUMN "quantityBefore" INTEGER,
  ADD COLUMN "quantityAfter" INTEGER,
  ADD COLUMN "reason" "StockAdjustmentReason",
  ADD COLUMN "unitCostKes" DECIMAL(65,30),
  ADD COLUMN "orderId" TEXT;

-- Existing rows that changed the consignment count rather than the floor: reported consignment sales, and
-- write-offs of consignment stock (recorded as DAMAGE against the consignment's reference). Everything else
-- already defaults to FLOOR, which is what it changed.
UPDATE "StockMovement" SET "bucket" = 'CONSIGNMENT' WHERE "type" = 'CONSIGNMENT_SOLD';
UPDATE "StockMovement" m SET "bucket" = 'CONSIGNMENT'
  WHERE m."type" = 'DAMAGE' AND m."notes" LIKE 'Written off:%'
    AND EXISTS (SELECT 1 FROM "Consignment" c WHERE c."reference" = m."reference");

CREATE INDEX "StockMovement_createdAt_idx" ON "StockMovement"("createdAt");
CREATE INDEX "StockMovement_type_createdAt_idx" ON "StockMovement"("type", "createdAt");

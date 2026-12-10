-- Discount voucher codes, and which one an order used.
CREATE TABLE "Voucher" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "amountKes" DECIMAL(65,30) NOT NULL,
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3) NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "showOnSite" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Voucher_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Voucher_code_key" ON "Voucher"("code");

ALTER TABLE "Order" ADD COLUMN "voucherCode" TEXT,
ADD COLUMN "voucherDiscount" DECIMAL(65,30) NOT NULL DEFAULT 0;

-- Jamhuri Day 2026: KES 500 off an order, to the end of Monday 14 December in Nairobi (20:59:59 UTC).
INSERT INTO "Voucher" ("id", "code", "name", "amountKes", "endsAt", "isActive", "showOnSite")
VALUES ('voucher-jamhuri-2026', 'JAMHURI500', 'Jamhuri Day', 500, '2026-12-14 20:59:59.999', true, true);

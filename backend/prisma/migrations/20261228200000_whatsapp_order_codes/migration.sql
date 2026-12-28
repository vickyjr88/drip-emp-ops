-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "gaSessionId" TEXT;

-- CreateTable
CREATE TABLE "WhatsAppOrderCode" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "gaClientId" TEXT,
    "gaSessionId" TEXT,
    "items" JSONB,
    "valueKes" DECIMAL(65,30),
    "productSlug" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "orderId" TEXT,
    "attachedAt" TIMESTAMP(3),

    CONSTRAINT "WhatsAppOrderCode_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppOrderCode_code_key" ON "WhatsAppOrderCode"("code");

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppOrderCode_orderId_key" ON "WhatsAppOrderCode"("orderId");

-- CreateIndex
CREATE INDEX "WhatsAppOrderCode_createdAt_idx" ON "WhatsAppOrderCode"("createdAt");

-- AddForeignKey
ALTER TABLE "WhatsAppOrderCode" ADD CONSTRAINT "WhatsAppOrderCode_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;


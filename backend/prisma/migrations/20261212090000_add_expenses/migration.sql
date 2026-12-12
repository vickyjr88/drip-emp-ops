-- CreateEnum
CREATE TYPE "ExpenseCategory" AS ENUM ('WAGES', 'RIDER', 'INTERNET', 'AIRTIME', 'WELFARE_WEEKLY', 'WELFARE_IRREGULAR', 'OTHER');

-- AlterEnum
ALTER TYPE "JournalSource" ADD VALUE 'EXPENSE';

-- CreateTable
CREATE TABLE "Expense" (
    "id" TEXT NOT NULL,
    "spentOn" DATE NOT NULL,
    "category" "ExpenseCategory" NOT NULL,
    "amountKes" DECIMAL(65,30) NOT NULL,
    "note" TEXT,
    "bankAccountId" TEXT,
    "pettyCashBoxId" TEXT,
    "storeId" TEXT,
    "journalEntryId" TEXT,
    "pettyCashVoucherId" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "voidedAt" TIMESTAMP(3),
    "voidedBy" TEXT,

    CONSTRAINT "Expense_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Expense_spentOn_idx" ON "Expense"("spentOn");

-- CreateIndex
CREATE INDEX "Expense_category_idx" ON "Expense"("category");

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_bankAccountId_fkey" FOREIGN KEY ("bankAccountId") REFERENCES "BankAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_pettyCashBoxId_fkey" FOREIGN KEY ("pettyCashBoxId") REFERENCES "PettyCashBox"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE SET NULL ON UPDATE CASCADE;

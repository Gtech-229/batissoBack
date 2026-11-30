-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "debtRestored" BIGINT;

-- Set only when a correction brought a debt back (F-112).
ALTER TABLE "operations" ADD CONSTRAINT "operations_debt_restored_positive"
  CHECK ("debtRestored" IS NULL OR "debtRestored" > 0);

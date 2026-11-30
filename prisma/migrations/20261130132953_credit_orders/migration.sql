-- AlterEnum
ALTER TYPE "GoalMovementReason" ADD VALUE 'DEBT_REPAYMENT';

-- AlterTable
ALTER TABLE "material_orders" ADD COLUMN     "creditAmount" BIGINT,
ADD COLUMN     "onCredit" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "debtRepaid" BIGINT;

-- Credit orders (29): only the Unassigned goal may go below zero (the debt),
-- so the account balance (the sum of its goals) may too. Every other goal
-- still never goes below zero.
ALTER TABLE "accounts" DROP CONSTRAINT "accounts_balance_not_negative";
ALTER TABLE "goals" DROP CONSTRAINT "goals_balance_not_negative";
ALTER TABLE "goals" ADD CONSTRAINT "goals_balance_not_negative"
  CHECK ("isSystem" OR "balance" >= 0);

-- Stored amounts are positive when set.
ALTER TABLE "material_orders" ADD CONSTRAINT "material_orders_credit_amount_positive"
  CHECK ("creditAmount" IS NULL OR "creditAmount" > 0);
ALTER TABLE "operations" ADD CONSTRAINT "operations_debt_repaid_positive"
  CHECK ("debtRepaid" IS NULL OR "debtRepaid" > 0);

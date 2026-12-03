-- AlterEnum
ALTER TYPE "ActivityAction" ADD VALUE 'DEBT_REMINDER_SENT';

-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'DEBT_REMINDER';

-- AlterTable
ALTER TABLE "accounts" ADD COLUMN     "lastDebtReminderAt" TIMESTAMP(3);

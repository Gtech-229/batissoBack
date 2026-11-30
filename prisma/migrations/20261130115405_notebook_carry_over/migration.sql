-- AlterEnum
ALTER TYPE "NotificationType" ADD VALUE 'CARRY_OVER_RECORDED';

-- AlterEnum
ALTER TYPE "OperationChannel" ADD VALUE 'NOTEBOOK';

-- AlterEnum
ALTER TYPE "OperationType" ADD VALUE 'CARRY_OVER';

-- AlterTable
ALTER TABLE "operations" ADD COLUMN     "notebookDate" DATE;

-- Carry-over references (30): K-00001, K-00002...
CREATE SEQUENCE "operation_reference_carry_over_seq";

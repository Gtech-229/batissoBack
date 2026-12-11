-- CreateTable
CREATE TABLE "manager_access_resets" (
    "id" UUID NOT NULL,
    "adminId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "storeId" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "securityQuestionsCleared" BOOLEAN NOT NULL,
    "sessionsRevoked" INTEGER NOT NULL,
    "devicesUntrusted" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "manager_access_resets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "manager_access_resets_userId_createdAt_idx" ON "manager_access_resets"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "manager_access_resets_createdAt_idx" ON "manager_access_resets"("createdAt");

-- AddForeignKey
ALTER TABLE "manager_access_resets" ADD CONSTRAINT "manager_access_resets_adminId_fkey" FOREIGN KEY ("adminId") REFERENCES "admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manager_access_resets" ADD CONSTRAINT "manager_access_resets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "manager_access_resets" ADD CONSTRAINT "manager_access_resets_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "hardware_stores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

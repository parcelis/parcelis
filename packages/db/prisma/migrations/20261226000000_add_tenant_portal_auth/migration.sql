-- CreateEnum
CREATE TYPE "TenantPortalAccountStatus" AS ENUM ('pending', 'active', 'disabled');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "portalAccountId" INTEGER;

-- CreateTable
CREATE TABLE "TenantPortalAccount" (
    "id" SERIAL NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "passwordChangedAt" TIMESTAMP(3),
    "accountStatus" "TenantPortalAccountStatus" NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TenantPortalAccount_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TenantPortalAccount_email_key" ON "TenantPortalAccount"("email");

-- CreateIndex
CREATE INDEX "Tenant_portalAccountId_idx" ON "Tenant"("portalAccountId");

-- AddForeignKey
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_portalAccountId_fkey" FOREIGN KEY ("portalAccountId") REFERENCES "TenantPortalAccount"("id") ON DELETE SET NULL ON UPDATE CASCADE;


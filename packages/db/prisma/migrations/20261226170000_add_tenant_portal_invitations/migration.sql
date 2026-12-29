-- CreateTable
CREATE TABLE "TenantPortalInvitation" (
    "id" SERIAL NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TenantPortalInvitation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TenantPortalInvitation_tokenHash_key" ON "TenantPortalInvitation"("tokenHash");

-- CreateIndex
CREATE UNIQUE INDEX "TenantPortalInvitation_organizationId_tenantId_key" ON "TenantPortalInvitation"("organizationId", "tenantId");

-- AddForeignKey
ALTER TABLE "TenantPortalInvitation" ADD CONSTRAINT "TenantPortalInvitation_organizationId_tenantId_fkey" FOREIGN KEY ("organizationId", "tenantId") REFERENCES "Tenant"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

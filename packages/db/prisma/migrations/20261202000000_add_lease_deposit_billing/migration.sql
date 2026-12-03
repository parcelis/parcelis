ALTER TABLE "Lease" ADD COLUMN "depositTerms" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "Invoice" ADD COLUMN "isSecurityDeposit" BOOLEAN NOT NULL DEFAULT false;

DROP INDEX "Invoice_leaseId_tenantId_periodStartsOn_key";
CREATE UNIQUE INDEX "Invoice_leaseId_tenantId_periodStartsOn_isSecurityDeposit_key"
ON "Invoice"("leaseId", "tenantId", "periodStartsOn", "isSecurityDeposit");

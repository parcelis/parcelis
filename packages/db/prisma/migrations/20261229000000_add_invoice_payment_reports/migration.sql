-- CreateEnum
CREATE TYPE "InvoicePaymentReportStatus" AS ENUM ('pending', 'confirmed', 'rejected');

-- CreateTable
CREATE TABLE "InvoicePaymentReport" (
    "id" SERIAL NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "invoiceId" INTEGER NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "paymentMethod" TEXT NOT NULL,
    "paidOn" TIMESTAMP(3) NOT NULL,
    "note" TEXT,
    "status" "InvoicePaymentReportStatus" NOT NULL DEFAULT 'pending',
    "idempotencyKey" TEXT NOT NULL,
    "reviewedAt" TIMESTAMP(3),
    "reviewedById" TEXT,
    "reviewedByName" TEXT,
    "rejectionReason" TEXT,
    "paymentId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoicePaymentReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePaymentReport_paymentId_key" ON "InvoicePaymentReport"("paymentId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePaymentReport_tenantId_idempotencyKey_key" ON "InvoicePaymentReport"("tenantId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "InvoicePaymentReport_invoiceId_idx" ON "InvoicePaymentReport"("invoiceId");

-- CreateIndex
CREATE INDEX "InvoicePaymentReport_tenantId_idx" ON "InvoicePaymentReport"("tenantId");

-- CreateIndex
CREATE INDEX "InvoicePaymentReport_organizationId_status_idx" ON "InvoicePaymentReport"("organizationId", "status");

-- AddForeignKey
ALTER TABLE "InvoicePaymentReport" ADD CONSTRAINT "InvoicePaymentReport_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePaymentReport" ADD CONSTRAINT "InvoicePaymentReport_organizationId_invoiceId_fkey" FOREIGN KEY ("organizationId", "invoiceId") REFERENCES "Invoice"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePaymentReport" ADD CONSTRAINT "InvoicePaymentReport_organizationId_tenantId_fkey" FOREIGN KEY ("organizationId", "tenantId") REFERENCES "Tenant"("organizationId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePaymentReport" ADD CONSTRAINT "InvoicePaymentReport_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "InvoicePayment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

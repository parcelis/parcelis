-- CreateTable
CREATE TABLE "PayPalMerchant" (
    "organizationId" INTEGER NOT NULL,
    "environment" TEXT NOT NULL,
    "trackingId" TEXT NOT NULL,
    "merchantId" TEXT,
    "ready" BOOLEAN NOT NULL DEFAULT false,
    "cardsEnabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "PayPalMerchant_pkey" PRIMARY KEY ("organizationId")
);

-- CreateTable
CREATE TABLE "InvoicePayPalLink" (
    "id" TEXT NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "invoiceId" INTEGER NOT NULL,
    "tenantId" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InvoicePayPalLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicePayPalOrder" (
    "id" TEXT NOT NULL,
    "linkId" TEXT NOT NULL,
    "environment" TEXT NOT NULL,
    "merchantId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,
    "currencyCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'created',
    "captureId" TEXT,
    "paymentId" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InvoicePayPalOrder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InvoicePayPalReservation" (
    "invoiceId" INTEGER NOT NULL,
    "balanceCents" INTEGER NOT NULL,
    "orderId" TEXT NOT NULL,

    CONSTRAINT "InvoicePayPalReservation_pkey" PRIMARY KEY ("invoiceId")
);

-- CreateTable
CREATE TABLE "InvoicePayPalAdjustment" (
    "id" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "amountCents" INTEGER NOT NULL,

    CONSTRAINT "InvoicePayPalAdjustment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PayPalMerchant_trackingId_key" ON "PayPalMerchant"("trackingId");

-- CreateIndex
CREATE UNIQUE INDEX "PayPalMerchant_environment_merchantId_key" ON "PayPalMerchant"("environment", "merchantId");

-- CreateIndex
CREATE INDEX "InvoicePayPalLink_organizationId_invoiceId_tenantId_idx" ON "InvoicePayPalLink"("organizationId", "invoiceId", "tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePayPalOrder_captureId_key" ON "InvoicePayPalOrder"("captureId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePayPalOrder_paymentId_key" ON "InvoicePayPalOrder"("paymentId");

-- CreateIndex
CREATE INDEX "InvoicePayPalOrder_linkId_createdAt_idx" ON "InvoicePayPalOrder"("linkId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePayPalReservation_orderId_key" ON "InvoicePayPalReservation"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "InvoicePayPalReservation_invoiceId_balanceCents_key" ON "InvoicePayPalReservation"("invoiceId", "balanceCents");

-- CreateIndex
CREATE INDEX "InvoicePayPalAdjustment_orderId_idx" ON "InvoicePayPalAdjustment"("orderId");

-- CreateIndex
CREATE UNIQUE INDEX "Invoice_id_balanceCents_key" ON "Invoice"("id", "balanceCents");

-- AddForeignKey
ALTER TABLE "PayPalMerchant" ADD CONSTRAINT "PayPalMerchant_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayPalLink" ADD CONSTRAINT "InvoicePayPalLink_organizationId_invoiceId_tenantId_fkey" FOREIGN KEY ("organizationId", "invoiceId", "tenantId") REFERENCES "InvoiceRecipient"("organizationId", "invoiceId", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayPalOrder" ADD CONSTRAINT "InvoicePayPalOrder_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "InvoicePayPalLink"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayPalOrder" ADD CONSTRAINT "InvoicePayPalOrder_paymentId_fkey" FOREIGN KEY ("paymentId") REFERENCES "InvoicePayment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayPalReservation" ADD CONSTRAINT "InvoicePayPalReservation_invoiceId_balanceCents_fkey" FOREIGN KEY ("invoiceId", "balanceCents") REFERENCES "Invoice"("id", "balanceCents") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InvoicePayPalReservation" ADD CONSTRAINT "InvoicePayPalReservation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "InvoicePayPalOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InvoicePayPalAdjustment" ADD CONSTRAINT "InvoicePayPalAdjustment_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "InvoicePayPalOrder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

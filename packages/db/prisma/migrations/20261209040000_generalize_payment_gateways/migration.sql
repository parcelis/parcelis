-- Rename the shared payment lifecycle tables.
ALTER TABLE "InvoicePayPalLink" RENAME TO "InvoicePaymentLink";
ALTER TABLE "InvoicePayPalOrder" RENAME TO "InvoicePaymentAttempt";
ALTER TABLE "InvoicePayPalReservation" RENAME TO "InvoicePaymentReservation";
ALTER TABLE "InvoicePayPalAdjustment" RENAME TO "InvoicePaymentAdjustment";

-- Rename provider-neutral link and attempt fields.
ALTER TABLE "InvoicePaymentLink"
  RENAME COLUMN "gatewayTrackingId" TO "gatewayAccountReference";
ALTER TABLE "InvoicePaymentLink"
  ADD COLUMN "gateway" TEXT NOT NULL DEFAULT 'paypal';

ALTER TABLE "InvoicePaymentAttempt"
  RENAME COLUMN "environment" TO "gatewayEnvironment";
ALTER TABLE "InvoicePaymentAttempt"
  RENAME COLUMN "merchantId" TO "gatewayAccountId";
ALTER TABLE "InvoicePaymentAttempt"
  ADD COLUMN "gateway" TEXT NOT NULL DEFAULT 'paypal',
  ADD COLUMN "gatewayStatus" TEXT NOT NULL DEFAULT 'created';

-- Preserve the existing PayPal reconciliation and lookup index behavior.
DROP INDEX "InvoicePayPalOrder_environment_nextCheckAt_idx";
CREATE INDEX "InvoicePaymentAttempt_gatewayEnvironment_nextCheckAt_idx"
  ON "InvoicePaymentAttempt"("gatewayEnvironment", "nextCheckAt");

-- Rename database objects to match the generic Prisma model names.
ALTER INDEX "InvoicePayPalLink_organizationId_invoiceId_tenantId_idx"
  RENAME TO "InvoicePaymentLink_organizationId_invoiceId_tenantId_idx";
ALTER INDEX "InvoicePayPalOrder_captureId_key"
  RENAME TO "InvoicePaymentAttempt_captureId_key";
ALTER INDEX "InvoicePayPalOrder_paymentId_key"
  RENAME TO "InvoicePaymentAttempt_paymentId_key";
ALTER INDEX "InvoicePayPalOrder_linkId_createdAt_idx"
  RENAME TO "InvoicePaymentAttempt_linkId_createdAt_idx";
ALTER INDEX "InvoicePayPalReservation_orderId_key"
  RENAME TO "InvoicePaymentReservation_orderId_key";
ALTER INDEX "InvoicePayPalReservation_invoiceId_balanceCents_key"
  RENAME TO "InvoicePaymentReservation_invoiceId_balanceCents_key";
ALTER INDEX "InvoicePayPalAdjustment_orderId_idx"
  RENAME TO "InvoicePaymentAdjustment_orderId_idx";

ALTER TABLE "InvoicePaymentLink" RENAME CONSTRAINT "InvoicePayPalLink_pkey"
  TO "InvoicePaymentLink_pkey";
ALTER TABLE "InvoicePaymentAttempt" RENAME CONSTRAINT "InvoicePayPalOrder_pkey"
  TO "InvoicePaymentAttempt_pkey";
ALTER TABLE "InvoicePaymentReservation" RENAME CONSTRAINT "InvoicePayPalReservation_pkey"
  TO "InvoicePaymentReservation_pkey";
ALTER TABLE "InvoicePaymentAdjustment" RENAME CONSTRAINT "InvoicePayPalAdjustment_pkey"
  TO "InvoicePaymentAdjustment_pkey";

ALTER TABLE "InvoicePaymentLink" RENAME CONSTRAINT "InvoicePayPalLink_organizationId_invoiceId_tenantId_fkey"
  TO "InvoicePaymentLink_organizationId_invoiceId_tenantId_fkey";
ALTER TABLE "InvoicePaymentAttempt" RENAME CONSTRAINT "InvoicePayPalOrder_linkId_fkey"
  TO "InvoicePaymentAttempt_linkId_fkey";
ALTER TABLE "InvoicePaymentAttempt" RENAME CONSTRAINT "InvoicePayPalOrder_paymentId_fkey"
  TO "InvoicePaymentAttempt_paymentId_fkey";
ALTER TABLE "InvoicePaymentReservation" RENAME CONSTRAINT "InvoicePayPalReservation_invoiceId_balanceCents_fkey"
  TO "InvoicePaymentReservation_invoiceId_balanceCents_fkey";
ALTER TABLE "InvoicePaymentReservation" RENAME CONSTRAINT "InvoicePayPalReservation_orderId_fkey"
  TO "InvoicePaymentReservation_orderId_fkey";
ALTER TABLE "InvoicePaymentAdjustment" RENAME CONSTRAINT "InvoicePayPalAdjustment_orderId_fkey"
  TO "InvoicePaymentAdjustment_orderId_fkey";

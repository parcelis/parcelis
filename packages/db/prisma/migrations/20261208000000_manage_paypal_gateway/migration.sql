ALTER TABLE "PayPalMerchant" ADD COLUMN "archivedAt" TIMESTAMP(3);
ALTER TABLE "InvoicePayPalLink" ADD COLUMN "gatewayTrackingId" TEXT;

UPDATE "InvoicePayPalLink" AS link
SET "gatewayTrackingId" = merchant."trackingId"
FROM "PayPalMerchant" AS merchant
WHERE link."organizationId" = merchant."organizationId";

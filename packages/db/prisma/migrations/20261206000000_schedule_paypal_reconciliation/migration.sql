ALTER TABLE "InvoicePayPalOrder"
ADD COLUMN "nextCheckAt" TIMESTAMP(3),
ADD COLUMN "checkAttempts" INTEGER NOT NULL DEFAULT 0;

UPDATE "InvoicePayPalOrder" AS payment_order
SET "nextCheckAt" = CURRENT_TIMESTAMP
FROM "InvoicePayPalLink" AS payment_link
WHERE payment_link."id" = payment_order."linkId"
  AND (
    payment_order."status" IN ('capturing', 'pending')
    OR (payment_order."status" = 'created' AND payment_link."expiresAt" > CURRENT_TIMESTAMP)
  );

CREATE INDEX "InvoicePayPalOrder_environment_nextCheckAt_idx"
ON "InvoicePayPalOrder"("environment", "nextCheckAt");

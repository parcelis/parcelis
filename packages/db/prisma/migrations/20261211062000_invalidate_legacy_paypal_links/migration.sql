DO $$
BEGIN
  -- Shadow migration replay can run without migration history or legacy links.
  IF to_regclass('_prisma_migrations') IS NULL THEN
    RETURN;
  END IF;

  -- Links created before the tracking-ID backfill cannot be tied to their original gateway.
  UPDATE "InvoicePaymentLink" AS link
  SET "gatewayAccountReference" = NULL
  FROM (
    SELECT MIN("finished_at") AT TIME ZONE 'UTC' + INTERVAL '7 days' AS "legacyCutoff"
    FROM "_prisma_migrations"
    WHERE "migration_name" = '20261208000000_manage_paypal_gateway'
      AND "rolled_back_at" IS NULL
  ) AS backfill
  WHERE link."gateway" = 'paypal'
    AND link."gatewayAccountReference" IS NOT NULL
    AND link."expiresAt" <= backfill."legacyCutoff";
END $$;

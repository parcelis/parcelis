BEGIN;

CREATE FUNCTION "enforceOrganizationPartialPayments"() RETURNS trigger
LANGUAGE plpgsql
SET search_path FROM CURRENT
AS $$
DECLARE
  original_paid_cents integer := 0;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    original_paid_cents := OLD."amountCents" - OLD."balanceCents";
    IF NEW."amountCents" - NEW."balanceCents" <= original_paid_cents THEN
      RETURN NULL;
    END IF;
  END IF;

  -- Check the final balance so several payments may settle one invoice in a single transaction.
  IF EXISTS (
    SELECT 1 FROM "Invoice"
    WHERE "id" = NEW."id" AND "organizationId" = NEW."organizationId"
      AND "balanceCents" > 0 AND "amountCents" - "balanceCents" > original_paid_cents
  ) THEN
    PERFORM 1 FROM "Organization"
    WHERE "id" = NEW."organizationId" AND "allowPartialPayments"
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'This organization requires the invoice to be paid in full.'
        USING ERRCODE = '23514', CONSTRAINT = 'Invoice_organization_partial_payments_check';
    END IF;
  END IF;
  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER "Invoice_organization_partial_payments_check"
AFTER INSERT OR UPDATE OF "amountCents", "balanceCents" ON "Invoice"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
WHEN (NEW."balanceCents" > 0 AND NEW."balanceCents" < NEW."amountCents")
EXECUTE FUNCTION "enforceOrganizationPartialPayments"();

COMMIT;

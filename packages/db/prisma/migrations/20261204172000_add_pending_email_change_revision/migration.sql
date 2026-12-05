ALTER TABLE "PendingEmailChange"
ADD COLUMN "revision" TEXT;

UPDATE "PendingEmailChange"
SET "revision" = gen_random_uuid()::text
WHERE "revision" IS NULL;

ALTER TABLE "PendingEmailChange"
ALTER COLUMN "revision" SET NOT NULL;

CREATE UNIQUE INDEX "PendingEmailChange_revision_key" ON "PendingEmailChange"("revision");

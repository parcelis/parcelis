BEGIN;

-- The historical migrations install a placeholder administrator and organization on a new database.
WITH setup_organization AS (
    UPDATE "Organization"
    SET "seedKey" = 'parcelis-setup'
    WHERE "slug" = 'default' AND "seedKey" = 'parcelis-demo'
      AND EXISTS (SELECT 1 FROM "_ParcelisAccountSetup" WHERE "isFreshInstall")
    RETURNING "id"
)
DELETE FROM "User"
WHERE "email" = 'admin@parcelis.dev'
  AND "defaultOrganizationId" IN (SELECT "id" FROM setup_organization);

DROP TABLE "_ParcelisAccountSetup";

COMMIT;

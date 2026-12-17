BEGIN;

CREATE TABLE "_ParcelisAccountSetup" ("isFreshInstall" BOOLEAN NOT NULL);

-- Run before the original schema on fresh installs and recognize it on upgrades.
INSERT INTO "_ParcelisAccountSetup" ("isFreshInstall")
SELECT NOT EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = current_schema() AND table_name IN ('User', 'Organization')
);

COMMIT;

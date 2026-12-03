INSERT INTO "InvoiceCharge" ("organizationId", "name", "description", "isDefault", "updatedAt")
SELECT organization."id", 'Security Deposit', 'Lease security deposit', false, CURRENT_TIMESTAMP
FROM "Organization" organization
WHERE NOT EXISTS (
    SELECT 1
    FROM "InvoiceCharge" charge
    WHERE charge."organizationId" = organization."id"
      AND LOWER(charge."name") = 'security deposit'
);

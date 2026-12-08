CREATE TABLE "OrganizationPayPalSettings" (
    "organizationId" INTEGER NOT NULL,
    "environment" TEXT NOT NULL,
    "clientId" TEXT NOT NULL,
    "clientSecretCipher" TEXT,
    "partnerMerchantId" TEXT NOT NULL,
    "partnerAttributionId" TEXT NOT NULL,
    "webhookId" TEXT NOT NULL,
    "cardsEnabled" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "OrganizationPayPalSettings_pkey" PRIMARY KEY ("organizationId"),
    CONSTRAINT "OrganizationPayPalSettings_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateEnum
CREATE TYPE "WebhookDeliveryKind" AS ENUM ('production', 'test');

-- CreateEnum
CREATE TYPE "WebhookDeliveryStatus" AS ENUM ('queued', 'sent', 'failed', 'canceled');

-- CreateEnum
CREATE TYPE "WebhookAttemptStatus" AS ENUM ('queued', 'sending', 'retrying', 'sent', 'failed', 'canceled');

-- CreateEnum
CREATE TYPE "WebhookAttemptError" AS ENUM ('endpoint_unavailable', 'invalid_configuration', 'invalid_destination', 'network_error', 'timeout', 'http_error', 'interrupted');

-- CreateTable
CREATE TABLE "WebhookEndpoint" (
    "id" TEXT NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "destinationCipher" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "dispatchVersion" TEXT NOT NULL,
    "secretCipher" TEXT NOT NULL,
    "eventTypes" TEXT[],
    "enabled" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WebhookEndpoint_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookDelivery" (
    "id" TEXT NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "endpointId" TEXT NOT NULL,
    "destinationId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "schemaVersion" INTEGER NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "snapshot" JSONB NOT NULL,
    "kind" "WebhookDeliveryKind" NOT NULL,
    "status" "WebhookDeliveryStatus" NOT NULL DEFAULT 'queued',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WebhookAttempt" (
    "id" TEXT NOT NULL,
    "organizationId" INTEGER NOT NULL,
    "deliveryId" TEXT NOT NULL,
    "outboxEventId" INTEGER NOT NULL,
    "dispatchVersion" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "runNumber" INTEGER NOT NULL,
    "status" "WebhookAttemptStatus" NOT NULL DEFAULT 'queued',
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "httpStatus" INTEGER,
    "error" "WebhookAttemptError",
    "claimToken" TEXT,
    "lockedUntil" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WebhookAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WebhookEndpoint_organizationId_key" ON "WebhookEndpoint"("organizationId");

-- CreateIndex
CREATE INDEX "WebhookDelivery_organizationId_kind_createdAt_id_idx" ON "WebhookDelivery"("organizationId", "kind", "createdAt", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookDelivery_organizationId_id_key" ON "WebhookDelivery"("organizationId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookAttempt_outboxEventId_key" ON "WebhookAttempt"("outboxEventId");

-- CreateIndex
CREATE INDEX "WebhookAttempt_organizationId_startedAt_id_idx" ON "WebhookAttempt"("organizationId", "startedAt", "id");

-- CreateIndex
CREATE INDEX "WebhookAttempt_status_lockedUntil_id_idx" ON "WebhookAttempt"("status", "lockedUntil", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookAttempt_organizationId_outboxEventId_key" ON "WebhookAttempt"("organizationId", "outboxEventId");

-- CreateIndex
CREATE UNIQUE INDEX "WebhookAttempt_deliveryId_number_key" ON "WebhookAttempt"("deliveryId", "number");

-- AddForeignKey
ALTER TABLE "WebhookEndpoint" ADD CONSTRAINT "WebhookEndpoint_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookDelivery" ADD CONSTRAINT "WebhookDelivery_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookAttempt" ADD CONSTRAINT "WebhookAttempt_organizationId_deliveryId_fkey" FOREIGN KEY ("organizationId", "deliveryId") REFERENCES "WebhookDelivery"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WebhookAttempt" ADD CONSTRAINT "WebhookAttempt_organizationId_outboxEventId_fkey" FOREIGN KEY ("organizationId", "outboxEventId") REFERENCES "OutboxEvent"("organizationId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

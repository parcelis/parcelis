-- AlterTable
ALTER TABLE "Organization"
ADD COLUMN "leaseStartReminderDays" INTEGER DEFAULT 7,
ADD COLUMN "leaseExpirationReminderDays" INTEGER DEFAULT 30;

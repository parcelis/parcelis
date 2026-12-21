-- AlterTable
ALTER TABLE "Lease" ADD COLUMN     "rentGeneratedThrough" TIMESTAMP(3),
ADD COLUMN     "rentGenerationFailure" TEXT;

-- AlterTable
ALTER TABLE "Organization" ADD COLUMN     "rentScheduleHorizonMonths" INTEGER NOT NULL DEFAULT 12;

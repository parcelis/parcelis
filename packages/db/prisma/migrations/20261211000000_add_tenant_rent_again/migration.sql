-- CreateEnum
CREATE TYPE "RentAgain" AS ENUM ('YES', 'NO', 'REVIEW');

-- AlterTable
ALTER TABLE "Tenant" ADD COLUMN     "rentAgain" "RentAgain",
ADD COLUMN     "rentAgainChangedAt" TIMESTAMP(3),
ADD COLUMN     "rentAgainChangedById" INTEGER,
ADD COLUMN     "rentAgainChangedByName" TEXT,
ADD COLUMN     "rentAgainReason" TEXT;

-- AddForeignKey
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_rentAgainChangedById_fkey" FOREIGN KEY ("rentAgainChangedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

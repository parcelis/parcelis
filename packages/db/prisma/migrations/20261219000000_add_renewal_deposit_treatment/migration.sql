CREATE TYPE "LeaseRenewalDepositTreatment" AS ENUM ('carry_over', 'new_charge');

ALTER TABLE "Lease" ADD COLUMN "renewalDepositTreatment" "LeaseRenewalDepositTreatment";

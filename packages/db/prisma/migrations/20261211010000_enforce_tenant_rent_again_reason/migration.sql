-- CreateIndex
CREATE INDEX "Tenant_rentAgainChangedById_idx" ON "Tenant"("rentAgainChangedById");

-- PostgreSQL-only CHECK: Prisma cannot express this constraint in schema.prisma.
-- Match the whitespace characters trimmed by the shared Zod validation.
ALTER TABLE "Tenant" ADD CONSTRAINT "Tenant_review_requires_reason" CHECK (
  "rentAgain" IS NULL OR "rentAgain" <> 'REVIEW' OR (
    "rentAgainReason" IS NOT NULL AND
    "rentAgainReason" ~ U&'[^\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]'
  )
);

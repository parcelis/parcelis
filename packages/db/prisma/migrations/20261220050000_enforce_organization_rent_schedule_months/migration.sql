-- PostgreSQL-only CHECK: Prisma cannot express this constraint in schema.prisma.
-- Match the 1-24 month range enforced by the shared Zod schema and the worker.
ALTER TABLE "Organization" ADD CONSTRAINT "Organization_rentScheduleHorizonMonths_check"
  CHECK ("rentScheduleHorizonMonths" BETWEEN 1 AND 24);

import { randomUUID } from "node:crypto";
import { requestEmailVerificationInputSchema } from "@parcelis/schemas";
import { Prisma, type PrismaClient } from "@prisma/client";

export const installationRecordId = "installation";

export async function lockUserIdentity(tx: Prisma.TransactionClient, userId: number) {
  // Serialize account identity changes with verification token updates.
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(322, ${userId}::int)`;
}

export async function getFirstRunSetup(prisma: Pick<PrismaClient, "organization" | "user">) {
  const organizations = await prisma.organization.findMany({ take: 2, select: { id: true, seedKey: true } });
  const [organization] = organizations;
  if (organizations.length > 1) return null;

  const setupUsers = await prisma.user.findMany({
    take: 2,
    select: { id: true, role: true, accountStatus: true, defaultOrganizationId: true },
  });
  if (setupUsers.length > 1) return null;
  const [setupUser] = setupUsers;

  if (!setupUser) {
    if (organization && organization.seedKey !== "parcelis-setup") return null;
    return { organizationId: organization?.id ?? null };
  }

  if (
    organization &&
    setupUser.role === "administrator" &&
    setupUser.accountStatus === "pending" &&
    setupUser.defaultOrganizationId === organization.id
  ) {
    return { organizationId: organization.id, pendingAdministratorId: setupUser.id };
  }

  return null;
}

export async function recoverPendingSetupEmail(prisma: PrismaClient, currentEmail: string, replacementEmail: string) {
  const current = requestEmailVerificationInputSchema.safeParse({ email: currentEmail });
  const replacement = requestEmailVerificationInputSchema.safeParse({ email: replacementEmail });
  if (!current.success || !replacement.success || current.data.email === replacement.data.email) {
    throw new Error("Provide two different valid email addresses.");
  }

  await prisma.$transaction(
    async (tx) => {
      const pending = await tx.user.findUnique({
        where: { email: current.data.email },
        select: { id: true },
      });
      const unavailable = new Error("No pending browser setup matches the current email address.");
      if (!pending) throw unavailable;

      await lockUserIdentity(tx, pending.id);
      const setup = await getFirstRunSetup(tx);
      if (!setup || setup.pendingAdministratorId !== pending.id) throw unavailable;
      const owner = await tx.organizationMembership.findFirst({
        where: {
          userId: pending.id,
          organizationId: setup.organizationId,
          organization: { seedKey: null },
          role: "owner",
        },
        select: { userId: true },
      });
      if (!owner) throw unavailable;

      const updated = await tx.user.updateMany({
        where: { id: pending.id, email: current.data.email, accountStatus: "pending" },
        data: { email: replacement.data.email },
      });
      if (!updated.count) throw unavailable;
      await tx.emailVerificationToken.deleteMany({ where: { userId: pending.id } });
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
  );
}

export async function initializeInstallationIdentity(prisma: Pick<PrismaClient, "installation">) {
  const existing = await prisma.installation.findUnique({ where: { id: installationRecordId } });
  if (existing) return existing;

  return prisma.installation.upsert({
    where: { id: installationRecordId },
    create: { id: installationRecordId, installationId: randomUUID() },
    update: { id: installationRecordId },
  });
}

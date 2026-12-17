import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export const installationRecordId = "installation";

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

export async function initializeInstallationIdentity(prisma: Pick<PrismaClient, "installation">) {
  const existing = await prisma.installation.findUnique({ where: { id: installationRecordId } });
  if (existing) return existing;

  return prisma.installation.upsert({
    where: { id: installationRecordId },
    create: { id: installationRecordId, installationId: randomUUID() },
    update: { id: installationRecordId },
  });
}

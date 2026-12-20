import { randomBytes } from "node:crypto";
import {
  OrganizationMemberRole,
  Prisma,
  UserRole,
  type Organization,
  type PrismaClient,
  type User,
} from "@prisma/client";
import { getFirstRunSetup, initializeInstallationIdentity } from "./installation.ts";

export interface SeedProvisioningInput {
  administratorEmail: string;
  administratorPasswordHash: string | null;
  organizationName: string;
}

export interface SeedProvisioningResult {
  organization: Organization;
  seededAdministrator: User;
}

export async function provisionSeedOrganization(
  prisma: PrismaClient,
  input: SeedProvisioningInput,
): Promise<SeedProvisioningResult> {
  return prisma.$transaction(
    async (tx) => {
      const organizationSeedKey = "parcelis-demo";
      const existing = await tx.organization.findUnique({ where: { seedKey: organizationSeedKey } });
      const setup = existing ? null : await getFirstRunSetup(tx);
      if (!existing && (!setup || setup.pendingAdministratorId)) {
        throw new Error(
          "This installation already has an organization. Seed data requires a seed-managed installation.",
        );
      }

      const organizationId = existing?.id ?? setup?.organizationId ?? null;
      const organizationData = { name: input.organizationName, seedKey: organizationSeedKey };
      const slug =
        existing && existing.slug !== "default" ? existing.slug : randomBytes(10).toString("hex");
      const organization =
        organizationId === null
          ? await tx.organization.create({ data: { ...organizationData, slug } })
          : await tx.organization.update({ where: { id: organizationId }, data: { ...organizationData, slug } });

      const administratorData = {
        name: "Administrator",
        role: UserRole.administrator,
        defaultOrganizationId: organization.id,
      };
      let administrator = await tx.user.findUnique({ where: { email: input.administratorEmail } });
      if (administrator) {
        administrator = await tx.user.update({
          where: { id: administrator.id },
          data: administratorData,
        });
      } else {
        if (!input.administratorPasswordHash) {
          throw new Error(
            "SEED_ADMIN_PASSWORD must be set to at least 12 characters to create the seed administrator.",
          );
        }
        administrator = await tx.user.create({
          data: {
            ...administratorData,
            email: input.administratorEmail,
            passwordHash: input.administratorPasswordHash,
          },
        });
      }

      await tx.organizationMembership.upsert({
        where: {
          userId_organizationId: {
            userId: administrator.id,
            organizationId: organization.id,
          },
        },
        update: { role: OrganizationMemberRole.owner },
        create: {
          userId: administrator.id,
          organizationId: organization.id,
          role: OrganizationMemberRole.owner,
        },
      });
      await initializeInstallationIdentity(tx);
      return { organization, seededAdministrator: administrator };
    },
    { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
  );
}

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { PrismaClient, PrismaPg, type Organization } from "@parcelis/db";
import { notificationEmailOutboxPayloadSchema } from "@parcelis/jobs";
import { createIsolatedTestSchema } from "../../../../../scripts/outbox-test-database.mjs";
import { createPrismaClient } from "../../modules/prisma";
import { loginWithCredentials } from "../../modules/nextauth";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

const databaseUrl =
  process.env.TENANT_PORTAL_INVITATION_INTEGRATION_TEST === "1" ? process.env.DATABASE_URL : undefined;
if (process.env.TENANT_PORTAL_INVITATION_INTEGRATION_TEST === "1" && !databaseUrl) {
  throw new Error("Tenant portal invitation integration tests require a local DATABASE_URL.");
}
if (databaseUrl && !["localhost", "127.0.0.1"].includes(new URL(databaseUrl).hostname)) {
  throw new Error("Tenant portal invitation integration tests require local PostgreSQL.");
}

test(
  "staff invitations queue mail and let only the invited tenant activate or link a profile",
  {
    skip: !databaseUrl,
    timeout: 60_000,
  },
  async (t) => {
    const admin = new PrismaClient({ adapter: new PrismaPg({ connectionString: databaseUrl! }) });
    const isolated = await createIsolatedTestSchema(admin, databaseUrl!, "tenant_invitation_test").catch(
      async (error) => {
        await admin.$disconnect();
        throw error;
      },
    );
    const prisma = createPrismaClient(databaseUrl!, isolated.schema);
    t.after(async () => {
      try {
        await prisma.$disconnect();
        await isolated.cleanup();
      } finally {
        await admin.$disconnect();
      }
    });

    const firstOrg = await prisma.organization.create({ data: { slug: "first-org", name: "First Organization" } });
    const secondOrg = await prisma.organization.create({ data: { slug: "second-org", name: "Second Organization" } });
    const email = "portal-tenant@example.test";
    const password = `fixture-${randomUUID()}`;

    function caller(
      organization?: Organization,
      role: "administrator" | "maintenance" = "administrator",
      accountId?: number,
    ) {
      const session: Context["session"] = organization
        ? {
            userId: 7,
            user: {
              id: 7,
              name: "Staff tester",
              email: "staff@example.test",
              phone: null,
              profileImageObjectKey: null,
              role,
              accountStatus: "active",
              defaultOrganizationId: organization.id,
            },
          }
        : null;
      return appRouter.createCaller({
        prisma,
        req: { headers: {} },
        transport: "trpc",
        session,
        principal: session ? { kind: "user", userId: session.userId } : null,
        organization: organization ? { organizationId: organization.id, role: "administrator", organization } : null,
        tenantSession: accountId ? { accountId, name: "Portal Tenant" } : null,
      });
    }

    async function invite(staffOrg: Organization, tenantId: number, recipientEmail = email) {
      await caller(staffOrg).tenants.sendInvitation({ id: tenantId, email: recipientEmail });
      const event = await prisma.outboxEvent.findFirstOrThrow({
        where: { organizationId: staffOrg.id, notificationDelivery: { recipientId: tenantId } },
        orderBy: { id: "desc" },
        include: { notificationDelivery: true },
      });
      assert.equal(event.notificationDelivery?.status, "queued");
      const payload = notificationEmailOutboxPayloadSchema.parse(event.payload);
      assert.equal(payload.email, recipientEmail);
      assert.equal(payload.template?.kind, "tenant-portal-invitation");
      if (payload.template?.kind !== "tenant-portal-invitation") throw new Error("Missing invitation template.");
      assert.equal(payload.template.organizationName, staffOrg.name);
      const url = new URL(payload.template.url);
      assert.equal(url.pathname, "/portal/invite");
      assert.equal(url.search, "");
      return new URLSearchParams(url.hash.slice(1)).get("token")!;
    }

    async function profile(organizationId: number, profileEmail = email) {
      return prisma.tenant.create({
        data: { organizationId, firstName: "Portal", lastName: "Tenant", email: profileEmail },
      });
    }

    const firstTenant = await profile(firstOrg.id);
    const secondTenant = await profile(secondOrg.id);
    const first = caller(firstOrg);
    const publicPortal = caller().tenantPortal;
    await assert.rejects(caller().tenants.sendInvitation({ id: firstTenant.id, email }), { code: "UNAUTHORIZED" });
    await assert.rejects(caller(firstOrg, "maintenance").tenants.sendInvitation({ id: firstTenant.id, email }), {
      code: "FORBIDDEN",
    });
    await assert.rejects(first.tenants.sendInvitation({ id: secondTenant.id, email }), { code: "NOT_FOUND" });
    const changedTenant = await profile(firstOrg.id, "old@example.com");
    await prisma.tenant.update({ where: { id: changedTenant.id }, data: { email: "new@example.com" } });
    await assert.rejects(first.tenants.sendInvitation({ id: changedTenant.id, email: changedTenant.email }), {
      code: "CONFLICT",
    });
    assert.equal(await prisma.tenantPortalInvitation.count(), 0);
    assert.equal(await prisma.notificationDelivery.count(), 0);
    assert.equal(await prisma.outboxEvent.count(), 0);

    const oldToken = await invite(firstOrg, firstTenant.id);
    await assert.rejects(first.tenants.sendInvitation({ id: firstTenant.id, email }), { code: "TOO_MANY_REQUESTS" });
    await prisma.tenantPortalInvitation.updateMany({
      where: { tenantId: firstTenant.id },
      data: { createdAt: new Date(Date.now() - 61_000) },
    });
    const token = await invite(firstOrg, firstTenant.id);
    await assert.rejects(publicPortal.invitationDetails({ token: oldToken }), { code: "NOT_FOUND" });
    assert.deepEqual(await publicPortal.invitationDetails({ token }), {
      email,
      organizationName: firstOrg.name,
      needsPassword: true,
      signedIn: false,
    });

    const activation = await Promise.allSettled([
      publicPortal.acceptInvitation({ token, password }),
      publicPortal.acceptInvitation({ token, password }),
    ]);
    assert.equal(activation.filter(({ status }) => status === "fulfilled").length, 1);
    await assert.rejects(publicPortal.acceptInvitation({ token, password }), { code: "NOT_FOUND" });
    const account = await prisma.tenantPortalAccount.findUniqueOrThrow({ where: { email } });
    assert.equal(account.accountStatus, "active");
    assert.equal(Number((await loginWithCredentials(prisma, { email, password }, undefined, "tenant")).id), account.id);
    const activated = await prisma.tenant.findUniqueOrThrow({ where: { id: firstTenant.id } });
    assert.equal(activated.portalAccountId, account.id);
    assert.equal(activated.accountStatus, "activated");
    await assert.rejects(first.tenants.sendInvitation({ id: firstTenant.id, email }), { code: "PRECONDITION_FAILED" });

    const secondToken = await invite(secondOrg, secondTenant.id);
    assert.equal((await publicPortal.invitationDetails({ token: secondToken })).needsPassword, false);
    await assert.rejects(publicPortal.acceptInvitation({ token: secondToken, password }), { code: "UNAUTHORIZED" });
    await assert.rejects(
      caller(undefined, "administrator", account.id + 1).tenantPortal.acceptInvitation({ token: secondToken }),
      {
        code: "UNAUTHORIZED",
      },
    );
    const signedInPortal = caller(undefined, "administrator", account.id).tenantPortal;
    assert.equal((await signedInPortal.invitationDetails({ token: secondToken })).signedIn, true);
    assert.deepEqual(await signedInPortal.acceptInvitation({ token: secondToken }), { createdAccount: false });
    assert.equal((await signedInPortal.overview()).profiles.length, 2);

    const unlinked = await profile(firstOrg.id, "unlinked@example.test");
    const invalidToken = await invite(firstOrg, unlinked.id, unlinked.email);
    await prisma.tenant.update({ where: { id: unlinked.id }, data: { email: "updated@example.test" } });
    await assert.rejects(publicPortal.acceptInvitation({ token: invalidToken, password }), { code: "NOT_FOUND" });
    const expiringToken = await invite(firstOrg, unlinked.id, "updated@example.test");
    await prisma.tenantPortalInvitation.updateMany({
      where: { tenantId: unlinked.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    await assert.rejects(publicPortal.invitationDetails({ token: expiringToken }), { code: "NOT_FOUND" });
    assert.equal((await prisma.tenant.findUniqueOrThrow({ where: { id: unlinked.id } })).portalAccountId, null);
  },
);

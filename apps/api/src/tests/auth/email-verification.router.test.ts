import { loginWithCredentials } from "../../modules/nextauth";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { mock } from "node:test";
import { TRPCError } from "@trpc/server";
import { getEmailTransporter, resetEmailTransporter } from "@parcelis/email";
import argon2 from "argon2";
import { hashEmailVerificationToken, hashPassword, hashPasswordResetToken } from "../../modules/auth";
import { consumeEmailSendRateLimit, getEmailSendRateLimitKey, resetRateLimits } from "../../modules/login-rate-limit";
import type { Installation, Prisma, PrismaClient } from "@parcelis/db";
import { appRouter } from "../../router/app.router";
import type { Context } from "../../router/context";

type User = {
  accountStatus: "active" | "disabled" | "pending";
  defaultOrganizationId: number | null;
  email: string;
  id: number;
  name: string;
  passwordHash: string;
  phone: string | null;
  role: "administrator" | "property_manager";
};

type VerificationToken = {
  expiresAt: Date;
  id: number;
  tokenHash: string;
  usedAt: Date | null;
  userId: number;
};

type PasswordResetToken = {
  expiresAt: Date;
  id: number;
  tokenHash: string;
  usedAt: Date | null;
  userId: number;
};

type OrganizationMembership = {
  organizationId: number;
  role?: string;
  userId: number;
};

type OutboxEvent = {
  availableAt: Date;
  eventType: string;
  id: number;
  idempotencyKey: string;
  organizationId: number;
  payload: unknown;
  schemaVersion: number;
};

type NotificationDelivery = {
  channel: "email";
  destination: string;
  id: number;
  idempotencyKey: string;
  organizationId: number;
  outboxEventId: number;
  recipientId: number;
  recipientType: string;
  status: "queued";
  subject: string;
};

const fixtureValue = (label: string) => [label, "fixture", randomUUID()].join("-");
const fixtureEmail = (label: string) => `${label}-${randomUUID()}@fixture.test`;

test.beforeEach(() => {
  resetRateLimits();
});

function createPrisma() {
  const installation = { record: null as Installation | null };
  const users: User[] = [];
  const tokens: VerificationToken[] = [];
  const passwordResetTokens: PasswordResetToken[] = [];
  const organizationMemberships: OrganizationMembership[] = [];
  const organizations: Array<{ id: number; seedKey: string | null; slug?: string; name?: string }> = [];
  const invoiceCharges: Array<{
    id: number;
    organizationId: number;
    name: string;
    description: string | null;
    isDefault: boolean;
  }> = [];
  const outboxEvents: OutboxEvent[] = [];
  const notificationDeliveries: NotificationDelivery[] = [];
  const properties: Array<Prisma.PropertyUncheckedCreateInput & { id: number }> = [];
  const units: Array<Prisma.UnitUncheckedCreateInput & { id: number }> = [];
  const tenants: Array<Prisma.TenantUncheckedCreateInput & { id: number }> = [];
  const leases: Array<Prisma.LeaseUncheckedCreateInput & { id: number }> = [];
  const leaseTenants: Array<{ organizationId: number; leaseId: number; tenantId: number }> = [];
  const invoices: Prisma.InvoiceUncheckedCreateInput[] = [];
  const demoRecords = { properties, units, tenants, leases, leaseTenants, invoices };
  const transactions: Promise<unknown>[] = [];
  let nextUserId = 1;
  let nextTokenId = 1;
  let nextOrganizationId = 1;
  let nextPropertyId = 1;
  let nextUnitId = 1;
  let nextTenantId = 1;
  let nextLeaseId = 1;
  let nextOutboxEventId = 1;
  let nextNotificationDeliveryId = 1;

  const prisma: PrismaClient = {
    installation: {
      findUnique: async () => installation.record && structuredClone(installation.record),
      upsert: async ({ create }: { create: Omit<Installation, "createdAt"> }) => {
        installation.record ??= { ...create, createdAt: new Date() };
        return structuredClone(installation.record);
      },
    },
    user: {
      create: async ({ data }: { data: Omit<User, "id"> }) => {
        const user = { ...data, id: nextUserId++ };
        users.push(user);
        return user;
      },
      findUnique: async ({ where }: { where: { email?: string; id?: number } }) =>
        users.find(
          (user) =>
            (where.email === undefined || user.email === where.email) &&
            (where.id === undefined || user.id === where.id),
        ) ?? null,
      findFirst: async () => users[0] ?? null,
      findMany: async () => users.slice(0, 2),
      update: async ({ where, data }: { where: { id: number }; data: Partial<User> }) => {
        const user = users.find((candidate) => candidate.id === where.id);
        if (!user) throw new Error("User not found.");
        Object.assign(user, data);
        return user;
      },
      delete: async ({ where }: { where: { id: number } }) => {
        const index = users.findIndex((candidate) => candidate.id === where.id);
        if (index < 0) throw new Error("User not found.");
        const [deleted] = users.splice(index, 1);
        for (let membershipIndex = organizationMemberships.length - 1; membershipIndex >= 0; membershipIndex -= 1) {
          if (organizationMemberships[membershipIndex]?.userId === where.id) {
            organizationMemberships.splice(membershipIndex, 1);
          }
        }
        for (let tokenIndex = tokens.length - 1; tokenIndex >= 0; tokenIndex -= 1) {
          if (tokens[tokenIndex]?.userId === where.id) {
            tokens.splice(tokenIndex, 1);
          }
        }
        return deleted;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id: number; accountStatus: User["accountStatus"] };
        data: Partial<User>;
      }) => {
        const user = users.find(
          (candidate) => candidate.id === where.id && candidate.accountStatus === where.accountStatus,
        );
        if (!user) return { count: 0 };
        Object.assign(user, data);
        return { count: 1 };
      },
    },
    organization: {
      findMany: async () => organizations.slice(0, 2),
      findFirst: async ({ where }: { where: { id: number; OR: Prisma.OrganizationWhereInput[] } }) =>
        organizations.find(
          ({ id }) =>
            id === where.id &&
            where.OR.some(
              (filter) =>
                (filter.properties?.some && properties.some((property) => property.organizationId === id)) ||
                (filter.tenants?.some && tenants.some((tenant) => tenant.organizationId === id)) ||
                (filter.leases?.some && leases.some((lease) => lease.organizationId === id)) ||
                (filter.invoices?.some && invoices.some((invoice) => invoice.organizationId === id)),
            ),
        ) ?? null,
      findUnique: async ({ where }: { where: { id?: number; slug?: string } }) =>
        organizations.find(
          (organization) =>
            (where.id === undefined || organization.id === where.id) &&
            (where.slug === undefined || organization.slug === where.slug),
        ) ?? null,
      create: async ({ data }: { data: { seedKey: string | null; slug?: string; name?: string } }) => {
        const organization = { id: nextOrganizationId++, seedKey: data.seedKey, slug: data.slug, name: data.name };
        organizations.push(organization);
        return organization;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: number };
        data: { name?: string; slug?: string; seedKey?: string | null };
      }) => {
        const organization = organizations.find((candidate) => candidate.id === where.id);
        if (!organization) throw new Error("Organization not found.");
        Object.assign(organization, data);
        return organization;
      },
    },
    invoiceCharge: {
      findFirst: async ({
        where,
      }: {
        where: { organizationId: number; isDefault?: boolean; name?: { equals: string } };
      }) =>
        invoiceCharges.find(
          (charge) =>
            charge.organizationId === where.organizationId &&
            (where.isDefault === undefined || charge.isDefault === where.isDefault) &&
            (!where.name || charge.name.toLowerCase() === where.name.equals.toLowerCase()),
        ) ?? null,
      create: async ({ data }: { data: Omit<(typeof invoiceCharges)[number], "id"> }) => {
        const charge = { ...data, id: invoiceCharges.length + 1 };
        invoiceCharges.push(charge);
        return charge;
      },
    },
    property: {
      findFirst: async ({ where }: { where: { organizationId: number; name: string } }) =>
        properties.find(
          (property) => property.organizationId === where.organizationId && property.name === where.name,
        ) ?? null,
      create: async ({ data }: { data: Prisma.PropertyUncheckedCreateInput }) => {
        const property = { ...data, id: nextPropertyId++ };
        properties.push(property);
        return property;
      },
      update: async ({ where, data }: { where: { id: number }; data: Prisma.PropertyUncheckedUpdateInput }) => {
        const property = properties.find((candidate) => candidate.id === where.id);
        if (!property) throw new Error("Property not found.");
        Object.assign(property, data);
        return property;
      },
    },
    unit: {
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { propertyId_name: { propertyId: number; name: string } };
        update: Prisma.UnitUncheckedUpdateInput;
        create: Prisma.UnitUncheckedCreateInput;
      }) => {
        const existing = units.find(
          (unit) => unit.propertyId === where.propertyId_name.propertyId && unit.name === where.propertyId_name.name,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const unit = { ...create, id: nextUnitId++ };
        units.push(unit);
        return unit;
      },
    },
    tenant: {
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { organizationId_email: { organizationId: number; email: string } };
        update: Prisma.TenantUncheckedUpdateInput;
        create: Prisma.TenantUncheckedCreateInput;
      }) => {
        const existing = tenants.find(
          (tenant) =>
            tenant.organizationId === where.organizationId_email.organizationId &&
            tenant.email === where.organizationId_email.email,
        );
        if (existing) {
          Object.assign(existing, update);
          return existing;
        }
        const tenant = { ...create, id: nextTenantId++ };
        tenants.push(tenant);
        return tenant;
      },
    },
    lease: {
      findFirst: async ({
        where,
      }: {
        where: { organizationId: number; propertyId: number | null; unitId: number | null };
      }) =>
        leases.find(
          (lease) =>
            lease.organizationId === where.organizationId &&
            lease.propertyId === where.propertyId &&
            lease.unitId === where.unitId,
        ) ?? null,
      create: async ({ data }: { data: Prisma.LeaseUncheckedCreateInput }) => {
        const lease = { ...data, id: nextLeaseId++ };
        leases.push(lease);
        return lease;
      },
      update: async ({ where, data }: { where: { id: number }; data: Prisma.LeaseUncheckedUpdateInput }) => {
        const lease = leases.find((candidate) => candidate.id === where.id);
        if (!lease) throw new Error("Lease not found.");
        Object.assign(lease, data);
        return lease;
      },
    },
    leaseTenant: {
      upsert: async ({
        where,
        create,
      }: {
        where: { organizationId_leaseId_tenantId: { organizationId: number; leaseId: number; tenantId: number } };
        create: { organizationId: number; leaseId: number; tenantId: number };
      }) => {
        const existing = leaseTenants.find(
          (leaseTenant) =>
            leaseTenant.organizationId === where.organizationId_leaseId_tenantId.organizationId &&
            leaseTenant.leaseId === where.organizationId_leaseId_tenantId.leaseId &&
            leaseTenant.tenantId === where.organizationId_leaseId_tenantId.tenantId,
        );
        if (existing) {
          return existing;
        }
        leaseTenants.push(create);
        return create;
      },
    },
    invoice: {
      upsert: async ({
        where,
        create,
      }: {
        where: {
          leaseId_tenantId_periodStartsOn_isSecurityDeposit: {
            leaseId: number;
            tenantId: number;
            periodStartsOn: Date;
          };
        };
        create: Prisma.InvoiceUncheckedCreateInput;
      }) => {
        const existing = invoices.find(
          (invoice) =>
            invoice.leaseId === where.leaseId_tenantId_periodStartsOn_isSecurityDeposit.leaseId &&
            invoice.tenantId === where.leaseId_tenantId_periodStartsOn_isSecurityDeposit.tenantId &&
            new Date(invoice.periodStartsOn).getTime() ===
              where.leaseId_tenantId_periodStartsOn_isSecurityDeposit.periodStartsOn.getTime(),
        );
        if (existing) {
          return existing;
        }
        invoices.push(create);
        return create;
      },
    },
    organizationMembership: {
      create: async ({ data }: { data: OrganizationMembership }) => {
        organizationMemberships.push(data);
        return data;
      },
      findUnique: async ({ where }: { where: { userId_organizationId: { organizationId: number; userId: number } } }) =>
        organizationMemberships.find(
          (membership) =>
            membership.userId === where.userId_organizationId.userId &&
            membership.organizationId === where.userId_organizationId.organizationId,
        ) ?? null,
    },
    organizationEmailSettings: {
      findUnique: async () => null,
    },
    emailVerificationToken: {
      create: async ({ data }: { data: Omit<VerificationToken, "id" | "usedAt"> }) => {
        const token = { ...data, id: nextTokenId++, usedAt: null };
        tokens.push(token);
        return token;
      },
      deleteMany: async ({
        where,
      }: {
        where: {
          OR?: Array<{ expiresAt?: { lte: Date }; usedAt?: { not: null } }>;
          userId: number;
        };
      }) => {
        const matches = (token: VerificationToken) =>
          token.userId === where.userId &&
          (!where.OR ||
            where.OR.some(
              (condition) =>
                (condition.expiresAt?.lte !== undefined && token.expiresAt <= condition.expiresAt.lte) ||
                (condition.usedAt?.not !== undefined && token.usedAt !== null),
            ));
        const removed = tokens.filter(matches).length;
        for (let index = tokens.length - 1; index >= 0; index -= 1) {
          const token = tokens[index];
          if (token && matches(token)) tokens.splice(index, 1);
        }
        return { count: removed };
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const token = tokens.find((candidate) => candidate.tokenHash === where.tokenHash);
        if (!token) return null;
        const user = users.find((candidate) => candidate.id === token.userId);
        return user ? { ...token, user: { accountStatus: user.accountStatus } } : null;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { expiresAt: { gt: Date }; id: number; usedAt: null };
        data: { usedAt: Date };
      }) => {
        const token = tokens.find(
          (candidate) =>
            candidate.id === where.id && candidate.usedAt === null && candidate.expiresAt > where.expiresAt.gt,
        );
        if (!token) return { count: 0 };
        token.usedAt = data.usedAt;
        return { count: 1 };
      },
    },
    passwordResetToken: {
      create: async ({ data }: { data: Omit<PasswordResetToken, "id" | "usedAt"> }) => {
        const token = { ...data, id: nextTokenId++, usedAt: null };
        passwordResetTokens.push(token);
        return token;
      },
      deleteMany: async ({ where }: { where: { userId: number } }) => {
        const removed = passwordResetTokens.filter((token) => token.userId === where.userId).length;
        for (let index = passwordResetTokens.length - 1; index >= 0; index -= 1) {
          const token = passwordResetTokens[index];
          if (token && token.userId === where.userId) {
            passwordResetTokens.splice(index, 1);
          }
        }
        return { count: removed };
      },
      findUnique: async ({ where }: { where: { tokenHash: string } }) => {
        const token = passwordResetTokens.find((candidate) => candidate.tokenHash === where.tokenHash);
        if (!token) return null;
        const user = users.find((candidate) => candidate.id === token.userId);
        return user ? { ...token, user: { accountStatus: user.accountStatus } } : null;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { expiresAt: { gt: Date }; id: number; usedAt: null };
        data: { usedAt: Date };
      }) => {
        const token = passwordResetTokens.find(
          (candidate) =>
            candidate.id === where.id && candidate.usedAt === null && candidate.expiresAt > where.expiresAt.gt,
        );
        if (!token) return { count: 0 };
        token.usedAt = data.usedAt;
        return { count: 1 };
      },
    },
    outboxEvent: {
      createMany: async ({ data }: { data: Omit<OutboxEvent, "id"> }) => {
        const duplicate = outboxEvents.some(
          (event) => event.organizationId === data.organizationId && event.idempotencyKey === data.idempotencyKey,
        );
        if (!duplicate) {
          outboxEvents.push({ ...data, id: nextOutboxEventId++ });
          return { count: 1 };
        }
        return { count: 0 };
      },
      findUniqueOrThrow: async ({
        where,
      }: {
        where: { organizationId_idempotencyKey: { idempotencyKey: string; organizationId: number } };
      }) => {
        const event = outboxEvents.find(
          (candidate) =>
            candidate.organizationId === where.organizationId_idempotencyKey.organizationId &&
            candidate.idempotencyKey === where.organizationId_idempotencyKey.idempotencyKey,
        );
        if (!event) throw new Error("Outbox event not found.");
        return event;
      },
    },
    notificationDelivery: {
      createMany: async ({ data }: { data: Omit<NotificationDelivery, "id"> }) => {
        const duplicate = notificationDeliveries.some((delivery) => delivery.outboxEventId === data.outboxEventId);
        if (!duplicate) {
          notificationDeliveries.push({ ...data, id: nextNotificationDeliveryId++ });
          return { count: 1 };
        }
        return { count: 0 };
      },
      findUniqueOrThrow: async ({ where }: { where: { outboxEventId: number } }) => {
        const delivery = notificationDeliveries.find((candidate) => candidate.outboxEventId === where.outboxEventId);
        if (!delivery) throw new Error("Notification delivery not found.");
        return delivery;
      },
    },
    $queryRaw: async () => [],
    $transaction: <T>(callback: (tx: PrismaClient) => Promise<T>) => {
      const transaction = callback(prisma);
      transactions.push(transaction);
      return transaction;
    },
  } as unknown as PrismaClient;

  return {
    demoRecords,
    installation,
    invoiceCharges,
    organizationMemberships,
    organizations,
    outboxEvents,
    passwordResetTokens,
    prisma,
    tokens,
    users,
    waitForTransaction: async () => {
      const transaction = transactions.at(-1);
      assert.ok(transaction, "Expected a background transaction");
      await transaction;
    },
  };
}

function createCaller(prisma: PrismaClient) {
  return appRouter.createCaller({ prisma, req: { ip: "127.0.0.1" }, res: { cookie: () => {} } } as unknown as Context);
}

function createAdministratorCaller(prisma: PrismaClient) {
  const user = {
    id: 99,
    name: "Administrator",
    email: fixtureEmail("administrator"),
    phone: null,
    profileImageObjectKey: null,
    role: "administrator" as const,
    accountStatus: "active" as const,
    defaultOrganizationId: 1,
  };
  return appRouter.createCaller({
    prisma,
    req: { ip: "127.0.0.1" },
    res: {},
    session: { userId: user.id, user },
    organization: { organizationId: 1, role: "administrator", organization: { id: 1 } },
  } as unknown as Context);
}

function mockEmailDelivery() {
  const messages: Array<{ html?: string; to?: string }> = [];
  let resolveSent: (() => void) | undefined;
  const sent = new Promise<void>((resolve) => {
    resolveSent = resolve;
  });
  const previousEnvironment = Object.fromEntries(
    ["EMAIL_FROM", "SMTP_HOST", "SMTP_PORT", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD"].map((name) => [
      name,
      process.env[name],
    ]),
  );
  process.env.EMAIL_FROM = "Parcelis <no-reply@example.com>";
  process.env.SMTP_HOST = "localhost";
  process.env.SMTP_PORT = "1";
  process.env.SMTP_SECURE = "false";
  process.env.SMTP_USER = "test";
  process.env.SMTP_PASSWORD = fixtureValue("smtp");
  mock.method(getEmailTransporter(), "sendMail", async (message: unknown) => {
    messages.push(message as { html?: string; to?: string });
    resolveSent?.();
    return { messageId: "test" } as never;
  });
  return {
    messages,
    sent,
    restore() {
      for (const [name, value] of Object.entries(previousEnvironment)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    },
  };
}

test("first-run registration creates a pending installation administrator and one verification token", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const caller = createCaller(state.prisma);
  const newEmail = fixtureEmail("new");

  assert.equal(state.installation.record, null);
  assert.deepEqual(await caller.auth.setupStatus(), { available: true });
  const registered = await caller.auth.register({ email: newEmail, password: fixtureValue("new-account") });
  const identity = structuredClone(state.installation.record!);
  assert.match(identity.installationId, /^[0-9a-f-]{36}$/);
  assert.ok(!JSON.stringify(registered).includes(identity.installationId));

  assert.equal(state.users[0]?.accountStatus, "pending");
  assert.equal(state.users[0]?.role, "administrator");
  assert.equal(state.users[0]?.defaultOrganizationId, registered.user.organizationId);
  assert.deepEqual(state.organizationMemberships, [
    { userId: registered.user.id, organizationId: registered.user.organizationId, role: "owner" },
  ]);
  assert.deepEqual(state.invoiceCharges, [
    {
      id: 1,
      organizationId: 1,
      name: "Rent",
      description: "Monthly rent for {month} {year}",
      isDefault: true,
    },
    {
      id: 2,
      organizationId: 1,
      name: "Security Deposit",
      description: "Lease security deposit",
      isDefault: false,
    },
  ]);
  assert.equal(state.tokens.length, 1);
  assert.notEqual(state.tokens[0]?.tokenHash, newEmail);
  assert.equal(emailDelivery.messages.length, 0);
  assert.equal(state.outboxEvents.length, 1);
  assert.equal(state.outboxEvents[0]?.eventType, "notification.email");
  assert.match(state.outboxEvents[0]?.idempotencyKey ?? "", /auth\.register/);
  const payload = state.outboxEvents[0]?.payload as {
    body: string;
    email: string;
    template: { kind: string; url: string };
  };
  assert.equal(payload.email, newEmail);
  assert.match(payload.body, /mode=verify/);
  assert.equal(payload.template.kind, "account-verification");
  assert.match(payload.template.url, /mode=verify/);
  assert.deepEqual(await caller.auth.setupStatus(), { available: false });
  for (const email of [newEmail, fixtureEmail("second")]) {
    await assert.rejects(caller.auth.register({ email, password: fixtureValue("second-account") }), {
      code: "CONFLICT",
    });
  }
  assert.equal(state.users.length, 1);
  assert.equal(state.users[0]?.id, registered.user.id);
  assert.equal(state.users[0]?.email, newEmail);
  assert.equal(state.tokens.length, 1);
  assert.equal(state.organizations.length, 1);
  assert.equal(state.outboxEvents.length, 1);
  assert.equal(state.installation.record!.installationId, identity.installationId);
  for (const [model, records] of Object.entries(state.demoRecords)) {
    assert.equal(records.length, 0, `Normal registration must leave ${model} empty.`);
  }
});

test("a preexisting organization prevents public setup before password hashing", async (t) => {
  const hash = t.mock.method(argon2, "hash");
  const state = createPrisma();
  state.organizations.push({ id: 1, seedKey: "parcelis-demo" });
  const caller = createCaller(state.prisma);

  assert.deepEqual(await caller.auth.setupStatus(), { available: false });
  await assert.rejects(caller.auth.register({ email: fixtureEmail("admin"), password: fixtureValue("account") }), {
    code: "CONFLICT",
  });
  assert.equal(hash.mock.callCount(), 0);
  assert.equal(state.users.length, 0);
  assert.equal(state.outboxEvents.length, 0);
});

test("an exhausted email-send budget prevents registration before password hashing", async (t) => {
  const hash = t.mock.method(argon2, "hash");
  const state = createPrisma();
  const caller = createCaller(state.prisma);
  const key = getEmailSendRateLimitKey("127.0.0.1");
  for (let attempt = 0; attempt < 5; attempt += 1) consumeEmailSendRateLimit(key);

  await assert.rejects(caller.auth.register({ email: fixtureEmail("admin"), password: fixtureValue("account") }), {
    code: "TOO_MANY_REQUESTS",
  });
  assert.equal(hash.mock.callCount(), 0);
  assert.equal(state.users.length, 0);
});

test("registration attempts from one IP share a limit across emails when setup is closed", async () => {
  const state = createPrisma();
  state.organizations.push({ id: 1, seedKey: "parcelis-demo" });
  const caller = createCaller(state.prisma);
  const register = () => caller.auth.register({ email: fixtureEmail("admin"), password: fixtureValue("account") });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(register(), { code: "CONFLICT" });
  }
  await assert.rejects(register(), { code: "TOO_MANY_REQUESTS" });
});

test("demo registration seeds starter demo records for the new organization", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: new Date("2026-02-15T12:00:00Z") });
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const caller = createCaller(state.prisma);

  const { user } = await caller.auth.register({
    email: fixtureEmail("demo"),
    password: fixtureValue("demo-account"),
    setupMode: "demo",
  });

  const { organizationId } = user;
  assert.equal(state.users[0]?.defaultOrganizationId, organizationId);
  const charge = state.invoiceCharges.find((charge) => charge.organizationId === organizationId && charge.isDefault);
  assert.ok(charge);

  const { properties, units, tenants, leases, leaseTenants, invoices } = state.demoRecords;
  const [property] = properties;
  const [unit] = units;
  const [tenant] = tenants;
  const [lease] = leases;
  assert.ok(property && unit && tenant && lease);
  const startsOn = new Date("2026-02-01T00:00:00Z");
  const monthlyRentCents = 165000;

  assert.deepEqual(properties, [
    {
      id: property.id,
      organizationId,
      name: "Starter Demo Property",
      line1: "100 Demo Lane",
      city: "Nashville",
      region: "TN",
      postalCode: "37201",
      propertyType: "Apartment",
      contactName: "Demo Operations",
      contactEmail: "ops@parcelis.dev",
      contactPhone: "615-555-0100",
      contactAddress: "100 Demo Lane, Nashville, TN 37201",
      unitCount: 1,
      occupiedUnits: 1,
      status: "active",
    },
  ]);
  assert.deepEqual(units, [
    {
      id: unit.id,
      propertyId: property.id,
      name: "1A",
      marketRateCents: monthlyRentCents,
      unitType: "residential",
      bedrooms: 1,
      bathrooms: "1.0",
      squareFeet: 650,
    },
  ]);
  assert.deepEqual(tenants, [
    {
      id: tenant.id,
      organizationId,
      firstName: "Demo",
      lastName: "Tenant",
      email: `demo-tenant+${organizationId}@parcelis.dev`,
      phone: "615-555-0101",
      accountStatus: "invitation_pending",
      insuranceStatus: "not_on_file",
    },
  ]);
  assert.deepEqual(leases, [
    {
      id: lease.id,
      organizationId,
      propertyId: property.id,
      unitId: unit.id,
      monthlyRentCents,
      rentChargeId: charge.id,
      startsOn,
      endsOn: new Date("2027-01-31T00:00:00Z"),
      status: "active",
    },
  ]);
  assert.deepEqual(leaseTenants, [{ organizationId, leaseId: lease.id, tenantId: tenant.id }]);
  assert.deepEqual(invoices, [
    {
      organizationId,
      leaseId: lease.id,
      propertyId: property.id,
      tenantId: tenant.id,
      periodStartsOn: startsOn,
      periodEndsOn: new Date("2026-02-28T00:00:00Z"),
      dueOn: startsOn,
      amountCents: monthlyRentCents,
      balanceCents: monthlyRentCents,
      status: "open",
      recipients: { create: { tenantId: tenant.id } },
      items: {
        create: { item: "Rent", quantity: 1, rateCents: monthlyRentCents, amountCents: monthlyRentCents },
      },
    },
  ]);
});

test("fresh registration preserves the pending account and its records after demo setup", async () => {
  const state = createPrisma();
  const caller = createCaller(state.prisma);
  await caller.auth.register({
    email: fixtureEmail("demo"),
    password: fixtureValue("demo-account"),
    setupMode: "demo",
  });
  const { users, tokens, organizations, demoRecords, outboxEvents } = state;
  const before = structuredClone({ users, tokens, organizations, demoRecords, outboxEvents });

  await assert.rejects(
    caller.auth.register({ email: fixtureEmail("fresh"), password: fixtureValue("fresh-account"), setupMode: "fresh" }),
    { code: "CONFLICT" },
  );

  assert.deepEqual({ users, tokens, organizations, demoRecords, outboxEvents }, before);
});

test("verification activates a pending account and consumes its token", async () => {
  const state = createPrisma();
  const pendingEmail = fixtureEmail("pending");
  const passwordHash = await hashPassword(fixtureValue("new-account"));
  const user = await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: pendingEmail,
      phone: null,
      passwordHash,
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: null,
    },
  });
  const token = "a".repeat(43);
  await state.prisma.emailVerificationToken.create({
    data: { userId: user.id, tokenHash: hashEmailVerificationToken(token), expiresAt: new Date(Date.now() + 60_000) },
  });

  await createCaller(state.prisma).auth.verifyEmail({ token });

  assert.equal(state.users[0]?.accountStatus, "active");
  assert.equal(state.tokens.length, 0);
  await assert.rejects(
    createCaller(state.prisma).auth.verifyEmail({ token }),
    (error: unknown) => error instanceof TRPCError && error.code === "BAD_REQUEST",
  );
});

test("pending accounts cannot sign in", async () => {
  const state = createPrisma();
  const password = fixtureValue("pending-login");
  await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: "pending-login@example.com",
      phone: null,
      passwordHash: await hashPassword(password),
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: null,
    },
  });

  await assert.rejects(
    loginWithCredentials(state.prisma, { email: "pending-login@example.com", password }),
    (error: unknown) => error instanceof TRPCError && error.message === "Please verify your email before signing in.",
  );
});

test("active accounts can sign in", async () => {
  const state = createPrisma();
  const password = fixtureValue("active-login");
  await state.prisma.user.create({
    data: {
      name: "Active User",
      email: "active-login@example.com",
      phone: null,
      passwordHash: await hashPassword(password),
      role: "property_manager",
      accountStatus: "active",
      defaultOrganizationId: null,
    },
  });

  await loginWithCredentials(state.prisma, { email: "active-login@example.com", password });
});

test("invalid and expired verification tokens are rejected", async () => {
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: "expired@example.com",
      phone: null,
      passwordHash: await hashPassword(fixtureValue("expired-user")),
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: null,
    },
  });
  const expiredToken = "b".repeat(43);
  await state.prisma.emailVerificationToken.create({
    data: {
      userId: user.id,
      tokenHash: hashEmailVerificationToken(expiredToken),
      expiresAt: new Date(Date.now() - 60_000),
    },
  });

  await assert.rejects(
    createCaller(state.prisma).auth.verifyEmail({ token: "c".repeat(43) }),
    (error: unknown) => error instanceof TRPCError && error.code === "BAD_REQUEST",
  );
  await assert.rejects(
    createCaller(state.prisma).auth.verifyEmail({ token: expiredToken }),
    (error: unknown) => error instanceof TRPCError && error.code === "BAD_REQUEST",
  );
  assert.equal(state.users[0]?.accountStatus, "pending");
  assert.equal(state.tokens[0]?.usedAt, null);
});

test("resending verification preserves prior tokens for pending accounts", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: "resend@example.com",
      phone: null,
      passwordHash: await hashPassword(fixtureValue("resend-user")),
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: 1,
    },
  });
  await state.prisma.emailVerificationToken.create({
    data: { userId: user.id, tokenHash: "old-token", expiresAt: new Date(Date.now() + 60_000) },
  });

  await createCaller(state.prisma).auth.requestEmailVerification({ email: user.email });
  await state.waitForTransaction();
  assert.equal(state.tokens.length, 2);
  assert.ok(state.tokens.some((token) => token.tokenHash === "old-token"));
  assert.ok(state.tokens.some((token) => token.tokenHash !== "old-token"));
  assert.equal(emailDelivery.messages.length, 0);
  assert.equal(state.outboxEvents.length, 1);
  assert.equal(state.outboxEvents[0]?.eventType, "notification.email");
  assert.equal(state.outboxEvents[0]?.organizationId, 1);
  assert.equal(state.outboxEvents[0]?.schemaVersion, 1);
  assert.match(state.outboxEvents[0]?.idempotencyKey ?? "", /auth\.request-email-verification/);
  const payload = state.outboxEvents[0]?.payload as {
    body: string;
    email: string;
    template: { kind: string; url: string };
  };
  assert.equal(payload.email, user.email);
  assert.match(payload.body, /mode=verify/);
  assert.equal(payload.template.kind, "account-verification");
  assert.match(payload.template.url, /mode=verify/);
});

test("resending verification removes expired tokens", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: "expired-resend@example.com",
      phone: null,
      passwordHash: await hashPassword(fixtureValue("expired-resend")),
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: 1,
    },
  });
  await state.prisma.emailVerificationToken.create({
    data: { userId: user.id, tokenHash: "expired-token", expiresAt: new Date(Date.now() - 60_000) },
  });

  await createCaller(state.prisma).auth.requestEmailVerification({ email: user.email });
  await state.waitForTransaction();

  assert.equal(state.tokens.length, 1);
  assert.notEqual(state.tokens[0]?.tokenHash, "expired-token");
  assert.equal(emailDelivery.messages.length, 0);
  assert.equal(state.outboxEvents.length, 1);
});

test("resending verification does not reveal whether an account exists", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();

  const response = await createCaller(state.prisma).auth.requestEmailVerification({ email: "missing@example.com" });
  assert.deepEqual(response, { success: true });
  assert.equal(state.tokens.length, 0);
});

test("requesting email verification without a default organization sends email directly", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: "no-org-verify@example.com",
      phone: null,
      passwordHash: await hashPassword(fixtureValue("no-org-verify")),
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: null,
    },
  });

  const response = await createCaller(state.prisma).auth.requestEmailVerification({ email: user.email });
  await state.waitForTransaction();
  await emailDelivery.sent;

  assert.deepEqual(response, { success: true });
  assert.equal(state.tokens.length, 1);
  assert.equal(state.outboxEvents.length, 0);
  assert.equal(emailDelivery.messages.length, 1);
  assert.equal(emailDelivery.messages[0]?.to, user.email);
  assert.match(emailDelivery.messages[0]?.html ?? "", /Verify your Parcelis email/);
});

test("requesting password reset for active users creates one token and enqueues notification", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Active User",
      email: "reset-active@example.com",
      phone: null,
      passwordHash: await hashPassword(fixtureValue("reset-active")),
      role: "property_manager",
      accountStatus: "active",
      defaultOrganizationId: 1,
    },
  });
  await state.prisma.passwordResetToken.create({
    data: {
      userId: user.id,
      tokenHash: hashPasswordResetToken("old-token"),
      expiresAt: new Date(Date.now() + 60_000),
    },
  });

  const response = await createCaller(state.prisma).auth.requestPasswordReset({ email: user.email });
  await state.waitForTransaction();

  assert.deepEqual(response, { success: true });
  assert.equal(emailDelivery.messages.length, 0);
  assert.equal(state.passwordResetTokens.length, 1);
  assert.notEqual(state.passwordResetTokens[0]?.tokenHash, hashPasswordResetToken("old-token"));
  assert.equal(state.outboxEvents.length, 1);
  assert.equal(state.outboxEvents[0]?.eventType, "notification.email");
  assert.match(state.outboxEvents[0]?.idempotencyKey ?? "", /auth\.request-password-reset/);
  const payload = state.outboxEvents[0]?.payload as {
    body: string;
    email: string;
    template: { kind: string; url: string };
  };
  assert.equal(payload.email, user.email);
  assert.match(payload.body, /mode=reset/);
  assert.equal(payload.template.kind, "password-reset");
  assert.match(payload.template.url, /mode=reset/);
});

test("requesting password reset without a default organization sends email directly", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Active User",
      email: "no-org-reset@example.com",
      phone: null,
      passwordHash: await hashPassword(fixtureValue("active-reset")),
      role: "property_manager",
      accountStatus: "active",
      defaultOrganizationId: null,
    },
  });

  const response = await createCaller(state.prisma).auth.requestPasswordReset({ email: user.email });
  await state.waitForTransaction();
  await emailDelivery.sent;

  assert.deepEqual(response, { success: true });
  assert.equal(state.passwordResetTokens.length, 1);
  assert.equal(state.outboxEvents.length, 0);
  assert.equal(emailDelivery.messages.length, 1);
  assert.equal(emailDelivery.messages[0]?.to, user.email);
  assert.match(emailDelivery.messages[0]?.html ?? "", /Reset your Parcelis password/);
});

test("requesting password reset does not reveal account existence", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();

  const response = await createCaller(state.prisma).auth.requestPasswordReset({ email: "missing-reset@example.com" });

  assert.deepEqual(response, { success: true });
  assert.equal(emailDelivery.messages.length, 0);
  assert.equal(state.passwordResetTokens.length, 0);
  assert.equal(state.outboxEvents.length, 0);
});

test("authorized user creation creates a pending account and verification token", async (t) => {
  const emailDelivery = mockEmailDelivery();
  t.after(() => {
    mock.restoreAll();
    emailDelivery.restore();
    resetEmailTransporter();
  });
  const state = createPrisma();
  const email = fixtureEmail("created");

  await createAdministratorCaller(state.prisma).users.create({
    name: "Created User",
    email,
    phone: null,
    password: fixtureValue("created-account"),
    role: "property_manager",
  });

  assert.equal(state.users[0]?.accountStatus, "pending");
  assert.equal(state.tokens.length, 1);
  assert.equal(emailDelivery.messages.length, 0);
  assert.equal(state.outboxEvents.length, 1);
  assert.equal(state.outboxEvents[0]?.eventType, "notification.email");
  assert.match(state.outboxEvents[0]?.idempotencyKey ?? "", /users\.create/);
  const payload = state.outboxEvents[0]?.payload as {
    body: string;
    email: string;
    template: { kind: string; url: string };
  };
  assert.equal(payload.email, email);
  assert.match(payload.body, /mode=verify/);
  assert.equal(payload.template.kind, "account-verification");
  assert.match(payload.template.url, /mode=verify/);
});

test("pending users cannot have their email changed through profile updates", async () => {
  const state = createPrisma();
  const passwordHash = await hashPassword(fixtureValue("pending-user"));
  const user = await state.prisma.user.create({
    data: {
      name: "Pending User",
      email: "pending-profile@example.com",
      passwordHash,
      phone: null,
      role: "property_manager",
      accountStatus: "pending",
      defaultOrganizationId: 1,
    },
  });
  await state.prisma.organizationMembership.create({
    data: { userId: user.id, organizationId: 1 },
  });

  await assert.rejects(
    createAdministratorCaller(state.prisma).users.updateProfile({
      id: user.id,
      name: user.name,
      email: "changed@example.com",
      phone: null,
    }),
    (error: unknown) => error instanceof TRPCError && error.code === "FORBIDDEN",
  );
  assert.equal(state.users[0]?.email, "pending-profile@example.com");
});

test("profile updates require membership in the current organization", async () => {
  const state = createPrisma();
  const user = await state.prisma.user.create({
    data: {
      name: "Other Organization User",
      email: "other-organization@example.com",
      passwordHash: await hashPassword(fixtureValue("other-organization")),
      phone: null,
      role: "property_manager",
      accountStatus: "active",
      defaultOrganizationId: 2,
    },
  });
  await state.prisma.organizationMembership.create({
    data: { userId: user.id, organizationId: 2 },
  });

  await assert.rejects(
    createAdministratorCaller(state.prisma).users.updateProfile({
      id: user.id,
      name: user.name,
      phone: null,
    }),
    (error: unknown) => error instanceof TRPCError && error.code === "FORBIDDEN",
  );
});

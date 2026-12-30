import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { NextApiRequest, NextApiResponse } from "next";
import NextAuth from "next-auth";
import { decode, encode } from "next-auth/jwt";
import type { PrismaClient } from "@parcelis/db";
import { signInAccountChoiceRequired } from "@parcelis/schemas";
import { createApiToken, hashApiToken, resolveApiToken } from "../../modules/api-tokens";
import { hashPassword } from "../../modules/auth";
import { resetRateLimits } from "../../modules/login-rate-limit";
import { appRouter } from "../../router/app.router";
import { createContext } from "../../router/context";
import { createNextAuthOptions } from "../../modules/nextauth";
import { getNextAuthCookieName } from "./session-cookie";
import { readSession } from "../../modules/session";

process.env.API_TRUST_PROXY_HOPS = "1";
process.env.NEXTAUTH_SECRET = ["fixture", "nextauth", randomUUID()].join("-");
process.env.NEXTAUTH_URL = "http://localhost:30000";
const nextAuthCookieName = getNextAuthCookieName();
const fixtureEmail = (label: string) => `${label}-${randomUUID()}@fixture.test`;
const credentialPassword = ["fixture", "auth", randomUUID()].join("-");
const passwordHash = hashPassword(credentialPassword);
const organizationApiToken = createApiToken();

async function fixture(requestHeaders: Record<string, string> = {}) {
  resetRateLimits();
  const user = {
    id: 7,
    name: "Owner",
    email: fixtureEmail("owner"),
    passwordHash: await passwordHash,
    accountStatus: "active",
    role: "property_manager",
    defaultOrganizationId: 3,
    passwordChangedAt: null as Date | null,
  };
  const tenantAccount = {
    id: user.id,
    email: fixtureEmail("tenant"),
    name: "Demo Tenant",
    passwordHash: user.passwordHash,
    accountStatus: "active",
    passwordChangedAt: null as Date | null,
  };
  const tenantProfiles = [
    { id: 1, firstName: "Demo", lastName: "Tenant", organization: { name: "First Portfolio" }, portalAccountId: 7 },
    { id: 2, firstName: "Demo", lastName: "Tenant", organization: { name: "Second Portfolio" }, portalAccountId: 7 },
    { id: 3, firstName: "Unlinked", lastName: "Tenant", organization: { name: "Third Portfolio" }, portalAccountId: 8 },
    { id: 4, firstName: "Archived", lastName: "Tenant", organization: { name: "First Portfolio" }, portalAccountId: 7 },
    { id: 5, firstName: "Disabled", lastName: "Tenant", organization: { name: "First Portfolio" }, portalAccountId: 7 },
  ].map((profile) => ({
    ...profile,
    email: tenantAccount.email,
    archivedAt: profile.id === 4 ? new Date() : null,
    accountStatus: profile.id === 5 ? "disabled" : "activated",
  }));
  const prisma = {
    apiToken: {
      findUnique: async ({ where }: { where: { tokenHash: string } }) =>
        where.tokenHash === hashApiToken(organizationApiToken)
          ? {
              id: "token-id",
              name: "Integration",
              organizationId: 3,
              organization: { id: 3, slug: "portfolio" },
              expiresAt: null,
              revokedAt: null,
            }
          : null,
    },
    user: {
      findUnique: async ({ where }: { where: { email?: string; id?: number } }) =>
        where.email === user.email || where.id === user.id ? user : null,
    },
    tenantPortalAccount: {
      findUnique: async ({ where }: { where: { email?: string; id?: number } }) =>
        where.email === tenantAccount.email || where.id === tenantAccount.id ? tenantAccount : null,
    },
    tenant: {
      findMany: async ({
        where,
        select,
      }: {
        where: { portalAccountId: number; archivedAt: Date | null; accountStatus: string };
        select: Record<string, unknown>;
      }) =>
        tenantProfiles
          .filter(
            (profile) =>
              profile.portalAccountId === where.portalAccountId &&
              profile.archivedAt === where.archivedAt &&
              profile.accountStatus === where.accountStatus,
          )
          .map((profile) => Object.fromEntries(Object.entries(profile).filter(([key]) => select[key]))),
    },
    organizationMembership: {
      findFirst: async () => ({ organizationId: 3, role: "owner", organization: { id: 3, slug: "portfolio" } }),
    },
  } as unknown as PrismaClient;
  const cookies: Record<string, string> = {};
  async function request(action: string, method = "GET", body?: Record<string, string>) {
    const headers = new Map<string, string | string[]>();
    let responseBody: unknown;
    let status = 200;
    const response = {
      status(value: number) {
        status = value;
        return response;
      },
      getHeader(name: string) {
        return headers.get(name.toLowerCase());
      },
      setHeader(name: string, value: string | string[]) {
        headers.set(name.toLowerCase(), value);
        return response;
      },
      end() {
        return response;
      },
      send(value: unknown) {
        responseBody = value;
        return response;
      },
      json(value: unknown) {
        responseBody = value;
        return response;
      },
    };
    await NextAuth(
      {
        method,
        query: { nextauth: action.split("/") },
        headers: { host: "localhost:30000", ...requestHeaders },
        cookies: { ...cookies },
        body,
      } as unknown as NextApiRequest,
      response as unknown as NextApiResponse,
      createNextAuthOptions(prisma),
    );
    const setCookie = headers.get("set-cookie") ?? [];
    for (const cookie of Array.isArray(setCookie) ? setCookie : [setCookie]) {
      const pair = cookie.split(";", 1)[0]!;
      const index = pair.indexOf("=");
      const name = pair.slice(0, index);
      const value = decodeURIComponent(pair.slice(index + 1));
      if (value) cookies[name] = value;
      else delete cookies[name];
    }
    return { status, body: responseBody, headers };
  }
  async function signIn(
    credentials = { email: user.email, password: credentialPassword },
    provider = "credentials",
    callbackUrl = "/",
  ) {
    const csrf = await request("csrf");
    const { csrfToken } = csrf.body as { csrfToken: string };
    return request(`callback/${provider}`, "POST", { ...credentials, csrfToken, json: "true", callbackUrl });
  }
  const sessionRequest = () => ({
    headers: {
      cookie: Object.entries(cookies)
        .map(([name, value]) => `${name}=${value}`)
        .join("; "),
    },
  });
  const signInTenant = (email = tenantAccount.email, password = credentialPassword) =>
    signIn({ email, password }, "tenant-credentials", "/portal");
  const caller = async (headers: Record<string, string> = {}) =>
    appRouter.createCaller(
      await createContext(prisma)({ req: { headers: { ...sessionRequest().headers, ...headers } } }),
    );
  return { prisma, user, tenantAccount, cookies, request, signIn, signInTenant, sessionRequest, caller };
}

test("NextAuth requires CSRF and authenticates existing Argon2 passwords using JWTs", async () => {
  const state = await fixture();
  await state.request("callback/credentials", "POST", {
    email: state.user.email,
    password: credentialPassword,
    json: "true",
  });
  assert.equal(state.cookies[nextAuthCookieName], undefined);
  const result = await state.signIn();
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { url: "http://localhost:30000/" });
  const jwt = await decode({ token: state.cookies[nextAuthCookieName], secret: process.env.NEXTAUTH_SECRET! });
  assert.equal(jwt?.sub, String(state.user.id));
  assert.equal(jwt?.sessionToken, undefined);
  assert.equal((await readSession(state.prisma, state.sessionRequest()))?.userId, state.user.id);
  const session = await state.request("session");
  assert.deepEqual((session.body as { user: unknown }).user, { name: state.user.name, email: state.user.email });
  assert.ok(!JSON.stringify(session.body).includes("passwordHash"));
});

test("NextAuth signout requires CSRF and clears the browser cookie", async () => {
  const state = await fixture();
  await state.signIn();
  const captured = state.sessionRequest();
  await state.request("signout", "POST", { json: "true" });
  assert.ok(state.cookies[nextAuthCookieName]);
  const csrf = await state.request("csrf");
  await state.request("signout", "POST", { csrfToken: (csrf.body as { csrfToken: string }).csrfToken, json: "true" });
  assert.equal(state.cookies[nextAuthCookieName], undefined);
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
  assert.ok(await readSession(state.prisma, captured));
});

test("disabled users lose access to NextAuth sessions and API requests", async (t) => {
  t.mock.method(console, "error", () => {});
  const state = await fixture();
  await state.signIn();
  state.user.accountStatus = "disabled";
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
  assert.deepEqual((await state.request("session")).body, {});
});

test("password changes invalidate existing JWTs and new sign-ins use the updated password timestamp", async (t) => {
  t.mock.method(console, "error", () => {});
  const state = await fixture();
  await state.signIn();
  const previousSession = state.sessionRequest();
  state.user.passwordChangedAt = new Date();

  assert.equal(await readSession(state.prisma, previousSession), null);
  assert.deepEqual((await state.request("session")).body, {});

  await state.signIn();
  assert.equal((await readSession(state.prisma, state.sessionRequest()))?.userId, state.user.id);
});

test("legacy cookies and tampered JWTs cannot authenticate", async () => {
  const state = await fixture();
  state.cookies.parcelis_session_v2 = "legacy-token";
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
  state.cookies[nextAuthCookieName] = "tampered";
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
});

test("NextAuth decodes chunked cookies and clears them on sign-out", async () => {
  const state = await fixture();
  const token = await encode({ token: { sub: "7" }, secret: process.env.NEXTAUTH_SECRET! });
  state.cookies[nextAuthCookieName + ".1"] = token.slice(100);
  state.cookies[nextAuthCookieName + ".0"] = token.slice(0, 100);
  assert.equal((await readSession(state.prisma, state.sessionRequest()))?.userId, 7);
  const csrf = await state.request("csrf");
  await state.request("signout", "POST", { csrfToken: (csrf.body as { csrfToken: string }).csrfToken, json: "true" });
  assert.equal(state.cookies[nextAuthCookieName + ".0"], undefined);
  assert.equal(state.cookies[nextAuthCookieName + ".1"], undefined);
});

test("NextAuth preserves account-status errors and login throttling", async () => {
  const state = await fixture();
  state.user.accountStatus = "pending";
  assert.match(JSON.stringify((await state.signIn()).body), /Please.*verify.*email/);
  state.user.accountStatus = "disabled";
  assert.match(JSON.stringify((await state.signIn()).body), /disabled/);
  state.user.accountStatus = "active";
  for (let attempt = 0; attempt < 3; attempt++) {
    assert.match(
      JSON.stringify(
        (await state.signIn({ email: state.user.email, password: ["fixture", "wrong", randomUUID()].join("-") })).body,
      ),
      /Invalid.*email.*password/,
    );
  }
  assert.match(JSON.stringify((await state.signIn()).body), /Too.*many.*attempts/);
  assert.equal(state.cookies[nextAuthCookieName], undefined);
});

test("NextAuth throttles a trusted client IP across distinct email addresses", async () => {
  const state = await fixture({ "x-forwarded-for": "198.51.100.42" });
  for (let attempt = 0; attempt < 25; attempt++) {
    const result = await state.signIn({
      email: `attempt-${attempt}-${randomUUID()}@fixture.test`,
      password: credentialPassword,
    });
    assert.match(JSON.stringify(result.body), /Invalid.*email.*password/);
  }
  const result = await state.signIn({ email: `another-${randomUUID()}@fixture.test`, password: credentialPassword });
  assert.match(JSON.stringify(result.body), /Too.*many.*attempts/);
  assert.equal(state.cookies[nextAuthCookieName], undefined);
});

test("NextAuth sessions retain organization context", async () => {
  const state = await fixture();
  await state.signIn();
  const context = await createContext(state.prisma)({ req: state.sessionRequest() });
  assert.equal(context.session?.userId, state.user.id);
  assert.equal(context.organization?.organizationId, 3);
  assert.equal(context.session?.user.id, state.user.id);
});

test("NextAuth renews the seven-day JWT lifetime through its session endpoint", async (t) => {
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const state = await fixture();
  await state.signIn();
  const initial = await decode({ token: state.cookies[nextAuthCookieName], secret: process.env.NEXTAUTH_SECRET! });
  assert.equal(Number(initial?.exp) - Number(initial?.iat), 604_800);
  t.mock.timers.setTime(now + 86_400_000);
  await state.request("session");
  const renewed = await decode({ token: state.cookies[nextAuthCookieName], secret: process.env.NEXTAUTH_SECRET! });
  assert.equal(Number(renewed?.exp) - Number(initial?.exp), 86_400);
});

for (const protocol of ["http", "https"]) {
  test("NextAuth chooses its default cookie for " + protocol, async (t) => {
    const previous = process.env.NEXTAUTH_URL;
    t.after(() => {
      process.env.NEXTAUTH_URL = previous;
    });
    process.env.NEXTAUTH_URL = protocol + "://localhost:30000";
    const state = await fixture();
    const response = await state.signIn();
    const name = protocol === "https" ? "__Secure-next-auth.session-token" : "next-auth.session-token";
    assert.ok(state.cookies[name]);
    const header = response.headers.get("set-cookie")!;
    const cookie = (Array.isArray(header) ? header : [header]).find((value) => value.startsWith(name + "="))!;
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/i);
    assert.equal(/; Secure/i.test(cookie), protocol === "https");
    assert.equal(/; Domain=/i.test(cookie), false);
    assert.equal((await readSession(state.prisma, state.sessionRequest()))?.userId, 7);
  });
}

test("valid organization bearer tokens do not authenticate NextAuth session endpoints", async () => {
  const state = await fixture({ authorization: `Bearer ${organizationApiToken}` });
  const token = await resolveApiToken(state.prisma, organizationApiToken);
  assert.equal(token.organizationId, 3);

  const response = await state.request("session");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {});
  assert.equal(state.cookies[nextAuthCookieName], undefined);
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
});

test("tenant credentials establish a session scoped to explicitly linked, active tenant profiles", async () => {
  const state = await fixture();
  const result = await state.signInTenant(state.tenantAccount.email.toUpperCase());
  assert.deepEqual(result.body, { url: "http://localhost:30000/portal" });
  const jwt = await decode({ token: state.cookies[nextAuthCookieName], secret: process.env.NEXTAUTH_SECRET! });
  assert.equal(jwt?.kind, "tenant");
  assert.equal(jwt?.sub, String(state.user.id));
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
  const session = (await state.request("session")).body as { user?: unknown; expires: string };
  assert.ok(session.expires);
  assert.equal(session.user, undefined);

  const caller = await state.caller({ "x-parcelis-organization-slug": "third-portfolio" });
  await assert.rejects(caller.auth.me(), { code: "UNAUTHORIZED" });
  assert.deepEqual(await caller.tenantPortal.overview(), {
    name: state.tenantAccount.name,
    profiles: [
      { id: 1, firstName: "Demo", lastName: "Tenant", organization: { name: "First Portfolio" } },
      { id: 2, firstName: "Demo", lastName: "Tenant", organization: { name: "Second Portfolio" } },
    ],
  });
});

test("tenant portal denies anonymous and staff requests and the credentials providers use separate accounts", async () => {
  const state = await fixture();
  await assert.rejects((await state.caller()).tenantPortal.overview(), { code: "UNAUTHORIZED" });
  assert.match(JSON.stringify((await state.signInTenant(state.user.email)).body), /Invalid.*email.*password/);
  assert.match(
    JSON.stringify((await state.signIn({ email: state.tenantAccount.email, password: credentialPassword })).body),
    /Invalid.*email.*password/,
  );
  assert.equal(state.cookies[nextAuthCookieName], undefined);

  await state.signIn();
  await assert.rejects((await state.caller()).tenantPortal.overview(), { code: "UNAUTHORIZED" });
});

test("automatic sign-in grants only the session for the matching account", async () => {
  const state = await fixture();
  const tenantPassword = ["fixture", "tenant", randomUUID()].join("-");
  state.tenantAccount.email = state.user.email;
  state.tenantAccount.passwordHash = await hashPassword(tenantPassword);

  await state.signIn({ email: state.user.email, password: credentialPassword }, "automatic-credentials");
  await assert.rejects((await state.caller()).tenantPortal.overview(), { code: "UNAUTHORIZED" });
  assert.ok(await readSession(state.prisma, state.sessionRequest()));

  await state.signIn({ email: state.user.email, password: tenantPassword }, "automatic-credentials");
  assert.equal(await readSession(state.prisma, state.sessionRequest()), null);
  assert.equal((await (await state.caller()).tenantPortal.overview()).name, state.tenantAccount.name);
  assert.equal(((await state.request("session")).body as { kind?: string }).kind, "tenant");
});

test("automatic sign-in requires a choice only when both active accounts verify", async () => {
  const state = await fixture();
  state.tenantAccount.email = state.user.email;

  const attempt = await state.signIn(undefined, "automatic-credentials");
  const { url } = attempt.body as { url: string };
  assert.equal(new URL(url).searchParams.get("error"), signInAccountChoiceRequired);
  assert.equal(state.cookies[nextAuthCookieName], undefined);

  state.user.accountStatus = "disabled";
  await state.signIn(undefined, "automatic-credentials");
  assert.equal((await (await state.caller()).tenantPortal.overview()).name, state.tenantAccount.name);
});

test("automatic and direct sign-in share the same attempt limit", async () => {
  const state = await fixture();
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await state.signInTenant(state.tenantAccount.email, "wrong-password-123");
    assert.match(JSON.stringify(result.body), /Invalid.*email.*password/);
  }
  const result = await state.signIn(
    { email: state.tenantAccount.email, password: credentialPassword },
    "automatic-credentials",
  );
  assert.match(JSON.stringify(result.body), /Too.*many.*attempts/);
  assert.equal(state.cookies[nextAuthCookieName], undefined);
});

test("successful sign-ins do not clear the other account's failures", async () => {
  for (const target of ["staff", "tenant"] as const) {
    const state = await fixture();
    state.tenantAccount.email = state.user.email;
    for (let attempt = 0; attempt < 5; attempt++) {
      const failure = target === "staff"
        ? await state.signIn({ email: state.user.email, password: "wrong-password-123" })
        : await state.signInTenant(state.user.email, "wrong-password-123");
      assert.match(JSON.stringify(failure.body), /Invalid.*email.*password/);
      const success = target === "staff" ? await state.signInTenant(state.user.email) : await state.signIn();
      assert.doesNotMatch(JSON.stringify(success.body), /Too.*many.*attempts/);
    }
    const blocked = target === "staff" ? await state.signIn() : await state.signInTenant(state.user.email);
    assert.match(JSON.stringify(blocked.body), /Too.*many.*attempts/);
  }
});

test("automatic failures count toward both direct sign-in limits", async () => {
  const state = await fixture();
  state.tenantAccount.email = state.user.email;
  for (let attempt = 0; attempt < 5; attempt++) {
    const result = await state.signIn(
      { email: state.user.email, password: "wrong-password-123" },
      "automatic-credentials",
    );
    assert.match(JSON.stringify(result.body), /Invalid.*email.*password/);
  }
  assert.match(JSON.stringify((await state.signIn()).body), /Too.*many.*attempts/);
  assert.match(JSON.stringify((await state.signInTenant(state.user.email)).body), /Too.*many.*attempts/);
});

test("automatic tenant sign-in does not clear staff failures", async () => {
  const state = await fixture();
  const tenantPassword = ["fixture", "tenant", randomUUID()].join("-");
  state.tenantAccount.email = state.user.email;
  state.tenantAccount.passwordHash = await hashPassword(tenantPassword);
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await state.signIn({ email: state.user.email, password: "wrong-password-123" });
    assert.match(JSON.stringify(result.body), /Invalid.*email.*password/);
  }
  const success = await state.signIn({ email: state.user.email, password: tenantPassword }, "automatic-credentials");
  assert.deepEqual(success.body, { url: "http://localhost:30000/" });
  assert.equal((await (await state.caller()).tenantPortal.overview()).name, state.tenantAccount.name);
  assert.match(JSON.stringify((await state.signIn()).body), /Too.*many.*attempts/);
});

test("automatic sign-in continues when only the other account is rate limited", async () => {
  for (const account of ["staff", "tenant"] as const) {
    const state = await fixture();
    const tenantPassword = ["fixture", "tenant", randomUUID()].join("-");
    state.tenantAccount.email = state.user.email;
    state.tenantAccount.passwordHash = await hashPassword(tenantPassword);
    const password = account === "staff" ? credentialPassword : tenantPassword;
    for (let attempt = 0; attempt < 6; attempt++) {
      const result = await state.signIn({ email: state.user.email, password }, "automatic-credentials");
      assert.deepEqual(result.body, { url: "http://localhost:30000/" });
      if (account === "staff") {
        assert.ok(await readSession(state.prisma, state.sessionRequest()));
      } else {
        assert.equal((await (await state.caller()).tenantPortal.overview()).name, state.tenantAccount.name);
      }
    }
    const blocked = account === "staff" ? await state.signInTenant(state.user.email, tenantPassword) : await state.signIn();
    assert.match(JSON.stringify(blocked.body), /Too.*many.*attempts/);
  }
});

test("pending and disabled tenant accounts cannot sign in", async () => {
  const state = await fixture();
  state.tenantAccount.accountStatus = "pending";
  const direct = await state.signInTenant();
  const automatic = await state.signIn(
    { email: state.tenantAccount.email, password: credentialPassword },
    "automatic-credentials",
  );
  for (const result of [direct, automatic]) {
    assert.equal(
      new URL((result.body as { url: string }).url).searchParams.get("error"),
      "This tenant portal account is pending. Contact your property manager.",
    );
  }
  state.tenantAccount.accountStatus = "disabled";
  assert.match(JSON.stringify((await state.signInTenant()).body), /disabled/);
  assert.equal(state.cookies[nextAuthCookieName], undefined);
});

test("password changes and disablement invalidate tenant sessions, and sign-out clears the cookie", async () => {
  const state = await fixture();
  await state.signInTenant();
  state.tenantAccount.passwordChangedAt = new Date();
  await assert.rejects((await state.caller()).tenantPortal.overview(), { code: "UNAUTHORIZED" });

  await state.signInTenant();
  assert.equal((await (await state.caller()).tenantPortal.overview()).name, state.tenantAccount.name);
  state.tenantAccount.accountStatus = "disabled";
  await assert.rejects((await state.caller()).tenantPortal.overview(), { code: "UNAUTHORIZED" });

  state.tenantAccount.accountStatus = "active";
  await state.signInTenant();
  const csrf = await state.request("csrf");
  await state.request("signout", "POST", {
    csrfToken: (csrf.body as { csrfToken: string }).csrfToken,
    json: "true",
    callbackUrl: "/portal/login",
  });
  assert.equal(state.cookies[nextAuthCookieName], undefined);
  await assert.rejects((await state.caller()).tenantPortal.overview(), { code: "UNAUTHORIZED" });
});

import type { PrismaClient } from "@parcelis/db";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { TRPCError } from "@trpc/server";
import { authLoginInputSchema, signInAccountChoiceRequired } from "@parcelis/schemas";
import { hashPassword, verifyPassword } from "./auth";
import {
  clearLoginRateLimit,
  consumeLoginIpRateLimit,
  consumeLoginRateLimit,
  getLoginRateLimitKey,
} from "./login-rate-limit";
import { getNextAuthConfiguration } from "./nextauth-config.mts";
import { isCurrentSession, readTenantSession } from "./session";
import { getClientIp } from "../router/fetch-context";

const sessionMaxAge = 7 * 24 * 60 * 60;
type LoginKind = "staff" | "tenant" | "automatic";

async function matchCredentials<T extends { passwordHash: string }>(lookup: Promise<T | null>, password: string) {
  const account = await lookup;
  if (!account) {
    await hashPassword(password);
    return null;
  }
  return (await verifyPassword(account.passwordHash, password)) ? account : null;
}

export async function loginWithCredentials(
  prisma: PrismaClient,
  credentials: unknown,
  ip?: string,
  kind: LoginKind = "staff",
) {
  const input = authLoginInputSchema.parse(credentials);
  consumeLoginIpRateLimit(ip);
  const staffKey = getLoginRateLimitKey(ip, input.email, "staff");
  const tenantKey = getLoginRateLimitKey(ip, input.email, "tenant");
  let limited = false;
  function canAttempt(key: string) {
    try {
      consumeLoginRateLimit(key);
      return true;
    } catch (error) {
      if (kind !== "automatic" || !(error instanceof TRPCError) || error.code !== "TOO_MANY_REQUESTS") throw error;
      limited = true;
      return false;
    }
  }
  const tryStaff = kind !== "tenant" && canAttempt(staffKey);
  const tryTenant = kind !== "staff" && canAttempt(tenantKey);
  const where = { email: input.email };
  const [staff, tenant] = await Promise.all([
    tryStaff ? matchCredentials(prisma.user.findUnique({ where }), input.password) : null,
    tryTenant ? matchCredentials(prisma.tenantPortalAccount.findUnique({ where }), input.password) : null,
  ]);
  if (staff?.accountStatus === "active" && tenant?.accountStatus === "active") {
    throw new TRPCError({ code: "CONFLICT", message: signInAccountChoiceRequired });
  }
  const useTenant = tenant && (!staff || tenant.accountStatus === "active");
  const user = useTenant ? tenant : staff;
  if (!user) {
    if (limited) throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many attempts. Please try again later." });
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password." });
  }
  if (user.accountStatus === "pending") {
    const message =
      useTenant
        ? "This tenant portal account is pending. Contact your property manager."
        : "Please verify your email before signing in.";
    throw new TRPCError({ code: "UNAUTHORIZED", message });
  }
  if (user.accountStatus === "disabled") {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "This account has been disabled." });
  }

  clearLoginRateLimit(useTenant ? tenantKey : staffKey);
  return {
    id: String(user.id),
    name: user.name,
    email: user.email,
    kind: useTenant ? "tenant" : "staff",
    passwordChangedAt: user.passwordChangedAt?.getTime() ?? null,
  };
}

export function createNextAuthOptions(prisma: PrismaClient, { secret } = getNextAuthConfiguration()): NextAuthOptions {
  return {
    secret,
    session: { strategy: "jwt", maxAge: sessionMaxAge },
    jwt: { maxAge: sessionMaxAge },
    pages: { signIn: "/login", error: "/login" },
    providers: [
      credentialsProvider(prisma, "staff"),
      credentialsProvider(prisma, "tenant"),
      credentialsProvider(prisma, "automatic"),
    ],
    callbacks: {
      jwt({ token, user }) {
        if (user) {
          token.kind = "kind" in user && user.kind === "tenant" ? "tenant" : "staff";
          token.passwordChangedAt = "passwordChangedAt" in user ? user.passwordChangedAt : null;
        }
        return token;
      },
      async session({ session, token }) {
        if (token.kind === "tenant") {
          if (!(await readTenantSession(prisma, token))) throw new Error("Please sign in again.");
          return { expires: session.expires, kind: "tenant" };
        }
        if (token.kind !== undefined && token.kind !== "staff") throw new Error("Invalid session.");
        const id = Number(token.sub);
        if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid session.");
        const user = await prisma.user.findUnique({
          where: { id },
          select: { name: true, email: true, accountStatus: true, passwordChangedAt: true },
        });
        if (!user || !isCurrentSession(token, user)) throw new Error("Please sign in again.");
        session.user = { name: user.name, email: user.email };
        return session;
      },
    },
  };
}

function credentialsProvider(prisma: PrismaClient, kind: LoginKind) {
  const id = kind === "automatic" ? "automatic-credentials" : kind === "tenant" ? "tenant-credentials" : "credentials";
  return CredentialsProvider({
    id,
    name: kind === "tenant" ? "Tenant email and password" : "Email and password",
    credentials: { email: { type: "email" }, password: { type: "password" } },
    async authorize(credentials, request) {
      try {
        const headers = new Headers();
        const forwardedFor = request.headers?.["x-forwarded-for"];
        if (typeof forwardedFor === "string") headers.set("x-forwarded-for", forwardedFor);
        const ip = getClientIp(new Request("http://localhost", { headers }));
        return await loginWithCredentials(prisma, credentials, ip, kind);
      } catch (error) {
        if (error instanceof TRPCError) throw new Error(error.message);
        throw new Error("Unable to sign in. Please try again.");
      }
    },
  });
}

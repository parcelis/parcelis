import type { PrismaClient } from "@parcelis/db";
import type { NextAuthOptions } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import { TRPCError } from "@trpc/server";
import { authLoginInputSchema } from "@parcelis/schemas";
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

export async function loginWithCredentials(
  prisma: PrismaClient,
  credentials: unknown,
  ip?: string,
  kind: "staff" | "tenant" = "staff",
) {
  const input = authLoginInputSchema.parse(credentials);
  consumeLoginIpRateLimit(ip);
  const rateLimitKey = getLoginRateLimitKey(ip, kind === "tenant" ? `tenant:${input.email}` : input.email);
  consumeLoginRateLimit(rateLimitKey);
  const where = { email: input.email };
  const user =
    kind === "tenant"
      ? await prisma.tenantPortalAccount.findUnique({ where })
      : await prisma.user.findUnique({ where });
  const isPasswordValid = user
    ? await verifyPassword(user.passwordHash, input.password)
    : (await hashPassword(input.password), false);
  if (!user || !isPasswordValid) {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Invalid email or password." });
  }
  if (user.accountStatus === "pending") {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "Please verify your email before signing in." });
  }
  if (user.accountStatus === "disabled") {
    throw new TRPCError({ code: "UNAUTHORIZED", message: "This account has been disabled." });
  }

  clearLoginRateLimit(rateLimitKey);
  return {
    id: String(user.id),
    name: user.name,
    email: user.email,
    passwordChangedAt: user.passwordChangedAt?.getTime() ?? null,
  };
}

export function createNextAuthOptions(prisma: PrismaClient, { secret } = getNextAuthConfiguration()): NextAuthOptions {
  return {
    secret,
    session: { strategy: "jwt", maxAge: sessionMaxAge },
    jwt: { maxAge: sessionMaxAge },
    pages: { signIn: "/login", error: "/login" },
    providers: [credentialsProvider(prisma, "staff"), credentialsProvider(prisma, "tenant")],
    callbacks: {
      jwt({ token, user, account }) {
        if (user) {
          token.kind = account?.provider === "tenant-credentials" ? "tenant" : "staff";
          token.passwordChangedAt = "passwordChangedAt" in user ? user.passwordChangedAt : null;
        }
        return token;
      },
      async session({ session, token }) {
        if (token.kind === "tenant") {
          if (!(await readTenantSession(prisma, token))) throw new Error("Please sign in again.");
          return { expires: session.expires };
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

function credentialsProvider(prisma: PrismaClient, kind: "staff" | "tenant") {
  return CredentialsProvider({
    id: kind === "tenant" ? "tenant-credentials" : "credentials",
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

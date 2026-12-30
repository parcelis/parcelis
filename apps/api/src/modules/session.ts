import type { PrismaClient } from "@parcelis/db";
import { getToken, type JWT } from "next-auth/jwt";
import { NextRequest } from "next/server";

export async function readSessionToken(request: { headers: { cookie?: string } }) {
  const secret = process.env.NEXTAUTH_SECRET;
  if (!secret?.trim()) return null;
  return getToken({
    req: new NextRequest("http://localhost", { headers: { cookie: request.headers.cookie ?? "" } }),
    secret,
  });
}

export async function readSession(prisma: PrismaClient, request: { headers: { cookie?: string } }) {
  return readStaffSession(prisma, await readSessionToken(request));
}

export function isCurrentSession(token: JWT, account: { accountStatus: string; passwordChangedAt: Date | null }) {
  return (
    account.accountStatus === "active" &&
    (token.passwordChangedAt ?? null) === (account.passwordChangedAt?.getTime() ?? null)
  );
}

export async function readStaffSession(prisma: PrismaClient, token: JWT | null) {
  if (!token || (token.kind !== undefined && token.kind !== "staff")) return null;
  const id = Number(token.sub);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const user = await prisma.user.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      email: true,
      phone: true,
      profileImageObjectKey: true,
      role: true,
      accountStatus: true,
      passwordChangedAt: true,
      defaultOrganizationId: true,
    },
  });
  if (!user || !isCurrentSession(token, user)) return null;
  const { passwordChangedAt: _passwordChangedAt, ...sessionUser } = user;
  return { userId: user.id, user: sessionUser };
}

export async function readTenantSession(prisma: PrismaClient, token: JWT | null) {
  if (!token || token.kind !== "tenant") return null;
  const id = Number(token.sub);
  if (!Number.isSafeInteger(id) || id <= 0) return null;

  const account = await prisma.tenantPortalAccount.findUnique({
    where: { id },
    select: { id: true, name: true, accountStatus: true, passwordChangedAt: true },
  });
  if (!account || !isCurrentSession(token, account)) return null;
  return { accountId: account.id, name: account.name };
}

import { createHash } from "node:crypto";
import { TRPCError } from "@trpc/server";

const maxAttempts = 5;
const maxLoginAttemptsPerIp = 25;
const maxApiTokenCreations = 10;
const windowMs = 15 * 60 * 1000;
const sweepIntervalMs = 60 * 1000;
const attempts = new Map<string, { count: number; resetAt: number }>();
let lastSweepAt = 0;

function getAttempt(key: string, now = Date.now()) {
  const attempt = attempts.get(key);
  if (!attempt || attempt.resetAt <= now) {
    attempts.delete(key);
    return null;
  }
  return attempt;
}

function sweepExpiredAttempts(now: number) {
  if (now - lastSweepAt < sweepIntervalMs) {
    return;
  }

  lastSweepAt = now;
  for (const [key, attempt] of attempts) {
    if (attempt.resetAt <= now) {
      attempts.delete(key);
    }
  }
}

function consumeRateLimit(key: string, limit: number) {
  const now = Date.now();
  sweepExpiredAttempts(now);
  const attempt = getAttempt(key, now);
  if ((attempt?.count ?? 0) >= limit) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many attempts. Please try again later." });
  }
  attempts.set(key, {
    count: (attempt?.count ?? 0) + 1,
    resetAt: attempt?.resetAt ?? now + windowMs,
  });
}

export function consumeLoginRateLimit(key: string) {
  consumeRateLimit(key, maxAttempts);
}

export function consumeLoginIpRateLimit(ip: string | undefined) {
  if (!ip) return;
  consumeRateLimit(getRateLimitKey(ip, "login-ip"), maxLoginAttemptsPerIp);
}

export function consumeRegistrationRateLimit(ip: string | undefined) {
  consumeRateLimit(getRateLimitKey(ip, "registration"), maxAttempts);
}

export function consumePasswordResetRateLimit(key: string) {
  consumeLoginRateLimit(key);
}

export function consumeAdministratorPasswordResetRateLimit(administratorId: number, userId: number) {
  const now = Date.now();
  sweepExpiredAttempts(now);
  const actorKey = getRateLimitKey(undefined, `admin-password-reset:actor:${administratorId}`);
  const targetKey = getRateLimitKey(undefined, `admin-password-reset:target:${userId}`);
  const actorAttempt = getAttempt(actorKey, now);
  const targetAttempt = getAttempt(targetKey, now);
  if ((actorAttempt?.count ?? 0) >= maxAttempts || (targetAttempt?.count ?? 0) >= maxAttempts) {
    throw new TRPCError({ code: "TOO_MANY_REQUESTS", message: "Too many attempts. Please try again later." });
  }
  attempts.set(actorKey, {
    count: (actorAttempt?.count ?? 0) + 1,
    resetAt: actorAttempt?.resetAt ?? now + windowMs,
  });
  attempts.set(targetKey, {
    count: (targetAttempt?.count ?? 0) + 1,
    resetAt: targetAttempt?.resetAt ?? now + windowMs,
  });
}

export function consumeEmailVerificationRateLimit(key: string) {
  consumeLoginRateLimit(key);
}

export function consumeEmailSendRateLimit(key: string) {
  consumeLoginRateLimit(key);
}

export function consumeApiTokenCreationRateLimit(userId: number, organizationId: number) {
  const key = getRateLimitKey(undefined, `api-token-create:${organizationId}:${userId}`);

  consumeRateLimit(key, maxApiTokenCreations);
}

export function clearLoginRateLimit(key: string) {
  attempts.delete(key);
}

export function resetRateLimits() {
  attempts.clear();
  lastSweepAt = 0;
}

export function getLoginRateLimitKey(ip: string | undefined, email: string, kind: "staff" | "tenant" | "registration") {
  const normalizedEmail = email.trim().toLowerCase();
  return getRateLimitKey(ip, `login:${kind}:${normalizedEmail}`);
}

export function getPasswordChangeRateLimitKey(ip: string | undefined, userId: number) {
  return getRateLimitKey(ip, `password-change:${userId}`);
}

export function consumeEmailChangeRateLimit(action: "password" | "send" | "confirm", userId: number) {
  const key = getRateLimitKey(undefined, `email-change:${action}:${userId}`);
  consumeRateLimit(key, maxAttempts);
  return key;
}

export function getPasswordResetRateLimitKey(ip: string | undefined, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  return getRateLimitKey(ip, `password-reset:${normalizedEmail}`);
}

export function getEmailVerificationRateLimitKey(ip: string | undefined, email: string) {
  const normalizedEmail = email.trim().toLowerCase();
  return getRateLimitKey(ip, `email-verification:${normalizedEmail}`);
}

export function getEmailSendRateLimitKey(ip: string | undefined) {
  return getRateLimitKey(ip, "email-send");
}

function getRateLimitKey(ip: string | undefined, identifier: string) {
  return createHash("sha256")
    .update(`${ip ?? "unknown"}\0${identifier}`)
    .digest("base64url");
}

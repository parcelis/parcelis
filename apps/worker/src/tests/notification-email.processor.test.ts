import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { PrismaClient } from "@parcelis/db";
import { EmailConfigurationError, getOrganizationEmailConfig, renderVerificationEmail } from "@parcelis/email";
import { UnrecoverableError } from "bullmq";
import { processNotificationEmailJob } from "../processors/notification-email.processor.js";

test("processNotificationEmailJob validates payload and sends plain-text body as email", async () => {
  const sent: unknown[] = [];
  const marks: string[] = [];

  const result = await processNotificationEmailJob(
    {
      organizationId: 7,
      recipientId: 12,
      recipientType: "user",
      email: "person@example.com",
      subject: "Verify your Parcelis email",
      body: "Hello\nUse this link",
      outboxEventId: 42,
    },
    {
      rememberAccepted: async () => {},
      getEmailConfig: async () => undefined,
      send: async (message) => {
        sent.push(message);
        return { messageId: "msg-123" };
      },
      markDeliverySending: async ({ outboxEventId }) => {
        marks.push(`sending:${outboxEventId}`);
      },
      markDeliverySent: async ({ outboxEventId, messageId }) => {
        marks.push(`sent:${outboxEventId}:${messageId}`);
      },
    },
  );

  assert.deepEqual(result, { messageId: "msg-123", outboxEventId: 42 });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0], {
    emailConfig: undefined,
    to: "person@example.com",
    subject: "Verify your Parcelis email",
    text: "Hello\nUse this link",
    html: '<pre style="font-family:inherit;white-space:pre-wrap;margin:0">Hello\nUse this link</pre>',
  });
  assert.deepEqual(marks, ["sending:42", "sent:42:msg-123"]);
});

const fixtureUrl = (mode: "verify" | "reset") => `https://parcelis.example/login?mode=${mode}#value=${randomUUID()}`;

for (const template of [
  { kind: "account-verification", url: fixtureUrl("verify"), label: "Verify email" },
  { kind: "password-reset", url: fixtureUrl("reset"), label: "Reset password" },
  {
    kind: "email-change-verification",
    url: `https://parcelis.example/confirm-email-change#token=${randomUUID()}`,
    label: "Confirm email change",
  },
] as const) {
  test(`processNotificationEmailJob renders the ${template.kind} template`, async () => {
    let sent: { html: string; text: string } | undefined;

    await processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: template.label,
        body: "Legacy fallback body",
        template: { kind: template.kind, url: template.url },
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async (message) => {
          sent = message;
          return { messageId: "msg-123" };
        },
      },
    );

    assert.ok(sent);
    assert.ok(sent.html.includes(template.label));
    assert.ok(sent.html.includes(template.url));
    assert.ok(sent.text.includes(template.url));
    assert.ok(!sent.html.includes("Legacy fallback body"));
  });
}

test("processNotificationEmailJob renders the email-change-notice template without a URL", async () => {
  let sent: { html: string; text: string } | undefined;

  await processNotificationEmailJob(
    {
      organizationId: 7,
      recipientId: 12,
      recipientType: "user",
      email: "person@example.com",
      subject: "Your Parcelis sign-in email changed",
      body: "Legacy fallback body",
      template: { kind: "email-change-notice" },
      outboxEventId: 42,
    },
    {
      rememberAccepted: async () => {},
      getEmailConfig: async () => undefined,
      send: async (message) => {
        sent = message;
        return { messageId: "msg-123" };
      },
    },
  );

  assert.ok(sent);
  assert.ok(sent.html.includes("Your sign-in email changed"));
  assert.ok(sent.text.includes("contact your Parcelis administrator"));
  assert.ok(!sent.html.includes("Legacy fallback body"));
  assert.ok(!sent.html.includes("copy and paste this link"));
});

test("React Email escapes ampersands in an action URL", async () => {
  const url = "https://parcelis.example/login?mode=verify&campaign=example#value=fixture-link";
  const { html } = await renderVerificationEmail(url);

  assert.ok(html.includes(url.replaceAll("&", "&amp;")));
  assert.ok(!html.includes(url));
});

test("processNotificationEmailJob keeps a temporary failure queued for BullMQ retry", async () => {
  const marks: string[] = [];

  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Hello\nUse this link",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw new Error("SMTP unavailable");
        },
        markDeliverySending: async ({ outboxEventId }) => {
          marks.push(`sending:${outboxEventId}`);
        },
        markDeliveryFailed: async ({ outboxEventId, error }) => {
          marks.push(`failed:${outboxEventId}:${error}`);
        },
        markDeliveryRetrying: async ({ outboxEventId, error }) => {
          marks.push(`retrying:${outboxEventId}:${error}`);
        },
      },
    ),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof UnrecoverableError) &&
      /Temporary email delivery failure/.test(error.message),
  );

  assert.deepEqual(marks, ["sending:42", "retrying:42:Temporary email delivery failure."]);
});

test("permanent SMTP errors fail immediately without consuming remaining attempts", async () => {
  const marks: string[] = [];
  const error = Object.assign(new Error("Authentication failed"), { code: "EAUTH", responseCode: 535 });

  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Hello",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw error;
        },
        markDeliveryFailed: async ({ outboxEventId, error: message }) => {
          marks.push(`failed:${outboxEventId}:${message}`);
        },
        markDeliveryRetrying: async () => assert.fail("Permanent errors must not be retried"),
      },
      { attemptsMade: 0, attempts: 3 },
    ),
    (error: unknown) => error instanceof UnrecoverableError && /Permanent email delivery failure/.test(error.message),
  );

  assert.deepEqual(marks, ["failed:42:Permanent email delivery failure."]);
});

test("SMTP authentication errors without a response code stop retries", async () => {
  const marks: string[] = [];
  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Hello",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw Object.assign(new Error("Authentication failed"), { code: "EAUTH" });
        },
        markDeliveryFailed: async () => {
          marks.push("failed");
        },
        markDeliveryRetrying: async () => {
          marks.push("retrying");
        },
      },
    ),
    (error: unknown) => error instanceof UnrecoverableError && error.message === "Permanent email delivery failure.",
  );
  assert.deepEqual(marks, ["failed"]);
});

test("SMTP 421 errors remain retryable", async () => {
  const marks: string[] = [];
  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Hello",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw Object.assign(new Error("SMTP temporarily unavailable"), { responseCode: 421 });
        },
        markDeliveryFailed: async () => {
          marks.push("failed");
        },
        markDeliveryRetrying: async () => {
          marks.push("retrying");
        },
      },
    ),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof UnrecoverableError) &&
      error.message === "Temporary email delivery failure.",
  );
  assert.deepEqual(marks, ["retrying"]);
});

test("invalid saved email settings stop retries", async () => {
  const marks: string[] = [];
  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Hello",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => {
          throw new EmailConfigurationError("Invalid saved email settings");
        },
        send: async () => assert.fail("Invalid settings must not send email"),
        markDeliveryFailed: async () => {
          marks.push("failed");
        },
        markDeliveryRetrying: async () => {
          marks.push("retrying");
        },
      },
    ),
    (error: unknown) => error instanceof UnrecoverableError && error.message === "Permanent email delivery failure.",
  );
  assert.deepEqual(marks, ["failed"]);
});

test("temporary SMTP errors become failed after the final configured attempt", async () => {
  const marks: string[] = [];

  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Hello",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw new Error("SMTP unavailable");
        },
        markDeliveryFailed: async ({ outboxEventId, error }) => {
          marks.push(`failed:${outboxEventId}:${error}`);
        },
        markDeliveryRetrying: async () => assert.fail("Final attempt must not be queued again"),
      },
      { attemptsMade: 2, attempts: 3 },
    ),
    (error: unknown) =>
      error instanceof Error &&
      !(error instanceof UnrecoverableError) &&
      /Temporary email delivery failure/.test(error.message),
  );

  assert.deepEqual(marks, ["failed:42:Temporary email delivery failure."]);
});

test("processNotificationEmailJob rejects malformed payloads", async () => {
  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "not-an-email",
        subject: "Invalid",
        body: "Body",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw new Error("must not send");
        },
      },
    ),
  );
});

for (const configured of [true, false]) {
  test(`delivery resolves organization SMTP settings (configured: ${configured})`, async () => {
    const config = configured
      ? {
          host: "organization.smtp.example.com",
          port: 587,
          secure: false,
          requireTLS: true,
          from: "Organization <mail@example.com>",
          user: "organization-user",
          password: `fixture-org-pass-${randomUUID()}`,
        }
      : undefined;
    await processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Verification link",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async (organizationId) => {
          assert.equal(organizationId, 7);
          return config;
        },
        send: async (message) => {
          assert.deepEqual(message.emailConfig, config);
          return { messageId: "msg-org" };
        },
      },
    );
  });
}

test("database configuration lookup errors are retryable without sending through environment SMTP", async () => {
  const retrying: unknown[] = [];
  let sent = false;
  await assert.rejects(
    processNotificationEmailJob(
      {
        organizationId: 7,
        recipientId: 12,
        recipientType: "user",
        email: "person@example.com",
        subject: "Verify your Parcelis email",
        body: "Verification link",
        outboxEventId: 42,
      },
      {
        rememberAccepted: async () => {},
        getEmailConfig: async () => {
          throw new Error("Database temporarily unavailable");
        },
        send: async () => {
          sent = true;
          return { messageId: "unexpected" };
        },
        markDeliveryRetrying: async (failure) => {
          retrying.push(failure);
        },
      },
    ),
    /Temporary email delivery failure/,
  );
  assert.equal(sent, false);
  assert.deepEqual(retrying, [{ outboxEventId: 42, error: "Temporary email delivery failure." }]);
});

test("a stale job skips SMTP when the delivery is already sent", async () => {
  const result = await processNotificationEmailJob(
    {
      organizationId: 7,
      recipientId: 12,
      recipientType: "user",
      email: "person@example.com",
      subject: "Verify your Parcelis email",
      body: "Verification link",
      outboxEventId: 42,
    },
    {
      markDeliverySending: async () => ({ status: "sent" }),
      rememberAccepted: async () => {},
      getEmailConfig: async () => assert.fail("Completed delivery must not load SMTP settings"),
      send: async () => assert.fail("Completed delivery must not send another email"),
      markDeliverySent: async () => assert.fail("Completed delivery must not be updated"),
    },
  );

  assert.deepEqual(result, { outboxEventId: 42, skipped: true });
});

test("a failed post-send database write recovers without sending twice", async () => {
  const original = {
    organizationId: 7,
    recipientId: 12,
    recipientType: "user",
    email: "person@example.com",
    subject: "Verify your Parcelis email",
    body: "Verification link",
    outboxEventId: 42,
  };
  let jobData: typeof original & { acceptedMessageId?: string } = original;
  let sends = 0;
  let writes = 0;
  const dependencies = {
    getEmailConfig: async () => undefined,
    send: async () => {
      sends++;
      return { messageId: "smtp-accepted-123" };
    },
    rememberAccepted: async (acceptedMessageId: string) => {
      jobData = { ...original, acceptedMessageId };
    },
    markDeliverySent: async ({ messageId }: { messageId: string; outboxEventId: number }) => {
      assert.equal(messageId, "smtp-accepted-123");
      writes++;
      if (writes === 1) throw new Error("database temporarily unavailable");
    },
  };

  await assert.rejects(processNotificationEmailJob(jobData, dependencies), /database temporarily unavailable/);
  assert.equal(jobData.acceptedMessageId, "smtp-accepted-123");
  assert.deepEqual(await processNotificationEmailJob(jobData, dependencies), {
    messageId: "smtp-accepted-123",
    outboxEventId: 42,
  });
  assert.equal(sends, 1);
  assert.equal(writes, 2);
});

test("a database acceptance checkpoint survives a missing Redis job", async () => {
  const payload = {
    organizationId: 7,
    recipientId: 12,
    recipientType: "user",
    email: "person@example.com",
    subject: "Verify your Parcelis email",
    body: "Verification link",
    outboxEventId: 42,
  };
  let providerMessageId: string | null = null;
  let sends = 0;
  let sentWrites = 0;
  const dependencies = {
    getEmailConfig: async () => undefined,
    send: async () => {
      sends++;
      return { messageId: "smtp-accepted-123" };
    },
    rememberAccepted: async () => {
      throw new Error("Redis unavailable");
    },
    rememberAcceptedDelivery: async ({ messageId }: { messageId: string; outboxEventId: number }) => {
      providerMessageId = messageId;
    },
    markDeliverySending: async () => ({ status: "sending", providerMessageId }),
    markDeliverySent: async () => {
      sentWrites++;
      if (sentWrites === 1) throw new Error("database temporarily unavailable");
    },
  };

  await assert.rejects(processNotificationEmailJob(payload, dependencies), (error: unknown) => {
    assert.ok(error instanceof AggregateError);
    assert.deepEqual(
      error.errors.map((cause: Error) => cause.message),
      ["Redis unavailable", "database temporarily unavailable"],
    );
    return true;
  });
  assert.equal(providerMessageId, "smtp-accepted-123");
  assert.deepEqual(await processNotificationEmailJob(payload, dependencies), {
    messageId: "smtp-accepted-123",
    outboxEventId: 42,
  });
  assert.equal(sends, 1);
});

test("a checkpoint failure still records an accepted email when the database is available", async () => {
  const result = await processNotificationEmailJob(
    {
      organizationId: 7,
      recipientId: 12,
      recipientType: "user",
      email: "person@example.com",
      subject: "Verify your Parcelis email",
      body: "Verification link",
      outboxEventId: 42,
    },
    {
      getEmailConfig: async () => undefined,
      send: async () => ({ messageId: "smtp-accepted-123" }),
      rememberAccepted: async () => {
        throw new Error("Redis temporarily unavailable");
      },
      markDeliverySent: async ({ messageId }) => {
        assert.equal(messageId, "smtp-accepted-123");
      },
    },
  );

  assert.deepEqual(result, { messageId: "smtp-accepted-123", outboxEventId: 42 });
});

for (const code of ["EAUTH", "ENOAUTH", "EENVELOPE"]) {
  test(`code-only ${code} errors fail without retrying`, async () => {
    const error = Object.assign(new Error("Permanent SMTP failure"), { code });
    let failed = false;
    await assert.rejects(
      processNotificationEmailJob(classificationPayload, {
        rememberAccepted: async () => {},
        getEmailConfig: async () => undefined,
        send: async () => {
          throw error;
        },
        markDeliveryFailed: async () => {
          failed = true;
        },
        markDeliveryRetrying: async () => assert.fail("Permanent errors must not be retried"),
      }),
      UnrecoverableError,
    );
    assert.equal(failed, true);
  });
}

test("SMTP 421 remains retryable even with a permanent error code", async () => {
  const error = Object.assign(new Error("SMTP temporarily unavailable"), { code: "EAUTH", responseCode: 421 });
  let retrying = false;
  await assert.rejects(
    processNotificationEmailJob(classificationPayload, {
      rememberAccepted: async () => {},
      getEmailConfig: async () => undefined,
      send: async () => {
        throw error;
      },
      markDeliveryRetrying: async () => {
        retrying = true;
      },
      markDeliveryFailed: async () => assert.fail("SMTP 421 must be retried"),
    }),
    (actual: unknown) =>
      actual instanceof Error &&
      !(actual instanceof UnrecoverableError) &&
      actual.message === "Temporary email delivery failure.",
  );
  assert.equal(retrying, true);
});

for (const [label, overrides] of [
  ["invalid security", { securityType: "invalid" }],
  ["missing credentials", { username: null }],
  ["unreadable credentials", { passwordCipher: "invalid-ciphertext" }],
] as const) {
  test(`saved SMTP ${label} fails immediately without sending`, async () => {
    const prisma = {
      organizationEmailSettings: {
        findUnique: async () => ({
          host: "smtp.example.com",
          port: 587,
          securityType: "starttls",
          fromEmail: "notices@example.com",
          fromName: null,
          requireSignIn: true,
          username: "smtp-user",
          passwordCipher: "invalid-ciphertext",
          ...overrides,
        }),
      },
    } as unknown as PrismaClient;
    let failed = false;
    await assert.rejects(
      processNotificationEmailJob(classificationPayload, {
        rememberAccepted: async () => {},
        getEmailConfig: (organizationId) => getOrganizationEmailConfig(prisma, organizationId),
        send: async () => assert.fail("Invalid settings must not send"),
        markDeliveryFailed: async () => {
          failed = true;
        },
        markDeliveryRetrying: async () => assert.fail("Invalid settings must not be retried"),
      }),
      UnrecoverableError,
    );
    assert.equal(failed, true);
  });
}

const classificationPayload = {
  organizationId: 7,
  recipientId: 12,
  recipientType: "user",
  email: "person@example.com",
  subject: "Notification",
  body: "Hello",
  outboxEventId: 42,
};

test("processNotificationEmailJob skips sending lease reminders when no longer eligible", async () => {
  const failed: Array<{ outboxEventId: number; error: string }> = [];
  const result = await processNotificationEmailJob(
    {
      organizationId: 7,
      recipientId: 2,
      recipientType: "organization_admin",
      email: "admin@oak.test",
      subject: "Upcoming lease start: Oak Manor · Unit 2B (2026-07-10)",
      body: "Lease #42 is scheduled to start.",
      outboxEventId: 88,
      template: {
        kind: "lease-admin-reminder",
        reminderKind: "start",
        propertyName: "Oak Manor",
        unitLabel: "2B",
        leaseId: 42,
        relevantDate: "2026-07-10",
        remindOn: "2026-07-03",
        leaseUrl: "https://app.parcelis.example/o/oak-mgmt/leases/42",
      },
    },
    {
      resolveReminderRecipient: async () => null,
      rememberAccepted: async () => {},
      getEmailConfig: async () => assert.fail("Ineligible reminder must not load SMTP settings"),
      send: async () => assert.fail("Ineligible reminder must not send email"),
      markDeliveryFailed: async (input) => {
        failed.push(input);
      },
    },
  );

  assert.deepEqual(result, { outboxEventId: 88, skipped: true });
  assert.deepEqual(failed, [{ outboxEventId: 88, error: "Lease reminder is no longer eligible." }]);
});

test("reminder verification failures record retrying and final failure without sending", async () => {
  for (const attemptsMade of [0, 2]) {
    const marks: string[] = [];
    await assert.rejects(
      processNotificationEmailJob(
        {
          ...classificationPayload,
          template: {
            kind: "lease-admin-reminder",
            reminderKind: "start",
            propertyName: "Oak",
            unitLabel: "2B",
            leaseId: 42,
            relevantDate: "2026-07-10",
            remindOn: "2026-07-03",
            leaseUrl: "https://example.test/leases/42",
          },
        },
        {
          rememberAccepted: async () => {},
          markDeliverySending: async () => {
            marks.push("sending");
          },
          resolveReminderRecipient: async () => {
            throw new Error("Database unavailable");
          },
          getEmailConfig: async () => assert.fail("Must not load SMTP settings"),
          send: async () => assert.fail("Must not send"),
          markDeliveryRetrying: async () => {
            marks.push("retrying");
          },
          markDeliveryFailed: async () => {
            marks.push("failed");
          },
        },
        { attemptsMade, attempts: 3 },
      ),
      /Temporary email delivery failure/,
    );
    assert.deepEqual(marks, ["sending", attemptsMade === 2 ? "failed" : "retrying"]);
  }
});

test("lease reminder uses shared action styling, fallback link and generic unit label", async () => {
  const { renderLeaseAdminReminderEmail } = await import("@parcelis/email");
  const { html, text } = await renderLeaseAdminReminderEmail({
    reminderKind: "start",
    propertyName: "Oak",
    unitLabel: "Unit",
    leaseId: 42,
    relevantDate: "2026-07-10",
    leaseUrl: "https://example.test/leases/42",
  });
  assert.doesNotMatch(text, /Unit Unit/);
  assert.match(text, /copy and paste this link/);
  assert.match(html, /parcelis-email-link/);
});

test("reminder sends to the current administrator address and retains accepted-delivery deduplication", async () => {
  const template = {
    kind: "lease-admin-reminder",
    reminderKind: "start",
    propertyName: "Oak",
    unitLabel: "2B",
    leaseId: 42,
    relevantDate: "2026-07-10",
    remindOn: "2026-07-03",
    leaseUrl: "https://example.test/leases/42",
  };
  const sent: string[] = [];
  const destinations: string[] = [];
  const payload = { ...classificationPayload, email: "former@example.test", template };
  const dependencies = {
    resolveReminderRecipient: async () => "current@example.test",
    markDeliveryDestination: async ({ destination }: { destination: string }) => {
      destinations.push(destination);
    },
    getEmailConfig: async () => undefined,
    send: async ({ to }: { to: string }) => {
      sent.push(to);
      return { messageId: "accepted" };
    },
    rememberAccepted: async () => {},
  };
  await processNotificationEmailJob(payload, dependencies);
  await processNotificationEmailJob(
    { ...payload, acceptedMessageId: "accepted" },
    {
      ...dependencies,
      resolveReminderRecipient: async () => assert.fail("Accepted delivery must not resolve or resend"),
    },
  );
  assert.deepEqual(sent, ["current@example.test"]);
  assert.deepEqual(destinations, ["current@example.test"]);
});

test("queued v1 reference and inline reminder jobs survive upgrade without a persisted remindOn", async () => {
  const { processQueuedNotificationEmail } = await import("../processors/notification-email.processor.js");
  const { getNotificationEmailJobReference } = await import("@parcelis/jobs");
  for (const inline of [false, true]) {
    const event = {
      id: 42,
      organizationId: 7,
      createdAt: new Date("2026-07-03Z"),
      idempotencyKey: "lease-reminder:42:start:2026-07-10:2026-07-03:user:12",
      payload: {
        ...classificationPayload,
        template: {
          kind: "lease-admin-reminder",
          reminderKind: "start",
          propertyName: "Oak",
          unitLabel: "2B",
          leaseId: 42,
          relevantDate: "2026-07-10",
          leaseUrl: "https://example.test/leases/42",
        },
      },
    };
    const { outboxEventId: _id, ...stored } = event.payload;
    const persisted = { ...event, payload: stored };
    const marks: string[] = [];
    const prisma = {
      outboxEvent: { findFirst: async () => persisted },
      notificationDelivery: {
        updateMany: async ({ data }: { data: { status: string } }) => {
          marks.push(data.status);
          return { count: 1 };
        },
        findUniqueOrThrow: async () => ({ status: "sending", providerMessageId: "accepted-before-upgrade" }),
      },
    } as unknown as PrismaClient;
    const job = {
      data: inline
        ? { ...event.payload, acceptedMessageId: "accepted-before-upgrade" }
        : getNotificationEmailJobReference(event),
      updateData: async () => {},
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as unknown as import("bullmq").Job;
    const result = await processQueuedNotificationEmail(prisma, job);
    assert.equal(result.messageId, "accepted-before-upgrade");
    assert.deepEqual(marks, ["sending", "sent"]);
  }
});

test("invalid persisted reminder schedules fail permanently and leave recovery's queued state", async () => {
  const { processQueuedNotificationEmail } = await import("../processors/notification-email.processor.js");
  const event = {
    id: 42,
    organizationId: 7,
    createdAt: new Date("2026-07-03Z"),
    idempotencyKey: "invalid-reminder-key",
    payload: {
      organizationId: 7,
      recipientId: 12,
      recipientType: "organization_admin",
      email: "admin@example.test",
      subject: "Reminder",
      body: "Reminder",
      template: {
        kind: "lease-admin-reminder",
        reminderKind: "start",
        propertyName: "Oak",
        unitLabel: "2B",
        leaseId: 42,
        relevantDate: "2026-07-10",
        leaseUrl: "https://example.test/leases/42",
      },
    },
  };
  const updates: unknown[] = [];
  const prisma = {
    outboxEvent: { findFirst: async () => event },
    notificationDelivery: {
      updateMany: async (args: unknown) => {
        updates.push(args);
        return { count: 1 };
      },
      findUniqueOrThrow: async () => ({ status: "failed" }),
    },
  } as unknown as PrismaClient;
  const job = {
    data: { organizationId: 7, outboxEventId: 42, outboxEventCreatedAt: event.createdAt.toISOString() },
    opts: { attempts: 3 },
    attemptsMade: 0,
  } as unknown as import("bullmq").Job;
  await assert.rejects(processQueuedNotificationEmail(prisma, job), UnrecoverableError);
  assert.equal(updates.length, 1);
  const update = updates[0] as { where: { outboxEventId: number }; data: { status: string; lastError: string } };
  assert.equal(update.where.outboxEventId, 42);
  assert.equal(update.data.status, "failed");
  assert.equal(update.data.lastError, "Invalid lease reminder schedule.");
});

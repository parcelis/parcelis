import { z } from "zod";

// Name of the notification email job.
export const notificationEmailJobName = "notification.email.v1";

// Schema for the recipient type and notification delay.
const recipientTypeSchema = z.string().min(1).max(100);
const notificationDelayMsSchema = z.number().int().nonnegative().optional();
const notificationEmailTemplateSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("account-verification"), url: z.url() }).strict(),
  z.object({ kind: z.literal("password-reset"), url: z.url() }).strict(),
  z.object({ kind: z.literal("email-change-verification"), url: z.url() }).strict(),
  z.object({ kind: z.literal("email-change-notice") }).strict(),
  z
    .object({
      kind: z.literal("lease-admin-reminder"),
      reminderKind: z.enum(["start", "expiration"]),
      propertyName: z.string().min(1),
      unitLabel: z.string().min(1),
      leaseId: z.number().int().positive(),
      relevantDate: z.iso.date(),
      remindOn: z.iso.date().optional(),
      leaseUrl: z.url(),
    })
    .strict(),
  z.object({ kind: z.literal("password-change-notice") }).strict(),
]);

// Schema for the notification email job.
export const notificationEmailJobSchema = z
  .object({
    organizationId: z.number().int().positive(),
    recipientId: z.number().int().positive(),
    recipientType: recipientTypeSchema,
    email: z.email(),
    subject: z.string().min(1).max(300),
    body: z.string().min(1).max(50_000),
    template: notificationEmailTemplateSchema.optional(),
  })
  .strict();

// Schema for the notification email job when dispatched from the outbox.
export const notificationEmailOutboxJobSchema = notificationEmailJobSchema
  .extend({ outboxEventId: z.number().int().positive() })
  .strict();

export const notificationEmailDeliveryJobSchema = notificationEmailOutboxJobSchema
  .extend({ acceptedMessageId: z.string().min(1).optional() })
  .strict();

export const notificationEmailReferenceJobSchema = notificationEmailOutboxJobSchema
  .pick({ organizationId: true, outboxEventId: true })
  .extend({
    outboxEventCreatedAt: z.iso.datetime({ offset: true }).transform((timestamp) => new Date(timestamp).toISOString()),
  })
  .strict();

export const notificationEmailReferenceDeliveryJobSchema = notificationEmailReferenceJobSchema.extend({
  acceptedMessageId: notificationEmailDeliveryJobSchema.shape.acceptedMessageId,
});

export type NotificationEmailReferenceJob = z.infer<typeof notificationEmailReferenceJobSchema>;

export function getNotificationEmailJobReference(event: { id: number; organizationId: number; createdAt: Date }) {
  return {
    organizationId: event.organizationId,
    outboxEventId: event.id,
    outboxEventCreatedAt: event.createdAt.toISOString(),
  };
}

// Type for the notification email job.
export type NotificationEmailJob = z.infer<typeof notificationEmailJobSchema>;

// Type for the notification email job dispatched from the outbox.
export type NotificationEmailOutboxJob = z.infer<typeof notificationEmailOutboxJobSchema>;

export function resolveLeaseReminderEmailSchedule(
  payload: NotificationEmailJob,
  idempotencyKey: string,
): NotificationEmailJob {
  const template = payload.template;
  if (template?.kind !== "lease-admin-reminder" || template.remindOn) return payload;
  const prefix = `lease-reminder:${template.leaseId}:${template.reminderKind}:${template.relevantDate}:`;
  const suffix = `:user:${payload.recipientId}`;
  if (!idempotencyKey.startsWith(prefix) || !idempotencyKey.endsWith(suffix)) {
    throw new Error("Lease reminder schedule is missing or invalid.");
  }
  const remindOn = z.iso.date().parse(idempotencyKey.slice(prefix.length, -suffix.length));
  return { ...payload, template: { ...template, remindOn } };
}

// Type for the input to the notification email job.
export type NotificationEmailJobInput = NotificationEmailJob & {
  delayMs?: number;
};

// Type for the input to the notification email job dispatched from the outbox.
export type NotificationEmailOutboxJobInput = NotificationEmailReferenceJob & {
  delayMs?: number;
};

// Type for the notification queue.
// Type for the collection of notification queues.
export type NotificationQueue = {
  add: (name: string, data: unknown, opts?: unknown) => Promise<unknown>;
};

// Factory function for creating notification job handlers.
export type NotificationQueues = {
  accountNotifications: NotificationQueue;
};

// Creates an object with methods for enqueuing notification jobs.
export function createNotificationJobs(queues: NotificationQueues) {
  return {
    async sendEmail(input: NotificationEmailOutboxJobInput) {
      const { delayMs, ...jobData } = input;
      const parsed = notificationEmailReferenceJobSchema.parse(jobData);
      const normalizedDelayMs = notificationDelayMsSchema.parse(delayMs);
      const opts = typeof normalizedDelayMs === "number" ? { delay: normalizedDelayMs } : undefined;

      return queues.accountNotifications.add(notificationEmailJobName, parsed, opts);
    },
  };
}

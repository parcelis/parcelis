import { z } from "zod";
import { webhookDeliveryOutboxType, webhookDeliveryReferenceSchema, webhookDeliveryVersion } from "@parcelis/schemas";
import {
  notificationEmailJobName,
  notificationEmailJobSchema,
  notificationEmailReferenceJobSchema,
} from "./notification-jobs.js";
import { queueNames } from "./queue-names.js";

const idSchema = z.number().int().positive();

export const outboxEventTypes = {
  leaseActivation: "lease.activate",
  leaseExpiration: "lease.expire",
  leaseReminder: "lease.remind",
  leaseRentExtension: "lease.rent.extend",
  notificationEmail: "notification.email",
  webhookDelivery: webhookDeliveryOutboxType,
} as const;

export const webhookDeliveryJobName = `webhook.deliver.v${webhookDeliveryVersion}`;
export const webhookDeliveryJobSchema = webhookDeliveryReferenceSchema.extend({ outboxEventId: idSchema }).strict();

export function getWebhookJobId(attemptId: string) {
  return `webhook-attempt-${attemptId}`;
}

export const leaseActivationOutboxPayloadSchema = z
  .object({
    organizationId: idSchema,
    leaseId: idSchema,
    activateAt: z.iso.datetime().optional(),
  })
  .strict();
export type LeaseActivationOutboxPayload = z.infer<typeof leaseActivationOutboxPayloadSchema>;

export const leaseActivationJobName = "lease.activate.v1";
export const leaseReconciliationJobName = "lease.reconcile.v1";
export const leaseRentReconciliationJobName = "lease.rent.reconcile.v1";
export const leaseRentExtensionJobName = "lease.rent.extend.v1";
export const leaseActivationJobSchema = leaseActivationOutboxPayloadSchema.extend({ outboxEventId: idSchema }).strict();
export type LeaseActivationJob = z.infer<typeof leaseActivationJobSchema>;

export const leaseExpirationOutboxPayloadSchema = leaseActivationOutboxPayloadSchema.pick({
  organizationId: true,
  leaseId: true,
});
export const leaseExpirationJobName = "lease.expire.v1";
export const leaseExpirationJobSchema = leaseExpirationOutboxPayloadSchema.extend({ outboxEventId: idSchema }).strict();
export const leaseRentExtensionJobSchema = leaseExpirationOutboxPayloadSchema
  .extend({ outboxEventId: idSchema })
  .strict();

export const leaseReminderOutboxPayloadSchema = z
  .object({
    organizationId: idSchema,
    leaseId: idSchema,
    kind: z.enum(["start", "expiration"]),
    targetDate: z.iso.date(),
    remindOn: z.iso.date(),
  })
  .strict();
export type LeaseReminderOutboxPayload = z.infer<typeof leaseReminderOutboxPayloadSchema>;
export const leaseReminderJobName = "lease.remind.v1";
export const leaseReminderJobSchema = leaseReminderOutboxPayloadSchema.extend({ outboxEventId: idSchema }).strict();
export type LeaseReminderJob = z.infer<typeof leaseReminderJobSchema>;

export const notificationEmailOutboxPayloadSchema = notificationEmailJobSchema;
export type NotificationEmailOutboxPayload = z.infer<typeof notificationEmailOutboxPayloadSchema>;

const outboxEventContracts = {
  [outboxEventTypes.leaseActivation]: {
    schemaVersion: 1,
    queueName: queueNames.leasingNotifications,
    jobName: leaseActivationJobName,
    payloadSchema: leaseActivationOutboxPayloadSchema,
    jobSchema: leaseActivationJobSchema,
  },
  [outboxEventTypes.leaseExpiration]: {
    schemaVersion: 1,
    queueName: queueNames.leasingNotifications,
    jobName: leaseExpirationJobName,
    payloadSchema: leaseExpirationOutboxPayloadSchema,
    jobSchema: leaseExpirationJobSchema,
  },
  [outboxEventTypes.leaseReminder]: {
    schemaVersion: 1,
    queueName: queueNames.leasingNotifications,
    jobName: leaseReminderJobName,
    payloadSchema: leaseReminderOutboxPayloadSchema,
    jobSchema: leaseReminderJobSchema,
  },
  [outboxEventTypes.leaseRentExtension]: {
    schemaVersion: 1,
    queueName: queueNames.leasingNotifications,
    jobName: leaseRentExtensionJobName,
    payloadSchema: leaseExpirationOutboxPayloadSchema,
    jobSchema: leaseRentExtensionJobSchema,
  },
  [outboxEventTypes.notificationEmail]: {
    schemaVersion: 1,
    queueName: queueNames.accountNotifications,
    jobName: notificationEmailJobName,
    payloadSchema: notificationEmailOutboxPayloadSchema,
    jobSchema: notificationEmailReferenceJobSchema,
  },
  [outboxEventTypes.webhookDelivery]: {
    schemaVersion: webhookDeliveryVersion,
    queueName: queueNames.webhooks,
    jobName: webhookDeliveryJobName,
    payloadSchema: webhookDeliveryReferenceSchema,
    jobSchema: webhookDeliveryJobSchema,
  },
} as const;

type OutboxEventType = keyof typeof outboxEventContracts;

export function getOutboxEventContract(eventType: string, schemaVersion: number) {
  const contract = outboxEventContracts[eventType as OutboxEventType];

  if (!contract || contract.schemaVersion !== schemaVersion) {
    throw new Error(`Unsupported outbox event: ${eventType} v${schemaVersion}.`);
  }

  return contract;
}

export function parseOutboxEventPayload(eventType: string, schemaVersion: number, payload: unknown) {
  return getOutboxEventContract(eventType, schemaVersion).payloadSchema.parse(payload);
}

export function getOutboxEventJobId(outboxEventId: number) {
  return `outbox-event-${outboxEventId}`;
}

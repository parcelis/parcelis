import { ActionEmail, ActionEmailText } from "../components/action-email.js";

export type LeaseAdminReminderEmailProps = {
  reminderKind: "start" | "expiration";
  propertyName: string;
  unitLabel: string;
  leaseId: number;
  relevantDate: string;
  leaseUrl: string;
};

export function LeaseAdminReminderEmail({
  reminderKind,
  propertyName,
  unitLabel,
  leaseId,
  relevantDate,
  leaseUrl,
}: LeaseAdminReminderEmailProps) {
  const isStart = reminderKind === "start";
  const heading = isStart ? "Upcoming lease start" : "Upcoming lease expiration";
  const summary = isStart
    ? `Lease #${leaseId} for ${propertyName} (${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`}) is scheduled to start on ${relevantDate}.`
    : `Lease #${leaseId} for ${propertyName} (${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`}) is scheduled to expire on ${relevantDate}.`;

  return (
    <ActionEmail
      actionLabel="Review lease"
      heading={heading}
      url={leaseUrl}
      preview={`${heading}: ${propertyName} · ${unitLabel === "Unit" ? unitLabel : `Unit ${unitLabel}`}`}
    >
      <ActionEmailText>{summary}</ActionEmailText>
      <ActionEmailText>
        <strong>Property:</strong> {propertyName}
        <br />
        <strong>Unit:</strong> {unitLabel}
        <br />
        <strong>Lease:</strong> #{leaseId}
        <br />
        <strong>{isStart ? "Start date" : "Expiration date"}:</strong> {relevantDate}
      </ActionEmailText>
    </ActionEmail>
  );
}

LeaseAdminReminderEmail.PreviewProps = {
  reminderKind: "start",
  propertyName: "Oak Manor",
  unitLabel: "2B",
  leaseId: 42,
  relevantDate: "2026-07-10",
  leaseUrl: "https://example.test/o/demo/leases/42",
} satisfies LeaseAdminReminderEmailProps;

export default LeaseAdminReminderEmail;

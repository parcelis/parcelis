import { Button, Heading, Text } from "react-email";
import { EmailLayout } from "../components/email-layout.js";
import { emailColors } from "../styles.js";

const headingStyle = {
  color: emailColors.charcoal,
  fontSize: "24px",
  fontWeight: "700",
  lineHeight: "32px",
  margin: "0 0 20px",
};

const textStyle = {
  color: emailColors.charcoal,
  fontSize: "16px",
  lineHeight: "24px",
  margin: "16px 0",
};

const buttonStyle = {
  backgroundColor: emailColors.green,
  borderRadius: "6px",
  color: emailColors.charcoal,
  display: "inline-block",
  fontSize: "14px",
  fontWeight: "600",
  padding: "12px 20px",
  textDecoration: "none",
};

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
    ? `Lease #${leaseId} for ${propertyName} (Unit ${unitLabel}) is scheduled to start on ${relevantDate}.`
    : `Lease #${leaseId} for ${propertyName} (Unit ${unitLabel}) is scheduled to expire on ${relevantDate}.`;

  return (
    <EmailLayout preview={`${heading}: ${propertyName} · Unit ${unitLabel}`}>
      <Heading as="h1" className="parcelis-email-heading" style={headingStyle}>
        {heading}
      </Heading>
      <Text className="parcelis-email-text" style={textStyle}>
        {summary}
      </Text>
      <Text className="parcelis-email-text" style={textStyle}>
        <strong>Property:</strong> {propertyName}
        <br />
        <strong>Unit:</strong> {unitLabel}
        <br />
        <strong>Lease:</strong> #{leaseId}
        <br />
        <strong>{isStart ? "Start date" : "Expiration date"}:</strong> {relevantDate}
      </Text>
      <Button href={leaseUrl} style={buttonStyle}>
        Review lease
      </Button>
    </EmailLayout>
  );
}

export default LeaseAdminReminderEmail;

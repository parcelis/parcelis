import { Fragment } from "react";
import { Heading, Text } from "react-email";
import { EmailLayout } from "../components/email-layout.js";
import { emailColors } from "../styles.js";

export type BugReportEmailProps = {
  description: string;
  pageUrl?: string;
  browserVersion?: string;
  appVersion?: string;
};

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
  margin: "20px 0",
  overflowWrap: "anywhere" as const,
  wordBreak: "break-word" as const,
};

export const PreviewProps = {
  description:
    "The Save button does not respond after editing a unit.\n\nSteps to reproduce:\n1. Open a unit.\n2. Change its name.\n3. Select Save.\n\nExpected: the updated name is saved.\nActual: the form remains open.",
  pageUrl: "https://example.test/o/demo/properties/1/units/2",
  browserVersion: "Example Browser 130.0",
  appVersion: "0.4.1",
} satisfies BugReportEmailProps;

export function BugReportEmail({ description, pageUrl, browserVersion, appVersion }: BugReportEmailProps) {
  return (
    <EmailLayout preview="A private problem report for Parcelis support">
      <Heading as="h1" className="parcelis-email-heading" style={headingStyle}>
        Parcelis bug report
      </Heading>
      <Text
        className="parcelis-email-text parcelis-bug-report-description"
        style={{ ...textStyle, whiteSpace: "pre-wrap" }}
      >
        {description.split(/\r\n|\r|\n/).map((line, index) => (
          <Fragment key={index}>
            {index > 0 ? <br /> : null}
            {line}
          </Fragment>
        ))}
      </Text>
      {(
        [
          ["Page", pageUrl],
          ["Browser", browserVersion],
          ["App version", appVersion],
        ] as const
      ).map(([label, value]) =>
        value ? (
          <Text key={label} className="parcelis-email-text" style={textStyle}>
            <strong>{`${label}:`}</strong>
            <br />
            {value}
          </Text>
        ) : null,
      )}
    </EmailLayout>
  );
}

BugReportEmail.PreviewProps = PreviewProps;

export default BugReportEmail;

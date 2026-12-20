import { Heading, Text } from "react-email";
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
  margin: "20px 0",
};

type AccountSecurityNoticeEmailProps = {
  change: "email" | "password";
};

export const PreviewProps = { change: "password" } satisfies AccountSecurityNoticeEmailProps;

export function AccountSecurityNoticeEmail({ change }: AccountSecurityNoticeEmailProps) {
  const accountDetail = change === "email" ? "sign-in email" : "password";
  return (
    <EmailLayout preview={`Your Parcelis ${accountDetail} changed`}>
      <Heading as="h1" className="parcelis-email-heading" style={headingStyle}>
        {`Your ${accountDetail} changed`}
      </Heading>
      <Text className="parcelis-email-text" style={textStyle}>
        {`Your Parcelis ${accountDetail} was changed successfully.`}
      </Text>
      <Text className="parcelis-email-text" style={textStyle}>
        {change === "email"
          ? "If you did not make this change, contact your Parcelis administrator."
          : "If you did not make this change, open your usual Parcelis sign-in page and select Forgot your password? Contact your Parcelis administrator if you need help securing your account."}
      </Text>
    </EmailLayout>
  );
}

export default AccountSecurityNoticeEmail;

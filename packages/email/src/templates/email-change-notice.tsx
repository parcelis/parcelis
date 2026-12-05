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

export function EmailChangeNoticeEmail() {
  return (
    <EmailLayout preview="Your Parcelis sign-in email changed">
      <Heading as="h1" className="parcelis-email-heading" style={headingStyle}>
        Your sign-in email changed
      </Heading>
      <Text className="parcelis-email-text" style={textStyle}>
        Your Parcelis sign-in email was changed successfully.
      </Text>
      <Text className="parcelis-email-text" style={textStyle}>
        If you did not make this change, contact your Parcelis administrator.
      </Text>
    </EmailLayout>
  );
}

export default EmailChangeNoticeEmail;

import { ActionEmail, ActionEmailText } from "../components/action-email.js";

export type AccountVerificationEmailProps = {
  verificationUrl: string;
  emailChange?: boolean;
};

export const PreviewProps = {
  verificationUrl: "http://localhost:30000/login?mode=verify#token=preview-token",
} satisfies AccountVerificationEmailProps;

export function AccountVerificationEmail({ verificationUrl, emailChange }: AccountVerificationEmailProps) {
  if (emailChange) {
    return (
      <ActionEmail
        actionLabel="Confirm email change"
        heading="Confirm your new sign-in email"
        preview="Confirm your Parcelis email change"
        url={verificationUrl}
      >
        <ActionEmailText>
          Open the link while signed in with your current address to confirm your new address.
        </ActionEmailText>
        <ActionEmailText>
          This link expires in 24 hours. If you did not request this change, you can ignore this email.
        </ActionEmailText>
      </ActionEmail>
    );
  }

  return (
    <ActionEmail
      actionLabel="Verify email"
      heading="Verify your email"
      preview="Verify your Parcelis email"
      url={verificationUrl}
    >
      <ActionEmailText>Confirm your email address to activate your Parcelis account.</ActionEmailText>
      <ActionEmailText>
        This link expires in 24 hours. If you did not create this account, you can safely ignore this email.
      </ActionEmailText>
    </ActionEmail>
  );
}

export default AccountVerificationEmail;

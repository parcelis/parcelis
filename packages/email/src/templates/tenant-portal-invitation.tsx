import { ActionEmail, ActionEmailText } from "../components/action-email.js";

type TenantPortalInvitationEmailProps = {
  url: string;
  organizationName: string;
};

export const PreviewProps = {
  url: "http://localhost:30000/portal/invite#token=preview-token",
  organizationName: "Example Properties",
} satisfies TenantPortalInvitationEmailProps;

export function TenantPortalInvitationEmail({ url, organizationName }: TenantPortalInvitationEmailProps) {
  return (
    <ActionEmail
      actionLabel="Accept invitation"
      heading="You’re invited to the tenant portal"
      preview="Accept your Parcelis tenant portal invitation"
      url={url}
    >
      <ActionEmailText>{organizationName} invited you to access your tenant profile in Parcelis.</ActionEmailText>
      <ActionEmailText>
        Open the invitation to set a password or sign in with your existing tenant portal account. The link expires in
        24 hours.
      </ActionEmailText>
      <ActionEmailText>If you weren’t expecting this invitation, you can ignore this email.</ActionEmailText>
    </ActionEmail>
  );
}

export default TenantPortalInvitationEmail;

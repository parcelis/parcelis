import { render, toPlainText } from "react-email";
import { TenantPortalInvitationEmail } from "./templates/tenant-portal-invitation.js";

export async function renderTenantPortalInvitationEmail(url: string, organizationName: string) {
  const html = await render(<TenantPortalInvitationEmail url={url} organizationName={organizationName} />);
  return { html, text: toPlainText(html) };
}

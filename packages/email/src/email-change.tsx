import { render, toPlainText } from "react-email";
import { AccountVerificationEmail } from "./templates/account-verification.js";
import { AccountSecurityNoticeEmail } from "./templates/account-security-notice.js";

export async function renderEmailChangeVerificationEmail(verificationUrl: string) {
  const html = await render(<AccountVerificationEmail verificationUrl={verificationUrl} emailChange />);
  return { html, text: toPlainText(html) };
}

export async function renderEmailChangeNoticeEmail() {
  const html = await render(<AccountSecurityNoticeEmail change="email" />);
  return { html, text: toPlainText(html) };
}

export async function renderPasswordChangeNoticeEmail() {
  const html = await render(<AccountSecurityNoticeEmail change="password" />);
  return { html, text: toPlainText(html) };
}

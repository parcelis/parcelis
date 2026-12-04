import { render, toPlainText } from "react-email";
import { AccountVerificationEmail } from "./templates/account-verification.js";
import { EmailChangeNoticeEmail } from "./templates/email-change-notice.js";

export async function renderEmailChangeVerificationEmail(verificationUrl: string) {
  const html = await render(<AccountVerificationEmail verificationUrl={verificationUrl} emailChange />);
  return { html, text: toPlainText(html) };
}

export async function renderEmailChangeNoticeEmail() {
  const html = await render(<EmailChangeNoticeEmail />);
  return { html, text: toPlainText(html) };
}

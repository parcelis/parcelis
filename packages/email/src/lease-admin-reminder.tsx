import { render, toPlainText } from "react-email";
import {
  LeaseAdminReminderEmail,
  type LeaseAdminReminderEmailProps,
} from "./templates/lease-admin-reminder.js";

export type { LeaseAdminReminderEmailProps };

export async function renderLeaseAdminReminderEmail(props: LeaseAdminReminderEmailProps) {
  const html = await render(<LeaseAdminReminderEmail {...props} />);
  return { html, text: toPlainText(html) };
}

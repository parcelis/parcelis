import { render, toPlainText } from "react-email";
import { BugReportEmail, type BugReportEmailProps } from "./templates/bug-report.js";

export type { BugReportEmailProps } from "./templates/bug-report.js";

export async function renderBugReportEmail(input: BugReportEmailProps) {
  const html = await render(<BugReportEmail {...input} />);
  const text = toPlainText(html, {
    wordwrap: false,
    selectors: [
      { selector: "h1", options: { uppercase: false } },
      { selector: "p.parcelis-bug-report-description", format: "pre" },
    ],
  });
  return { html, text };
}

# GitHub-first bug investigation

This is an opt-in maintainer pilot; no Render service or database is used. Standard GitHub
hosted Linux runners on this public repository are free under GitHub's current pricing.
The default provider sends one bounded request to Groq's `openai/gpt-oss-120b`. Add a key
from a Groq project on the Free plan as the `GROQ_API_KEY` repository Actions secret. Check
the project's plan before adding the key. The workflow does not switch providers automatically.
To use signed-out OpenCode 2.6.7 and `opencode/mimo-v2.6-flash-free`, set the repository
Actions variable `PARCELIS_BUG_REPRO_PROVIDER=opencode`.

## Activation

1. Confirm that the Bug Reproduction workflow is on the default branch.
2. In Settings > Secrets and variables > Actions > Variables, create
   `PARCELIS_BUG_REPRO_ENABLED=true` after approval. Leave `PARCELIS_BUG_REPRO_AUTO_BUGS` unset.
3. Create the `bug-repro:requested` label (or use a manual Actions dispatch on a selected test issue;
   it creates the labels). Only maintainers with issue-label permissions should queue reports.
   Review the report for private details before queuing: public issue text and public source
   are sent to the free inference provider. Attachments and comments are not sent.
4. Add `bug-repro:requested` to an open issue labeled `bug`. The workflow removes the request label
   when accepting it. A subsequent request or dispatch is an explicit retry.
5. Only after the pilot is proven, optionally set `PARCELIS_BUG_REPRO_AUTO_BUGS=true` to investigate
   new issues labeled `bug`, including reports from outside contributors, and issues labeled `bug` later. Public auto-triage risks spam and rate
   limiting; keep manual approval for sensitive or untrusted reports.
6. To stop intake, set `PARCELIS_BUG_REPRO_ENABLED=false`. Cancel active runs individually if needed.

## GitHub App identity

Set the Actions variable `PARCELIS_BUG_REPRO_USE_APP=true` to use a GitHub App for
issue intake, labels and comments. Set `ASSIGNMENT_APP_ID` to the app ID and store its
private key in the `ASSIGNMENT_APP_PRIVATE_KEY` Actions secret. Install the app on the
repository with Issues read and write permission. Parcelis can reuse its existing Parcelis Bot
credentials. Each repository can configure its own app through these settings.

When the switch is unset, the workflow uses the default GitHub Actions identity. Comments
are updated only when authored by the active identity, so switching identities creates a new
status comment on an issue previously reported by another bot.

## Status and evidence

`bug-repro:running` indicates accepted work; the workflow serializes runs per issue and ignores
automatic duplicates if a bug reproduction status already exists. `bug-repro:skip` opts an issue out.
`bug-repro:reproduced` means a proposed expected assertion failed and a positive symptom assertion
passed. An eligible open issue is also marked `ready for development` and `needs triage` is removed.
`bug-repro:not-reproduced` means the opposite
in the tested scenario. `bug-repro:inconclusive` means actions or evidence could not distinguish
the states. `bug-repro:needs-info` means no reliable plan could be produced. `bug-repro:error` means
infrastructure/model failure. `bug-repro:rate-limited` means the chosen provider throttled inference
and a maintainer can request a retry later. A canceled run may retain running status; explicitly retry.
The original issue receives a bounded, fixed-template comment with the commit and run URL.
Artifacts expire in three days; these are public-repo artifacts and must contain only synthetic
local data. Do not put tenant data, tokens, or private screenshots in public issues.

The Groq planner receives only its API key and sends selected excerpts from a tracked public
source snapshot in a single request. The OpenCode option uses that snapshot with read-only
agent permissions and no provider credentials. The model
returns a strict bounded JSON plan; it never produces executable code. Only specific local
browser navigation, exact accessible locators, native dropdown selection by exact option label,
keyboard operations and assertions are allowed.
Browser external requests, WebSockets, service workers and downloads are blocked. No worker
or configured SMTP service is started. The database, object store and Redis are ephemeral
local services. The write-token jobs never execute model output. The app may still attempt
outbound calls; do not use this pilot for external-service, payment, email or webhook bugs.

## Diagnosing a run

Start with the Actions job summary for the outcome and browser execution status. For
`needs-info`, the planner can identify missing steps, unclear controls, missing fixtures,
unclear expected behavior or symptoms, or an unsupported action. An unspecified reason
means the planner supplied none. No browser ran for that issue.

Search the job log for `[bug-repro]`. Match the step number to the plan artifact and compare
the expected and observed assertion results. For #825, check the landlord control first,
then the tenant phase and the HTTP and procedure statuses. A push can run both a fixed
smoke test and a generated probe.

## Regression support

Download the validated `bug-repro-plan.json` from the issue's Actions run. Review the steps, locators,
synthetic data and assertions; convert them to a normal Playwright test under `tests/e2e`
using the existing authenticated fixture if needed. The standard regression assertion should
check the expected behavior, not the observed bug. Replay a reviewed plan on a disposable local
development stack (never a customer/demo service) with the app at localhost:30000:

For an authenticated plan, first export `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD` from
your local `.env` into the shell that runs Playwright. Use the same values that seeded the
disposable stack. The replay config does not load `.env`.

```sh
PARCELIS_BUG_REPRO_PLAN=/absolute/path/to/bug-repro-plan.json \
PARCELIS_BUG_REPRO_RESULT=/tmp/bug-repro-result.json \
pnpm exec playwright test --config playwright.bug-repro.config.ts
```

The replay exits nonzero unless expected behavior passes and reported symptom is absent.
No regression PR or code fix is opened automatically. Run `node --test scripts/bug-repro/*.test.mjs`
for plan validation tests. Pushes to main probe the configured provider with a synthetic
report and replay both a fixed password reset plan and any validated probe plan in Playwright.
Issue #825 uses the checked-in Playwright diagnostic in place of generated steps. A successful
landlord submission must precede a tenant HTTP 500 with the drawer still open to confirm the bug.
The run uploads Playwright evidence and a result file. Run the diagnostic locally with
`PARCELIS_BUG_REPRO_ISSUE_825=1` on a disposable seeded stack. A missing Groq secret or provider
rate limit is a warning on smoke runs. Rerun the smoke investigation job after adding the secret.
Run the issue pilot after activation to verify GitHub intake and reporting.

Review public reports before requesting reproduction. Link and email removal does not scrub all
sensitive data. Security reports are out of scope for this workflow.

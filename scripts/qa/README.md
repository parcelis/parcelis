# GitHub-first bug investigation

This is an opt-in maintainer pilot; no Render service or database is used. Standard GitHub
hosted Linux runners on this public repository are free under GitHub's current pricing.
OpenCode is pinned to 2.6.7; the exact signed-out model is
`opencode/deepseek-v4.1-flash-free`. No keys or paid fallback. Free models may be withdrawn.

## Activation

1. Review and merge the QA branch separately (do not enable on the branch).
2. In Settings > Secrets and variables > Actions > Variables, create
   `PARCELIS_QA_ENABLED=true` after approval. Leave `PARCELIS_QA_AUTO_BUGS` unset.
3. Create the `qa:requested` label (or use a manual Actions dispatch on a selected test issue;
   it creates the labels). Only maintainers with issue-label permissions should queue reports.
   Review the report for private details before queuing: public issue text and public source
   are sent to the free inference provider. Attachments and comments are not sent.
4. Add `qa:requested` to an open issue labeled `bug`. The workflow removes the request label
   when accepting it. A subsequent request or dispatch is an explicit retry.
5. Only after the pilot is proven, optionally set `PARCELIS_QA_AUTO_BUGS=true` to investigate
   all new bug issues or newly applied bug labels. Public auto-triage risks spam and rate
   limiting; keep manual approval for sensitive or untrusted reports.
6. To stop intake, set `PARCELIS_QA_ENABLED=false`. Cancel active runs individually if needed.

## Status and evidence

`qa:running` indicates accepted work; the workflow serializes runs per issue and ignores
automatic duplicates if a QA status already exists. `qa:skip` opts an issue out.
`qa:reproduced` means a proposed expected assertion failed and a positive symptom assertion
passed; it is a candidate, not a human confirmation. `qa:not-reproduced` means the opposite
in the tested scenario. `qa:inconclusive` means actions or evidence could not distinguish
the states. `qa:needs-info` means no reliable plan could be produced. `qa:error` means
infrastructure/model failure. `qa:rate-limited` means free OpenCode inference was throttled
and a maintainer can request a retry later. A canceled run may retain running status; explicitly retry.
The original issue receives a bounded, fixed-template comment with the commit and run URL.
Artifacts expire in three days; these are public-repo artifacts and must contain only synthetic
local data. Do not put tenant data, tokens, or private screenshots in public issues.

The inference job receives no repository/cloud credentials in its process environment and
uses a separate tracked-public-source snapshot with read-only agent permissions. The model
returns a strict bounded JSON plan; it never produces executable code. Only specific local
browser navigation, exact accessible locators, keyboard operations and assertions are allowed.
Browser external requests, WebSockets, service workers and downloads are blocked. No worker
or configured SMTP service is started. The database, object store and Redis are ephemeral
local services. The write-token jobs never execute model output. The app may still attempt
outbound calls; do not use this pilot for external-service, payment, email or webhook bugs.

## Regression support

Download the validated `qa-plan.json` from the issue's Actions run. Review the steps, locators,
synthetic data and assertions; convert them to a normal Playwright test under `tests/e2e`
using the existing authenticated fixture if needed. The standard regression assertion should
check the expected behavior, not the observed bug. Replay a reviewed plan on a disposable local
development stack (never a customer/demo service) with the app at localhost:30000:

```sh
PARCELIS_QA_PLAN=/absolute/path/to/qa-plan.json \
PARCELIS_QA_RESULT=/tmp/qa-result.json \
pnpm exec playwright test --config playwright.qa.config.ts
```

Use the seeded local admin via SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD when required.
The replay exits nonzero unless expected behavior passes and reported symptom is absent.
No regression PR or code fix is opened automatically. Run `node --test scripts/qa/*.test.mjs`
for plan validation tests. QA branch pushes also probe free inference with a synthetic report
and replay a fixed password reset plan in Playwright. The browser result is available even
when inference fails. A rate limit is a warning on QA branch pushes. Run the issue pilot after
activation to verify GitHub intake and reporting.

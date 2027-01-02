# Contributing to Parcelis

Thanks for contributing to Parcelis. Please read the [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

PostgreSQL 18 is the database target for development and deployment. Existing PostgreSQL 16 data must be migrated before starting the updated Compose stack; follow the [PostgreSQL upgrade guide](https://github.com/parcelis/parcelis-docs/blob/docusaurus-docs-site/docusaurus-site/docs/Deployment/upgrade-postgresql.md). The migration retains the original database volume and restores into a separate PostgreSQL 18 volume.

## Contributor License Agreement

By submitting a contribution, you accept the [Contributor License Agreement](CLA.md). It lets
Parcelis use and relicense contributions while you retain ownership. If you contribute for an
organization, ensure that you are authorized to accept the agreement on its behalf.

## Issues

Search existing issues before opening a new one. Use the matching GitHub issue form for feature
requests, bug reports, or documentation changes, and complete its required fields. For new
features, wait for maintainer approval before opening a pull request. Adding the
`ready for development` label removes the approval notice from the feature issue body;
removing the label restores it. Approval also creates or links a Kanban card.

## Commit messages

Parcelis uses [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/). Write commit subjects in this form:

```text
type(optional-scope): short imperative description
```

Use lowercase types. The allowed types are:

- `feat`: a new user-facing capability.
- `fix`: a bug correction.
- `docs`: documentation-only changes.
- `refactor`: code restructuring without changing behavior.
- `test`: test additions or corrections.
- `perf`: a performance improvement.
- `build`: build system or dependency changes.
- `ci`: continuous-integration changes.
- `chore`: maintenance that does not fit another type.
- `merge`: integrates another branch.
- `revert`: reverses an earlier change.

Scopes are optional. When useful, use a concise area of the monorepo, such as `web`, `api`, `db`, `ui`, `docs`, or `infra`.

```text
feat(web): add property filters
fix(api): reject duplicate unit names
docs: explain production deployment
ci: validate pull request commit messages
```

Indicate a breaking change with `!` before the colon or a `BREAKING CHANGE:` footer:

```text
feat(api)!: rename the properties endpoint

BREAKING CHANGE: clients must use the new endpoint name.
```

Pull requests validate every commit message in CI. If the repository uses squash merging, make the pull-request title follow the same format because it becomes the final commit message.

## Scheduled PR merges

At 6 a.m. and 6 p.m. Central time, GitHub Actions checks open PRs targeting the default branch,
oldest first. It squash-merges approved PRs that are ready under GitHub's branch rules. Drafts and
blocked PRs are skipped and reconsidered at the next run. Parcelis Bot comments on each PR
after a successful scheduled merge.

Scheduled merges reuse the Parcelis Bot credentials used by assignment automation and the
documentation check (`ASSIGNMENT_APP_ID` and `ASSIGNMENT_APP_PRIVATE_KEY`). Allow squash
merging and grant the bot Contents write and Pull requests write permissions. Keep the bot off
branch-rule bypass lists and enforce required reviews and checks on the default branch. The
app token lets merges trigger the repository's push workflows.

## Development

Keep changes focused, run the relevant checks, and update user-facing documentation with workflow changes.

### Documentation across repositories

User-facing documentation is maintained in
[parcelis/parcelis-docs](https://github.com/parcelis/parcelis-docs). Assess documentation
impact when planning each change. Updates to workflows, behavior, configuration, setup,
permissions, or public APIs require corresponding documentation changes before the task
is complete.

The current local docs checkout is `../parcelis-docs/parcelis-docs`. The published site
uses the `docusaurus-docs-site` branch and keeps guides in `docusaurus-site/docs`.
Read that repository's instructions and use its own package-manager version and checks.
Documentation runs and deploys independently from this monorepo. Use the docs repository
for all user-facing content and site changes. Application `/docs` links redirect to
`https://docs.parcelis.dev/`; there is no local documentation server. It lives at parcelis/parcelis-docs/.

Keep applicable updates to `README.md`, `CONTRIBUTING.md`, `ARCHITECTURE.md`, and
`DEPENDENCIES.md` in the application PR. Open a companion PR for changes in the docs
repository and link the two PRs in both directions. Include the docs PR link and validation
results in the application PR, or explain why documentation changes are unnecessary.
If the docs checkout is unavailable, record the affected pages and required changes as
outstanding work; a follow-up note does not complete required documentation.

The `Documentation requirement` CI check automatically checks PRs in
[parcelis/parcelis-docs](https://github.com/parcelis/parcelis-docs) for a reference
to the application PR in their descriptions. Include either the full application
PR URL or its cross-repository reference in the docs PR description:

```text
Related application PR: https://github.com/parcelis/parcelis/pull/42
```

`Related application PR: parcelis/parcelis#42` also works. The reference must match
the exact application PR number; references in HTML comments are ignored. References
only in PR comments do not satisfy this check.

An open docs PR (including a draft) or a merged docs PR passes. Closed, unmerged PRs
do not pass. For discovery, the check reads every page of docs PRs directly from the API
rather than depending on GitHub's search index. It fetches a supplied companion PR URL
directly without listing docs PRs. It does not assess documentation content or
require the docs PR to merge first.

The `Companion docs PR:` field in the application PR is optional. When populated,
it must contain a full `https://github.com/parcelis/parcelis-docs/pull/<number>` URL,
and that specific docs PR must reference the application PR. Otherwise, the check
discovers a matching docs PR automatically.

For a documentation exemption, leave the companion field empty and explain the
changed scope on the `Documentation not needed:` line under `### Documentation`.
The explanation must contain at least 20 characters and four distinct words.
Placeholders and generic statements such as `No documentation changes are needed for this PR`
fail, even when they meet those thresholds. Include a concrete scope explanation, such as
`Only internal tests changed.` Exemptions require reviewer assessment.

Authors listed in [`.github/PR_CHECK_EXCLUSIONS.md`](.github/PR_CHECK_EXCLUSIONS.md)
remain excluded, matched case-insensitively. The `PR_CHECK_EXCLUSIONS_FILE` repository
variable can override that file path.

The check reruns when the application PR opens, reopens, changes description,
receives commits, or becomes ready for review. Docs repo changes do not trigger it;
rerun the application check after opening, editing, closing, or merging a docs PR.
After this workflow reaches the default branch, configure `Documentation requirement`
as a required status check in the application repository's branch protection or ruleset
to block merging when it fails. The workflow executes code from the default branch and
reads PR descriptions through the API with a read-only default token. That token can
verify public docs PRs; private docs repositories require separate cross-repository read
credentials.

Each run writes a job summary and creates or updates one PR comment from
`parcels-bot[bot]`, showing a green Passing, red Failing, or gold Exclusion Applied
Documentation Update badge. Excluded authors still pass the check and need no documentation
action. The comment includes correction guidance when needed and a link to the run logs.
The badge also links to the run. It updates only a comment owned by that bot with the
documentation-check marker. Validation and API errors appear in the comment and fail
the check. Authentication or comment-posting failures also fail the job; if posting is
unavailable, inspect the run logs because the comment may retain an earlier result.

Commenting reuses the `ASSIGNMENT_APP_ID` repository variable and
`ASSIGNMENT_APP_PRIVATE_KEY` secret used by assignment automation. The app must be
installed on this repository with Issues write and Pull requests write permissions. The workflow
creates a short-lived token scoped to this repository with both permissions for commenting;
it does not fall back to posting as `github-actions[bot]` if bot authentication fails.

For public API changes, run `pnpm --filter @parcelis/api generate:openapi` here, then
update `docusaurus-site/static/openapi/parcelis.openapi.json` in the docs repository.
From its `docusaurus-site` directory, run `pnpm generate:api`, `pnpm typecheck`, and
`pnpm build`. Include the generated API pages in the docs PR; do not hand-edit them.

CI runs script tests, lint, type checks, and the application build on every pull request and push
to `main`. Docker builds and container smoke tests are not part of PR CI. The release workflow
builds and publishes Docker images when a GitHub release is published.

### Secret scanning

The `Gitleaks / Gitleaks` check runs on pull requests, pushes to `main`, daily at
04:23 UTC, and manual dispatch. PRs from this repository use the pinned Gitleaks
action to scan their commits. Pushes, scheduled runs, manual runs, and fork or
Dependabot PRs scan the fetched history. Checkout fetches all history and does not
persist credentials. Findings and scanner errors fail the check. Logs redact
detected secrets. The action posts review comments for findings on same-repository
PRs and writes a job summary; report artifacts are disabled. Only the same-repository
PR commenting job requests `pull-requests: write`. Push, scheduled, manual, fork,
and Dependabot scans use a read-only token. The final `Gitleaks` check requires the
selected scan to succeed, keeping the required check name consistent across triggers.

To investigate a failure, open the PR's Gitleaks check, select **Details**, and expand
the failed scan step. Findings include the rule, file, line, commit, and fingerprint.
License, download, and other scanner errors also appear in the step logs and may
prevent a findings comment or summary. Fork and Dependabot findings appear in the
verbose, redacted logs instead of PR comments.

Fork and Dependabot PRs use the checksum-verified Gitleaks CLI without the organization
license or other Actions secrets. The workflow uses `pull_request`, never
`pull_request_target`, and does not install dependencies or execute repository code.
GitHub may require maintainer approval before running workflows for first-time contributors.

To reproduce a history scan, install [Gitleaks 8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1),
fetch the relevant history, and run from the repository root:

```bash
gitleaks git --redact --log-opts=--all
```

If a finding is a real credential, revoke or rotate it immediately and remove it
from the code. Deleting it in a later commit does not undo exposure. Coordinate any
history cleanup with maintainers. Never paste credentials into an issue or PR.
For a confirmed false positive, add only its exact fingerprint to `.gitleaksignore`
with a comment explaining why it is safe. Do not exclude whole directories or rules.
Changes to scanner configuration and exclusions require careful review.

The initial Gitleaks 8.30.1 full-history review found 91 false positives, recorded as
exact commit/file/rule/line fingerprints in `.gitleaksignore`: 18 display-only API token
prefix fixtures, 14 lease draft UUID fixtures, 57 compressed JSON API documentation
fields, and two matches spanning architecture prose about password hashing and S3.
No real credentials were identified in those findings. New occurrences still require review.

A subsequent PR review confirmed 18 additional compressed API metadata matches in
commit `8812a14`; their exact fingerprints are also recorded in `.gitleaksignore`.
Rewriting commits changes these fingerprints even when the file contents are identical.
To avoid repeated metadata findings, `.gitleaks.toml` extends the default rules and
adds an allowlist only to `generic-api-key`: both the generated `.api.mdx` path and
the `api: eJ...` zlib/base64 match format must match. Other fields, paths, and secret
rules remain scanned. Keep credentials out of the source API specification. A second
rule-scoped allowlist matches only the three reviewed display-only `tokenPrefix`
fixture values in the API token test files, so those also survive commit rewrites.

Before rollout, maintainers must:

1. Obtain the organization action license from [Gitleaks](https://gitleaks.io/) and
   configure `GITLEAKS_LICENSE` as a repository Actions secret, or an organization
   Actions secret with access granted to this repository. Missing licenses fail
   licensed runs; the CLI fallback is limited to fork and Dependabot PRs.
2. Run the workflow manually and verify a clean licensed scan. Verify a clean fork
   PR and a disposable fork PR containing a synthetic detectable token; the latter
   must fail. Never use a real credential for this test or merge the test branch.
3. After validating the runs, require `Gitleaks` in the branch ruleset. Scheduled
   runs start after the workflow reaches the default branch.

### Repository structure

Apps:

- `apps/web`: Next.js App Router frontend.
- `apps/api`: separate Next.js API serving tRPC, REST, and Bull Board.
- Documentation: maintained separately in [parcelis/parcelis-docs](https://github.com/parcelis/parcelis-docs).

The web app's `typecheck` command generates Next.js route and root-parameter types before
running TypeScript. It can run on a clean checkout without starting `next dev`.

The API commands run Next.js on port 40010. `build` creates the production Next.js
build; `typecheck` checks the API routes, modules, and tests. For direct API previews,
include the Redis settings from `.env.example` in your `.env`; the full development
launcher supplies these automatically. Stop the existing development processes
before restarting.

Run API commands through pnpm's filter. The API launcher sets `PARCELIS_API_ROOT`
to its absolute application directory so PDF fonts and brand images resolve independently
of the working directory. Direct source imports use the invoice module's location.
The production launcher drains requests, closes Next.js,
then closes initialized Redis queues and Prisma clients. It allows 15 seconds for
shutdown; Docker and Supervisor allow additional time before killing the process.
Shutdown closes upgraded sockets, including development HMR connections, while ordinary HTTP requests drain.
Production rejects HTTP upgrades immediately; development forwards them to Next.js for HMR.

Set `API_TRUST_PROXY_HOPS` only behind an enforced proxy boundary. The default `0`
ignores forwarded client IPs, so IP-based rate limits share the unknown-IP bucket.
Both production Compose stacks have one nginx hop; use `1` only when public
API traffic exclusively follows that path. Adjust the count for any additional proxy.
The production environment example sets `1`. Existing modular deployments using
`API_TRUST_PROXY_HOPS=2` must change it to `1` when adopting direct proxy routing.
Use decimal digits for the proxy count; empty values and other numeric formats are rejected.
The launcher validates this value before starting Next.js; changes require restarting the API.
`/settings/jobs`
continues to use the same-origin `/admin/jobs/` route with the selected API runtime.

Packages:

- `packages/ui`: shared Parcelis UI primitives and brand components.
- `packages/schemas`: shared Zod schemas for frontend and backend contracts.
- `packages/db`: Prisma schema, migrations, and database client exports.
- `packages/config`: shared TypeScript, ESLint, and Prettier configuration.

`@parcelis/db` exposes TypeScript source to native Node. Relative source imports must use the
actual `.ts` extension; the shared TypeScript configuration rewrites these to `.js` in builds.

### Local development

Install dependencies and run the apps on your machine with hot reload:

```bash
pnpm install
cp .env.example .env
# Generate NEXTAUTH_SECRET with: openssl rand -base64 32
docker compose -f hosting/docker/docker-compose-dev.yml up -d
pnpm db:generate
pnpm db:migrate
```

Choose one setup path on a new local database.

- **Browser setup** — Run `pnpm dev` and select **Set up Parcelis** on the sign-in page.
- **Seeded setup** — Set `SEED_ORGANIZATION_NAME`, `SEED_ADMIN_EMAIL`, and a unique
  `SEED_ADMIN_PASSWORD` of at least 12 characters in `.env`. Run `pnpm db:seed` and then `pnpm dev`.

Set `NEXTAUTH_URL` in `.env` to the public browser origin (normally `http://localhost` through nginx). When using the web app's port directly, include that port. The web app forwards `/api/auth/*` to the API. NextAuth uses host-only cookies and enables Secure when `NEXTAUTH_URL` is HTTPS; the old `AUTH_COOKIE_DOMAIN`, `AUTH_COOKIE_SECURE`, and `AUTH_DISABLED` overrides are removed. Use the same private, stable `NEXTAUTH_SECRET` in the web and API processes; changing it invalidates NextAuth cookies. NextAuth JWT sessions have a seven-day rolling expiry: checking the session renews it for another seven days. There is no separate server-enforced idle timeout or database session record. Cookies from the previous session implementation require signing in again using existing credentials.

A missing or blank `NEXTAUTH_SECRET` disables NextAuth sign-in. The login page displays a service-unavailable message; the API logs the missing setting. Restore the original secret and restart `pnpm dev` to resume existing sessions, or generate a new secret to require users to sign in again.

#### What `pnpm dev` starts

Configure `STATUS_TLS_KEY_FILE` and `STATUS_TLS_CERT_FILE` with absolute paths to a
matching PEM key and X.509 certificate before starting the status monitor. For local
certificate generation and web proxy trust, follow the
[status monitor guide](https://docs.parcelis.dev/status-monitor).
Run `pnpm status:dev` separately to edit the status monitor with automatic server
restarts. Service results update in place every 15 seconds without closing details;
refresh the browser after layout or script changes. Restarting resets its in-memory history.

`pnpm dev` starts the web, API, React Email preview, shared schemas watcher, shared jobs compiler, and worker apps with hot reload. It also starts nginx, PostgreSQL, Redis, MinIO, and the one-shot MinIO initialization job, so Docker must be running. It uses the configured ports when available and increments occupied ports without stopping existing listeners. The selected web, API, Redis, database, and storage connection settings are saved privately in `.parcelis/dev-status.json`. `pnpm status:dev` reads these settings and restarts when they change, so its probes follow the running development services. Start `pnpm dev` first; plain `pnpm status` continues to use environment configuration.

Use nginx as the normal local entry point:

| Service              | URL                                                                                                      |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| Web app              | `http://localhost`                                                                                       |
| Documentation        | [docs.parcelis.dev](https://docs.parcelis.dev/)                                                          |
| API                  | `http://localhost/api/v1`                                                                                |
| React Email previews | `http://templates.localhost/` by default; use `http://templates.localhost:<PROXY_PORT>/` when configured |

If `templates.localhost` does not resolve on your system, add `127.0.0.1 templates.localhost` to `/etc/hosts`.

The host processes and local services are also available directly:

| Service       | Address                  |
| ------------- | ------------------------ |
| Web app       | `http://localhost:30000` |
| API           | `http://localhost:40010` |
| Email preview | `http://localhost:30001` |
| PostgreSQL    | `localhost:54320`        |
| pgAdmin       | `http://localhost:8000`  |
| MinIO API     | `http://localhost:9001`  |
| MinIO console | `http://localhost:9010`  |
| Redis         | `localhost:63790`        |

#### Local database

Prisma commands run through `pnpm db:*` automatically load the root `.env`. If `DATABASE_URL` is unset, the API uses `postgresql://parcelis:parcelis@localhost:54320/parcelis?schema=public` only when `ENVIRONMENT` is `development` or `test` (falling back to `NODE_ENV` when `ENVIRONMENT` is unset). Other environments require an explicit PostgreSQL URL; empty or invalid values fail startup.

pgAdmin is available at `http://localhost:8000` with `admin@parcelis.dev` / `parcelis`. The Parcelis database is preconfigured; use `parcelis` as its password when connecting for the first time.

Set `SEED_ORGANIZATION_NAME` and a unique 12+ character `SEED_ADMIN_PASSWORD` (plus `SEED_ADMIN_EMAIL` if not using `admin@parcelis.dev`) before the first `pnpm db:seed`. Local use of the default `admin@parcelis.dev` requires `ENVIRONMENT=development`; other environments require an explicit `SEED_ADMIN_EMAIL`. The seed creates the local administrator account without replacing an existing password.

Use **Set up Parcelis** on the sign-in page with an unseeded development database to test first-run setup. The setup flow provisions one initial organization.

If the pending setup administrator cannot access the address used at registration, run this from
the repository root with `DATABASE_URL` pointing to that installation:

```sh
node --env-file-if-exists=.env packages/db/prisma/recover-setup-email.mjs old@example.com new@example.com
```

Try signing in with the corrected address and the original password, then select **Resend verification
email**. Previous verification links expire immediately.

To use seed-managed data after browser setup, stop the running `pnpm dev` process and create a separate database. Run these commands from the repository root with PostgreSQL running. Adjust the PostgreSQL user and URL if your local settings differ.

```bash
docker compose -f hosting/docker/docker-compose-dev.yml exec postgres-service createdb -U parcelis parcelis_seed
(
  export DATABASE_URL='postgresql://parcelis:parcelis@localhost:54320/parcelis_seed?schema=public'
  pnpm db:migrate && pnpm db:seed && pnpm dev
)
```

The `DATABASE_URL` override lasts for the commands in parentheses. To return to the browser-created organization, stop the seed-managed dev session and run `pnpm dev` with your usual `.env`.

The demo organization also includes **Demo active token** and **Demo revoked token**
for the API-token settings table, with creator, usage, expiration, and revocation
metadata. The active example does not expire. Their random secrets are discarded;
create a new token in settings for API testing. The examples are created only when
missing. Rerunning the seed preserves existing token values and does not duplicate
examples or change user-created tokens.

After pulling schema changes, run:

```bash
pnpm db:migrate
pnpm db:generate
```

In a real environment, run `pnpm db:seed` only for initial bootstrap or when an update explicitly requires a bootstrap seed-data change. Export the intended database's `DATABASE_URL` and ensure `SEED_DEMO_DATA` is unset or `false` before running the command; the Prisma wrapper falls back to local PostgreSQL if no URL is configured. Note that rerunning `pnpm db:seed` on an existing database updates the bootstrap organization name, resets the administrator's name and role, forces the administrator's membership role to `owner`, and sets the default organization (only the password is preserved). Run `pnpm db:seed:demo` only in local or dedicated demo databases where sample records are wanted.

#### Useful commands

- `pnpm dev:services:refresh`: recreate nginx, PostgreSQL, Redis, and MinIO while preserving their volumes, then rerun MinIO initialization.
- `pnpm --filter @parcelis/email email:preview`: run only the React Email template preview on `http://localhost:30001`.
- `pnpm email:verify`: verify the configured SMTP connection and authentication without sending an email.
- Stop an existing app watcher with `Ctrl+C` before starting another `pnpm dev` process.

### API tests

Keep API unit and router tests in feature folders under `apps/api/src/tests`, such as
`apps/api/src/tests/permissions`. Run the API suite with:

```bash
pnpm --filter @parcelis/api test
```

The durable outbox and worker dispatcher use the same Node test runner. Script tests also run in the CI quality job:

```bash
pnpm --filter @parcelis/db test
pnpm --filter @parcelis/worker test
pnpm test:scripts
```

The outbox PostgreSQL integration tests require a separate test database whose name
contains `test`. Create the database, then point `OUTBOX_TEST_DATABASE_URL` at it.
The tests compare normalized host, port, database, and schema against `DATABASE_URL`, ignoring credentials and unrelated connection parameters. Host aliases are not resolved, so use a genuinely separate test database. Each test creates a unique temporary schema from the current Prisma schema with `prisma db push` and drops it afterward; the test user needs schema creation privileges. Interrupted runs may leave isolated schemas, but subsequent runs do not claim their events. Unit test commands exclude integration suites:

```bash
createdb -h localhost -p 54320 -U parcelis parcelis_test
DATABASE_URL=postgresql://parcelis:parcelis@localhost:54320/parcelis_test?schema=public pnpm --filter @parcelis/db db:migrate
OUTBOX_TEST_DATABASE_URL=postgresql://parcelis:parcelis@localhost:54320/parcelis_test?schema=public pnpm --filter @parcelis/db test:integration
OUTBOX_TEST_DATABASE_URL=postgresql://parcelis:parcelis@localhost:54320/parcelis_test?schema=public pnpm --filter @parcelis/worker test:integration
```

API-token persistence and REST authentication tests use the same isolated-schema helper with
`API_TOKEN_TEST_DATABASE_URL`. They run separately from the ordinary API suite:

```bash
API_TOKEN_TEST_DATABASE_URL='postgresql://parcelis:parcelis@localhost:54320/parcelis_test?schema=public' pnpm --filter @parcelis/api exec tsx --test "src/tests/api-tokens/*.integration.ts"
```

The suite checks unique token hashes, creator/revoker deletion, organization
deletion, management permissions, pagination, credential secrecy, and concurrent
revocation. REST tests exercise every approved operation family against two
organizations, including foreign records, nested inputs, image ownership, and
last-used throttling. Object-storage calls are mocked; database operations use
PostgreSQL. The suites create tables from the current Prisma schema rather than replaying
migrations, and skip when the test URL is unset. To create the test database with
the development container, run
`docker compose -f hosting/docker/docker-compose-dev.yml exec postgres-service createdb -U parcelis parcelis_test`
once after PostgreSQL is running; an existing test database can be reused.

The release integration suite also replays the additive token migration against
populated disposable tables. Set `API_TOKEN_ROLLBACK_API_ROOT` to the absolute path
of a trusted pre-token `apps/api` checkout with its dependencies installed to exercise
its REST Fetch route against the same schema. The rollback subtest is skipped only
when this variable is unset; an invalid path or missing dependencies makes it fail. See the
[API-token rollout runbook](https://github.com/parcelis/parcelis-docs/blob/docusaurus-docs-site/docusaurus-site/docs/Deployment/api-token-rollout.md)
for migration order, rollback limits, and the verification matrix.

The worker integration suite also includes a Redis recovery test. Set `OUTBOX_TEST_REDIS_URL` to a local Redis instance to run it; otherwise that test is skipped. It creates and removes only a uniquely named test queue. Check the mapped Redis port with `docker compose -f hosting/docker/docker-compose-dev.yml ps`; `pnpm dev` can choose a different port from the `REDIS_PORT` requested in `.env`:

```bash
OUTBOX_TEST_REDIS_URL=redis://:parcelis-redis@localhost:63790 pnpm --filter @parcelis/worker test:integration
```

### End-to-end tests

Parcelis uses Playwright for browser-level tests. Install Chromium once after installing dependencies:

```bash
pnpm exec playwright install chromium
```

Run the suite with `pnpm test:e2e`. It starts the web app automatically unless `PLAYWRIGHT_TEST_BASE_URL` points to an existing environment. Use `pnpm test:e2e:ui` to run tests in Playwright UI mode.

Run API-token settings coverage with
`pnpm test:e2e tests/e2e/api-tokens.spec.ts --workers=1` against a local API and
seeded administrator. The suite creates two test credentials and revokes them in
cleanup; it checks that revocation rejects the next REST call while another token
remains valid. Permission, pagination, failure, clipboard, navigation, and delayed
response cases use controlled API responses after real session authentication.

The proxy-origin session test is skipped by default. Point `PLAYWRIGHT_TEST_BASE_URL` to the running proxy when running the full suite.

Playwright loads the root `.env` for local administrator credentials and database
settings. To watch tests against a running `pnpm dev` stack, use headed mode:

```bash
PLAYWRIGHT_TEST_BASE_URL=http://localhost PLAYWRIGHT_SLOW_MO=500 pnpm test:e2e tests/e2e/api-smoke.spec.ts --headed --workers=1
```

Authenticated tests require `SEED_ADMIN_PASSWORD` and optionally `SEED_ADMIN_EMAIL`
to match the local administrator account. Missing or empty passwords fail authenticated tests.
The API smoke tests check health,
unauthenticated rejection, authenticated tRPC/REST reads, and the embedded Bull Board
through the running proxy. Run lease write tests against disposable
test data; several existing draft tests modify the selected unit's drafts.

The local property write smoke tests create their own uniquely named properties,
update property details and create/edit notes through the browser, and upload,
display, and delete an image. They verify changes after reloading and remove their
test images, notes, and properties afterward:

```bash
PLAYWRIGHT_TEST_BASE_URL=http://localhost PLAYWRIGHT_SLOW_MO=800 pnpm test:e2e tests/e2e/property-notes.spec.ts tests/e2e/property-image.spec.ts --headed --workers=1
```

To check the production invoice PDF route, build the API first, then run the opt-in
integration test from `apps/api` against local PostgreSQL:

```bash
pnpm --filter @parcelis/api build
cd apps/api
API_HTTP_INTEGRATION_TEST=1 node --env-file=../../.env --import tsx --test src/tests/invoices/invoice-pdf.http.integration.test.ts
```

The test creates an isolated schema, starts a temporary production Next.js API,
checks embedded fonts and branding, and removes the schema and server afterward.
Set `API_TEST_ARTIFACT_DIR` to retain a sample PDF for visual inspection.

To run the combined deployment smoke batch, build `hosting/docker/Dockerfile.app`, then set
`API_TEST_IMAGE` to its local image tag when running the same test. It also
checks the nginx/web/API proxy, native password login, REST, Bull Board assets and
Redis, image upload/deletion, concurrent lease finalization, and invoice payment.
The test maps `host.docker.internal` to Docker's host gateway to reach local dependencies
on Docker Desktop and Linux Docker hosts;
set `REDIS_PORT` to the port printed by the running dev stack if it differs from
`.env`. It stops and removes its temporary container and isolated schema.

```bash
docker build -f hosting/docker/Dockerfile.app -t parcelis-next-deployment-test .
# From apps/api; omit REDIS_PORT when .env already matches the running service.
REDIS_PORT=63791 API_HTTP_INTEGRATION_TEST=1 API_TEST_IMAGE=parcelis-next-deployment-test node --env-file=../../.env --import tsx --test src/tests/invoices/invoice-pdf.http.integration.test.ts
```

Place tests in `tests/e2e`. Cover a changed user workflow with stable role, label, or text locators and assertions that verify the user-visible outcome. Do not commit `playwright-report` or `test-results`.

To record an initial test draft, start the web app and run:

```bash
pnpm exec playwright codegen http://localhost:30000
```

Review generated code before committing it; replace fragile selectors and add outcome-based assertions.

### Docker Compose

Parcelis provides these Compose workflows:

- `hosting/docker/docker-compose-dev.yml` starts nginx and the local infrastructure services needed for development: PostgreSQL, pgAdmin, Redis, MinIO, and the one-shot MinIO initialization job. Use it with `pnpm dev`; the web, API, jobs, and worker processes stay on the host so you get hot reload.
- `hosting/docker/docker-compose.yml` runs the production-style application stack using published images for the app and proxy containers, a dedicated `parcelis/worker` image, plus PostgreSQL, Redis, and MinIO. The optional `hosting/docker/docker-compose-single-image.yml` runs all services in one container.

#### Docker build checks

On pull requests and pushes to `main`, **Docker Build & Test** builds the app, worker, proxy, and single image on native Linux AMD64 and ARM64 runners without publishing them. Each architecture has its own build cache and checks both deployments for API readiness, web login, and worker startup, then runs the deployment smoke test against external services.

Release publishing uses the same Bake targets with release tags and OCI exports.

To build the same four targets locally for your machine, run this from the repository root. It loads the images with the `:ci` tag.

```bash
docker buildx bake -f hosting/docker/docker-bake.hcl --load
```

#### Local development dependencies

```bash
cp .env.example .env
# Set SEED_ORGANIZATION_NAME, SEED_ADMIN_EMAIL, and a unique 12+ character SEED_ADMIN_PASSWORD in .env
# Generate NEXTAUTH_SECRET with: openssl rand -base64 32
docker compose -f hosting/docker/docker-compose-dev.yml up -d
```

The development stack provides the nginx proxy and local dependencies. `pnpm dev` starts nginx, PostgreSQL, Redis, MinIO, and MinIO initialization before starting the host-based web, API, React Email preview, jobs, and worker processes. Keep the compose stack running while you work, then stop it when you are done. Set `PROXY_PORT` when port 80 is already in use.

#### Production-style deployment

Published releases publish separate Docker images for the application, worker, and nginx proxy: `parcelis/apps`, `parcelis/worker`, and `parcelis/proxy`. The optional `parcelis/parcelis` image includes the application and public nginx routing. Documentation is hosted separately at `https://docs.parcelis.dev/`.

Copy `.env.production.example` to `.env.production`, replace every placeholder (including `REDIS_PASSWORD`), and set `PARCELIS_VERSION` to a release tag that includes the documentation removal, or a tag built from this checkout. The Compose files require an explicit value; older tags such as `v0.4.1` still require `docs-service` and must use their matching deployment files.

Until a compatible release is published, build all modular images from this checkout with one tag:

```bash
docker build --target app -f hosting/docker/Dockerfile.app -t parcelis/apps:local-docs-independent .
docker build --target worker -f hosting/docker/Dockerfile.app -t parcelis/worker:local-docs-independent .
docker build --target proxy -f hosting/docker/proxy/Dockerfile -t parcelis/proxy:local-docs-independent .
# Set PARCELIS_VERSION=local-docs-independent in .env.production.
docker compose -f hosting/docker/docker-compose.yml --env-file .env.production up -d --remove-orphans
```

Skip `pull` for locally built images. For compatible published modular images, use:

```bash
docker compose -f hosting/docker/docker-compose.yml --env-file .env.production pull
docker compose -f hosting/docker/docker-compose.yml --env-file .env.production up -d --remove-orphans
```

The modular and single-image stacks are alternatives and cannot run simultaneously
with the same configuration because they share host ports. Stop the modular stack
before building and starting the optional single-image stack.

The single-container stack uses its own Compose project and one data volume. Back up and restore your database and object storage before switching an existing deployment to this layout.

```bash
cp .env.single-image.example .env.single-image
# Set WEB_ORIGIN and SMTP settings in .env.single-image.
docker build -f hosting/docker/Dockerfile.app --target single-image -t parcelis/parcelis:latest .
docker compose --project-directory . -f hosting/docker/docker-compose-single-image.yml up -d
```

The production nginx proxy routes directly to the web process on `app-service:3001`, and the API on `app-service:4000`. Next.js redirects legacy `/docs` links to the independent documentation site. It exposes these routes on the configured `APP_PORT`; the app container has no nginx and publishes neither process port to the host. The proxy waits for both app processes to pass their health check. If changing the `API_INTERNAL_PORT` build argument, use the same value when building the `app` and `proxy` targets. Both app targets default `API_INTERNAL_URL` to the API loopback address and configured port for organization-access checks. The single-image target keeps its own nginx and loopback listeners. Terminate TLS at nginx or place a TLS proxy in front of it, and expose object storage separately when required.

For logs and cleanup:

```bash
docker compose -f hosting/docker/docker-compose-dev.yml logs -f
docker compose -f hosting/docker/docker-compose-dev.yml down
docker compose -f hosting/docker/docker-compose.yml --env-file .env.production logs -f
```

`docker compose -f hosting/docker/docker-compose-dev.yml down` stops containers but preserves the local database and object-storage volumes. Use `docker compose -f hosting/docker/docker-compose-dev.yml down -v` only when you intentionally want to erase local Parcelis data and start over.

### Object storage

Parcelis uses MinIO for local image storage. Docker Compose starts the service and the one-time `minio-init` job, which exits after preparing the buckets.

| Service or bucket | Address or purpose                                                                      |
| ----------------- | --------------------------------------------------------------------------------------- |
| MinIO API         | `http://localhost:9001`                                                                 |
| MinIO console     | `http://localhost:9010`                                                                 |
| `parcelis-images` | Private property and tenant images                                                      |
| `parcelis-assets` | Public brand assets, including `brand/parcelis-light.png` and `brand/parcelis-dark.png` |

MinIO CORS uses the server-level `MINIO_API_CORS_ALLOW_ORIGIN` setting. Development allows
`http://localhost` and localhost ports; production defaults to `WEB_ORIGIN`. Set a comma-separated
list of origins to override it. Initialization failures stop `pnpm dev` before the apps start.

#### Using storage in the apps

- The API reads S3-compatible settings from `OBJECT_STORAGE_*` environment variables.
- The web app can use `NEXT_PUBLIC_S3_URL` for public asset URLs. The mobile navigation button uses the bundled Parcelis logo.
- The responsive navigation and login banners are bundled with the web app at `/brand/parcelis-light-banner.png` and `/brand/parcelis-dark-banner.png`.

#### Image paths

Property images use `properties/{propertyId}/images/{imageId}.{extension}`. Tenant images use `tenants/{tenantId}/images/{imageId}.{extension}`. Both are stored in the private `parcelis-images` bucket and served with short-lived signed URLs.

#### Custom ports

Override local host ports with `APP_PORT`, `API_PORT`, `POSTGRES_PORT`, `PGADMIN_PORT`, `MINIO_API_PORT`, and `MINIO_CONSOLE_PORT`:

```bash
APP_PORT=43200 API_PORT=43202 POSTGRES_PORT=43203 PGADMIN_PORT=43204 MINIO_API_PORT=43205 MINIO_CONSOLE_PORT=43206 docker compose -f hosting/docker/docker-compose-dev.yml up
```

The containers keep their standard internal ports. Set only the variables you need to change.

If Docker reports that its predefined address pools have been fully subnetted,
Parcelis uses a fixed `10.88.0.0/24` development network. If that subnet is also
busy on your machine, run `docker network ls` and change the subnet in
`hosting/docker/docker-compose.yml`, or remove unused Docker networks with `docker network prune`.

### UI components

Parcelis uses shadcn/ui-style primitives through `@parcelis/ui`. Add or extend
shared components in `packages/ui/src/components`, then import them into apps
instead of hand-styling repeated controls in page files.

### Bug Reproduction (maintainer pilot)

Bug Reproduction is opt-in and disabled by default. Maintainers should screen reports for private
information, then add `bug-repro:requested` to a bug issue. See the
[maintainer runbook](scripts/bug-repro/README.md) for activation, status labels, evidence, retries,
and regression testing. The tool does not edit application code, close issues, or merge fixes.

# Parcelis Architecture

This document gives contributors a practical map of the Parcelis codebase, its runtime boundaries, and the main data flows.

The API in `apps/api` is a separate Next.js application. Its App Router handlers
run in Node.js and serve `/trpc/*`, `/api/v1/*`, and `/admin/jobs/*`. The API uses
shared session and organization context and a reusable Prisma client. The web app
in `apps/web` and the background worker in `apps/worker` run as separate processes.

The Fetch handlers keep cookie writes on both successful and failed responses,
convert the existing millisecond cookie duration to Next.js seconds, and disable
response caching. CORS permits the configured HTTP/HTTPS `WEB_ORIGIN`; invalid values omit CORS permissions without failing responses. Preflight responses advertise each route's supported methods. Forwarded client IPs
are ignored unless `API_TRUST_PROXY_HOPS` explicitly specifies the trusted proxy
count; enable it only when direct access to the API is restricted to those proxies.
The launcher validates the proxy count before starting Next.js, and request handlers reuse the cached value.
Bull Board uses its Hono adapter. Every dashboard, API, and static-asset request
checks the NextAuth JWT, current account, and administrator role; unsafe methods also require
the configured web origin. Shared helpers preserve branding and redact dashboard JSON responses in one place,
and adapter failures return a generic error without private diagnostics. Queue
connections initialize after authorization and are reused across development
reloads. Production file tracing includes Bull Board's templates and static assets.
The production launcher drains HTTP requests before closing Next.js, then runs
registered queue and Prisma cleanup callbacks. A 15-second shutdown deadline is
shorter than Supervisor and Compose termination deadlines. It uses Next.js
request handlers through a Node HTTP server because the standard CLI exposes no
application-resource cleanup hook. The API does not use standalone output.

PostgreSQL 18 is the database target for development and deployment. Existing PostgreSQL 16 data must be migrated before starting the updated Compose stack; follow the [PostgreSQL upgrade guide](https://github.com/parcelis/parcelis-docs/blob/docusaurus-docs-site/docusaurus-site/docs/Deployment/upgrade-postgresql.md). The migration retains the original database volume and restores into a separate PostgreSQL 18 volume.

## Overview

Parcelis is a property-management platform for landlords, small operators, and local property teams. It is a pnpm workspace managed with Turborepo. The system has web, API, and worker applications and shared packages for UI, API contracts, jobs, configuration, and persistence.

The independent status monitor serves HTTPS using a matching PEM key and X.509
certificate loaded from `STATUS_TLS_KEY_FILE` and `STATUS_TLS_CERT_FILE`. Its web
proxy upstream must use HTTPS and trust that certificate. HTTP availability probes
use Node HTTP/HTTPS transports and follow up to five redirects within one probe
deadline before validating the final status and content. The monitor is described in the [status monitor guide](https://docs.parcelis.dev/status-monitor).

```text
app image: Next.js web + Next.js API + @parcelis/jobs
worker image: background worker + shared runtime dependencies

Browser --> proxy container --+--> app-service:3001 --> Next.js web (apps/web)
                              +--> app-service:4000 --> Next.js API (apps/api) --Prisma--> PostgreSQL

worker container (worker image) --> worker (apps/worker) --> Redis
```

The browser reaches the API through the same application origin. Direct public
asset URLs are served by MinIO / S3-compatible storage.

During local development, nginx listens on `http://localhost` and routes `/` to
the web app and `/trpc/*` and `/api/*` to the API. Next.js redirects legacy `/docs`
links to the independent site at `https://docs.parcelis.dev/`.
The web, API, and worker application processes continue to run on their own host runtime for hot reload.
The local launcher watches schemas and jobs in parallel so the worker receives shared billing helper updates.

## Monorepo structure

### Applications

| Package            | Location      | Responsibility                                               | Default port |
| ------------------ | ------------- | ------------------------------------------------------------ | ------------ |
| `@parcelis/web`    | `apps/web`    | Next.js App Router operational UI                            | 30000        |
| `@parcelis/api`    | `apps/api`    | Next.js API, tRPC, REST handlers, object-storage integration | 40010        |
| `@parcelis/worker` | `apps/worker` | PostgreSQL outbox dispatch and BullMQ job processing         | —            |

### Shared packages

| Package             | Location           | Responsibility                                                                         |
| ------------------- | ------------------ | -------------------------------------------------------------------------------------- |
| `@parcelis/ui`      | `packages/ui`      | Shared Tailwind and shadcn-style UI primitives, dialogs, drawers, and brand components |
| `@parcelis/schemas` | `packages/schemas` | Zod input schemas and inferred TypeScript contracts shared by web and API              |
| `@parcelis/db`      | `packages/db`      | Prisma schema, migrations, seed data, database client, and durable outbox operations   |
| `@parcelis/jobs`    | `packages/jobs`    | Queue names, Redis configuration, and versioned event and job contracts                |
| `@parcelis/email`   | `packages/email`   | Server-only SMTP transport and reusable email delivery capabilities                    |
| `@parcelis/config`  | `packages/config`  | Shared TypeScript, ESLint, Prettier, and Tailwind configuration                        |

## Request flow

```text
Next.js route or client component
        |
        | @trpc/client
        v
POST /trpc/*
        |
        v
Next.js Fetch route handler
        |
        v
appRouter procedure
        |
        +--> Zod schema from @parcelis/schemas
        |
        +--> PrismaClient
                 |
                 v
             PostgreSQL
```

The web app creates a typed tRPC proxy client in `apps/web/components/api-client.ts`. API procedures are defined in `apps/api/src/router/app.router.ts`; their inputs use schemas from `@parcelis/schemas`. The API context supplies a shared `PrismaClient`, authenticated user and session, and the active organization to every procedure.

Email/password sign-in uses NextAuth v4 at `/api/auth/*`, hosted by `apps/api` and forwarded on the web origin. Its Credentials provider validates input, verifies Argon2 hashes, and enforces rate limits and account-status checks. NextAuth creates and encrypts the HTTP-only standard JWT cookie (`next-auth.session-token` for HTTP or `__Secure-next-auth.session-token` for HTTPS) with seven-day `session.maxAge` and `jwt.maxAge` settings. The web app uses NextAuth's `SessionProvider` for session refresh and cross-tab sign-out. The web proxy validates JWTs through NextAuth's `getToken()`. API requests use the same API and load the current user to reject deleted, pending, or disabled accounts and use current permissions. There is no database session table, activity tracking, idle timeout, fixed absolute lifetime, or per-session revocation. Signing out clears the browser cookie; a copied JWT remains usable until expiration unless the user's password changes or resets. Password changes update `passwordChangedAt`; NextAuth and API session checks reject JWTs issued before that timestamp, including the token in the browser that changed the password, which must sign in again. Existing opaque-token cookies require signing in again. Registration, verification, password recovery, and organization authorization remain API responsibilities. Configure `NEXTAUTH_URL` with the public web origin and keep `NEXTAUTH_SECRET` stable across web and API instances; rotating it invalidates all JWTs. Redis remains dedicated to background jobs.

The API serves `publicRouter` at `/api/v1/*` through an App Router handler using `createOpenApiFetchHandler` from `trpc-to-openapi`. The OpenAPI document is generated from that router and consumed by the Docusaurus API-reference generator.

## Background jobs and outbox

`recordOutboxEvent` records an `OutboxEvent` in PostgreSQL in the same transaction as a related database change. Account notification flows (registration verification, verification resend, administrator-created account verification, and password-reset requests) write `notification.email` outbox events and do not send directly from request handlers. The worker claims due events with a time-limited claim token, validates each versioned contract from `@parcelis/jobs`, and adds a BullMQ job to Redis with a deterministic job ID. It then records dispatch success in PostgreSQL. Email recovery replaces completed or failed Redis jobs that predate the current outbox event, preventing reused database IDs after a reset from blocking new deliveries. Active and waiting jobs remain untouched. A temporary queue error returns the event to `pending` with capped exponential backoff and continues retrying until it succeeds. Unsupported event versions or malformed payloads remain `failed`; application administrators can inspect operational metadata and replay failed outbox events within the active organization. Failed-event API responses omit payloads and raw errors, and replay returns only the event ID, organization ID, and status, so email verification and password-reset bearer links remain private to the delivery path. Stored payloads remain intact for retries. A composite foreign key requires each notification delivery to reference an outbox event in the same organization.

The worker also consumes `notification.email` jobs from the `account-notifications` queue and sends them through `@parcelis/email`. This consumer is always enabled in the worker process. Account verification and password-reset jobs carry optional template metadata; the worker renders their React Email templates, while existing plain-text jobs remain supported. Deploy the template-aware worker before the API starts writing these jobs, because older workers reject the new payload field. Before delivery, it resolves the event organization’s saved SMTP configuration through `@parcelis/email`, falling back to environment SMTP only when no configuration exists. The API and worker share `EMAIL_SETTINGS_ENCRYPTION_KEY` to decrypt saved credentials. The dispatcher checks about every minute for queued or sending deliveries whose dispatched BullMQ job is missing and restores them with a deterministic job ID. The worker retries temporary SMTP failures up to three attempts with exponential backoff, marks permanent failures immediately, and records attempts and final outcomes in PostgreSQL. After SMTP accepts a message, the worker saves its message ID on the BullMQ job and on the delivery row before marking it sent. Recovery copies the saved database ID into a replacement job, so a later database failure does not cause another SMTP send even if the original Redis job disappears. A crash before either checkpoint can still cause duplicate delivery because SMTP, Redis, and PostgreSQL cannot commit atomically.

Future leases write `lease.activate` outbox events that dispatch delayed BullMQ jobs for the start of the organization's local calendar date. The worker consumes these jobs from the `leasing-notifications` queue and activates each due lease in a transaction that also updates property occupancy. For a back-to-back lease, the same transaction ends an expired predecessor and transfers occupancy. A recurring BullMQ reconciliation job and an independent PostgreSQL scan at startup and every five minutes end eligible fixed-term leases and activate due scheduled leases after missed jobs, Redis loss, or timezone changes. Repeated jobs leave already transitioned leases unchanged. Successful transitions and safe failure summaries are recorded as lease activity events. Users with lease edit permission can retry due activation or expiration through an outbox event.

The account email flow and recovery paths are illustrated in [Email Configuration](https://github.com/parcelis/parcelis-docs/blob/docusaurus-docs-site/docusaurus-site/docs/Deployment/email-configuration.md#background-delivery-and-recovery).

The maintenance creation mutation saves the ticket and unit associations alongside the outbound event, delivery, and first attempt in one PostgreSQL transaction when the organization has an enabled subscription. Each attempt has a `webhook.deliver` outbox record. The dispatcher sends its versioned reference to the dedicated `webhooks` queue using the attempt UUID as the deterministic job key. The same worker processes production deliveries, synthetic tests, retries, and resends. It stores attempt outcomes and schedules temporary failures through new outbox records. The dispatcher restores missing Redis jobs for pending attempts and recovers expired attempt claims. All attempts for a delivery share its event ID and creation snapshot so receivers can deduplicate after interruptions.

Webhook endpoint URLs and optional signing secrets are encrypted in PostgreSQL. The API and worker share `WEBHOOK_ENDPOINT_ENCRYPTION_KEY`. The worker resolves the destination to public IPs, then rechecks the organization, endpoint identity, destination version, enabled state, and subscription. It signs the request when the endpoint has a secret. It pins the HTTPS connection to a checked IP and verifies the original hostname. Redirects are treated as failures. Attempt history stores timing, outcome, HTTP status, and a fixed error code.

Organization owners and administrators manage the endpoint through session-authenticated tRPC procedures. Settings reads return a masked destination and separate production and test results. A test writes a synthetic delivery and its first outbox attempt without creating a maintenance ticket.

The API mounts Bull Board at `/admin/jobs` for application administrators. Administrators can operate queue jobs from the dashboard; unsafe requests require the configured web origin. The dashboard hides Redis connection details and redacts job payloads and error diagnostics before returning them. Local and production proxies expose it at `/admin/jobs/` on the Parcelis host. The web app routes dashboard visits through `/settings/jobs`, where Bull Board runs in a same-origin frame. The API validates the NextAuth JWT and current administrator account on every dashboard request.

Idempotency keys preserve the first recorded event and its initial schedule. Repeating a key does not reschedule the event; `availableAt` can subsequently change through retry backoff or administrator replay.

PostgreSQL is the durable source of truth and Redis is the delivery mechanism. Delivery is at least once: a worker can crash after enqueueing a job but before recording success, so job consumers must be idempotent. Expired claims make interrupted events eligible for recovery after a worker restart.

Outbox rows are retained indefinitely in the initial implementation; no automatic cleanup runs. This preserves the organization-scoped idempotency-key constraint. Add archival before introducing deletion, and retain idempotency tombstones if archived rows are removed.

## Frontend

`apps/web/app` contains Next.js App Router pages for the portfolio dashboard, properties, property units, tenants, and login. Page-level components compose shared UI controls from `@parcelis/ui` and feature components from `apps/web/components`.

Client-side server state uses TanStack Query. Query keys are centralized next to the tRPC client, allowing mutations to invalidate the corresponding property, tenant, unit, or note data predictably.

Use `@parcelis/ui` for reusable controls. New cross-screen controls belong in `packages/ui/src/components`; feature-specific forms and state helpers belong under `apps/web/components`.

The expanded sidebar shows the active organization and, for users with access to more than one, provides an organization switcher. Organization settings at `/settings/organization/general` manage the organization name, slug, and light and dark avatar images. Security settings use `/settings/security/users` and `/settings/security/roles`. Previous settings URLs redirect to these paths, including organization-scoped URLs under `/o/:slug`.

## API

The API starts through `apps/api/scripts/start.mjs` and delegates all
requests to Next.js App Router handlers:

- `/trpc/[trpc]` exposes the application procedures through the Fetch adapter.
- `/api/v1/[...path]` exposes documented REST procedures, with a separate health handler.
- `/admin/jobs/[[...path]]` serves the authenticated Bull Board dashboard and its assets.

The API build produces a Next.js application with the routes listed above.

Finalized lease amendments use a read-only tRPC preview and a serializable apply transaction. The preview uses the shared rent planner and existing invoice source keys. Apply checks the lease revision and recomputes the preview before writing the amended terms, effective roster dates, eligible future rent invoices, and the activity event in one transaction. Until the effective date, lease details and property reads use the activity event's pre-amendment snapshot. A returning resident's earlier occupancy period stays in lease tenant period history. The lease tenant identity remains stable for invoice references. Historical invoices retain their assigned recipients and payment records.

Object storage is configured in `apps/api/src/modules/object-storage.config.ts`. The API generates signed download and upload URLs for private property and tenant images; the browser uploads directly to object storage after receiving a signed URL.

The API context resolves the active organization from the `x-parcelis-organization-slug` request header. The web proxy derives that header from `/o/{slug}` routes and stores the selected slug in a browser-session cookie so unscoped routes return to the selected organization. Requests without a selected organization fall back to the user's default organization. Switching organizations does not change that persistent default, which remains the initial fallback and determines the organization used for account verification and password-reset emails. `organizationProcedure` requires a valid organization context and operational queries and writes filter or persist its organization ID. Organization administrators can update organization details and avatars; application administrators can access every organization.

Property and tenant read responses apply View permissions to related leases, tenants,
units, properties, invoices, maintenance tickets, and legacy note fields. Restricted
collections are empty; sensitive derived balances, occupancy, and lease-derived tenant status are
null rather than false zero/past values. Archived tenant status remains visible with
Tenants View even without Leases View. Property capacity remains property data.
The frontend displays unavailable metrics without inferring them from empty relations.
Role grants are platform-wide, and the platform administrator bypass remains global;
this is not organization-specific RBAC. Organization API tokens receive their issuing
organization's capabilities for allowlisted REST operations. Feature flags, supported-action
checks, nested ownership checks, and domain validation still apply.

API-token management lives in `app.router.ts` under `apiTokens.list`,
`apiTokens.create`, and `apiTokens.revoke`. A valid browser session and an active
organization context are required. The context resolves the selected organization
when supplied, otherwise the user's default organization. If no default is set,
it uses the first accessible organization. Organization owners and administrators
can manage tokens; platform administrators can do so without membership. Every
token query filters by the resolved organization, including cursor validation
and revocation.

`ApiToken` stores the credential's SHA-256 hash, a display prefix, expiration,
and creator/revoker attribution. Only creation returns the raw credential;
ordinary metadata excludes both the credential and hash. The default expiration
is seven days, and the display prefix contains ten random characters after
`pcls_api_`. Creation has a per-process limit of ten attempts per user and
organization per fifteen minutes, independent of sign-in counters. A conditional
update and read in a Prisma transaction preserve the original revocation details
under repeated and concurrent calls.

Organization settings expose API tokens at `/o/{slug}/settings/organization/api-tokens`
(the unscoped route follows the selected/default organization). Owners, organization
administrators, and platform administrators can manage tokens and see the navigation
entry. Other members can open the page but see an access message instead of token
management controls. The metadata table shows names, display prefixes, creators, dates, and
Active/Expired/Revoked status with cursor pagination. Create token opens a drawer
with Name and Expiration, defaulting to the shared seven-day preset. Successful
creation opens a one-time Copy/Done dialog; dismissal, navigation, or organization
changes clear the secret. Secrets are held in temporary component state, outside
query/mutation caches, persisted storage, URLs, and diagnostics. Clients capture the
organization slug before sending requests, cache keys include the organization ID,
and request versions suppress responses from an earlier organization or page.
Revoke confirms the name, organization, and integration impact, then retains the
revoked row. Rotation means creating a replacement, updating the integration, and
revoking the old token.

REST requests under `/api/v1/*` also accept `Authorization: Bearer pcls_api_<secret>`.
The REST handler forwards credentials to context, which resolves a discriminated
user or token principal. A supplied Authorization header takes precedence over
cookies; malformed, unknown, expired, and revoked tokens return a generic 401
with `WWW-Authenticate: Bearer`. Database failures return a sanitized 500 without
cookie fallback. The Bearer scheme is case-insensitive; the token is case-sensitive.

Tokens bind requests to their stored organization, independent of the creator's
role or membership. An organization-selection header must match that organization
or the request returns 403. `organizationApiProcedure` and the explicit procedure
allowlist cover existing property, unit, tag, amenity, unit-option, and tenant-image
REST operations. Browser role checks remain in effect, while tokens receive the
approved organization's capabilities with feature flags, supported-action checks,
nested ownership, image-key ownership, and domain validation still enforced.
Foreign record IDs return 404. A classification test requires every protected REST
operation to appear in the allowlist.

Token management, account and platform administration, `/trpc/*`, `/api/auth/*`,
and `/admin/jobs/*` remain session-only. Independently valid cookies retain their
normal behavior on those transports. Public REST health and OPTIONS remain public,
and CORS origins are unchanged. Activity writers use request-local token attribution
(`api-token:<id>` / `API token: <name>`) rather than the creator; actor IDs are strings.
Credentials are not included in activity attribution or diagnostics, and request
handlers do not log Authorization headers.

The generated OpenAPI contract explicitly declares bearer security for the reviewed
organization REST operations and leaves health public. Its security classification
is checked against the token allowlist. The published
[API authentication guide](https://github.com/parcelis/parcelis-docs/blob/docusaurus-docs-site/docusaurus-site/docs/API%20Reference/api-authentication.md) covers token
creation, Bruno/curl setup, rotation, and authentication failures.

Token validity is checked in PostgreSQL on every protected request without caching.
Revocation blocks authentications started after its transaction commits; requests
already authorized may finish. Conditional last-used writes update at most once
per five minutes, run independently of business requests, and emit only a fixed,
sanitized diagnostic on failure.

## Data model

### Installation identity

One `Installation` row stores the deployment UUID and its creation timestamp,
independently of users, organizations, and licensing. `@parcelis/db` exports the shared
`initializeInstallationIdentity` helper. Account registration calls it inside the transaction that
creates the account, organization, and verification-email outbox entry; failure rolls back the entire
transaction. The administrator seed path initializes the same row in its account transaction.
The upgrade migration backfills the row for databases with existing users. License activation
also initializes the row if it is missing.

The database constrains the lookup key to `installation`. Later setup calls return the existing UUID
and timestamp, and concurrent initial calls use a database upsert. API startup, sign-in, and email
verification do not create an identity. Creating the identity makes no outbound request. The support
ID follows the installation database through restarts and restores and is omitted from public
registration responses.

An installation administrator can explicitly link the deployment to Parcelis Accounts. The API
reuses the installation ID and persists a private credential before redeeming a one-time code.
Activation and manual refresh verify the signed license against Accounts' public signing keys before
saving the tier, expiry, and sync time in `InstallationLicense`. A database claim serializes license
operations across API instances. Settings reads the verified tier until expiry or revocation, then
uses the Free default. Accounts outages leave the last verified license in place until it expires.
Activation and refresh send the public URL from the API's `NEXTAUTH_URL` and the version from
`apps/web/package.json`. The API image build includes that manifest so the version can be bundled.
Unlink deactivates the credential-matched registration in Accounts before the API resets the local
plan to Free. If the API cannot confirm the unlink, it leaves the local link and license unchanged.
The portal keeps the old registration in history. The next activation uses a new remote
registration ID and credential, while the installation's support ID stays the same.

Prisma models live in `packages/db/prisma/schema.prisma`. The operational model centers on:

```text
Organization
  |- OrganizationMembership -> User
  |- ApiToken -> User (optional creator and revoker)
  |- Property
  |- Tenant
  |- Lease
  |- Invoice
  `- MaintenanceTicket

Property
  |- Unit
  |    |- UnitUtility -> UtilityType
  |    |- UnitAmenity -> AmenityType
  |    `- Note
  |- Lease -> Unit
  |- MaintenanceTicket
  |- Tag (many-to-many)
  `- Note

Lease
  |- LeaseTenant -> Tenant
  `- Invoice

Tenant
  |- EmergencyContact
  |- LeaseTenant -> Lease
  `- Note
```

- An organization owns operational records. Membership gives a user access to an organization and records the organization-level role. Users retain a default organization for fallback routing and account emails; organization switching changes the browser-session route context without changing that default.
- A property holds its address, operational status, contacts, units, leases, tags, and maintenance tickets.
- A lease belongs to a property and unit, supports one or more tenants, and holds rent, dates, and lease status.
- Notes belong to exactly one property, unit, or tenant.
- Organization, property, and tenant images are stored as object keys in PostgreSQL; the image bytes live in object storage. Object keys are partitioned by organization.

Schema changes require a new migration in `packages/db/prisma/migrations`. Do not edit an existing migration after it has been applied. Run `pnpm db:generate` after schema changes and `pnpm db:migrate` to apply migrations locally.

API-token deployment applies the additive token migration before exposing token
creation and REST authentication together. Application rollback retains the table
and existing browser-session secret; pre-token application routes reject bearer-only
requests. Stored, unexpired, unrevoked tokens become usable again when token-aware code returns.
See the [rollout runbook](https://github.com/parcelis/parcelis-docs/blob/docusaurus-docs-site/docusaurus-site/docs/Deployment/api-token-rollout.md).

## Documentation pipeline

User-facing documentation is maintained in [parcelis/parcelis-docs](https://github.com/parcelis/parcelis-docs),
on its `docusaurus-docs-site` branch under `docusaurus-site/docs`. It builds and deploys
independently; no documentation server is included in this monorepo. API documentation is generated
rather than hand-maintained:

```text
apps/api/src/router/public.router.ts
        |
        | pnpm --filter @parcelis/api generate:openapi
        v
apps/api/openapi/parcelis.openapi.json
        |
        | copy to parcelis-docs/docusaurus-site/static/openapi/parcelis.openapi.json
        v
parcelis-docs/docusaurus-site
        |
        | pnpm generate:api
        v
docs/api
```

Update the applicable user guide and generated API reference whenever a user-facing workflow or public API contract changes.
Link companion application and docs PRs and validate the docs with their own tooling;
see [the contribution workflow](CONTRIBUTING.md#documentation-across-repositories).

## Local development

`docker-compose-dev.yml` provides PostgreSQL, pgAdmin, Redis, MinIO, and the MinIO initialization job for host-based development. Redis is password-protected and reserved for background jobs. The initialization job creates the private image bucket, public asset bucket, bucket policy, and local brand assets. `docker-compose.yml` runs published Parcelis application and proxy images with PostgreSQL, Redis, and MinIO.

```bash
pnpm install
cp .env.example .env
# Set SEED_ADMIN_EMAIL, SEED_ORGANIZATION_NAME, and a unique SEED_ADMIN_PASSWORD (12+ chars).
docker compose -f docker-compose-dev.yml up -d
pnpm db:generate
pnpm db:migrate
pnpm db:seed
pnpm dev
```

For starter records, use `pnpm db:seed:demo` in place of `pnpm db:seed` on a local or dedicated demo
database. Demo seed reruns can overwrite or delete existing records.

The usual verification commands are:

```bash
pnpm lint
pnpm typecheck
pnpm build
```

For scoped work, prefer the package-level command, for example `pnpm --filter @parcelis/web typecheck`.

The durable outbox and dispatcher checks can be run with:

```bash
pnpm --filter @parcelis/db test
pnpm --filter @parcelis/worker test
```

## Container deployment

`Dockerfile.app` is the shared application Dockerfile. Its `app` target builds the web and API into `parcelis/apps`, with Supervisor managing both processes and no bundled nginx. Both listen on the container network; only the proxy publishes a host HTTP port. The app health check requests the API and web directly, and the proxy waits for it to pass before starting. Its independent `worker` target copies the compiled worker and its database, email, and jobs packages into `parcelis/worker`, installs only production dependencies, and starts Node directly. Building the worker target does not build the web or API, and the worker image contains no nginx, Supervisor, or web health check. Modular Compose uses this dedicated image and allows 25 seconds for graceful shutdown. Both deployment Compose files require `PARCELIS_VERSION` to select a release or local build that includes the documentation removal. The existing Redis heartbeats report worker readiness through the application status monitor.

Modular HTTP routing lives in `parcelis/proxy`: `/` reaches the web on `app-service:3001`; `/api/*`, `/trpc/*`, `/admin/jobs/*`, and `/healthz` reach the API on `app-service:4000`. Legacy `/docs` requests reach Next.js and redirect to the separately hosted documentation site. The proxy health check covers web and API routing. The `API_INTERNAL_PORT` build argument defaults to `4000`; custom builds must supply the same value to both the app and proxy Dockerfiles. Both application targets set `API_INTERNAL_URL` to the matching loopback API address so web middleware can validate organization access. Modular API traffic passes through one trusted nginx hop. Existing modular deployments must change `API_TRUST_PROXY_HOPS` from `2` to `1` for this topology.

The `single-image` target continues to bundle the web, API, worker, and nginx into `parcelis/parcelis`; its separate worker container still uses that same image. Its separate Supervisor configuration keeps web and API listeners on loopback, with nginx routing the public port `3000`. The same `API_INTERNAL_PORT` build argument renders its internal API port into nginx and Supervisor. A release workflow publishes `apps`, `worker`, `parcelis`, and `proxy` to Docker Hub when a GitHub release is published.

## Design rules

- Keep shared input validation in `@parcelis/schemas`.
- Keep durable data constraints and migrations in `@parcelis/db`.
- Keep reusable visual primitives in `@parcelis/ui`.
- Keep API routes thin: validate input, perform domain/database work, and return a stable contract.
- Prefer transactions for multi-step writes that must remain consistent.
- Treat object storage as a separate persistence boundary: store object keys in PostgreSQL, not file bytes.

## Private bug reports

Active staff submit in-app bug reports through the session-only `bugReports.submit`
tRPC mutation. The API requires an accessible active organization and accepts only
reviewed description plus opt-in sanitized page URL, browser/app version, and up to
three PNG/JPEG/WebP screenshots of 5 MB each. Optional context is off by default and
resets when the drawer closes. Reports go directly through the active
organization's SMTP configuration (or deployment SMTP fallback) to the fixed
`support@parcelis.dev` recipient. No report database records, object-storage uploads,
outbox events, or public GitHub issues are created. The UI retains failed drafts in
page memory for retry; maintainers review email privately outside Parcelis.

The mutation uses multipart FormData through tRPC's non-batched HTTP link. Bundled
nginx configurations enforce a 16 MiB request-size limit only on `/trpc/bugReports.submit`.
The API enforces the same limit while streaming, after tRPC authentication and throttling
and before schema validation. Next.js buffers up to 17 MiB so the API can reject
oversized chunked requests with HTTP 413 rather than parse a truncated upload.
Screenshot file types, sizes, and signatures are checked before email delivery. Existing
per-process email throttling limits submissions to five attempts per staff user in
15 minutes; this is not a distributed quota across replicas.

## Lease operations

The session-only `leaseOperations` tRPC router contains lease settings, renewal,
and termination operations. Listing and detail-page resident edits use the shared
amendment preview/apply flow, including effective roster dates and future invoice recipients. Shared schemas
validate inputs, organization checks scope every record, and lease permissions
are checked independently of property permissions. Mutations use serializable
transactions and revision checks. Lease notes reuse `Note` with an exclusive
`leaseId` subject and a separate `lease_notes` permission resource; parent lease
view permission is required as well. Existing non-administrator roles must be
granted the new note permissions explicitly.

A renewal creates a linked draft and reuses the existing lease wizard and
finalization path for validation, invoices, and activation. A unique predecessor
reference prevents duplicate successor drafts. Renewal creation also checks for
an existing unarchived unit draft inside the serializable transaction and rejects
conflicts before inserting another draft. Renewal copies the effective roster at the
new start date; an archived linked renewal must be explicitly unarchived before resuming.
Creation, finalization, and amendments share one continuation-aware overlap predicate.
Termination rejects pending amendments before changing billing and records its date,
reason, and explicit final-period policy in the activity log, disables continued
month-to-month occupancy, and voids only wholly unpaid later-period invoices.
It requires invoice edit permission when later-period invoices must be voided,
preserves the existing final-period charge, and rejects credits/refunds. A lease
continuing month to month may receive a termination date after its original fixed
term; other fixed leases cannot be extended through termination.
Existing lifecycle reconciliation reads the updated lease from PostgreSQL and
ends occupancy after the final day; immediate past-date termination updates
occupancy in the same transaction. Stale worker jobs cannot revive an ended lease.

Settings, household, renewal, and termination writes record lease activity events.
Termination invoice IDs are redacted from lease activity reads without invoice-view
permission; the stored audit record retains them. Voided invoices cannot be edited.
The listing and detail page share the resident amendment, renewal, termination,
and Notes drawers, mounted outside each dropdown. Listing settings remain in
`LeaseOperationDrawer`; detail-page contract editing uses `LeaseAmendmentDrawer`.
The detail page keeps its desktop buttons, mobile menu, and lifecycle controls.

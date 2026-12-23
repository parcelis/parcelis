<p align="center">
  <img src="https://i.imgur.com/9fKiINL.png" alt="Parcelis Dark Banner" style="text-align:center;" />
</p>
Parcelis (PAR-suhl-iss) is an open-source property management platform for landlords, small operators, and local property teams.

<h4 align="center">
  🚀
  <a href="http://kan.bn/dothuxv6abhw/parcelis-roadmap">Roadmap</a>
    <span>&nbsp; &nbsp; &nbsp; · &nbsp; &nbsp; &nbsp;</span>
  🧩
  <a href="https://github.com/parcelis/parcelis/discussions/categories/ideas">Request a feature</a>
  <span>&nbsp; &nbsp; &nbsp; · &nbsp; &nbsp; &nbsp;</span>
  🐞
  <a href="https://github.com/parcelis/parcelis/issues">Report a bug</a>
  <span>&nbsp; &nbsp; &nbsp; · &nbsp; &nbsp; &nbsp;</span>
  👥💬
  <a href="https://github.com/parcelis/parcelis/discussions">Community Discussions</a>
</h4>

<br />

<p align="center">
<a href="https://discord.gg/4XYkWmVpWH"><img src="https://i.imgur.com/d7JM2wK.png" width="150px" /></a>
<span>&nbsp; &nbsp; &nbsp;</span>
<a href="https://parcelis.dev/"><img width="50" height="50" alt="image" src="https://github.com/user-attachments/assets/9f838f54-df0d-4f52-bfa8-8d21e8c99735" /></a>
<span>&nbsp; &nbsp; &nbsp;</span>
<a href="https://snyk.io/?utm_source=open-source&utm_medium=pg-ptr&utm_campaign=ref-2501-osp&utm_content=pg-cta"><img src="assets/readme/snyk-io-logo.png" alt="Dog logo" width="50" /></a>
</p>



<br />

![GitHub Tag](https://img.shields.io/github/v/tag/parcelis/parcelis) ![Docker Automated build](https://img.shields.io/docker/automated/ndcallahan/parcelis) ![GitHub Actions Workflow Status](https://img.shields.io/github/actions/workflow/status/parcelis/parcelis/publish-images.yml) [![CI](https://github.com/parcelis/parcelis/actions/workflows/ci.yml/badge.svg)](https://github.com/parcelis/parcelis/actions/workflows/ci.yml) [![Linter](https://github.com/parcelis/parcelis/actions/workflows/lint.yml/badge.svg)](https://github.com/parcelis/parcelis/actions/workflows/lint.yml) ![GitHub commit activity](https://img.shields.io/github/commit-activity/m/parcelis/parcelis) ![GitHub Issues](https://img.shields.io/github/issues/parcelis/parcelis) [![Known Vulnerabilities](https://snyk.io/test/github/parcelis/parcelis/badge.svg)](https://snyk.io/test/github/parcelis/parcelis) ![GitHub Pull Requests](https://img.shields.io/github/issues-pr/parcelis/parcelis) ![GitHub Discussions (all)](https://img.shields.io/github/discussions/all/parcelis/parcelis) ![GitHub License](https://img.shields.io/github/license/parcelis/parcelis) [![Contributor Covenant](https://img.shields.io/badge/Contributor%20Covenant-3.0-4baaaa.svg)](CODE_OF_CONDUCT.md) [![first-timers-only](https://img.shields.io/badge/first--timers--only-friendly-blue.svg?style=flat-square)](https://www.firsttimersonly.com/)


<br/>

The `parcelis/parcelis` image can run the full stack on port 3000 with a named volume mounted at `/data`. For [single-container Compose](docker-compose-single-image.yml), copy [`.env.single-image.example`](.env.single-image.example) to `.env.single-image` and fill in your public URL and SMTP settings. If you are upgrading from the older single-image stack with separate `postgres18-data` and `minio-data` volumes, follow the migration notes in [docker-compose-single-image.yml](docker-compose-single-image.yml) and keep your existing `NEXTAUTH_SECRET`, `EMAIL_SETTINGS_ENCRYPTION_KEY`, and `WEBHOOK_ENDPOINT_ENCRYPTION_KEY` values. See [Deploy with Single-Container Compose](https://docs.parcelis.dev/docs/deploy-with-docker-compose-single-image) for first-run setup.

PostgreSQL 18 is the database target for development and deployment. Existing PostgreSQL 16 data must be migrated before starting the updated Compose stack; follow the [PostgreSQL upgrade guide](https://github.com/parcelis/parcelis-docs/blob/main/docusaurus-site/docs/Deployment/upgrade-postgresql.md). The migration retains the original database volume and restores into a separate PostgreSQL 18 volume.

For coordinated backups of the database and uploads, see the [backup and recovery runbook](https://github.com/parcelis/parcelis-docs/blob/69b498fb2e5af634bb76663b819c863956bf10a9/docusaurus-site/docs/Deployment/backup-and-recovery.md). Run the disposable exercise with `node --test scripts/recovery.integration.mjs` after installing workspace dependencies.

## <p align="center"> We are currently under active development. While we have produced a demo website and pre-released versions, this software is not production ready. We will update once we have a basic MVP to pilot.</p>

<br />

## Try the demo

<a href="https://demo.parcelis.dev" target="_blank"><img height="100" src="image.png" /></a>
<p>Click the button above to open the demo</p>

<br />

# 🧩 Features

### Manage your portfolio in one place

Track properties, units, tenants, leases, maintenance, and income in a shared workspace—without relying on disconnected spreadsheets and tools.

### See your portfolio at a glance

Start with a dashboard for occupancy, properties, active leases, monthly rent, priority work, and a property snapshot.

<img src="assets/readme/image-19.png" alt="Dashboard overview" width="800" />

### Organize properties and units

Create and manage properties, units, contacts, tags, photos, notes, occupancy, and lease information. Archive records when they are no longer part of your active workflow without losing their history.

<img src="assets/readme/image-20.png" alt="Property management" width="800" />
<img src="assets/readme/image-21.png" alt="Unit management" width="800" />
<img src="assets/readme/image-22.png" alt="Property details" width="800" />

### Keep complete tenant records

Maintain tenant contact details, emergency contacts, insurance and account status, images, notes, lease history, current balances, and related invoices in one place.

<img src="assets/readme/image-23.png" alt="Tenant records" width="800" />
<img src="assets/readme/image-24.png" alt="Tenant details" width="800" />

### Manage leases and rent income

Connect tenants to units with lease terms and monthly rent. Review rent roll and overdue balances, create itemized invoices, and record payments to keep income activity current.

<img src="assets/readme/image-25.png" alt="Lease management" width="800" />
<img src="assets/readme/image-26.png" alt="Rent income" width="800" />

### Stay on top of maintenance

Create, search, filter, group, and manage maintenance tickets across your portfolio. Track priority, category, requester, unit, entry consent, photos, notes, and the full ticket lifecycle from new to closed or canceled.

<img src="assets/readme/image-27.png" alt="Maintenance tickets" width="800" />
<img src="assets/readme/image-28.png" alt="Maintenance ticket details" width="800" />
<img src="assets/readme/image-29.png" alt="Maintenance ticket workflow" width="800" />

### Keep operational context attached to the work

Add internal notes to properties, tenants, and maintenance tickets so important details stay connected to the relevant record.

<img src="assets/readme/image-30.png" alt="Property notes" width="800" />
<img src="assets/readme/image-31.png" alt="Tenant notes" width="800" />
<img src="assets/readme/image-32.png" alt="Maintenance notes" width="800" />

### Built for growing portfolios

Parcelis supports a consistent operating workflow whether you manage a few homes or a growing portfolio.

### Coming soon

- Tenant-facing online rent payments
- Non-maintenance requests, including move-in, access, and general tenant requests
- Keep properties, tenants, leases, invoices, and maintenance records separate by organization. Authorized users can switch between the organizations they can access.

Parcelis is an open-source operating system for rental teams—bringing portfolio, tenant, maintenance, lease, and income workflows into one place.

## Technology

Parcelis is built with open-source tools and services. See [DEPENDENCIES.md](DEPENDENCIES.md) for the maintained technology inventory and each tool's role.

### Tech Stack

---

<p align="left">
  <a href="https://nextjs.org/"><img src="https://img.shields.io/badge/Next.js-000000?logo=nextdotjs&logoColor=white&style=flat-square" alt="Next.js"></a>
  <a href="https://react.dev/"><img src="https://img.shields.io/badge/React-20232A?logo=react&logoColor=61DAFB&style=flat-square" alt="React"></a>
  <a href="https://www.typescriptlang.org/"><img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white&style=flat-square" alt="TypeScript"></a>
  <a href="https://www.prisma.io/"><img src="https://img.shields.io/badge/Prisma-2D3748?logo=prisma&logoColor=white&style=flat-square" alt="Prisma"></a>
  <a href="https://www.postgresql.org/"><img src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white&style=flat-square" alt="PostgreSQL"></a>
  <a href="https://tailwindcss.com/"><img src="https://img.shields.io/badge/Tailwind_CSS-06B6D4?logo=tailwindcss&logoColor=white&style=flat-square" alt="Tailwind CSS"></a>
</p>

| Area                          | Technology                                                                                                                                                                                                             |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web app                       | [Next.js](https://nextjs.org/) and [React](https://react.dev/)                                                                                                                                                         |
| API                           | Separate [Next.js](https://nextjs.org/) and [tRPC](https://trpc.io/)                                                                                                                                                   |
| Data and validation           | [PostgreSQL](https://www.postgresql.org/), [Prisma](https://www.prisma.io/), and [Zod](https://zod.dev/)                                                                                                               |
| Object storage                | [MinIO](https://min.io/) with the S3-compatible AWS SDK                                                                                                                                                                |
| Interface                     | [Tailwind CSS](https://tailwindcss.com/), [Radix UI](https://www.radix-ui.com/), and [Lucide](https://lucide.dev/)                                                                                                     |
| Documentation                 | [Docusaurus](https://docusaurus.io/) and [MDX](https://mdxjs.com/) located at parcelis/parcelis-docs                                                                                                                                                    |
| Tooling                       | [TypeScript](https://www.typescriptlang.org/), [pnpm](https://pnpm.io/), [Turborepo](https://turbo.build/), [Playwright](https://playwright.dev/), [ESLint](https://eslint.org/), and [Prettier](https://prettier.io/) |
| Local services and deployment | [Docker Compose](https://docs.docker.com/compose/)                                                                                                                                                                     |

## Service status POC

For a local service-health dashboard, build `@parcelis/jobs` and configure
`STATUS_TLS_KEY_FILE` and `STATUS_TLS_CERT_FILE` with absolute paths to a matching
PEM private key and X.509 certificate. Run `pnpm status` and open
`https://127.0.0.1:40020` with a client that trusts the certificate. To use
`http://localhost/status`, set the web process’s `STATUS_INTERNAL_URL` to the HTTPS
monitor URL and configure its certificate trust before starting the web app. See the
[status monitor POC guide](https://docs.parcelis.dev/status-monitor)
for configuration, checks, and limitations.
Use `pnpm status:dev` while editing the monitor to restart it automatically on source changes.

## Contributing

Every contribution is appreciated, from bug reports to pull requests. Before implementing a new feature or changing the API, please open an issue so the approach can be discussed first. See [CONTRIBUTING.md](CONTRIBUTING.md) for environment setup, contributor expectations, and the Conventional Commit format enforced for pull requests.

### Not sure where to start?

Browse [good first issues](https://github.com/parcelis/parcelis/labels/good%20first%20issue) for approachable contributions.

### How the repository is organized

Parcelis is a pnpm/Turbo monorepo. At a high level, it contains:

- [`apps/web`](apps/web): the main Parcelis web app.
- [`apps/api`](apps/api): the service that handles app data and requests.
- [`apps/worker`](apps/worker): background job processing, published as `parcelis/worker` for the modular stack and bundled in `parcelis/parcelis` for the single-image stack.
- Documentation is hosted at [docs.parcelis.dev](https://docs.parcelis.dev/) and maintained separately in [parcelis/parcelis-docs](https://github.com/parcelis/parcelis-docs); see the [documentation contribution workflow](CONTRIBUTING.md#documentation-across-repositories).
- [`packages/ui`](packages/ui): reusable interface components and branding.
- [`packages/schemas`](packages/schemas): shared rules for validating app data.
- [`packages/db`](packages/db): database definitions, updates, and access code.
- [`packages/config`](packages/config): shared development-tool configuration.

For detailed local setup and contributor workflows, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Installation identity

Parcelis creates a persistent installation ID when the first account is successfully created or
administrator seeding runs without an existing ID, including on installations that already have accounts.
Restarts and administrator seed runs preserve an existing ID. The ID identifies the
installation and does not require enrollment or connectivity to Parcelis Accounts. See the
[installation identity guide](https://docs.parcelis.dev/installation-identity) for persistence and backup behavior.

## Licensing

Parcelis is licensed under the GNU Affero General Public License version 3. See
[LICENSING.md](LICENSING.md) for details.
<br />
<br />
<br />
<br />

## Thank you to our contributors!

Parcelis exists to push rental and property‑management software into a better future. Your involvement strengthens the platform and the community behind it. Thanks for helping shape what comes next.
<br />
<br />
<a href="https://github.com/parcelis/parcelis/graphs/contributors">
<img src="https://contrib.rocks/image?repo=parcelis/parcelis" alt="Project contributors" />
</a>

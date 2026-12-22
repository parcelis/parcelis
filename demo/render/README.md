# Render demo deployment

This folder contains Render-only commands for serving the web app and API from one Web Service. It does not change the application's normal development or production scripts.

Configure the Render service with:

```text
Build Command: node demo/render/build.mjs
Pre-Deploy Command: node demo/render/prepare.mjs
Start Command: node demo/render/start.mjs
```

Set these environment variables:

```ini
DATABASE_URL=<Render PostgreSQL internal connection string>
WEB_ORIGIN=https://<your-service>.onrender.com
SEED_ADMIN_PASSWORD=<a unique password of at least 12 characters>
SEED_ADMIN_EMAIL=<demo administrator email>
SEED_ORGANIZATION_NAME=Parcelis Property Management
NEXTAUTH_URL=https://<your-service>.onrender.com
NEXTAUTH_SECRET=<a private random secret shared by web and API>
```

Leave `NEXT_PUBLIC_API_URL` and `API_INTERNAL_URL` unset in Render. The scripts set the two API URLs to the local API. NextAuth uses host-only Secure cookies for the configured HTTPS public URL.

The API starts its separate Next.js runtime on the internal API port. The build
command produces the Next.js API; the web app remains a separate process.

The pre-deploy command applies migrations and explicitly seeds demo data. If `SEED_ORGANIZATION_NAME`
is unset, it uses `Parcelis Property Management`. Use this command with a dedicated demo database.
Each deployment reruns demo seeding and may overwrite or delete existing sample records.
Sign in using the configured `SEED_ADMIN_EMAIL` and `SEED_ADMIN_PASSWORD`.

To display a public demo account on the sign-in page, set `DEMO_LOGIN_EMAIL` and
`DEMO_LOGIN_PASSWORD` on the Render web service, then rebuild and deploy.
Both values must match an existing demo account. They are visible to anyone who visits the page,
so use credentials dedicated to the public demo. Leave either variable unset to hide the panel.
The API uses `DEMO_LOGIN_EMAIL` to block password changes for the public demo account.
If the API runs on a separate service, set the same email on that service.

For a local preview, set the same variables in the repository root `.env` and restart your
development server or rebuild your local production build.

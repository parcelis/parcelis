import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { setTimeout } from "node:timers/promises";
import test from "node:test";

const docker = (args, input, env = process.env) =>
  execFileSync("docker", args, { input, env, stdio: ["pipe", "pipe", "pipe"], timeout: 120_000 });

test("restore a coordinated PostgreSQL and S3 backup into empty services", async (t) => {
  const prefix = `parcelis-recovery-${randomUUID()}`;
  const network = `${prefix}-net`;
  const containers = [];
  const credentials = {
    postgres: randomBytes(24).toString("hex"),
    storage: randomBytes(24).toString("hex"),
    admin: randomBytes(24).toString("hex"),
  };
  const verifyBrowser = process.env.PARCELIS_RECOVERY_BROWSER === "1";
  if (verifyBrowser) {
    const lockRoot = new URL("../.parcelis/", import.meta.url);
    const lock = new URL("recovery-browser.lock/", lockRoot);
    mkdirSync(lockRoot, { recursive: true });
    try {
      mkdirSync(lock);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      throw new Error(
        "This checkout already has a browser rehearsal lock at .parcelis/recovery-browser.lock. " +
          "For an interrupted rehearsal, stop its servers, restore any next-env.d.ts files that reference " +
          ".next/recovery-* from the corresponding backups in the lock directory, then remove the lock directory.",
        { cause: error },
      );
    }

    try {
      for (const app of ["api", "web"]) {
        const types = readFileSync(new URL(`../apps/${app}/next-env.d.ts`, import.meta.url), "utf8");
        if (types.includes("./.next/recovery-")) {
          throw new Error(`Regenerate apps/${app}/next-env.d.ts with Next.js typegen before running the rehearsal.`);
        }
        writeFileSync(new URL(`${app}.next-env.d.ts`, lock), types);
      }
    } catch (error) {
      rmSync(lock, { recursive: true });
      throw error;
    }
    t.after(() => {
      for (const app of ["api", "web"]) {
        const types = readFileSync(new URL(`../apps/${app}/next-env.d.ts`, import.meta.url), "utf8");
        if (types.includes("./.next/recovery-")) return;
      }
      rmSync(lock, { recursive: true });
    });
  }
  docker(["network", "create", network]);
  t.after(() => {
    for (const container of containers.reverse()) docker(["rm", "-fv", container]);
    docker(["network", "rm", network]);
  });

  function start(name, args, environment) {
    const container = `${prefix}-${name}`;
    docker(["run", "-d", "--name", container, "--network", network, "--network-alias", name, ...args], undefined, {
      ...process.env,
      ...environment,
    });
    containers.push(container);
    return container;
  }

  async function ready(check) {
    for (let attempt = 0; attempt < 45; attempt++) {
      try {
        check();
        return;
      } catch (error) {
        if (attempt === 44) throw error;
        await setTimeout(1000);
      }
    }
  }

  function pg(container, args, input) {
    return docker(["exec", "-i", container, ...args], input);
  }

  const sql = (container, command) =>
    pg(container, ["psql", "-XqAt", "-v", "ON_ERROR_STOP=1", "-U", "parcelis", "-c", command]).toString().trim();

  const database = (name) =>
    start(
      name,
      ["-p", "127.0.0.1::5432", "-e", "POSTGRES_USER=parcelis", "-e", "POSTGRES_PASSWORD", "postgres:18-alpine"],
      { POSTGRES_PASSWORD: credentials.postgres },
    );
  const storage = (name) =>
    start(
      name,
      [
        "-e",
        "MINIO_ROOT_USER=recovery",
        "-e",
        "MINIO_ROOT_PASSWORD",
        ...(verifyBrowser ? ["-p", "127.0.0.1::9000"] : []),
        "minio/minio@sha256:14cea493d9a34af32f524e538b8346cf79f3321eff8e708c1e2960462bd8936e",
        "server",
        "/data",
      ],
      { MINIO_ROOT_PASSWORD: credentials.storage },
    );

  const source = database("source-db");
  storage("source-s3");
  const destination = database("restore-db");
  storage("restore-s3");

  function mc(server, args, input) {
    return docker(
      [
        "run",
        "--rm",
        "-i",
        "--network",
        network,
        "-e",
        "MC_HOST_store",
        "minio/mc@sha256:a7fe349ef4bd8521fb8497f55c6042871b2ae640607cf99d9bede5e9bdf11727",
        ...args,
      ],
      input,
      { ...process.env, MC_HOST_store: `http://recovery:${credentials.storage}@${server}:9000` },
    );
  }

  await ready(() => {
    for (const container of [source, destination]) {
      pg(container, ["pg_isready", "-h", "127.0.0.1", "-U", "parcelis"]);
    }
    for (const server of ["source-s3", "restore-s3"]) mc(server, ["ls", "store"]);
  });

  for (const server of ["source-s3", "restore-s3"]) mc(server, ["mb", "store/uploads"]);
  function parcelis(container, args) {
    const address = docker(["port", container, "5432"]).toString().trim();
    return execFileSync(process.execPath, args, {
      cwd: new URL("../packages/db/", import.meta.url),
      env: {
        ...process.env,
        DATABASE_URL: `postgresql://parcelis:${credentials.postgres}@${address}/parcelis?schema=public`,
        ENVIRONMENT: "test",
        SEED_ADMIN_EMAIL: "recovery@example.test",
        SEED_ADMIN_PASSWORD: credentials.admin,
        SEED_ORGANIZATION_NAME: "Recovery drill",
      },
      timeout: 120_000,
    }).toString();
  }

  parcelis(source, ["node_modules/prisma/build/index.js", "migrate", "deploy"]);
  parcelis(source, ["prisma/seed.mjs", "--demo"]);
  const propertyId = Number(sql(source, 'SELECT min(id) FROM "Property"'));
  assert.ok(Number.isSafeInteger(propertyId) && propertyId > 0);
  const key = `properties/${propertyId}/inspection.png`;
  const file = readFileSync(new URL("../apps/web/public/brand/parcelis-fullmark-light.png", import.meta.url));
  mc("source-s3", ["pipe", `store/uploads/${key}`], file);
  sql(source, `UPDATE "Property" SET "imageObjectKey" = '${key}' WHERE id = ${propertyId}`);

  const records = (container, table) =>
    JSON.parse(sql(container, `SELECT jsonb_agg(to_jsonb(record) ORDER BY id) FROM "${table}" record`));

  const dump = pg(source, ["pg_dump", "-Fc", "-U", "parcelis", "parcelis"]);
  const objectBackup = mc("source-s3", ["cat", `store/uploads/${key}`]);
  pg(destination, ["pg_restore", "--exit-on-error", "--single-transaction", "-U", "parcelis", "-d", "parcelis"], dump);
  mc("restore-s3", ["pipe", `store/uploads/${key}`], objectBackup);

  for (const table of ["Property", "Tenant", "Lease", "Invoice"]) {
    const expected = records(source, table);
    assert.ok(expected?.length > 0, `Missing demo records for ${table}`);
    assert.deepEqual(records(destination, table), expected);
    t.diagnostic(`Restored ${expected.length} ${table} records`);
  }
  const linkedKey = sql(destination, `SELECT "imageObjectKey" FROM "Property" WHERE id = ${propertyId}`);
  assert.equal(linkedKey, key);
  assert.deepEqual(mc("restore-s3", ["cat", `store/uploads/${linkedKey}`]), file);
  assert.match(
    parcelis(destination, ["node_modules/prisma/build/index.js", "migrate", "status"]),
    /schema is up to date/i,
  );
  assert.equal(
    sql(destination, `UPDATE "Property" SET name = 'After restore' WHERE id = ${propertyId} RETURNING name`),
    "After restore",
  );
  if (verifyBrowser) {
    await checkBrowser(destination, `${prefix}-restore-s3`, propertyId, file, credentials);
  }
});

async function freePort() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

async function checkBrowser(database, storage, propertyId, file, credentials) {
  const { chromium, expect } = await import("@playwright/test");
  const apiPort = await freePort();
  const webPort = await freePort();
  const web = `http://localhost:${webPort}`;
  const api = `http://127.0.0.1:${apiPort}`;
  const env = {
    ...process.env,
    ENVIRONMENT: "development",
    PARCELIS_NEXT_DIST_DIR: `.next/recovery-${randomUUID()}`,
    DATABASE_URL: `postgresql://parcelis:${credentials.postgres}@${docker(["port", database, "5432"]).toString().trim()}/parcelis?schema=public`,
    S3_ENDPOINT: `http://${docker(["port", storage, "9000"]).toString().trim()}`,
    S3_PUBLIC_ENDPOINT: `http://${docker(["port", storage, "9000"]).toString().trim()}`,
    S3_BUCKET: "uploads",
    S3_ACCESS_KEY_ID: "recovery",
    S3_SECRET_ACCESS_KEY: credentials.storage,
    NEXTAUTH_URL: web,
    NEXTAUTH_SECRET: randomUUID(),
    WEB_ORIGIN: web,
    NEXT_PUBLIC_API_URL: api,
    API_INTERNAL_URL: api,
    API_HOSTNAME: "127.0.0.1",
    REDIS_URL: `redis://:${randomBytes(24).toString("hex")}@127.0.0.1:1`,
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: "1",
    API_PORT: String(apiPort),
    PORT: String(webPort),
  };
  const processes = [];
  function start(app, args) {
    const child = spawn(process.execPath, args, {
      cwd: new URL(`../apps/${app}/`, import.meta.url),
      env,
      stdio: "inherit",
      detached: true,
    });
    const types = new URL(`../apps/${app}/next-env.d.ts`, import.meta.url);
    processes.push({ child, types, originalTypes: readFileSync(types, "utf8") });
  }
  let browser;
  try {
    start("api", ["scripts/start.mjs", "--dev"]);
    start("web", ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", String(webPort)]);
    await expect
      .poll(
        async () => {
          try {
            return (await fetch(`${web}/login`, { signal: AbortSignal.timeout(3000) })).status;
          } catch {
            return 0;
          }
        },
        { timeout: 120_000 },
      )
      .toBe(200);
    browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
    const page = await browser.newPage();
    await page.goto(`${web}/login`);
    await page.getByRole("textbox", { name: "Email address" }).fill("recovery@example.test");
    await page.getByRole("textbox", { name: "Password" }).fill(credentials.admin);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).not.toHaveURL(/\/login/, { timeout: 60_000 });
    await page.goto(`${web}/properties/${propertyId}`);
    const image = page.getByRole("img", { name: "After restore property", exact: true });
    await expect(image).toBeVisible({ timeout: 60_000 });
    await expect.poll(() => image.evaluate((element) => element.naturalWidth)).toBeGreaterThan(0);
    const response = await page.request.get(await image.getAttribute("src"));
    assert.equal(response.status(), 200);
    assert.deepEqual(await response.body(), file);
  } finally {
    await browser?.close();
    await Promise.all(
      processes.map(async ({ child, types, originalTypes }) => {
        if (child.exitCode === null && child.signalCode === null) {
          const exited = once(child, "exit");
          process.kill(-child.pid, "SIGTERM");
          await exited;
        }
        if (readFileSync(types, "utf8").includes(env.PARCELIS_NEXT_DIST_DIR)) {
          writeFileSync(types, originalTypes);
        }
        rmSync(new URL(env.PARCELIS_NEXT_DIST_DIR, types), { recursive: true, force: true });
      }),
    );
  }
}

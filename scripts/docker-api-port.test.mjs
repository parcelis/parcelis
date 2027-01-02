import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("Docker keeps direct proxy routes and application listeners on matching API ports", () => {
  const dockerfile = readFileSync(new URL("../hosting/docker/Dockerfile.app", import.meta.url), "utf8");
  const defaultPort = dockerfile.match(/^ARG API_INTERNAL_PORT=(\d+)$/m)?.[1];
  assert.ok(defaultPort);
  assert.match(dockerfile, /sed -i "s\/__API_INTERNAL_PORT__\/\$\{API_INTERNAL_PORT\}\/g"/);
  const proxyDockerfile = readFileSync(new URL("../hosting/docker/proxy/Dockerfile", import.meta.url), "utf8");
  assert.equal(proxyDockerfile.match(/^ARG API_INTERNAL_PORT=(\d+)$/m)?.[1], defaultPort);
  assert.ok(
    proxyDockerfile.includes(
      'RUN sed -i "s/__API_INTERNAL_PORT__/${API_INTERNAL_PORT}/g" /etc/nginx/conf.d/default.conf',
    ),
    "Proxy image must render the API port in its nginx configuration",
  );
  for (const port of [defaultPort, "4100"]) {
    const render = (file) => execFileSync("sed", [`s/__API_INTERNAL_PORT__/${port}/g`, file], { encoding: "utf8" });
    const modularSupervisor = render(new URL("../hosting/docker/app/supervisord.conf", import.meta.url).pathname);
    const proxy = render(new URL("../hosting/docker/proxy/nginx.conf", import.meta.url).pathname);
    assert.match(modularSupervisor, new RegExp(`API_PORT="${port}",API_HOSTNAME="0\\.0\\.0\\.0"`));
    assert.match(modularSupervisor, /--hostname 0\.0\.0\.0 --port 3001/);
    assert.ok(!modularSupervisor.includes("[program:nginx]"));
    assert.ok(!proxy.includes("__API_INTERNAL_PORT__"));
    for (const location of ["^~ /api/", "^~ /admin/jobs/", "= /trpc/bugReports.submit", "^~ /trpc/"]) {
      assert.ok(
        proxy.includes(
          `location ${location} {\n${location.includes("bugReports") ? "    client_max_body_size 16m;\n" : ""}    proxy_pass http://app-service:${port};`,
        ),
        location,
      );
    }
    assert.ok(proxy.includes(`proxy_pass http://app-service:${port}/api/v1/health;`));
    assert.ok(proxy.includes("location / {\n    proxy_pass http://app-service:3001;"));
    assert.ok(!proxy.includes("docs-service"));

    const nginx = render(new URL("../hosting/docker/single-image/nginx.conf", import.meta.url).pathname);
    const supervisor = render(new URL("../hosting/docker/single-image/supervisord.conf", import.meta.url).pathname);
    const apiPort = supervisor.match(/environment=API_PORT="(\d+)"/)?.[1];
    assert.equal(apiPort, port);
    const upstreamPorts = Array.from(nginx.matchAll(/proxy_pass http:\/\/127\.0\.0\.1:(\d+);/g), ([, value]) => value);
    assert.deepEqual(upstreamPorts, [apiPort, apiPort, apiPort, apiPort, "3001"]);
    assert.ok(!nginx.includes("__API_INTERNAL_PORT__"));
    assert.ok(!supervisor.includes("__API_INTERNAL_PORT__"));
    assert.ok(supervisor.includes("[program:nginx]"));
    assert.ok(supervisor.includes('API_HOSTNAME="127.0.0.1"'));
    assert.ok(nginx.includes(`proxy_pass http://127.0.0.1:${apiPort}/api/v1/health;`));
  }
});

test("single-image health waits for nginx to serve bundled buckets", (t) => {
  const dockerfile = readFileSync(new URL("../hosting/docker/Dockerfile.app", import.meta.url), "utf8");
  const singleImage = dockerfile.split("FROM runtime-base AS single-image\n")[1];
  const healthcheck = singleImage.match(/HEALTHCHECK[^\n]+\\\n +CMD ([\s\S]+?)\nENTRYPOINT/)?.[1];
  assert.ok(healthcheck);
  const cwd = mkdtempSync(join(tmpdir(), "parcelis-storage-health-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const check = () =>
    spawnSync(
      "sh",
      [
        "-c",
        `supervisorctl() { [ "$*" = "-c /etc/supervisord.conf status api web nginx" ]; }
wget() { :; }
${healthcheck.replaceAll("/run/parcelis/", "")}`,
      ],
      { cwd },
    ).status;

  writeFileSync(join(cwd, "storage.conf"), "");
  assert.equal(check(), 0, "external storage does not use the nginx gate");
  writeFileSync(join(cwd, "storage.conf"), "bundled bucket routes");
  assert.equal(check(), 1, "healthy HTTP probes alone do not open the gate");
  writeFileSync(join(cwd, "storage-ready"), "");
  assert.equal(check(), 0, "bundled storage is ready once the gate opens");
});

test("single-image bounds the full worker startup handoff before opening nginx", (t) => {
  const entrypoint = readFileSync(new URL("../hosting/docker/single-image/entrypoint.sh", import.meta.url), "utf8");
  const worker = entrypoint.match(/^start_worker\(\) \{[\s\S]+?^\}/m)?.[0];
  const startup = entrypoint.match(/^supervisorctl start api web\n[\s\S]+?^supervisorctl start nginx$/m)?.[0];
  assert.ok(worker?.includes("wait(timeout=10)"));
  assert.ok(startup);

  const cwd = mkdtempSync(join(tmpdir(), "parcelis-worker-ready-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(
    join(cwd, "supervisorctl"),
    `#!/bin/sh
shift 2
if [ "$*" = "$BLOCKED_CALL" ]; then
  sleep 30
fi
case "$*" in
  'pid worker') echo 42 ;;
  'start worker') echo "$*"; exit "$WORKER_START_STATUS" ;;
  *) echo "$*" ;;
esac
`,
    { mode: 0o755 },
  );
  writeFileSync(
    join(cwd, "cat"),
    `#!/bin/sh
if [ "$BLOCKED_CALL" = "read marker" ]; then
  sleep 30
fi
exec /bin/cat "$@"
`,
    { mode: 0o755 },
  );

  const check = ({ runWorker = true, markerPid = "42", startStatus = 0, blockedCall = "" } = {}) => {
    writeFileSync(join(cwd, "ready"), markerPid);
    const result = spawnSync(
      "sh",
      [
        "-ec",
        `run_worker=$1
supervisorctl() { command supervisorctl -c /etc/supervisord.conf "$@"; }
${worker.replace("wait(timeout=10)", "wait(timeout=0.3)").replace("/run/parcelis/worker/ready", "ready")}
${startup}`,
        "test-worker-readiness",
        String(runWorker),
      ],
      {
        cwd,
        encoding: "utf8",
        timeout: 4_000,
        env: {
          ...process.env,
          PATH: `${cwd}:${process.env.PATH}`,
          BLOCKED_CALL: blockedCall,
          WORKER_START_STATUS: String(startStatus),
        },
      },
    );
    assert.ifError(result.error);
    assert.equal(result.status, 0);
    assert.match(result.stdout, /start nginx\n$/);
    return result;
  };

  const ready = check();
  assert.equal(ready.stdout, "start api web\nstart worker\nstart nginx\n");
  assert.equal(ready.stderr, "");

  for (const blockedCall of ["start worker", "pid worker", "read marker"]) {
    assert.match(check({ blockedCall }).stderr, /Worker did not become ready during startup/);
  }
  assert.match(check({ markerPid: "41" }).stderr, /Worker did not become ready during startup/);
  assert.match(check({ startStatus: 1 }).stderr, /Worker did not become ready during startup/);

  const disabled = check({ runWorker: false, blockedCall: "start worker" });
  assert.equal(disabled.stdout, "start api web\nstart nginx\n");
  assert.equal(disabled.stderr, "");
});

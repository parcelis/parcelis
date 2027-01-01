import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL("../.github/workflows/publish-docker-images.yml", import.meta.url),
  "utf8",
);
const [build, publish] = workflow.split("\n  publish:\n");
const images = publish.match(/image: \[([^\]]+)\]/)?.[1].split(", ") ?? [];

test("release publishing covers every Parcelis runtime image used by Compose", () => {
  const published = new Set(images.map((image) => `parcelis/${image}`));
  const services = new Set(["app-service", "migrate-service", "worker-service", "proxy-service"]);
  const expectedServices = {
    "docker-compose.yml": 4,
    "docker-compose-single-image.yml": 1,
  };
  const expectedTagByFile = {
    "docker-compose.yml": /^\$\{PARCELIS_VERSION:\?[^{}]+\}$/,
    "docker-compose-single-image.yml": /^latest$/,
  };
  for (const [file, expected] of Object.entries(expectedServices)) {
    const compose = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    let checked = 0;
    for (const [, service, image, tag] of compose.matchAll(/^ {2}([\w-]+):\n {4}image: ([^:\s]+):(.+)$/gm)) {
      if (!services.has(service)) continue;
      assert.ok(published.has(image), `${file}: ${service} uses ${image}, which CI does not publish`);
      assert.match(
        tag,
        expectedTagByFile[file],
        `${file}: ${service} image tag does not match the expected release policy`,
      );
      checked++;
    }
    assert.equal(checked, expected);
  }
  assert.match(build, /IMAGE: parcelis\/apps\n\s+DOCKERFILE: hosting\/Dockerfile\.app\n\s+TARGET: app\n/);
});

test("all native builds must succeed before publishing multi-platform tags", () => {
  assert.doesNotMatch(workflow, /setup-qemu-action/);
  assert.match(build, /outputs: type=oci,/);
  assert.doesNotMatch(build, /docker\/login-action|\bsecrets\.|push:\s+true|push-by-digest/);
  assert.doesNotMatch(build, /imagetools create/);
  const expectedBuilds = images.flatMap((image) => [`build_${image}_amd64`, `build_${image}_arm64`]);
  const dependencies = [...publish.matchAll(/^ {6}- (build_\w+)$/gm)].map(([, job]) => job);
  assert.deepEqual(dependencies, expectedBuilds);
  const runners = [...build.matchAll(/^ {2}(build_\w+):\n {4}runs-on: (\S+)$/gm)];
  assert.deepEqual(runners.map(([, job, runner]) => [job, runner]), expectedBuilds.map((job) => [
    job,
    job.endsWith("_arm64") ? "ubuntu-24.04-arm" : "ubuntu-24.04",
  ]));
  assert.match(build, /platforms: linux\/\$\{\{ runner\.arch == 'ARM64' && 'arm64' \|\| 'amd64' \}\}/);
  assert.doesNotMatch(publish, /\n {4}if:/);
  assert.match(publish, /for arch in amd64 arm64/);
  assert.match(publish, /skopeo copy --all --preserve-digests/);
  assert.match(publish, /docker buildx imagetools create .*"\$\{image_refs\[@\]\}"/);
});

test("publishers download only the artifact IDs from their two build jobs", () => {
  assert.match(build, /artifact_id: \$\{\{ steps\.upload\.outputs\.artifact-id \}\}/);
  assert.match(publish, /AMD64_ARTIFACT_ID: \$\{\{ needs\[format\('build_\{0\}_amd64', matrix\.image\)\]\.outputs\.artifact_id \}\}/);
  assert.match(publish, /ARM64_ARTIFACT_ID: \$\{\{ needs\[format\('build_\{0\}_arm64', matrix\.image\)\]\.outputs\.artifact_id \}\}/);
  assert.match(publish, /artifact-ids: \$\{\{ env\.AMD64_ARTIFACT_ID \}\}\n\s+path: \$\{\{ runner\.temp \}\}\/images\/amd64/);
  assert.match(publish, /artifact-ids: \$\{\{ env\.ARM64_ARTIFACT_ID \}\}\n\s+path: \$\{\{ runner\.temp \}\}\/images\/arm64/);
  assert.doesNotMatch(publish, /pattern:|merge-multiple:/);
  const guard = publish.match(/Require both build artifact IDs\n\s+run: \|\n([\s\S]*?)\n\s+shell: bash/)?.[1];
  assert.ok(guard);
  assert.ok(publish.indexOf(guard) < publish.indexOf("Download AMD64 build"));
  for (const [amd64, arm64, expectedStatus] of [
    ["101", "102", 0],
    ["", "102", 1],
    ["101", "", 1],
    ["101,103", "102", 1],
    ["101", "102x", 1],
    ["101", "101", 1],
  ]) {
    const result = spawnSync("bash", ["-eo", "pipefail", "-c", guard], {
      env: { ...process.env, AMD64_ARTIFACT_ID: amd64, ARM64_ARTIFACT_ID: arm64 },
    });
    assert.equal(result.status, expectedStatus, result.stderr?.toString());
  }
});

test("the API Docker build includes the web package manifest used for the app version", () => {
  const dockerfile = readFileSync(new URL("../hosting/Dockerfile.app", import.meta.url), "utf8");
  assert.match(
    dockerfile,
    /FROM base AS api-build\n[\s\S]*?COPY apps\/web\/package\.json apps\/web\/package\.json\n[\s\S]*?RUN pnpm .*@parcelis\/api build/,
  );
});

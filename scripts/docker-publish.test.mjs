import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const workflow = readFileSync(
  new URL("../.github/workflows/publish-docker-images.yml", import.meta.url),
  "utf8",
);

test("release publishing covers every Parcelis runtime image used by Compose", () => {
  const images = workflow.match(/image: &images \[([^\]]+)\]/)?.[1];
  assert.ok(images);
  assert.match(workflow, /image: \*images/);
  const published = new Set(images.split(", ").map((image) => `parcelis/${image}`));
  const services = new Set(["app-service", "migrate-service", "worker-service", "proxy-service"]);
  for (const file of ["docker-compose.yml", "docker-compose-single-image.yml"]) {
    const compose = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    let checked = 0;
    for (const [, service, image, tag] of compose.matchAll(/^ {2}([\w-]+):\n {4}image: ([^:\s]+):(.+)$/gm)) {
      if (!services.has(service)) continue;
      assert.ok(published.has(image), `${file}: ${service} uses ${image}, which CI does not publish`);
      assert.match(
        tag,
        /^\$\{PARCELIS_VERSION:\?[^{}]+\}$/,
        `${file}: ${service} must require an explicit compatible image tag`,
      );
      checked++;
    }
    assert.equal(checked, file === "docker-compose.yml" ? 4 : 3);
  }
  assert.match(workflow, /- image: apps\n\s+file: Dockerfile\.app\n\s+target: app\n/);
});

test("all native builds must succeed before publishing multi-platform tags", () => {
  assert.match(workflow, /IMAGE: parcelis\/\$\{\{ matrix\.image \}\}/);
  assert.match(workflow, /runs-on: \$\{\{ matrix\.runner \}\}/);
  assert.match(workflow, /arch: \[amd64, arm64\]/);
  assert.match(workflow, /arch: amd64\n\s+runner: ubuntu-24\.04\n/);
  assert.match(workflow, /arch: arm64\n\s+runner: ubuntu-24\.04-arm\n/);
  assert.match(workflow, /platforms: linux\/\$\{\{ matrix\.arch \}\}/);
  assert.doesNotMatch(workflow, /setup-qemu-action/);
  const [build, publish] = workflow.split("\n  publish:\n");
  assert.match(build, /outputs: type=oci,/);
  assert.doesNotMatch(build, /docker\/login-action|\bsecrets\.|push:\s+true|push-by-digest/);
  assert.doesNotMatch(build, /imagetools create/);
  assert.match(publish, /^\s+needs: build\n/);
  assert.doesNotMatch(publish, /\n {4}if:/);
  assert.match(publish, /for arch in amd64 arm64/);
  assert.match(publish, /skopeo copy --all --preserve-digests/);
  assert.match(publish, /docker buildx imagetools create .*"\$\{image_refs\[@\]\}"/);
});

test("the API Docker build includes the web package manifest used for the app version", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile.app", import.meta.url), "utf8");
  assert.match(
    dockerfile,
    /FROM base AS api-build\n[\s\S]*?COPY apps\/web\/package\.json apps\/web\/package\.json\n[\s\S]*?RUN pnpm .*@parcelis\/api build/,
  );
});

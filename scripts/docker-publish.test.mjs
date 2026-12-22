import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("release publishing covers every Parcelis runtime image used by Compose", () => {
  const workflow = readFileSync(new URL("../.github/workflows/publish-docker-images.yml", import.meta.url), "utf8");
  assert.match(workflow, /images: parcelis\/\$\{\{ matrix\.image \}\}/);
  const published = new Set(Array.from(workflow.matchAll(/^\s+- image: (\S+)/gm), ([, image]) => `parcelis/${image}`));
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
  assert.match(workflow, /docker\/setup-qemu-action@v4\.4\.0/);
  assert.match(workflow, /docker\/setup-buildx-action@v4\.4\.1/);
  assert.match(workflow, /platforms:\s+linux\/amd64,linux\/arm64/);
});

test("the API Docker build includes the web package manifest used for the app version", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile.app", import.meta.url), "utf8");
  assert.match(
    dockerfile,
    /FROM base AS api-build\n[\s\S]*?COPY apps\/web\/package\.json apps\/web\/package\.json\n[\s\S]*?RUN pnpm .*@parcelis\/api build/,
  );
});

test("multi-platform Docker builds do not run Prisma scripts under emulation", () => {
  const dockerfile = readFileSync(new URL("../Dockerfile.app", import.meta.url), "utf8");
  assert.match(dockerfile, /FROM --platform=\$BUILDPLATFORM[\s\S]*?AS prisma-generate/);
  assert.match(dockerfile, /&& pnpm --filter @parcelis\/db db:generate/);
  assert.doesNotMatch(dockerfile, /RUN pnpm install(?![^\n]*--ignore-scripts)[^\n]*(?:\n|$)/);
});

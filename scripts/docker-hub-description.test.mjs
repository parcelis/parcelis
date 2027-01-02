import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import test from "node:test";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDockerHubDescription } from "./docker-hub-description.mjs";

const repository = "parcelis/parcelis";
const revision = "0123456789abcdef0123456789abcdef01234567";
const baseUrl = `https://raw.githubusercontent.com/${repository}/${revision}/assets/docker/hub/`;
const sourceUrl = `https://github.com/${repository}/blob/${revision}/`;

test("overview rendering converts HTML and Markdown images while preserving other content", () => {
  const markdown = [
    '<div><img src="../../../assets/docker/hub/banner.png" alt="Parcelis" /></div>',
    "![Deployment](<../../../assets/docker/hub/Deployment Architecture.png>)",
    "![Single image](../../../assets/docker/hub/single.png)",
    "[Guides](https://docs.parcelis.dev/)",
    'Quotes: "Parcelis"; backticks: `parcelis/apps`.',
  ].join("\n\n");
  const payload = createDockerHubDescription(markdown, "Parcelis Apps", repository, revision);
  const expected = markdown
    .replace("../../../assets/docker/hub/banner.png", `${baseUrl}banner.png`)
    .replace("../../../assets/docker/hub/Deployment Architecture.png", `${baseUrl}Deployment%20Architecture.png`)
    .replace("../../../assets/docker/hub/single.png", `${baseUrl}single.png`);
  assert.deepEqual(JSON.parse(JSON.stringify(payload)), {
    description: "Parcelis Apps",
    full_description: expected,
  });
});

test("invalid metadata cannot produce a publishing payload", () => {
  for (const description of ["", " ", "x".repeat(101)]) {
    assert.throws(() => createDockerHubDescription("Overview", description, repository, revision), /1–100/);
  }
  assert.throws(() => createDockerHubDescription("Overview", "Apps", "parcelis", revision), /GITHUB_REPOSITORY/);
  assert.throws(() => createDockerHubDescription("Overview", "Apps", repository, "main"), /GITHUB_SHA/);
  assert.throws(() => createDockerHubDescription(" \n", "Apps", repository, revision), /cannot be empty/);
});

test("Compose and environment links use the same immutable revision as images", () => {
  const markdown = [
    "[Compose](../../../hosting/docker/docker-compose.yml)",
    "[Single image](../../../hosting/docker/docker-compose-single-image.yml)",
    "[Environment](../../../.env.production.example)",
    "[Other project](https://github.com/example/project/blob/main/README.md)",
  ].join("\n");
  const { full_description: overview } = createDockerHubDescription(markdown, "Apps", repository, revision);
  assert.equal(
    overview,
    [
      `[Compose](${sourceUrl}hosting/docker/docker-compose.yml)`,
      `[Single image](${sourceUrl}hosting/docker/docker-compose-single-image.yml)`,
      `[Environment](${sourceUrl}.env.production.example)`,
      "[Other project](https://github.com/example/project/blob/main/README.md)",
    ].join("\n"),
  );
});

test("the description workflow publishes exactly four overviews with existing commit-pinned resources", () => {
  const workflow = readFileSync(new URL("../.github/workflows/docker-hub-descriptions.yml", import.meta.url), "utf8");
  const entries = Array.from(
    workflow.matchAll(/- image: (\S+)\n\s+readme: (\S+)\n\s+description: ([^\n]+)/g),
    ([, image, readme, description]) => ({ image, readme, description }),
  );
  assert.deepEqual(entries.map(({ image }) => image).sort(), ["apps", "parcelis", "proxy", "worker"]);
  assert.equal(entries.find(({ image }) => image === "parcelis").readme, "hosting/docker/hub/parcelis-single.md");
  assert.deepEqual(
    readdirSync(new URL("../hosting/docker/hub", import.meta.url))
      .filter((name) => name.endsWith(".md"))
      .sort(),
    entries.map(({ readme }) => readme.split("/").at(-1)).sort(),
  );
  for (const { readme, description } of entries) {
    const output = execFileSync(process.execPath, ["scripts/docker-hub-description.mjs", readme, description], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, GITHUB_REPOSITORY: repository, GITHUB_SHA: revision },
      encoding: "utf8",
    });
    const payload = JSON.parse(output);
    assert.equal(payload.description, description);
    assert.doesNotMatch(payload.full_description, /\.\.\/\.\.\/\.\.\//);
    assert.doesNotMatch(payload.full_description, /github\.com\/parcelis\/parcelis\/blob\/main\//);
    const singleImage = readme.endsWith("parcelis-single.md");
    if (!singleImage) {
      assert.match(payload.full_description, /View the diagram in Lucid/);
      assert.ok(payload.full_description.includes(`${sourceUrl}.env.production.example`), readme);
    }
    const composeFile = singleImage ? "docker-compose-single-image.yml" : "docker-compose.yml";
    assert.ok(payload.full_description.includes(`${sourceUrl}hosting/docker/${composeFile}`), readme);
    assert.ok(existsSync(new URL(`../hosting/docker/${composeFile}`, import.meta.url)));
    assert.ok(existsSync(new URL("../.env.production.example", import.meta.url)));
    const images = Array.from(
      payload.full_description.matchAll(/https:\/\/raw\.githubusercontent\.com\/[^"'<>)\s]+/g),
      ([url]) => url,
    );
    assert.equal(images.length, singleImage ? 1 : 2, `${readme}: unexpected image count`);
    for (const url of images) {
      assert.ok(url.startsWith(baseUrl), url);
      const asset = decodeURIComponent(new URL(url).pathname.split("/").slice(4).join("/"));
      assert.ok(existsSync(new URL(`../${asset}`, import.meta.url)), `${readme}: missing ${asset}`);
    }
  }
});

test("single-image overview matches the linked Compose tag configuration", () => {
  const compose = readFileSync(new URL("../hosting/docker/docker-compose-single-image.yml", import.meta.url), "utf8");
  const overview = readFileSync(new URL("../hosting/docker/hub/parcelis-single.md", import.meta.url), "utf8");
  assert.doesNotMatch(compose, /PARCELIS_VERSION/);
  assert.doesNotMatch(overview, /PARCELIS_VERSION/);
  const images = Array.from(compose.matchAll(/^\s+image: (parcelis\/parcelis:\S+)/gm), ([, image]) => image);
  assert.equal(images.length, 1);
  assert.match(compose, /path: \.env\.single-image\n\s+format: raw/);
  for (const image of images) {
    assert.equal(image, "parcelis/parcelis:latest");
  }
});

test("description updates and image pushes use the configured Docker Hub PAT", () => {
  const workflow = readFileSync(new URL("../.github/workflows/docker-hub-descriptions.yml", import.meta.url), "utf8");
  assert.match(workflow, /DOCKERHUB_TOKEN: \$\{\{ secrets\.DOCKERHUB_TOKEN \}\}/);
  assert.match(workflow, /secret: env\.DOCKERHUB_TOKEN/);
  const release = readFileSync(new URL("../.github/workflows/publish-docker-images.yml", import.meta.url), "utf8");
  const [build, publish] = release.split("\n  publish:\n");
  assert.doesNotMatch(build, /secrets\.DOCKERHUB_(?:USERNAME|TOKEN)/);
  assert.match(publish, /password: \$\{\{ secrets\.DOCKERHUB_TOKEN \}\}/);
});

test("README paths reject symlinks outside the project and read canonical internal targets", (t) => {
  const directory = mkdtempSync(resolve(process.cwd(), ".parcelis-readme-path-"));
  const outside = mkdtempSync(resolve(tmpdir(), "parcelis-outside-readme-"));
  t.after(() => {
    rmSync(directory, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  writeFileSync(resolve(outside, "README.md"), "External overview");
  writeFileSync(resolve(directory, "README.md"), "Internal overview");
  symlinkSync(resolve(outside, "README.md"), resolve(directory, "external.md"));
  symlinkSync(resolve(directory, "README.md"), resolve(directory, "internal.md"));
  const run = (path) =>
    execFileSync(process.execPath, ["scripts/docker-hub-description.mjs", path, "Apps"], {
      env: { ...process.env, GITHUB_REPOSITORY: repository, GITHUB_SHA: revision },
      encoding: "utf8",
      stdio: "pipe",
    });
  assert.throws(() => run(resolve(directory, "external.md")), /project root/);
  assert.equal(JSON.parse(run(resolve(directory, "internal.md"))).full_description, "Internal overview");
});

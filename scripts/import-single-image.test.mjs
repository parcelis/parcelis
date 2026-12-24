import assert from "node:assert/strict";
import test from "node:test";
import { importVolumes } from "./import-single-image.mjs";

const args = ["-p", "legacy", "-f", "old.yml", "--", "-p", "replacement", "-f", "new.yml"];
const mount = (source, target) => ({ type: "volume", source, target });
const legacy = {
  services: {
    "postgres-service": {
      volumes: [mount("database", "/var/lib/postgresql")],
      environment: { POSTGRES_USER: "legacy_user", POSTGRES_DB: "legacy_db", POSTGRES_PASSWORD: "fixture" },
    },
    "minio-service": { volumes: [mount("objects", "/data")] },
    "redis-service": { volumes: [mount("queue", "/data")] },
    "minio-init-service": {
      environment: { MINIO_BUCKET: "parcelis-assets", MINIO_ASSETS_BUCKET: "parcelis-public" },
    },
  },
  volumes: {
    database: { name: "legacy_database" },
    objects: { name: "separate-minio-volume" },
    queue: { name: "legacy_queue" },
  },
};
const replacement = {
  name: "replacement",
  services: {
    "app-service": {
      image: "parcelis/parcelis:fixture",
      volumes: [mount("parcelis-data", "/data")],
      environment: { POSTGRES_PASSWORD: "fixture", PARCELIS_REQUIRE_LEGACY_IMPORT: "true" },
    },
  },
  volumes: { "parcelis-data": { name: "replacement_parcelis-data" } },
};

function dockerFixture({ writer, destination = replacement, source = legacy } = {}) {
  const calls = [];
  const docker = (command) => {
    calls.push(command);
    if (command.includes("config")) return JSON.stringify(command.includes("legacy") ? source : destination);
    return command[0] === "ps" && command.includes(`volume=${writer}`) ? "running-container\n" : "";
  };
  return { docker, calls };
}

test("the import stops the legacy project and copies the resolved named volumes", () => {
  const { docker, calls } = dockerFixture();
  assert.equal(importVolumes(args, docker), "replacement_parcelis-data");
  const stopIndex = calls.findIndex((command) => command.includes("stop"));
  assert.deepEqual(calls[stopIndex], ["compose", "-p", "legacy", "-f", "old.yml", "stop"]);
  const copy = calls.at(-1);
  assert.equal(copy[0], "run");
  assert.deepEqual(
    calls.slice(stopIndex + 1, -2).map((command) => command.at(-1)),
    [
      "volume=legacy_database",
      "volume=separate-minio-volume",
      "volume=legacy_queue",
      "volume=replacement_parcelis-data",
    ],
  );
  assert.ok(copy.includes("type=volume,source=separate-minio-volume,target=/from/minio,readonly"));
  assert.ok(copy.includes("type=volume,source=replacement_parcelis-data,target=/data,volume-nocopy"));
  assert.deepEqual(copy.slice(-4), ["legacy_user", "legacy_db", "parcelis-assets", "parcelis-public"]);
});

test("the import rejects unsupported legacy bucket names before stopping the source", () => {
  const source = structuredClone(legacy);
  source.services["minio-init-service"].environment.MINIO_BUCKET = "photos-prod";
  const { docker, calls } = dockerFixture({ source });
  assert.throws(() => importVolumes(args, docker), /Migrate legacy buckets before importing/);
  assert.equal(calls.length, 2);
});

test("the import directs PostgreSQL 16 deployments to upgrade before stopping the source", () => {
  const source = structuredClone(legacy);
  source.services["postgres-service"].volumes = [mount("database", "/var/lib/postgresql/data")];
  const { docker, calls } = dockerFixture({ source });
  assert.throws(() => importVolumes(args, docker), /Upgrade the legacy PostgreSQL cluster to 18/);
  assert.equal(calls.length, 2);
});

test("the import rejects an enabled destination worker before stopping the source", () => {
  const destination = structuredClone(replacement);
  destination.services["app-service"].environment.PARCELIS_RUN_WORKER = "true";
  const { docker, calls } = dockerFixture({ destination });
  assert.throws(() => importVolumes(args, docker), /until you accept the cutover/);
  assert.equal(calls.length, 2);
});

test("the import refuses to copy while another container uses a source volume", () => {
  const { docker, calls } = dockerFixture({ writer: "legacy_database" });
  assert.throws(() => importVolumes(args, docker), /A running container uses legacy_database/);
  assert.ok(!calls.some(([action]) => action === "run"));
});

test("the import rejects a public bucket override matching the legacy private bucket", () => {
  const destination = structuredClone(replacement);
  destination.services["app-service"].environment.MINIO_ASSETS_BUCKET = "parcelis-assets";
  const { docker, calls } = dockerFixture({ destination });
  assert.throws(() => importVolumes(args, docker), /matching the legacy bucket settings/);
  assert.equal(calls.length, 2);
});

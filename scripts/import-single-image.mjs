#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const copyScript = `
  fail() { echo "$*" >&2; exit 1; }
  umask 077
  exec 9>/data/.parcelis.lock
  flock -n 9 || fail "The destination is in use."
  entries=$(find /data -mindepth 1 -maxdepth 1 ! -name .parcelis.lock)
  [ -z "$entries" ] || fail "Use a new, empty destination volume."

  pgdata=/from/postgres/18/docker
  [ -f "$pgdata/PG_VERSION" ] && [ "$(cat "$pgdata/PG_VERSION")" = 18 ] \\
    || fail "The legacy PostgreSQL 18 cluster is missing. Upgrade a PostgreSQL 16 stack before importing."
  [ ! -e "$pgdata/postmaster.pid" ] || fail "The legacy PostgreSQL cluster did not shut down cleanly."
  tablespaces=$(ls -A "$pgdata/pg_tblspc")
  [ -z "$tablespaces" ] || fail "PostgreSQL tablespaces outside the volume require a separate migration."
  [ -s /from/minio/.minio.sys/format.json ] || fail "The legacy MinIO store is missing."
  [ -s /from/redis/appendonlydir/appendonly.aof.manifest ] || fail "The legacy Redis append-only manifest is missing."

  pending=/data/.parcelis-import-pending
  mkdir "$pending"
  for service in postgres minio redis; do
    source="/from/$service"
    if [ "$service" = postgres ]; then source="$pgdata"; fi
    cp -a "$source" "$pending/$service"
    diff -qr --no-dereference "$source" "$pending/$service"
    chown -hR "$service:$service" "$pending/$service"
  done
  printf '%s\\n' "$1" > "$pending/postgres-user"
  printf '%s\\n' "$2" > "$pending/postgres-database"
  printf '%s\\n' "$3" > "$pending/private-bucket"
  printf '%s\\n' "$4" > "$pending/public-bucket"
  for service in postgres minio redis; do mv "$pending/$service" "/data/$service"; done
  sync
  mv "$pending" /data/.parcelis-legacy-import
  sync
`;

function docker(args) {
  try {
    return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  } catch (error) {
    if (args.includes("config"))
      throw new Error("Could not resolve Compose configuration. Check the files and environment.");
    throw new Error(`Docker ${args[0]} failed: ${error.stderr?.trim() || "check Docker and the volume contents"}`);
  }
}

function volumeName(config, service, target) {
  const mount = config.services?.[service]?.volumes?.find((volume) => volume.target === target);
  const name = mount?.type === "volume" && config.volumes?.[mount.source]?.name;
  if (!name) throw new Error(`Could not resolve the named volume for ${service} at ${target}.`);
  return name;
}

export function importVolumes(args, executeDocker = docker) {
  const separator = args.indexOf("--");
  if (separator < 1 || separator === args.length - 1) {
    throw new Error("Usage: node scripts/import-single-image.mjs <legacy Compose options> -- <new Compose options>");
  }
  const legacy = ["compose", ...args.slice(0, separator)];
  const destination = ["compose", ...args.slice(separator + 1)];
  const oldConfig = JSON.parse(executeDocker([...legacy, "config", "--format", "json"]));
  const newConfig = JSON.parse(executeDocker([...destination, "config", "--format", "json"]));
  const postgresMounts = oldConfig.services?.["postgres-service"]?.volumes ?? [];
  if (
    postgresMounts.some((volume) => volume.target === "/var/lib/postgresql/data") &&
    !postgresMounts.some((volume) => volume.target === "/var/lib/postgresql")
  ) {
    throw new Error(
      "Upgrade the legacy PostgreSQL cluster to 18 with the earlier separate-services Compose layout before importing.",
    );
  }
  const sources = {
    postgres: volumeName(oldConfig, "postgres-service", "/var/lib/postgresql"),
    minio: volumeName(oldConfig, "minio-service", "/data"),
    redis: volumeName(oldConfig, "redis-service", "/data"),
  };
  const target = volumeName(newConfig, "app-service", "/data");
  if (new Set([...Object.values(sources), target]).size !== 4) {
    throw new Error("The import requires four distinct named volumes.");
  }

  const {
    POSTGRES_USER: user,
    POSTGRES_DB: database,
    POSTGRES_PASSWORD: password,
  } = oldConfig.services["postgres-service"].environment ?? {};
  const { MINIO_BUCKET: privateBucket, MINIO_ASSETS_BUCKET: publicBucket } =
    oldConfig.services["minio-init-service"]?.environment ?? {};
  const { environment = {}, image, volumes } = newConfig.services["app-service"];
  if (!user || !database || !password || environment.POSTGRES_PASSWORD !== password) {
    throw new Error("Set POSTGRES_PASSWORD in the new environment to the legacy PostgreSQL password.");
  }
  const bucketPattern = /^parcelis-[a-z0-9-]*[a-z0-9]$/;
  if (![privateBucket, publicBucket].every((bucket) => bucket && bucket.length <= 63 && bucketPattern.test(bucket))) {
    throw new Error("Bundled MinIO requires parcelis- bucket names. Migrate legacy buckets before importing.");
  }
  if (
    privateBucket === publicBucket ||
    (environment.S3_BUCKET && environment.S3_BUCKET !== privateBucket) ||
    (environment.MINIO_ASSETS_BUCKET && environment.MINIO_ASSETS_BUCKET !== publicBucket)
  ) {
    throw new Error("Use distinct, supported MinIO bucket names matching the legacy bucket settings.");
  }
  if (
    environment.PARCELIS_REQUIRE_LEGACY_IMPORT !== "true" ||
    ["DATABASE_URL", "REDIS_URL", "REDIS_HOST", "S3_ENDPOINT"].some((key) => key in environment)
  ) {
    throw new Error("Set PARCELIS_REQUIRE_LEGACY_IMPORT=true and use all three bundled data services.");
  }
  if (environment.PARCELIS_RUN_WORKER === "true") {
    throw new Error("Set PARCELIS_RUN_WORKER=false or leave it unset until you accept the cutover.");
  }

  executeDocker(["volume", "inspect", ...Object.values(sources)]);
  executeDocker(["image", "inspect", image]);
  executeDocker([...legacy, "stop"]);
  for (const name of [...Object.values(sources), target]) {
    if (executeDocker(["ps", "-q", "--filter", `volume=${name}`]).trim()) {
      throw new Error(`A running container uses ${name}. Stop all writers before importing.`);
    }
  }
  const volumeKey = volumes.find((mount) => mount.target === "/data").source;
  executeDocker([
    "volume",
    "create",
    "--label",
    `com.docker.compose.project=${newConfig.name}`,
    "--label",
    `com.docker.compose.volume=${volumeKey}`,
    target,
  ]);
  executeDocker([
    "run",
    "--rm",
    "--network",
    "none",
    ...Object.entries(sources).flatMap(([service, name]) => [
      "--mount",
      `type=volume,source=${name},target=/from/${service},readonly`,
    ]),
    "--mount",
    `type=volume,source=${target},target=/data,volume-nocopy`,
    "--entrypoint",
    "/bin/sh",
    image,
    "-ec",
    copyScript,
    "import",
    user,
    database,
    privateBucket,
    publicBucket,
  ]);
  return target;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const target = importVolumes(process.argv.slice(2));
    console.log(`Verified the legacy volume copy into ${target}. Keep the old stack stopped during cutover.`);
  } catch (error) {
    console.error(`Import stopped: ${error.message}`);
    process.exitCode = 1;
  }
}

#!/bin/sh
set -eu

if [ "${1:-}" != parcelis-server ]; then
  exec "$@"
fi

fail() {
  echo "Parcelis: $*" >&2
  exit 1
}

enable_program() {
  ln -sf "/etc/parcelis/programs/$1.conf" "/run/parcelis/programs/$1.conf"
}

persistent_secret() {
  secret_file="/data/secrets/$1"
  if [ ! -s "$secret_file" ]; then
    temporary_file=$(mktemp /data/secrets/.secret.XXXXXX)
    openssl rand "$2" 32 > "$temporary_file"
    mv "$temporary_file" "$secret_file"
  fi
  cat "$secret_file"
}

wait_for() {
  service=$1
  shift
  attempts=0
  until "$@" >/dev/null 2>&1; do
    kill -0 "$supervisor_pid" 2>/dev/null || fail "Supervisor stopped during startup."
    attempts=$((attempts + 1))
    [ "$attempts" -lt 60 ] || fail "$service did not become ready."
    sleep 1
  done
}

supervisorctl() {
  command supervisorctl -c /etc/supervisord.conf "$@"
}

start_worker() {
  python3 -c '
import os
import signal
import subprocess
import sys

handoff = subprocess.Popen(["sh", "-ec", sys.argv[1]], start_new_session=True)
try:
    sys.exit(handoff.wait(timeout=10))
except subprocess.TimeoutExpired:
    try:
        os.killpg(handoff.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    sys.exit(1)
' '
    supervisorctl() {
      command supervisorctl -c /etc/supervisord.conf "$@"
    }
    worker_ready() {
      worker_pid=$(supervisorctl pid worker) &&
        [ "$worker_pid" -gt 0 ] &&
        [ "$(cat /run/parcelis/worker/ready)" = "$worker_pid" ]
    }
    supervisorctl start worker
    until worker_ready >/dev/null 2>&1; do
      sleep 1
    done
  '
}

umask 077
mkdir -p /run/parcelis/programs
chmod 711 /run/parcelis
rm -f /run/parcelis/programs/*.conf
rm -f /run/parcelis/*.env.json
rm -f /run/parcelis/storage-ready
: > /run/parcelis/storage.conf

bundled_postgres=false
bundled_redis=false
bundled_minio=false
[ "${DATABASE_URL+x}" = x ] || bundled_postgres=true
[ "${REDIS_HOST+x}${REDIS_URL+x}" != "" ] || bundled_redis=true
[ "${S3_ENDPOINT+x}" = x ] || bundled_minio=true

legacy_import=/data/.parcelis-legacy-import
if [ "${PARCELIS_REQUIRE_LEGACY_IMPORT:-false}" = true ]; then
  "$bundled_postgres" && "$bundled_redis" && "$bundled_minio" \
    || fail "A bundled legacy import requires bundled PostgreSQL, Redis, and MinIO."
  [ -d "$legacy_import" ] || fail "Complete the legacy volume import before starting Parcelis."
fi

if "$bundled_postgres" || "$bundled_redis" || "$bundled_minio"; then
  awk '$5 == "/data" { found = 1 } END { exit !found }' /proc/self/mountinfo \
    || fail "Mount a persistent volume at /data to use bundled services."
  chown root:root /data
  chmod 711 /data
  exec 9>/data/.parcelis.lock
  flock -n 9 || fail "Another Parcelis container is using /data."
  [ ! -e /data/.parcelis-import-pending ] || fail "The legacy volume import is incomplete."
  mkdir -p /data/secrets
  chmod 700 /data/secrets
  NEXTAUTH_SECRET="${NEXTAUTH_SECRET:-$(persistent_secret nextauth -base64)}"
  EMAIL_SETTINGS_ENCRYPTION_KEY="${EMAIL_SETTINGS_ENCRYPTION_KEY:-$(persistent_secret email -base64)}"
  WEBHOOK_ENDPOINT_ENCRYPTION_KEY="${WEBHOOK_ENDPOINT_ENCRYPTION_KEY:-$(persistent_secret webhook -base64)}"
  export NEXTAUTH_SECRET EMAIL_SETTINGS_ENCRYPTION_KEY WEBHOOK_ENDPOINT_ENCRYPTION_KEY
  export WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
  export NEXTAUTH_URL="${NEXTAUTH_URL:-$WEB_ORIGIN}"
  export API_TRUST_PROXY_HOPS="${API_TRUST_PROXY_HOPS:-1}"
else
  node --input-type=module -e '
    import { getNextAuthConfiguration } from "/repo/apps/api/src/modules/nextauth-config.mts";

    try {
      getNextAuthConfiguration();
    } catch (error) {
      console.error(`Parcelis: ${error.message} Set it in the environment for the all-external deployment.`);
      process.exitCode = 1;
    }
  '
fi

if "$bundled_postgres"; then
  postgres_user=parcelis
  postgres_database=postgres
  if [ -d "$legacy_import" ]; then
    postgres_user=$(cat "$legacy_import/postgres-user")
    postgres_database=$(cat "$legacy_import/postgres-database")
    postgres_password="${POSTGRES_PASSWORD:?Keep the legacy POSTGRES_PASSWORD for bundled PostgreSQL.}"
  else
    postgres_password=$(persistent_secret postgres -hex)
  fi
  if [ ! -d /data/postgres ]; then
    [ ! -d "$legacy_import" ] || fail "The imported PostgreSQL directory is missing."
    postgres_init=$(mktemp -d /data/.postgres.XXXXXX)
    chown postgres:postgres "$postgres_init"
    printf '%s\n' "$postgres_password" > /run/parcelis/postgres-password
    chown postgres:postgres /run/parcelis/postgres-password
    su-exec postgres initdb -D "$postgres_init" --username=parcelis \
      --pwfile=/run/parcelis/postgres-password --auth-host=scram-sha-256 --auth-local=peer
    rm /run/parcelis/postgres-password
    mv "$postgres_init" /data/postgres
  fi
  [ "$(cat /data/postgres/PG_VERSION)" = 18 ] || fail "Bundled PostgreSQL requires a PostgreSQL 18 data directory."
  chmod 700 /data/postgres
  DATABASE_URL=$(PGUSER="$postgres_user" PGDATABASE="$postgres_database" PGPASSWORD="$postgres_password" node -e '
    const { PGUSER, PGDATABASE, PGPASSWORD } = process.env;
    const encode = encodeURIComponent;
    process.stdout.write(`postgresql://${encode(PGUSER)}:${encode(PGPASSWORD)}@127.0.0.1:5432/${encode(PGDATABASE)}?schema=public`);
  ')
  export DATABASE_URL
  enable_program postgres
else
  [ -n "$DATABASE_URL" ] || fail "DATABASE_URL is empty."
fi

if "$bundled_redis"; then
  [ ! -d "$legacy_import" ] || [ -d /data/redis ] || fail "The imported Redis directory is missing."
  mkdir -p /data/redis
  chown redis:redis /data/redis
  chmod 700 /data/redis
  export REDIS_HOST=127.0.0.1 REDIS_PORT=6379
  REDIS_PASSWORD=$(persistent_secret redis -hex)
  export REDIS_PASSWORD
  cat > /run/parcelis/redis.conf <<REDIS
bind 127.0.0.1
dir /data/redis
appendonly yes
requirepass $REDIS_PASSWORD
REDIS
  chown redis:redis /run/parcelis/redis.conf
  enable_program redis
else
  [ -n "${REDIS_URL:-${REDIS_HOST:-}}" ] || fail "Configure REDIS_URL or REDIS_HOST."
fi

if "$bundled_minio"; then
  [ ! -d "$legacy_import" ] || [ -d /data/minio ] || fail "The imported MinIO directory is missing."
  mkdir -p /data/minio
  chown minio:minio /data/minio
  chmod 700 /data/minio
  export MINIO_ROOT_USER=parcelis-minio
  MINIO_ROOT_PASSWORD=$(persistent_secret minio -hex)
  export MINIO_ROOT_PASSWORD
  export S3_ACCESS_KEY_ID="$MINIO_ROOT_USER" S3_SECRET_ACCESS_KEY="$MINIO_ROOT_PASSWORD"
  export S3_ENDPOINT=http://127.0.0.1:9000
  export S3_PUBLIC_ENDPOINT="${S3_PUBLIC_ENDPOINT:-$WEB_ORIGIN}"
  if [ -d "$legacy_import" ]; then
    private_bucket=$(cat "$legacy_import/private-bucket")
    public_bucket=$(cat "$legacy_import/public-bucket")
    [ "${S3_BUCKET:-$private_bucket}" = "$private_bucket" ] &&
      [ "${MINIO_ASSETS_BUCKET:-$public_bucket}" = "$public_bucket" ] \
      || fail "MinIO bucket settings must match the legacy private and public buckets."
    export S3_BUCKET="$private_bucket" MINIO_ASSETS_BUCKET="$public_bucket"
  else
    export S3_BUCKET="${S3_BUCKET:-parcelis-images}"
    export MINIO_ASSETS_BUCKET="${MINIO_ASSETS_BUCKET:-parcelis-assets}"
  fi
  [ "$S3_BUCKET" != "$MINIO_ASSETS_BUCKET" ] || fail "The private and public asset buckets must be different."
  for bucket in "$S3_BUCKET" "$MINIO_ASSETS_BUCKET"; do
    printf '%s\n' "$bucket" | awk 'NR != 1 || !/^parcelis-[a-z0-9-]*[a-z0-9]$/ || length > 63 { exit 1 }' \
      || fail "Bundled MinIO bucket names must start with parcelis- and use lowercase letters, digits, or hyphens."
    cat >> /run/parcelis/storage.conf <<NGINX
location ~ ^/$bucket(?:/|\$) {
  if (!-f /run/parcelis/storage-ready) { return 503; }
  client_max_body_size 4m;
  proxy_http_version 1.1;
  proxy_request_buffering off;
  proxy_set_header Host \$http_host;
  proxy_set_header Cookie "";
  add_header X-Content-Type-Options nosniff always;
  add_header Content-Security-Policy "sandbox; default-src 'none'" always;
  proxy_pass http://127.0.0.1:9000;
}
NGINX
  done
  enable_program minio
else
  [ -n "$S3_ENDPOINT" ] || fail "S3_ENDPOINT is empty."
fi

default_run_worker=true
if [ -d "$legacy_import" ]; then
  default_run_worker=false
fi
run_worker="${PARCELIS_RUN_WORKER:-$default_run_worker}"
case "$run_worker" in
  true)
    mkdir -p /run/parcelis/worker
    chown parcelis-worker:parcelis-worker /run/parcelis/worker
    chmod 700 /run/parcelis/worker
    rm -f /run/parcelis/worker/ready
    enable_program worker
    ;;
  false) ;;
  *) fail "PARCELIS_RUN_WORKER must be true or false." ;;
esac

# Keep the application environment out of Supervisor and its other children.
python3 /etc/parcelis/program-env.py save
# The runtime creates files under the application and nginx directories.
umask 022
env -i PATH="$PATH" supervisord -c /etc/supervisord.conf &
supervisor_pid=$!
refresh_pid=
shutdown() {
  if [ -n "$refresh_pid" ]; then
    kill -TERM "$refresh_pid" 2>/dev/null || true
  fi
  kill -TERM "$supervisor_pid" 2>/dev/null || true
  wait "$supervisor_pid" || true
}
trap shutdown EXIT
trap 'exit 0' TERM INT

wait_for Supervisor supervisorctl pid
if "$bundled_postgres"; then
  wait_for PostgreSQL pg_isready -h 127.0.0.1 -U "$postgres_user" -d "$postgres_database"
  if [ -d "$legacy_import" ]; then
    migrated=$(PGPASSWORD="$postgres_password" psql -XAtw -h 127.0.0.1 \
      -U "$postgres_user" -d "$postgres_database" -c "SELECT to_regclass('public._prisma_migrations') IS NOT NULL") \
      && [ "$migrated" = t ] || fail "Could not verify the Parcelis schema in the imported PostgreSQL database."
  fi
fi
if "$bundled_redis"; then
  wait_for Redis env REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping
fi
minio_ready() {
  wget -q -T 5 -O /dev/null "$S3_ENDPOINT/minio/health/ready"
}

configure_minio() {
  if [ -d "$legacy_import" ]; then
    private_policy=$(timeout 30 mc --json anonymous get "parcelis/$S3_BUCKET") || return 1
    public_policy=$(timeout 30 mc --json anonymous get "parcelis/$MINIO_ASSETS_BUCKET") || return 1
    node -e '
      const [privateBucket, publicBucket] = process.argv.slice(1).map((policy) => JSON.parse(policy));
      if (privateBucket.permission !== "private" || privateBucket.anonymous ||
          publicBucket.permission !== "download") process.exit(1);
    ' "$private_policy" "$public_policy"
  else
    timeout 30 mc mb --ignore-existing "parcelis/$S3_BUCKET" "parcelis/$MINIO_ASSETS_BUCKET" &&
      timeout 30 mc anonymous set none "parcelis/$S3_BUCKET" &&
      timeout 30 mc anonymous set download "parcelis/$MINIO_ASSETS_BUCKET"
  fi
}

refresh_storage=false
if "$bundled_minio"; then
  export MC_HOST_parcelis="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000"
  assets_ready="/data/.parcelis-assets-ready.$MINIO_ASSETS_BUCKET"
  if [ -f "$assets_ready" ]; then
    refresh_storage=true
  else
    wait_for MinIO minio_ready
    configure_minio || fail "Could not configure or verify the bundled MinIO bucket policies."
    mc cp --recursive /usr/local/share/parcelis/assets/ "parcelis/$MINIO_ASSETS_BUCKET/"
    touch "$assets_ready"
    touch /run/parcelis/storage-ready
  fi
fi
if "$bundled_postgres"; then
  pnpm --filter @parcelis/db exec prisma migrate deploy --schema prisma/schema.prisma
fi

supervisorctl start api web
if [ "$run_worker" = true ] && ! start_worker; then
  echo "Parcelis: Worker did not become ready during startup. Starting nginx." >&2
fi
supervisorctl start nginx
if "$refresh_storage"; then
  (
    until minio_ready && configure_minio; do
      kill -0 "$supervisor_pid" 2>/dev/null || exit 1
      echo "Parcelis: Bundled MinIO or its bucket policies are unavailable. Retrying storage setup." >&2
      sleep 5
    done
    touch /run/parcelis/storage-ready
    timeout 60 mc cp --recursive /usr/local/share/parcelis/assets/ "parcelis/$MINIO_ASSETS_BUCKET/" \
      || echo "Parcelis: Could not refresh the bundled public assets." >&2
  ) &
  refresh_pid=$!
fi
unset MC_HOST_parcelis
if [ -n "$refresh_pid" ]; then
  wait "$refresh_pid" || true
  refresh_pid=
fi
wait "$supervisor_pid"

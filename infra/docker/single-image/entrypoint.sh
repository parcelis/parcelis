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

umask 077
mkdir -p /run/parcelis/programs
chmod 711 /run/parcelis
rm -f /run/parcelis/programs/*.conf
: > /run/parcelis/storage.conf

bundled_postgres=false
bundled_redis=false
bundled_minio=false
[ "${DATABASE_URL+x}" = x ] || bundled_postgres=true
[ "${REDIS_HOST+x}${REDIS_URL+x}" != "" ] || bundled_redis=true
[ "${S3_ENDPOINT+x}" = x ] || bundled_minio=true

bundled=false
if "$bundled_postgres" || "$bundled_redis" || "$bundled_minio"; then
  bundled=true
  awk '$5 == "/data" { found = 1 } END { exit !found }' /proc/self/mountinfo \
    || fail "Mount a persistent volume at /data to use bundled services."
  exec 9>/data/.parcelis.lock
  flock -n 9 || fail "Another Parcelis container is using /data."
  mkdir -p /data/secrets
  NEXTAUTH_SECRET="${NEXTAUTH_SECRET:-$(persistent_secret nextauth -base64)}"
  EMAIL_SETTINGS_ENCRYPTION_KEY="${EMAIL_SETTINGS_ENCRYPTION_KEY:-$(persistent_secret email -base64)}"
  WEBHOOK_ENDPOINT_ENCRYPTION_KEY="${WEBHOOK_ENDPOINT_ENCRYPTION_KEY:-$(persistent_secret webhook -base64)}"
  export NEXTAUTH_SECRET EMAIL_SETTINGS_ENCRYPTION_KEY WEBHOOK_ENDPOINT_ENCRYPTION_KEY
  export WEB_ORIGIN="${WEB_ORIGIN:-http://localhost:3000}"
  export NEXTAUTH_URL="${NEXTAUTH_URL:-$WEB_ORIGIN}"
  export API_TRUST_PROXY_HOPS="${API_TRUST_PROXY_HOPS:-1}"
fi

if "$bundled_postgres"; then
  postgres_password=$(persistent_secret postgres -hex)
  if [ ! -d /data/postgres ]; then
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
  export DATABASE_URL="postgresql://parcelis:$postgres_password@127.0.0.1:5432/postgres?schema=public"
  enable_program postgres
else
  [ -n "$DATABASE_URL" ] || fail "DATABASE_URL is empty."
fi

if "$bundled_redis"; then
  mkdir -p /data/redis
  chown redis:redis /data/redis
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
  mkdir -p /data/minio
  chown minio:minio /data/minio
  export MINIO_ROOT_USER=parcelis-minio
  MINIO_ROOT_PASSWORD=$(persistent_secret minio -hex)
  export MINIO_ROOT_PASSWORD
  export S3_ACCESS_KEY_ID="$MINIO_ROOT_USER" S3_SECRET_ACCESS_KEY="$MINIO_ROOT_PASSWORD"
  export S3_ENDPOINT=http://127.0.0.1:9000
  export S3_PUBLIC_ENDPOINT="${S3_PUBLIC_ENDPOINT:-$WEB_ORIGIN}"
  export S3_BUCKET="${S3_BUCKET:-parcelis-images}"
  export MINIO_ASSETS_BUCKET="${MINIO_ASSETS_BUCKET:-parcelis-assets}"
  [ "$S3_BUCKET" != "$MINIO_ASSETS_BUCKET" ] || fail "The private and public asset buckets must be different."
  for bucket in "$S3_BUCKET" "$MINIO_ASSETS_BUCKET"; do
    printf '%s\n' "$bucket" | awk 'NR != 1 || !/^parcelis-[a-z0-9-]*[a-z0-9]$/ || length > 63 { exit 1 }' \
      || fail "Bundled MinIO bucket names must start with parcelis- and use lowercase letters, digits, or hyphens."
    cat >> /run/parcelis/storage.conf <<NGINX
location ~ ^/$bucket(?:/|\$) {
  client_max_body_size 4m;
  proxy_http_version 1.1;
  proxy_request_buffering off;
  proxy_set_header Host \$http_host;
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

run_worker="${PARCELIS_RUN_WORKER:-$bundled}"
case "$run_worker" in
  true) enable_program worker ;;
  false) ;;
  *) fail "PARCELIS_RUN_WORKER must be true or false." ;;
esac

# The runtime creates files under the application and nginx directories.
umask 022
supervisord -c /etc/supervisord.conf &
supervisor_pid=$!
shutdown() {
  kill -TERM "$supervisor_pid" 2>/dev/null || true
  wait "$supervisor_pid" || true
}
trap shutdown EXIT
trap 'exit 0' TERM INT

wait_for Supervisor supervisorctl pid
if "$bundled_postgres"; then
  wait_for PostgreSQL pg_isready -h 127.0.0.1 -U parcelis
fi
pnpm --filter @parcelis/db exec prisma migrate deploy --schema prisma/schema.prisma
if "$bundled_redis"; then
  wait_for Redis env REDISCLI_AUTH="$REDIS_PASSWORD" redis-cli ping
fi
if "$bundled_minio"; then
  wait_for MinIO wget -q -O /dev/null "$S3_ENDPOINT/minio/health/ready"
  export MC_HOST_parcelis="http://$MINIO_ROOT_USER:$MINIO_ROOT_PASSWORD@127.0.0.1:9000"
  mc mb --ignore-existing "parcelis/$S3_BUCKET" "parcelis/$MINIO_ASSETS_BUCKET"
  mc anonymous set none "parcelis/$S3_BUCKET"
  mc cp --recursive /usr/local/share/parcelis/assets/ "parcelis/$MINIO_ASSETS_BUCKET/"
  mc anonymous set download "parcelis/$MINIO_ASSETS_BUCKET"
  unset MC_HOST_parcelis
fi

supervisorctl start api web nginx
if [ "$run_worker" = true ]; then
  supervisorctl start worker
fi
wait "$supervisor_pid"

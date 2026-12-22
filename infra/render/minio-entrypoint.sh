#!/bin/sh

set -eu

# Start MinIO locally for initialization.
minio server /data \
  --address "127.0.0.1:9000" \
  --console-address "127.0.0.1:9001" &

MINIO_PID=$!

cleanup() {
  kill "$MINIO_PID" 2>/dev/null || true
  wait "$MINIO_PID" 2>/dev/null || true
}

trap cleanup EXIT
trap 'exit 1' INT TERM

# Wait for MinIO to become available.
attempt=0

until mc alias set parcelis \
  http://127.0.0.1:9000 \
  "$MINIO_ROOT_USER" \
  "$MINIO_ROOT_PASSWORD"; do

  attempt=$((attempt + 1))

  if [ "$attempt" -ge 30 ]; then
    echo "MinIO initialization timed out."
    exit 1
  fi

  sleep 2
done

# Initialize the private storage bucket.
mc mb --ignore-existing "parcelis/$MINIO_BUCKET"
mc anonymous set none "parcelis/$MINIO_BUCKET"

# Initialize the public branding assets bucket.
mc mb --ignore-existing "parcelis/$MINIO_ASSETS_BUCKET"
mc cp --recursive /assets/ "parcelis/$MINIO_ASSETS_BUCKET/"
mc anonymous set download "parcelis/$MINIO_ASSETS_BUCKET"

# Restart MinIO with network access enabled.
cleanup
trap - EXIT INT TERM

exec minio server /data \
  --address "0.0.0.0:9000" \
  --console-address "127.0.0.1:9001"
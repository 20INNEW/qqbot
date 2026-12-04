#!/usr/bin/env bash
# One-off, idempotent: the MinIO bucket for archived group message images and a write-only key for the app.
# Run in this directory after `docker compose up -d`. Appends ARCHIVE_S3_ACCESS_KEY / ARCHIVE_S3_SECRET_KEY to .env
# when missing and prints nothing secret.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
get() { grep "^$1=" .env | cut -d= -f2-; }
if [ -z "$(get ARCHIVE_S3_ACCESS_KEY)" ]; then
  printf 'ARCHIVE_S3_ACCESS_KEY=qqbot-archive-%s\nARCHIVE_S3_SECRET_KEY=%s\n' "$(openssl rand -hex 4)" "$(openssl rand -hex 32)" >> .env
fi
net="$(docker compose ps -q minio | xargs docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{end}}')"
policy='{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Action":["s3:PutObject"],"Resource":["arn:aws:s3:::qqbot-archive/*"]}]}'
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
chmod 755 "$tmp"; printf "%s" "$policy" > "$tmp/policy.json"; chmod 644 "$tmp/policy.json"
mc() {
  docker run --rm --network "$net" -v "$tmp:/work:ro" \
    -e MC_HOST_local="http://minio:$(get MINIO_ROOT_PASSWORD)@minio:9000" \
    cgr.dev/chainguard/minio-client:latest "$@" </dev/null >/dev/null
}
mc mb --ignore-existing local/qqbot-archive
mc admin policy create local qqbot-archive-write /work/policy.json || true
mc admin user add local "$(get ARCHIVE_S3_ACCESS_KEY)" "$(get ARCHIVE_S3_SECRET_KEY)"
mc admin policy attach local qqbot-archive-write --user "$(get ARCHIVE_S3_ACCESS_KEY)" || true
echo "bucket qqbot-archive and its write-only key are ready"

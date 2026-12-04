#!/usr/bin/env bash
# Writes .env for the Langfuse + Collector deployment, in the directory that holds Langfuse's docker-compose.yml.
# Usage: init-env.sh <public host> <login email>. Refuses to overwrite an existing .env; prints no secret.
set -euo pipefail
host=${1:?usage: init-env.sh <public host> <login email>}
email=${2:?usage: init-env.sh <public host> <login email>}
[ -e .env ] && { echo ".env already exists" >&2; exit 1; }
hex() { openssl rand -hex "$1"; }
pg=$(hex 24)
minio=$(hex 24)
pk="pk-lf-$(hex 16)"
sk="sk-lf-$(hex 16)"
umask 077
cat > .env <<EOF
LANGFUSE_IMAGE_TAG=4.88.0
LANGFUSE_HOST=$host
NEXTAUTH_URL=https://$host
NEXTAUTH_SECRET=$(hex 32)
SALT=$(hex 32)
ENCRYPTION_KEY=$(hex 32)
TELEMETRY_ENABLED=false
POSTGRES_PASSWORD=$pg
DATABASE_URL=postgresql://postgres:$pg@postgres:5432/postgres
CLICKHOUSE_PASSWORD=$(hex 24)
REDIS_AUTH=$(hex 24)
MINIO_ROOT_PASSWORD=$minio
LANGFUSE_S3_EVENT_UPLOAD_SECRET_ACCESS_KEY=$minio
LANGFUSE_S3_MEDIA_UPLOAD_SECRET_ACCESS_KEY=$minio
LANGFUSE_S3_BATCH_EXPORT_SECRET_ACCESS_KEY=$minio
LANGFUSE_INIT_ORG_ID=qqbot
LANGFUSE_INIT_ORG_NAME=qqbot
LANGFUSE_INIT_PROJECT_ID=qqbot
LANGFUSE_INIT_PROJECT_NAME=qqbot
LANGFUSE_INIT_PROJECT_PUBLIC_KEY=$pk
LANGFUSE_INIT_PROJECT_SECRET_KEY=$sk
LANGFUSE_INIT_USER_EMAIL=$email
LANGFUSE_INIT_USER_NAME=${LANGFUSE_INIT_USER_NAME:-Admin}
LANGFUSE_INIT_USER_PASSWORD=$(hex 16)
LANGFUSE_OTEL_AUTH=$(printf '%s' "$pk:$sk" | base64 -w0)
OTLP_TOKEN_PRODUCTION=$(hex 32)
OTLP_TOKEN_STAGING=$(hex 32)
OTLP_TOKEN_DEV=$(hex 32)
OTLP_TOKEN_EVAL=$(hex 32)
EOF
mkdir -p otelcol-queue
echo "wrote .env for https://$host"

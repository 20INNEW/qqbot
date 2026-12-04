#!/usr/bin/env bash
# Self-hosted VPS deployer installed at /usr/local/sbin/qqbot-vps-deploy (0755 root:root).
# Updates /opt/qqbot/<env> from origin/<branch>, selectively installs/builds only changed layers,
# updates GIT_COMMIT in /etc/qqbot/<env>.env, restarts services with minimal disruption,
# and verifies /healthz + /api/version with automatic rollback on startup failure.
set -euo pipefail
export PATH="/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"

ENV_NAME="${1:-}"
REQ_SHA="${2:-}"

case "$ENV_NAME" in
  staging)
    DIR="/opt/qqbot/staging"
    BRANCH="main"
    ENV_FILE="/etc/qqbot/staging.env"
    APP_PORT="4200"
    ;;
  prod)
    DIR="/opt/qqbot/prod"
    BRANCH="production"
    ENV_FILE="/etc/qqbot/prod.env"
    APP_PORT="4100"
    ;;
  *)
    echo "usage: $0 <staging|prod> [40-hex-sha]" >&2
    exit 2
    ;;
esac

# Optional operator-local overrides (e.g. Mac mini tunnel sync settings; never committed).
DEPLOY_CONF="/etc/qqbot/deploy-${ENV_NAME}.conf"
if [[ -r "$DEPLOY_CONF" ]]; then
  # shellcheck disable=SC1090
  source "$DEPLOY_CONF"
fi

if [[ -n "$REQ_SHA" && ! "$REQ_SHA" =~ ^[0-9a-f]{40}$ ]]; then
  echo "error: invalid commit sha: $REQ_SHA" >&2
  exit 2
fi

if [[ ! -d "$DIR/.git" ]]; then
  echo "error: git checkout missing at $DIR" >&2
  exit 1
fi

LOCK_FILE="/run/qqbot-deploy-${ENV_NAME}.lock"
exec 9>"$LOCK_FILE"
flock -w 300 9

update_env_commit() {
  local sha="$1"
  local tmp
  tmp="$(mktemp "${ENV_FILE}.XXXXXX")"
  if grep -q '^GIT_COMMIT=' "$ENV_FILE"; then
    sed "s|^GIT_COMMIT=.*|GIT_COMMIT=${sha}|" "$ENV_FILE" > "$tmp"
  else
    cat "$ENV_FILE" > "$tmp"
    printf '\nGIT_COMMIT=%s\n' "$sha" >> "$tmp"
  fi
  chown root:qqbot "$tmp"
  chmod 0640 "$tmp"
  mv "$tmp" "$ENV_FILE"
}

check_health() {
  local expected_sha="$1"
  local attempt=0
  while (( attempt < 25 )); do
    if curl -fsS --max-time 3 "http://127.0.0.1:${APP_PORT}/healthz" >/dev/null 2>&1; then
      local ver
      ver="$(curl -fsS --max-time 3 "http://127.0.0.1:${APP_PORT}/api/version" 2>/dev/null || true)"
      if [[ -n "$ver" ]] && /usr/local/bin/node -e '
        const v = JSON.parse(process.argv[1]);
        const sha = process.argv[2];
        if (v.commit !== sha) process.exit(1);
        if (v.migrations && Number(v.migrations.missing) !== 0) process.exit(2);
      ' "$ver" "$expected_sha"; then
        echo "[deploy:${ENV_NAME}] healthy: ${ver}"
        return 0
      fi
    fi
    attempt=$((attempt + 1))
    sleep 1
  done
  return 1
}

rebuild_sandbox_image() {
  echo "[deploy:${ENV_NAME}] rebuilding qqbot-card-renderer:candidate..."
  docker build -t qqbot-card-renderer:candidate "${DIR}/deploy/sandbox"
  echo "[deploy:${ENV_NAME}] running gVisor runsc smoke test on candidate image..."
  local magic
  magic="$(printf '{"html":"<p>smoke</p>","width":480}' | \
    docker run --rm --init --runtime runsc --network=none --read-only \
      --cap-drop=ALL --security-opt=no-new-privileges:true --user=65534:65534 \
      --memory=1g --memory-swap=1g --cpus=1 --pids-limit=128 \
      --tmpfs /tmp:rw,nosuid,nodev,size=128m --tmpfs /dev/shm:rw,nosuid,nodev,size=128m \
      -i qqbot-card-renderer:candidate | head -c 8 | od -An -tx1 | tr -d ' \n')"
  if [[ "$magic" != "89504e470d0a1a0a" ]]; then
    echo "[deploy:${ENV_NAME}] ERROR: sandbox candidate failed PNG smoke test (magic=${magic})" >&2
    docker image rm -f qqbot-card-renderer:candidate >/dev/null 2>&1 || true
    return 1
  fi
  docker tag qqbot-card-renderer:candidate qqbot-card-renderer:1
  docker image rm -f qqbot-card-renderer:candidate >/dev/null 2>&1 || true
  echo "[deploy:${ENV_NAME}] promoted qqbot-card-renderer:1"
}

sync_macmini_connector() {
  if [[ -z "${CONNECTOR_SYNC_SSH_USER:-}" || -z "${CONNECTOR_SYNC_HOST:-}" || -z "${CONNECTOR_SYNC_DIR:-}" || -z "${CONNECTOR_SYNC_PM2_APP:-}" ]]; then
    echo "[deploy:${ENV_NAME}] connector files changed; no ${DEPLOY_CONF} sync config found — sync relay host manually if needed."
    return 0
  fi
  echo "[deploy:${ENV_NAME}] connector files changed; attempting best-effort relay host sync (${CONNECTOR_SYNC_HOST})..."
  if ! su - "${CONNECTOR_SYNC_SSH_USER}" -c "ssh -o BatchMode=yes -o ConnectTimeout=8 ${CONNECTOR_SYNC_HOST} true" >/dev/null 2>&1; then
    echo "[deploy:${ENV_NAME}] WARN: relay SSH tunnel unavailable; sync connector manually later."
    return 0
  fi
  local target_user="${CONNECTOR_SYNC_TARGET_USER:-}"
  local pm2_home="${CONNECTOR_SYNC_PM2_HOME:-}"
  local node_bin="${CONNECTOR_SYNC_NODE_BIN:-/usr/local/bin}"
  if [[ -z "$target_user" || "$target_user" == "$CONNECTOR_SYNC_SSH_USER" ]]; then
    tar -C "${DIR}/connector" -cf - lib/ host/ | \
      su - "${CONNECTOR_SYNC_SSH_USER}" -c "ssh -o BatchMode=yes -o ConnectTimeout=10 ${CONNECTOR_SYNC_HOST} 'tar -C ${CONNECTOR_SYNC_DIR} -xf - && PATH=${node_bin}:/usr/local/bin:/usr/bin:/bin PM2_HOME=${pm2_home} pm2 restart ${CONNECTOR_SYNC_PM2_APP}'" \
      || echo "[deploy:${ENV_NAME}] WARN: relay connector sync failed; check host manually."
  else
    local pass_file="${CONNECTOR_SYNC_SUDO_PASS_FILE:-}"
    if [[ -z "$pass_file" || ! -r "$pass_file" ]]; then
      echo "[deploy:${ENV_NAME}] WARN: sudo pass file absent; sync relay connector manually."
      return 0
    fi
    local stage_dir="/tmp/qqbot-conn-deploy-$$"
    su - "${CONNECTOR_SYNC_SSH_USER}" -c "ssh -o BatchMode=yes -o ConnectTimeout=10 ${CONNECTOR_SYNC_HOST} 'mkdir -p ${stage_dir}'" && \
      tar -C "${DIR}/connector" -cf - lib/ host/ | su - "${CONNECTOR_SYNC_SSH_USER}" -c "ssh -o BatchMode=yes -o ConnectTimeout=10 ${CONNECTOR_SYNC_HOST} 'tar -C ${stage_dir} -xf -'" && \
      { cat "$pass_file"; printf '\n'; } | su - "${CONNECTOR_SYNC_SSH_USER}" -c "ssh -o ConnectTimeout=10 ${CONNECTOR_SYNC_HOST} 'sudo -S sh -c \"cp -R ${stage_dir}/lib/* ${CONNECTOR_SYNC_DIR}/lib/ && cp -R ${stage_dir}/host/* ${CONNECTOR_SYNC_DIR}/host/ && chown -R ${target_user}:staff ${CONNECTOR_SYNC_DIR}/lib ${CONNECTOR_SYNC_DIR}/host && rm -rf ${stage_dir} && su - ${target_user} -c \\\"PATH=${node_bin}:/usr/local/bin:/usr/bin:/bin PM2_HOME=${pm2_home} pm2 restart ${CONNECTOR_SYNC_PM2_APP}\\\"\"'" \
      || echo "[deploy:${ENV_NAME}] WARN: relay connector sync failed; check host manually."
  fi
}

PREV_SHA="$(git -C "$DIR" rev-parse HEAD)"
echo "[deploy:${ENV_NAME}] fetching origin/${BRANCH} (current=${PREV_SHA:0:8})..."
git -C "$DIR" fetch --prune origin "$BRANCH"

if [[ -n "$REQ_SHA" ]]; then
  if ! git -C "$DIR" cat-file -e "${REQ_SHA}^{commit}" 2>/dev/null; then
    echo "[deploy:${ENV_NAME}] error: commit ${REQ_SHA} not found on origin/${BRANCH}" >&2
    exit 1
  fi
  if ! git -C "$DIR" merge-base --is-ancestor "$REQ_SHA" "origin/${BRANCH}"; then
    echo "[deploy:${ENV_NAME}] error: commit ${REQ_SHA} is not an ancestor of origin/${BRANCH}" >&2
    exit 1
  fi
  TARGET_SHA="$REQ_SHA"
else
  TARGET_SHA="$(git -C "$DIR" rev-parse "origin/${BRANCH}")"
fi

echo "[deploy:${ENV_NAME}] target=${TARGET_SHA:0:8} (branch=${BRANCH})"
CHANGED=""
if [[ "$PREV_SHA" != "$TARGET_SHA" ]]; then
  CHANGED="$(git -C "$DIR" diff --name-only "$PREV_SHA" "$TARGET_SHA" || true)"
  git -C "$DIR" checkout --force --detach "$TARGET_SHA"
fi

if [[ ! -d "${DIR}/node_modules" ]] || echo "$CHANGED" | grep -qE '^(package\.json|pnpm-lock\.yaml)$'; then
  echo "[deploy:${ENV_NAME}] installing root dependencies..."
  pnpm --dir "$DIR" install --frozen-lockfile --ignore-scripts
fi

if [[ ! -d "${DIR}/dashboard-ui/build" ]] || echo "$CHANGED" | grep -qE '^dashboard-ui/'; then
  echo "[deploy:${ENV_NAME}] building dashboard-ui..."
  pnpm --dir "${DIR}/dashboard-ui" install --frozen-lockfile
  pnpm --dir "${DIR}/dashboard-ui" build
fi

if echo "$CHANGED" | grep -qE '^deploy/sandbox/'; then
  rebuild_sandbox_image
fi

if [[ "$ENV_NAME" == "prod" ]] && echo "$CHANGED" | grep -qE '^deploy/vps/qqbot-.*\.service$'; then
  echo "[deploy:${ENV_NAME}] updating systemd units..."
  for unit in qqbot-app@.service qqbot-connector@.service qqbot-sandboxd.service; do
    if [[ -f "${DIR}/deploy/vps/${unit}" ]]; then
      cp "${DIR}/deploy/vps/${unit}" "/etc/systemd/system/${unit}"
    fi
  done
  systemctl daemon-reload
fi

if [[ "$ENV_NAME" == "prod" ]] && echo "$CHANGED" | grep -qE '^deploy/vps/qqbot-vps-deploy(-gate)?\.sh$'; then
  echo "[deploy:${ENV_NAME}] updating /usr/local/sbin deploy scripts..."
  install -m 0755 -o root -g root "${DIR}/deploy/vps/qqbot-vps-deploy-gate.sh" /usr/local/sbin/qqbot-vps-deploy-gate
  install -m 0755 -o root -g root "${DIR}/deploy/vps/qqbot-vps-deploy.sh" /usr/local/sbin/qqbot-vps-deploy
fi

chown -R root:qqbot "$DIR"
chmod -R a+rX "$DIR"

update_env_commit "$TARGET_SHA"

echo "[deploy:${ENV_NAME}] restarting qqbot-app@${ENV_NAME}..."
systemctl restart "qqbot-app@${ENV_NAME}"

if echo "$CHANGED" | grep -qE '^(connector/|src/server/(qqbot-connector|fs-r2|http-adapter)\.ts)'; then
  echo "[deploy:${ENV_NAME}] restarting qqbot-connector@${ENV_NAME}..."
  systemctl restart "qqbot-connector@${ENV_NAME}"
fi

if [[ "$ENV_NAME" == "prod" ]] && echo "$CHANGED" | grep -qE '^(src/server/sandbox-broker\.ts|deploy/vps/qqbot-sandboxd\.service)$'; then
  echo "[deploy:${ENV_NAME}] restarting qqbot-sandboxd..."
  systemctl restart qqbot-sandboxd
fi

if echo "$CHANGED" | grep -qE '^connector/(lib|host)/'; then
  sync_macmini_connector
fi

if ! check_health "$TARGET_SHA"; then
  echo "[deploy:${ENV_NAME}] ERROR: health check failed for ${TARGET_SHA}; rolling back to ${PREV_SHA}..." >&2
  journalctl -u "qqbot-app@${ENV_NAME}" -n 30 --no-pager >&2 || true
  if [[ "$PREV_SHA" != "$TARGET_SHA" ]]; then
    git -C "$DIR" checkout --force --detach "$PREV_SHA"
    chown -R root:qqbot "$DIR"
    chmod -R a+rX "$DIR"
    update_env_commit "$PREV_SHA"
    systemctl restart "qqbot-app@${ENV_NAME}"
    check_health "$PREV_SHA" || true
  fi
  exit 1
fi

echo "[deploy:${ENV_NAME}] deploy complete (${PREV_SHA:0:8} -> ${TARGET_SHA:0:8})"

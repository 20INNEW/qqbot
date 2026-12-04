#!/usr/bin/env bash
# Forced-command SSH gate installed at /usr/local/sbin/qqbot-vps-deploy-gate (0755 root:root).
# Used in /home/qqbot-deploy/.ssh/authorized_keys with `restrict,command="/usr/bin/sudo -n /usr/local/sbin/qqbot-vps-deploy-gate"`.
# Accepts ONLY:
#   deploy staging [<40-hex-sha>]
#   deploy prod [<40-hex-sha>]
set -euo pipefail

CMD="${SSH_ORIGINAL_COMMAND:-}"
if [[ "$CMD" =~ ^deploy[[:space:]]+(staging|prod)([[:space:]]+([0-9a-fA-F]{40}))?$ ]]; then
  ENV_NAME="${BASH_REMATCH[1]}"
  TARGET_SHA="${BASH_REMATCH[3]:-}"
  if [[ -n "$TARGET_SHA" ]]; then
    exec /usr/local/sbin/qqbot-vps-deploy "$ENV_NAME" "${TARGET_SHA,,}"
  else
    exec /usr/local/sbin/qqbot-vps-deploy "$ENV_NAME"
  fi
fi

echo "refused: unsupported deploy command" >&2
exit 1

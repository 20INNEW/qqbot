#!/usr/bin/env bash
# Put the pnpm content-addressable store outside this job's temp directory (#669).
# pnpm/action-setup sets PNPM_HOME to dest. With no store-dir, pnpm places the
# store under PNPM_HOME. Self-hosted jobs set dest to runner.temp/setup-pnpm,
# and the runner deletes that directory with the job, so the next install
# downloads every package again.
#
# The directory below is the runner user's home, outside _work and _temp.
# Weekly Mac cleanup removes only _work. WSL runners win-1..4 are not installed
# by setup-macmini.sh; this script uses $HOME on whichever machine runs the job.
#
# bash 3.2 compatible: macOS /bin/bash is 3.2.
set -euo pipefail

if [ -z "${HOME:-}" ]; then
  printf '%s\n' "HOME is empty; refusing to place the pnpm store" >&2
  exit 1
fi

dir="${HOME}/.local/share/qqbot-pnpm-store"

# GITHUB_ENV is a single line per assignment. Reject anything that could split
# the line or point the store back into the job temp directory.
case "$dir" in
  *[!/A-Za-z0-9._-]*)
    printf '%s\n' "pnpm store path has unexpected characters" >&2
    exit 1
    ;;
esac

if [ -n "${RUNNER_TEMP:-}" ]; then
  case "$dir" in
    "$RUNNER_TEMP"|"$RUNNER_TEMP"/*)
      printf '%s\n' "pnpm store would be inside RUNNER_TEMP" >&2
      exit 1
      ;;
  esac
fi

mkdir -p -- "$dir"

# pnpm 10.34.5 reads npm_config_store_dir. pnpm 11 reads pnpm_config_store_dir
# and ignores npm_config_*. Write both so a packageManager bump does not silently
# put the store back under PNPM_HOME.
if [ -n "${GITHUB_ENV:-}" ]; then
  printf 'npm_config_store_dir=%s\n' "$dir" >> "$GITHUB_ENV"
  printf 'pnpm_config_store_dir=%s\n' "$dir" >> "$GITHUB_ENV"
fi

printf 'pnpm store: %s\n' "$dir"

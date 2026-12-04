#!/usr/bin/env bash
# Install CPython 3.12 into this job's temp directory without privilege escalation.
# actions/setup-python's macOS installer invokes a password prompt; the ci user
# cannot use that. Ubuntu jobs keep actions/setup-python.
#
# bash 3.2 compatible: macOS /bin/bash is 3.2.
set -euo pipefail

UV_VERSION=0.13.1
PYTHON_VERSION=3.12

# Test-only overrides. Do not set these on the Mac mini.
host_kernel() {
  printf '%s\n' "${QQBOT_CI_RUNNER_UNAME:-$(uname -s)}"
}

host_arch() {
  printf '%s\n' "${QQBOT_CI_RUNNER_UNAME_M:-$(uname -m)}"
}

# Print "<asset> <sha256>" for a uv release tarball. Checksums are from
# astral-sh/uv 0.13.1 sha256.sum.
uv_asset() {
  case "$1-$2" in
    Darwin-arm64)
      printf '%s %s\n' uv-aarch64-apple-darwin.tar.gz cfe454573412ff7380d15fc7dae5997ab53ffce72fce0a78e91ddbc84001acd2
      ;;
    Darwin-x86_64)
      printf '%s %s\n' uv-x86_64-apple-darwin.tar.gz bb7b805bdcf3d0bc8c74ceb94569e6b3e8aa35bd492acdbb9d46bf46d9d4ff6b
      ;;
    Linux-x86_64)
      printf '%s %s\n' uv-x86_64-unknown-linux-gnu.tar.gz eadd9d27c134ab5ac1ffd4473b97a741407f3ea238288f03121fc4deddf90220
      ;;
    Linux-aarch64|Linux-arm64)
      printf '%s %s\n' uv-aarch64-unknown-linux-gnu.tar.gz 9041c73c99fdc5892cf128140beb354eca9231d502068cc36e6cb53a8e59ad14
      ;;
    *)
      return 1
      ;;
  esac
}

verify_sha256() {
  local file="$1"
  local expect="$2"
  local actual
  if command -v shasum >/dev/null 2>&1; then
    actual=$(shasum -a 256 "$file" | awk '{print $1}')
  elif command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum "$file" | awk '{print $1}')
  else
    printf 'shasum or sha256sum is required\n' >&2
    return 1
  fi
  if [[ "$actual" != "$expect" ]]; then
    printf 'uv checksum mismatch\n' >&2
    return 1
  fi
}

main() {
  local root spec asset sha work tarball uv install_dir cache_dir py bindir
  root=${QQBOT_PYTHON_PREFIX:-${RUNNER_TEMP:-}}
  if [[ -z "$root" ]]; then
    printf 'QQBOT_PYTHON_PREFIX or RUNNER_TEMP is required\n' >&2
    exit 1
  fi
  mkdir -p "$root"
  if ! spec=$(uv_asset "$(host_kernel)" "$(host_arch)"); then
    printf 'no uv build for %s %s\n' "$(host_kernel)" "$(host_arch)" >&2
    exit 1
  fi
  asset=${spec%% *}
  sha=${spec#* }
  work=$(mktemp -d "${root}/uv.XXXXXX")
  tarball="${work}/${asset}"
  curl -fsSL --retry 3 --retry-delay 2 -o "$tarball" \
    "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/${asset}"
  verify_sha256 "$tarball" "$sha"
  tar -xzf "$tarball" -C "$work"
  uv="${work}/${asset%.tar.gz}/uv"
  if [[ ! -x "$uv" ]]; then
    printf 'uv binary missing after extract\n' >&2
    exit 1
  fi
  install_dir="${root}/python"
  cache_dir="${root}/uv-cache"
  "$uv" python install "$PYTHON_VERSION" \
    --install-dir "$install_dir" \
    --cache-dir "$cache_dir" \
    --no-bin \
    --no-config
  py=$(UV_PYTHON_INSTALL_DIR="$install_dir" "$uv" python find "$PYTHON_VERSION" \
    --managed-python --no-config --no-project | tail -n 1)
  bindir=$(dirname "$py")
  if [[ ! -x "${bindir}/python3" ]]; then
    ln -s "$(basename "$py")" "${bindir}/python3"
  fi
  "${bindir}/python3" -c 'import sys; raise SystemExit(0 if sys.version_info[:2] == (3, 12) else 1)'
  if [[ -n "${GITHUB_PATH:-}" ]]; then
    printf '%s\n' "$bindir" >> "$GITHUB_PATH"
  fi
  printf '%s\n' "$bindir"
}

if [[ -z "${BASH_SOURCE[0]:-}" || "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi

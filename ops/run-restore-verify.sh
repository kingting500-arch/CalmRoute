#!/usr/bin/env bash
set -Eeuo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
env_file="${1:-${repo_root}/deploy/.env.production}"
[[ -r "${env_file}" ]] || { printf 'Deployment env file is not readable: %s\n' "${env_file}" >&2; exit 1; }

cd "${repo_root}"
compose=(docker compose --env-file "${env_file}" --file docker-compose.yml --profile verify)

cleanup() {
  "${compose[@]}" stop --timeout 20 verify-db >/dev/null 2>&1 || true
  "${compose[@]}" rm --force verify-db >/dev/null 2>&1 || true
}
trap cleanup EXIT

"${compose[@]}" up --detach --wait verify-db
"${compose[@]}" run --rm --build restore-verify

#!/usr/bin/env bash
set -Eeuo pipefail

source /opt/backup/lib.sh
load_backup_config

require_env VERIFY_POSTGRES_HOST
require_env VERIFY_POSTGRES_PORT
require_env VERIFY_POSTGRES_USER
require_env VERIFY_POSTGRES_DB
[[ "${VERIFY_POSTGRES_HOST}" == 'verify-db' ]] \
  || fail 'restore verification is restricted to the verify-db service'
[[ "${VERIFY_POSTGRES_DB}" =~ ^huaixu_restore_verify(_[a-z0-9_]+)?$ ]] \
  || fail 'VERIFY_POSTGRES_DB must be a dedicated restore verification database'

verify_dir="$(mktemp -d /tmp/restore-verify.XXXXXX)"
cleanup() {
  PGPASSWORD="${PGPASSWORD}" dropdb \
    --host="${VERIFY_POSTGRES_HOST}" \
    --port="${VERIFY_POSTGRES_PORT}" \
    --username="${VERIFY_POSTGRES_USER}" \
    --if-exists "${VERIFY_POSTGRES_DB}" >/dev/null 2>&1 || true
  rm -rf -- "${verify_dir}"
  remove_cos_config
}
trap cleanup EXIT

latest="$(find "${BACKUP_ROOT:-/backups}/daily" -maxdepth 1 -type f -name '*.dump' -printf '%f\n' | sort | tail -n 1)"
[[ -n "${latest}" ]] || fail 'no local daily dump is available to select for remote verification'

printf '[restore-verify] downloading %s and checksum from COS\n' "${latest}"
coscli cp "${COS_DESTINATION}daily/${latest}" "${verify_dir}/${latest}" \
  --config-path "${COS_CONFIG}" --force --process-log=false
coscli cp "${COS_DESTINATION}daily/${latest}.sha256" "${verify_dir}/${latest}.sha256" \
  --config-path "${COS_CONFIG}" --force --process-log=false
(
  cd "${verify_dir}"
  sha256sum --check "${latest}.sha256"
)
pg_restore --list "${verify_dir}/${latest}" >/dev/null

dropdb \
  --host="${VERIFY_POSTGRES_HOST}" \
  --port="${VERIFY_POSTGRES_PORT}" \
  --username="${VERIFY_POSTGRES_USER}" \
  --if-exists "${VERIFY_POSTGRES_DB}"
createdb \
  --host="${VERIFY_POSTGRES_HOST}" \
  --port="${VERIFY_POSTGRES_PORT}" \
  --username="${VERIFY_POSTGRES_USER}" \
  "${VERIFY_POSTGRES_DB}"
pg_restore \
  --host="${VERIFY_POSTGRES_HOST}" \
  --port="${VERIFY_POSTGRES_PORT}" \
  --username="${VERIFY_POSTGRES_USER}" \
  --dbname="${VERIFY_POSTGRES_DB}" \
  --exit-on-error \
  --no-owner \
  --no-privileges \
  "${verify_dir}/${latest}"

table_count="$(psql \
  --host="${VERIFY_POSTGRES_HOST}" \
  --port="${VERIFY_POSTGRES_PORT}" \
  --username="${VERIFY_POSTGRES_USER}" \
  --dbname="${VERIFY_POSTGRES_DB}" \
  --tuples-only --no-align \
  --command="SELECT count(*) FROM pg_catalog.pg_tables WHERE schemaname = 'public';")"
[[ "${table_count}" =~ ^[1-9][0-9]*$ ]] \
  || fail 'restore completed without any public tables'

printf '[restore-verify] restore succeeded with %s public tables\n' "${table_count}"

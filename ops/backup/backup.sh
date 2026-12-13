#!/usr/bin/env bash
set -Eeuo pipefail

source /opt/backup/lib.sh
load_backup_config
trap remove_cos_config EXIT

backup_root="${BACKUP_ROOT:-/backups}"
timestamp="$(date -u +'%Y%m%dT%H%M%SZ')"
filename="huaixu-${timestamp}.dump"
daily_dir="${backup_root}/daily"
weekly_dir="${backup_root}/weekly"
monthly_dir="${backup_root}/monthly"
mkdir -p "${daily_dir}" "${weekly_dir}" "${monthly_dir}"

dump_path="${daily_dir}/${filename}"
printf '[backup] creating PostgreSQL dump %s\n' "${filename}"
pg_dump \
  --host="${POSTGRES_HOST}" \
  --port="${POSTGRES_PORT}" \
  --username="${POSTGRES_USER}" \
  --dbname="${POSTGRES_DB}" \
  --format=custom \
  --compress=9 \
  --no-owner \
  --no-privileges \
  --file="${dump_path}"

pg_restore --list "${dump_path}" >/dev/null
(
  cd "${daily_dir}"
  sha256sum "${filename}" >"${filename}.sha256"
)

copy_tier() {
  local destination="$1"
  cp --reflink=auto "${dump_path}" "${destination}/${filename}"
  (
    cd "${destination}"
    sha256sum "${filename}" >"${filename}.sha256"
  )
}

if [[ -z "$(find "${weekly_dir}" -type f -name '*.dump' -mtime -7 -print -quit)" ]]; then
  copy_tier "${weekly_dir}"
fi
if [[ -z "$(find "${monthly_dir}" -type f -name '*.dump' -mtime -31 -print -quit)" ]]; then
  copy_tier "${monthly_dir}"
fi

# Seven daily days, four weekly periods, and six calendar-month equivalents.
find "${daily_dir}" -type f -mtime +6 -delete
find "${weekly_dir}" -type f -mtime +27 -delete
find "${monthly_dir}" -type f -mtime +182 -delete

[[ -n "$(find "${backup_root}" -type f -name '*.dump' -print -quit)" ]] \
  || fail 'refusing COS sync because no local dumps remain'

printf '[backup] synchronizing retained backups to private COS prefix\n'
coscli sync "${backup_root}/" "${COS_DESTINATION}" \
  --config-path "${COS_CONFIG}" \
  --delete=true \
  --force \
  --process-log=false

coscli ls "${COS_DESTINATION}daily/${filename}" \
  --config-path "${COS_CONFIG}" \
  --limit=10 | grep -Fq "${filename}" \
  || fail 'uploaded dump was not visible in COS after sync'
coscli ls "${COS_DESTINATION}daily/${filename}.sha256" \
  --config-path "${COS_CONFIG}" \
  --limit=10 | grep -Fq "${filename}.sha256" \
  || fail 'uploaded checksum was not visible in COS after sync'

printf '[backup] completed %s\n' "${filename}"

#!/usr/bin/env bash
set -Eeuo pipefail

umask 077

fail() {
  printf '[backup] ERROR: %s\n' "$*" >&2
  exit 1
}

require_env() {
  local name="$1"
  [[ -n "${!name:-}" ]] || fail "required environment variable ${name} is missing"
}

read_secret() {
  local env_name="$1"
  local path="${!env_name:-}"
  [[ -n "${path}" ]] || fail "required secret path ${env_name} is missing"
  [[ -r "${path}" ]] || fail "secret referenced by ${env_name} is not readable"
  local value
  value="$(<"${path}")"
  value="${value%$'\n'}"
  [[ -n "${value}" ]] || fail "secret referenced by ${env_name} is empty"
  printf '%s' "${value}"
}

load_backup_config() {
  require_env POSTGRES_HOST
  require_env POSTGRES_PORT
  require_env POSTGRES_USER
  require_env POSTGRES_DB
  require_env COS_BUCKET
  require_env COS_REGION
  require_env COS_PREFIX

  [[ "${COS_PRIVATE_BUCKET_CONFIRMED:-}" == 'true' ]] \
    || fail 'COS_PRIVATE_BUCKET_CONFIRMED must be true after verifying the bucket is private'
  [[ "${COS_RETENTION_DELETE_CONFIRM:-}" == 'huaixu-backup-retention-v1' ]] \
    || fail 'COS_RETENTION_DELETE_CONFIRM is missing or incorrect'
  [[ "${COS_BUCKET}" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]-[0-9]+$ ]] \
    || fail 'COS_BUCKET must include the bucket name and numeric APPID'
  [[ "${COS_REGION}" =~ ^[a-z0-9-]+$ ]] || fail 'COS_REGION has an invalid format'
  [[ "${COS_PREFIX}" =~ ^huaixu/[A-Za-z0-9._/-]+$ ]] \
    || fail 'COS_PREFIX must be a non-empty path below huaixu/'
  [[ "${COS_PREFIX}" != *'..'* && "${COS_PREFIX}" != *'//'* ]] \
    || fail 'COS_PREFIX cannot contain traversal or empty path segments'

  export PGPASSWORD
  PGPASSWORD="$(read_secret POSTGRES_PASSWORD_FILE)"
  local secret_id secret_key
  secret_id="$(read_secret COS_SECRET_ID_FILE)"
  secret_key="$(read_secret COS_SECRET_KEY_FILE)"
  [[ "${secret_id}" =~ ^[A-Za-z0-9]+$ ]] || fail 'COS SecretId has an invalid format'
  [[ "${secret_key}" =~ ^[A-Za-z0-9]+$ ]] || fail 'COS SecretKey has an invalid format'

  COS_CONFIG="$(mktemp /tmp/cos.XXXXXX.yaml)"
  chmod 0600 "${COS_CONFIG}"
  cat >"${COS_CONFIG}" <<EOF
cos:
  base:
    secretid: ${secret_id}
    secretkey: ${secret_key}
    sessiontoken: ""
    protocol: https
  buckets:
    - name: ${COS_BUCKET}
      alias: huaixu_backup
      region: ${COS_REGION}
      endpoint: cos.${COS_REGION}.myqcloud.com
      ofs: false
EOF
  unset secret_id secret_key
  COS_DESTINATION="cos://huaixu_backup/${COS_PREFIX%/}/"
  export COS_CONFIG COS_DESTINATION
}

remove_cos_config() {
  [[ -z "${COS_CONFIG:-}" ]] || rm -f -- "${COS_CONFIG}"
}

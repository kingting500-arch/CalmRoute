#!/usr/bin/env bash
set -Eeuo pipefail

origin_host="${ORIGIN_HOST:-example.com}"
origin_port="${ORIGIN_PORT:-18443}"
origin_ip="${ORIGIN_IP:-127.0.0.1}"
base_url="https://${origin_host}:${origin_port}"
curl_args=(--silent --show-error --insecure --resolve "${origin_host}:${origin_port}:${origin_ip}" --max-time 10)
output_dir="$(mktemp -d)"

cleanup() {
  rm -f -- \
    "${output_dir}/live.json" \
    "${output_dir}/ready.json" \
    "${output_dir}/auth.json" \
    "${output_dir}/root.json"
  rmdir -- "${output_dir}" >/dev/null 2>&1 || true
}
trap cleanup EXIT

status="$(curl "${curl_args[@]}" --output "${output_dir}/live.json" --write-out '%{http_code}' "${base_url}/api/health/live")"
[[ "${status}" == '200' ]] || { printf 'live expected 200, got %s\n' "${status}" >&2; exit 1; }

status="$(curl "${curl_args[@]}" --output "${output_dir}/ready.json" --write-out '%{http_code}' "${base_url}/api/health/ready")"
[[ "${status}" == '200' ]] || { printf 'ready expected 200, got %s\n' "${status}" >&2; exit 1; }

status="$(curl "${curl_args[@]}" --output "${output_dir}/auth.json" --write-out '%{http_code}' "${base_url}/api/trips")"
[[ "${status}" == '401' ]] || { printf 'unauthenticated trips expected 401, got %s\n' "${status}" >&2; exit 1; }

status="$(curl "${curl_args[@]}" --output "${output_dir}/root.json" --write-out '%{http_code}' "${base_url}/")"
[[ "${status}" == '404' ]] || { printf 'root expected 404, got %s\n' "${status}" >&2; exit 1; }

printf 'Candidate edge smoke passed at %s via %s\n' "${base_url}" "${origin_ip}"

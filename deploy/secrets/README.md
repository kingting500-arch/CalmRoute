# Runtime secrets

## CalmRoute Web/PWA

Use `deploy/compose.calmroute.yml` on its own with `deploy/.env.calmroute`.
Paths in that file are relative to `deploy/`. The migrator needs only
`./secrets/postgres_password`. The API also needs `./secrets/jwt_secret`.
Caddy manages certificates in its data volume. No WeChat, Cloudflare or COS
files are needed for this stack.

To enable AI, set `AI_API_KEY_FILE=./secrets/ai_api_key` to a raw key file.
The legacy fallback is `CPA_API_KEY_FILE` (plain by default, or set
`CPA_CREDENTIAL_FORMAT=cliproxy-yaml` for an existing config). Tencent maps
use `TENCENT_MAP_KEY_FILE=./secrets/tencent_map_key`. Leave unused provider
paths unset so Compose mounts the tracked empty file. For QWeather, provide
all four settings below together.

## File format and permissions

This directory must contain only local, untracked secret files. Create each file
with its raw value and no surrounding quotes. PEM files must keep their normal
line breaks:

- `postgres_password`: at least 16 random characters.
- `jwt_secret`: at least 32 random bytes/characters.
- `ai_api_key` or `cpa_api_key`: optional server-side AI key.
- `tencent_map_key`: the Tencent Location Service server key (optional for CalmRoute).
- `qweather_private_key` (optional): the original multiline Ed25519 PEM private
  key for the QWeather credential identified by `QWEATHER_PROJECT_ID` and
  `QWEATHER_KEY_ID`. Point `QWEATHER_PRIVATE_KEY_FILE` at this file.

The legacy root `docker-compose.yml` stack also uses:

- `wx_secret`: the WeChat mini-program secret.
- `cloudflare_origin_certificate.pem`: the Cloudflare Origin CA certificate for `example.com`.
- `cloudflare_origin_private_key.pem`: the matching Origin CA private key.
- `cloudflare_aop_ca.pem`: Cloudflare's authenticated-origin-pull CA certificate; required only by the production override.
- `cos_secret_id` and `cos_secret_key`: a least-privilege CAM sub-user restricted to the private backup prefix.

The secret value files are ignored by Git (`README.md` remains tracked). On a plain Docker Compose host, create a dedicated
supplemental group whose numeric id matches `SECRET_GID` (default `20000`), keep
this directory owned and writable only by the deployment operator, then set
each value/key file to that group and mode `0640`. Compose file secrets are
read-only bind mounts and do not remap uid/gid/mode, so the non-root containers
receive this group through `group_add`. Never paste secret contents into
Compose, CI logs, issue text, or documentation.

QWeather is configured as one all-or-none group: API Host, project ID,
credential ID, and private-key file. If all four are absent, the API starts and
reports weather coverage as `not_configured`. If only some are present, the API
entrypoint refuses to start. The tracked zero-byte
`deploy/api/empty-optional-secret` is a placeholder for unconfigured providers.

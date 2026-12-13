import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = process.cwd();
const apiEntrypoint = join(root, 'deploy', 'api', 'run-with-secrets.mjs');
const migrationEntrypoint = join(root, 'deploy', 'api', 'run-migration-with-secrets.mjs');
const scratch = mkdtempSync(join(tmpdir(), 'huaixu-entrypoint-'));

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const name of [
    'DATABASE_URL',
    'POSTGRES_HOST',
    'POSTGRES_PORT',
    'POSTGRES_USER',
    'POSTGRES_DB',
    'POSTGRES_PASSWORD_FILE',
    'JWT_SECRET',
    'JWT_SECRET_FILE',
    'WX_APPID',
    'WX_SECRET',
    'WX_SECRET_FILE',
    'TENCENT_MAP_KEY',
    'TENCENT_MAP_KEY_FILE',
    'CPA_API_KEY',
    'CPA_API_KEY_FILE',
    'CPA_CREDENTIAL_FORMAT',
    'QWEATHER_API_HOST',
    'QWEATHER_PROJECT_ID',
    'QWEATHER_KEY_ID',
    'QWEATHER_PRIVATE_KEY',
    'QWEATHER_PRIVATE_KEY_BASE64',
    'QWEATHER_PRIVATE_KEY_FILE',
  ]) delete env[name];
  return { ...env, ...extra };
}

function runEntrypoint(entrypoint, env, assertion) {
  return spawnSync(process.execPath, [entrypoint, process.execPath, '-e', assertion], {
    cwd: join(root, 'packages', 'server'),
    env,
    encoding: 'utf8',
    timeout: 10_000,
  });
}

function expectSuccess(label, result) {
  if (result.error || result.status !== 0) {
    throw new Error(`${label} failed\n${result.error?.message ?? ''}\n${result.stderr}\n${result.stdout}`);
  }
}

function expectFailure(label, result, pattern) {
  if (!result.error && result.status === 0) throw new Error(`${label} unexpectedly succeeded`);
  const output = `${result.stderr}\n${result.stdout}`;
  if (!pattern.test(output)) throw new Error(`${label} failed for the wrong reason\n${output}`);
}

function secret(name, value) {
  const path = join(scratch, name);
  writeFileSync(path, value, { encoding: 'utf8', mode: 0o600 });
  return path;
}

function assertStaticDeploymentContract() {
  const compose = readFileSync(join(root, 'docker-compose.yml'), 'utf8');
  const migrate = compose.match(/\r?\n  migrate:\r?\n([\s\S]*?)\r?\n  api:\r?\n/)?.[1] ?? '';
  if (!migrate.includes('environment: *db-environment') || !migrate.includes('secrets: *db-secrets')) {
    throw new Error('migrate must use the DB-only environment and secret anchors');
  }
  if (/api-environment|api-secrets|WX_|TENCENT_|QWEATHER_/.test(migrate)) {
    throw new Error('migrate still references application/provider credentials');
  }
  if (compose.includes('QWEATHER_API_HOST:?') || compose.includes('WX_APPID:?')) {
    throw new Error('optional application configuration is still required while rendering the Compose model');
  }
  if (statSync(join(root, 'deploy', 'api', 'empty-optional-secret')).size !== 0) {
    throw new Error('the optional QWeather Compose sentinel must stay empty');
  }
  const dockerfile = readFileSync(join(root, 'deploy', 'api', 'Dockerfile'), 'utf8');
  if (dockerfile.split('apt-get install -y --no-install-recommends openssl ca-certificates').length - 1 < 2) {
    throw new Error('both Prisma build/migrator and API runtime images must include OpenSSL and the CA bundle');
  }
  if (!dockerfile.includes('ENTRYPOINT ["node", "/usr/local/bin/run-migration-with-secrets.mjs"]')) {
    throw new Error('migrator image does not use the DB-only entrypoint');
  }
  if (!dockerfile.includes('CMD ["/workspace/packages/server/node_modules/.bin/prisma", "migrate", "deploy"')) {
    throw new Error('migrator must run the image-local Prisma binary without Corepack network access');
  }
}

try {
  assertStaticDeploymentContract();

  const postgresPasswordFile = secret('postgres-password', 'database-password-123456');
  const jwtSecretFile = secret('jwt-secret', 'jwt-secret-with-at-least-thirty-two-characters');
  const wxSecretFile = secret('wx-secret', 'wechat-secret-value');
  const dbEnv = cleanEnv({
    POSTGRES_HOST: 'db',
    POSTGRES_PORT: '5432',
    POSTGRES_USER: 'huaixu',
    POSTGRES_DB: 'huaixu',
    POSTGRES_PASSWORD_FILE: postgresPasswordFile,
  });

  expectSuccess('DB-only migration entrypoint', runEntrypoint(
    migrationEntrypoint,
    dbEnv,
    "if (!process.env.DATABASE_URL?.startsWith('postgresql://huaixu:')) process.exit(41); if (process.env.WX_APPID || process.env.QWEATHER_API_HOST) process.exit(42);",
  ));

  const apiEnv = cleanEnv({
    ...dbEnv,
    JWT_SECRET_FILE: jwtSecretFile,
    WX_APPID: ['wx', '01234567', '89abcdef'].join(''),
    WX_SECRET_FILE: wxSecretFile,
    QWEATHER_PRIVATE_KEY_FILE: join(root, 'deploy', 'api', 'empty-optional-secret'),
  });
  expectSuccess('API without QWeather', runEntrypoint(
    apiEntrypoint,
    apiEnv,
    "if (!process.env.DATABASE_URL || !process.env.JWT_SECRET || !process.env.WX_SECRET) process.exit(43); if (process.env.QWEATHER_PRIVATE_KEY || process.env.QWEATHER_API_HOST) process.exit(44);",
  ));

  const cpaFile = secret('cpa-config.yaml', 'api-keys:\n  - "qa-fixture-api-key"\n');
  expectSuccess('reuse existing CPA config read-only', runEntrypoint(
    apiEntrypoint,
    { ...apiEnv, CPA_API_KEY_FILE: cpaFile, CPA_CREDENTIAL_FORMAT: 'cliproxy-yaml' },
    "if (process.env.CPA_API_KEY !== 'qa-fixture-api-key') process.exit(47)",
  ));
  const invalidCpa = secret('invalid-cpa.yaml', 'api-keys: ["qa-must-not-be-logged"');
  const invalidResult = runEntrypoint(apiEntrypoint, { ...apiEnv, CPA_API_KEY_FILE: invalidCpa, CPA_CREDENTIAL_FORMAT: 'cliproxy-yaml' }, 'process.exit(0)');
  expectFailure('invalid CPA config', invalidResult, /Existing CPA configuration could not supply/);
  if (`${invalidResult.stderr}${invalidResult.stdout}`.includes('qa-must-not-be-logged')) throw new Error('CPA parser exposed source content');

  expectFailure('partial QWeather group', runEntrypoint(
    apiEntrypoint,
    { ...apiEnv, QWEATHER_API_HOST: 'example.qweatherapi.com' },
    'process.exit(0)',
  ), /QWeather configuration is partial/);

  const { privateKey } = generateKeyPairSync('ed25519');
  const privateKeyFile = secret('qweather-private.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const completeQWeather = {
    ...apiEnv,
    QWEATHER_API_HOST: 'example.qweatherapi.com',
    QWEATHER_PROJECT_ID: 'project_123',
    QWEATHER_KEY_ID: 'credential_456',
    QWEATHER_PRIVATE_KEY_FILE: privateKeyFile,
  };
  expectSuccess('complete QWeather Ed25519 group', runEntrypoint(
    apiEntrypoint,
    completeQWeather,
    "if (process.env.QWEATHER_API_HOST !== 'example.qweatherapi.com') process.exit(45); if (!process.env.QWEATHER_PRIVATE_KEY?.includes('BEGIN PRIVATE KEY')) process.exit(46);",
  ));

  const invalidKeyFile = secret('invalid-qweather-private.pem', 'x'.repeat(80));
  expectFailure('invalid QWeather private key', runEntrypoint(
    apiEntrypoint,
    { ...completeQWeather, QWEATHER_PRIVATE_KEY_FILE: invalidKeyFile },
    'process.exit(0)',
  ), /valid Ed25519 private PEM/);

  console.log('[quality] deployment entrypoint contract passed');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { createPrivateKey } from 'node:crypto';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Required environment variable ${name} is missing`);
  return value;
}

function optionalEnv(name) {
  return process.env[name]?.trim() || undefined;
}

function readSecret(envName, { minLength = 1, optional = false } = {}) {
  const path = process.env[envName]?.trim();
  if (!path) {
    if (optional) return undefined;
    throw new Error(`Required secret path ${envName} is missing`);
  }

  let value;
  try {
    value = readFileSync(path, 'utf8').trim();
  } catch (error) {
    throw new Error(`Cannot read secret referenced by ${envName}: ${error.message}`);
  }

  if (optional && value.length === 0) return undefined;
  if (value.length < minLength) {
    throw new Error(`Secret referenced by ${envName} is empty or too short`);
  }
  return value;
}

function qweatherConfig() {
  const host = optionalEnv('QWEATHER_API_HOST');
  const projectId = optionalEnv('QWEATHER_PROJECT_ID');
  const keyId = optionalEnv('QWEATHER_KEY_ID');
  const privateKey = readSecret('QWEATHER_PRIVATE_KEY_FILE', { minLength: 64, optional: true });
  const values = [host, projectId, keyId, privateKey];
  const provided = values.filter(Boolean).length;

  if (provided === 0) return undefined;
  if (provided !== values.length) {
    throw new Error(
      'QWeather configuration is partial; QWEATHER_API_HOST, QWEATHER_PROJECT_ID, '
      + 'QWEATHER_KEY_ID, and QWEATHER_PRIVATE_KEY_FILE must be provided together',
    );
  }
  if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)) {
    throw new Error('QWEATHER_API_HOST must be a dedicated HTTPS host name without a scheme or path');
  }
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(projectId) || !/^[A-Za-z0-9_-]{1,128}$/.test(keyId)) {
    throw new Error('QWEATHER_PROJECT_ID and QWEATHER_KEY_ID have an invalid format');
  }
  try {
    const parsed = createPrivateKey(privateKey);
    if (parsed.type !== 'private' || parsed.asymmetricKeyType !== 'ed25519') {
      throw new Error('not an Ed25519 private key');
    }
  } catch (error) {
    throw new Error(`QWEATHER_PRIVATE_KEY_FILE must contain a valid Ed25519 private PEM: ${error.message}`);
  }
  return { host, projectId, keyId, privateKey };
}

function postgresUrl({ user, password, host, port, database }) {
  const credentials = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
  return `postgresql://${credentials}@${host}:${port}/${encodeURIComponent(database)}?schema=public`;
}

function cpaCredential() {
  const raw = readSecret('CPA_API_KEY_FILE', { minLength: 8, optional: true });
  if (!raw) return undefined;
  const format = optionalEnv('CPA_CREDENTIAL_FORMAT') || 'plain';
  if (format === 'plain') return raw;
  if (format !== 'cliproxy-yaml') throw new Error('Unsupported CPA_CREDENTIAL_FORMAT');
  // Reuse the existing read-only CPA config without copying its secrets into a
  // new file, Compose environment, image, log or client bundle.
  try {
    if (Buffer.byteLength(raw) > 512_000) throw new Error('size');
    const require = createRequire(resolve(process.cwd(), 'package.json'));
    const yaml = require('js-yaml');
    const config = yaml.load(raw, { schema: yaml.FAILSAFE_SCHEMA });
    const key = config?.['api-keys']?.[0];
    if (typeof key !== 'string' || key.trim().length < 8 || /[\r\n]/.test(key)) throw new Error('key');
    return key.trim();
  } catch {
    // Parser messages can contain source lines. Never forward them.
    throw new Error('Existing CPA configuration could not supply an API credential');
  }
}

try {
  const dbPassword = readSecret('POSTGRES_PASSWORD_FILE', { minLength: 16 });
  const jwtSecret = readSecret('JWT_SECRET_FILE', { minLength: 32 });
  const wxAppId = optionalEnv('WX_APPID');
  const wxSecret = readSecret('WX_SECRET_FILE', { minLength: 8, optional: true });
  const mapKey = readSecret('TENCENT_MAP_KEY_FILE', { minLength: 8, optional: true });
  const aiKey = readSecret('AI_API_KEY_FILE', { minLength: 8, optional: true });
  const cpaKey = aiKey ? undefined : cpaCredential();
  const qweather = qweatherConfig();
  if (wxAppId && !/^wx[a-f0-9]{16}$/.test(wxAppId)) {
    throw new Error('WX_APPID must be a real WeChat mini-program AppID');
  }

  process.env.DATABASE_URL = postgresUrl({
    user: requireEnv('POSTGRES_USER'),
    password: dbPassword,
    host: requireEnv('POSTGRES_HOST'),
    port: requireEnv('POSTGRES_PORT'),
    database: requireEnv('POSTGRES_DB'),
  });
  process.env.JWT_SECRET = jwtSecret;
  if (wxAppId) process.env.WX_APPID = wxAppId;
  else delete process.env.WX_APPID;
  if (wxSecret) process.env.WX_SECRET = wxSecret;
  else delete process.env.WX_SECRET;
  if (mapKey) process.env.TENCENT_MAP_KEY = mapKey;
  if (aiKey || cpaKey) process.env.AI_API_KEY = aiKey || cpaKey;
  if (cpaKey) process.env.CPA_API_KEY = cpaKey;
  process.env.AI_BASE_URL = optionalEnv('AI_BASE_URL') || optionalEnv('CPA_BASE_URL') || 'https://api.openai.com/v1';
  for (const name of [
    'QWEATHER_API_HOST',
    'QWEATHER_PROJECT_ID',
    'QWEATHER_KEY_ID',
    'QWEATHER_PRIVATE_KEY',
  ]) delete process.env[name];
  if (qweather) {
    process.env.QWEATHER_API_HOST = qweather.host;
    process.env.QWEATHER_PROJECT_ID = qweather.projectId;
    process.env.QWEATHER_KEY_ID = qweather.keyId;
    process.env.QWEATHER_PRIVATE_KEY = qweather.privateKey;
  }

  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error('No child command was provided');

  const child = spawn(command, args, {
    cwd: process.cwd(),
    env: process.env,
    stdio: 'inherit',
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }

  child.on('error', error => {
    console.error(`[entrypoint] Unable to start application: ${error.message}`);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    if (signal) {
      process.removeAllListeners(signal);
      process.kill(process.pid, signal);
      return;
    }
    process.exit(code ?? 1);
  });
} catch (error) {
  console.error(`[entrypoint] ${error.message}`);
  process.exit(1);
}

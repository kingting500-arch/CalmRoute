import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

function requireEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Required environment variable ${name} is missing`);
  return value;
}

function readSecret(envName, minLength = 1) {
  const path = requireEnv(envName);
  let value;
  try {
    value = readFileSync(path, 'utf8').trim();
  } catch (error) {
    throw new Error(`Cannot read secret referenced by ${envName}: ${error.message}`);
  }
  if (value.length < minLength) throw new Error(`Secret referenced by ${envName} is empty or too short`);
  return value;
}

function postgresUrl({ user, password, host, port, database }) {
  const credentials = `${encodeURIComponent(user)}:${encodeURIComponent(password)}`;
  return `postgresql://${credentials}@${host}:${port}/${encodeURIComponent(database)}?schema=public`;
}

try {
  process.env.DATABASE_URL = postgresUrl({
    user: requireEnv('POSTGRES_USER'),
    password: readSecret('POSTGRES_PASSWORD_FILE', 16),
    host: requireEnv('POSTGRES_HOST'),
    port: requireEnv('POSTGRES_PORT'),
    database: requireEnv('POSTGRES_DB'),
  });

  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error('No child command was provided');
  const child = spawn(command, args, { cwd: process.cwd(), env: process.env, stdio: 'inherit' });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => child.kill(signal));
  }
  child.on('error', error => {
    console.error(`[migration-entrypoint] Unable to start migration: ${error.message}`);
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
  console.error(`[migration-entrypoint] ${error.message}`);
  process.exit(1);
}

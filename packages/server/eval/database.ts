import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PrismaService } from '../src/prisma/prisma.service';

async function loopbackPort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address() as { port: number };
  await new Promise<void>(resolve => socket.close(() => resolve()));
  return port;
}

/** Fresh, migrated database for this run only. Never inherit a database URL or provider credentials. */
export async function withEvalDatabase<T>(work: (db: PrismaService) => Promise<T>): Promise<T> {
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const native = createRequire(require.resolve('embedded-postgres'));
  const { initdb, postgres, pg_ctl } = native('@embedded-postgres/' + platform + '-' + process.arch);
  const env: NodeJS.ProcessEnv = { LC_ALL: 'C', LC_MESSAGES: 'C' };
  for (const name of ['PATH', 'SystemRoot', 'ComSpec', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE', 'LOCALAPPDATA']) {
    if (process.env[name]) env[name] = process.env[name];
  }
  const port = await loopbackPort();
  const prefix = join(await realpath(tmpdir()), 'calmroute-live-');
  const directory = await mkdtemp(prefix);
  const data = join(directory, 'data');
  const passwordFile = join(directory, 'init-password');
  const password = randomBytes(24).toString('hex');
  const url = 'postgresql://postgres:' + password + '@127.0.0.1:' + port + '/postgres';
  const options = { env, windowsHide: true, stdio: 'ignore' as const, timeout: 30_000 };
  let server: ChildProcess | undefined;
  let db: PrismaService | undefined;
  try {
    await writeFile(passwordFile, password + '\n', { mode: 0o600, flag: 'wx' });
    execFileSync(initdb, ['-D', data, '-U', 'postgres', '--auth=scram-sha-256',
      '--pwfile=' + passwordFile, '--encoding=UTF8', '--locale=C'], options);
    await unlink(passwordFile);
    // Keep the process handle: embedded-postgres.stop() uses taskkill on Windows.
    server = spawn(postgres, ['-D', data, '-h', '127.0.0.1', '-p', String(port)], {
      env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    });
    const child = server;
    await new Promise<void>((resolve, reject) => {
      const fail = () => reject(new Error('EVAL_DB_START_FAILED'));
      const timer = setTimeout(fail, 15_000);
      child.once('error', fail);
      child.once('exit', () => { clearTimeout(timer); fail(); });
      child.stderr!.on('data', chunk => {
        if (String(chunk).includes('ready to accept connections')) { clearTimeout(timer); resolve(); }
      });
    });
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
      ...options, cwd: join(__dirname, '..'), env: { ...env, DATABASE_URL: url },
    });
    db = new PrismaService({ datasources: { db: { url } } });
    return await work(db);
  } finally {
    await db?.$disconnect().catch(() => undefined);
    if (server?.pid && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit');
      try {
        execFileSync(pg_ctl, ['-D', data, '-m', 'fast', '-w', 'stop'], { ...options, timeout: 6000 });
      } catch { server.kill(); }
      await exited;
    }
    if (directory.startsWith(prefix) && await realpath(directory) === directory) {
      await rm(directory, { recursive: true, maxRetries: 3 });
    }
  }
}

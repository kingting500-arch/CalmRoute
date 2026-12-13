import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { join, relative } from 'node:path';

const pnpmCli = process.env.npm_execpath;
const pnpm = pnpmCli ? process.execPath : (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
const distRoot = join(process.cwd(), 'packages', 'server', 'dist');
const smokePort = process.env.SMOKE_PORT || '3101';
const smokeUrl = process.env.SMOKE_HEALTH_URL || `http://127.0.0.1:${smokePort}/api/health/live`;

function run(args) {
  const commandArgs = pnpmCli ? [pnpmCli, ...args] : args;
  const result = spawnSync(pnpm, commandArgs, {
    stdio: 'inherit',
    shell: !pnpmCli && process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function runDeploymentEntrypointSmoke() {
  const result = spawnSync(process.execPath, [join(process.cwd(), 'ops', 'ci', 'deploy-entrypoint-smoke.mjs')], {
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

function filesBelow(directory) {
  const result = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) result.push(...filesBelow(fullPath));
    else if (entry.isFile()) result.push(fullPath);
  }
  return result.sort();
}

function hashDist() {
  const hash = createHash('sha256');
  for (const path of filesBelow(distRoot)) {
    hash.update(relative(distRoot, path).replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(readFileSync(path));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function smokeMain(buildNumber) {
  const mainPath = join(distRoot, 'main.js');
  if (!statSync(mainPath).isFile()) throw new Error('dist/main.js was not produced');

  const child = spawn(process.execPath, [mainPath], {
    cwd: join(process.cwd(), 'packages', 'server'),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: smokePort,
      JWT_SECRET: process.env.JWT_SECRET || 'ci-only-jwt-secret-at-least-32-characters',
      WX_APPID: process.env.WX_APPID || 'ci-appid',
      WX_SECRET: process.env.WX_SECRET || 'ci-secret',
      TENCENT_MAP_KEY: process.env.TENCENT_MAP_KEY || 'ci-map-key',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let output = '';
  child.stdout.on('data', chunk => { output += chunk.toString(); });
  child.stderr.on('data', chunk => { output += chunk.toString(); });

  const deadline = Date.now() + 30_000;
  try {
    while (Date.now() < deadline) {
      if (child.exitCode !== null) {
        throw new Error(`dist/main.js exited before health check (code ${child.exitCode})\n${output}`);
      }
      try {
        const response = await fetch(smokeUrl, { signal: AbortSignal.timeout(1_500) });
        if (response.ok) {
          console.log(`[quality] build ${buildNumber} dist/main.js smoke passed at ${smokeUrl}`);
          return;
        }
      } catch {
        // The process may still be starting.
      }
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`Timed out waiting for ${smokeUrl}\n${output}`);
  } finally {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await Promise.race([
        new Promise(resolve => child.once('exit', resolve)),
        new Promise(resolve => setTimeout(resolve, 3_000)),
      ]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
  }
}

runDeploymentEntrypointSmoke();
run(['build:shared']);
run(['db:generate']);
const hashes = [];
for (let build = 1; build <= 2; build += 1) {
  run(['build:server']);
  hashes.push(hashDist());
  if (process.env.SKIP_SERVER_SMOKE !== '1') await smokeMain(build);
}

if (hashes[0] !== hashes[1]) {
  throw new Error(`Server build is not reproducible: ${hashes[0]} != ${hashes[1]}`);
}
console.log(`[quality] two consecutive server builds matched: ${hashes[0]}`);

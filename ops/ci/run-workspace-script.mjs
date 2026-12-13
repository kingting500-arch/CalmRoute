import { existsSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const scriptName = process.argv[2];
if (!scriptName) {
  console.error('Usage: node ops/ci/run-workspace-script.mjs <script>');
  process.exit(2);
}

const clientBuild = scriptName === 'build:client';
const packages = clientBuild ? ['client'] : ['shared', 'server', 'client', 'web'];
for (const name of packages) {
  if (name === 'client' && !existsSync(join('packages', name))) {
    console.log(`[quality] Skipping ${scriptName}: packages/client is absent.`);
    continue;
  }
  const manifest = JSON.parse(readFileSync(join('packages', name, 'package.json'), 'utf8'));
  const script = clientBuild ? 'build:weapp' : scriptName;
  const clientTsc = name === 'client' && script === 'typecheck' && !manifest.scripts?.typecheck;
  if (!clientTsc && !manifest.scripts?.[script]) throw new Error(`Missing ${script} script in packages/${name}`);
  const pnpmCli = process.env.npm_execpath;
  const command = pnpmCli ? process.execPath : (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
  const args = [
    ...(pnpmCli ? [pnpmCli] : []), '--filter', `@huaixu/${name}`, '--fail-if-no-match',
    ...(clientTsc ? ['exec', 'tsc', '--noEmit'] : ['run', script]),
  ];
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: !pnpmCli && process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

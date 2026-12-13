import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const scriptName = process.argv[2];
if (!scriptName) {
  console.error('Usage: node ops/ci/run-workspace-script.mjs <script>');
  process.exit(2);
}

const packages = ['shared', 'server', 'client'];
const runnable = packages.filter(name => {
  const manifest = JSON.parse(readFileSync(join('packages', name, 'package.json'), 'utf8'));
  return Boolean(manifest.scripts?.[scriptName]);
});

if (runnable.length === 0) {
  console.warn(`[quality] No workspace package currently defines "${scriptName}"; gate is recorded but has no package runner yet.`);
  process.exit(0);
}

for (const name of runnable) {
  const pnpmCli = process.env.npm_execpath;
  const command = pnpmCli ? process.execPath : (process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm');
  const args = pnpmCli
    ? [pnpmCli, '--filter', `@huaixu/${name}`, scriptName]
    : ['--filter', `@huaixu/${name}`, scriptName];
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    shell: !pnpmCli && process.platform === 'win32',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

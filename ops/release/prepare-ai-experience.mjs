// Creates reviewable local candidates. Never uploads, deploys or reads credentials.
import { createHash } from 'node:crypto';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { resolve, relative, join } from 'node:path';

const root = resolve(import.meta.dirname, '../..');
const output = resolve(root, 'artifacts/ai-experience-20261011');
await mkdir(output, { recursive: true });
const files = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.dockerignore',
  'docker-compose.yml', 'project.config.json', 'deploy/compose.planning.yml',
  'deploy/compose.production.yml', 'packages/server/prisma/schema.prisma'];
const trees = ['packages/shared/src', 'packages/server/src', 'packages/server/prisma/migrations',
  'packages/client/src', 'packages/client/config', 'deploy/api', 'deploy/edge'];
async function walk(path) {
  const result = [];
  for (const entry of await readdir(resolve(root, path), { withFileTypes: true })) {
    const nested = `${path}/${entry.name}`;
    if (entry.isSymbolicLink()) throw new Error(`Release symlink not allowed: ${nested}`);
    if (entry.isDirectory()) result.push(...await walk(nested));
    else if (entry.isFile()) result.push(nested);
  }
  return result;
}
for (const path of trees) files.push(...await walk(path));
for (const name of ['shared', 'server', 'client']) {
  for (const entry of await readdir(resolve(root, `packages/${name}`), { withFileTypes: true })) {
    if (entry.isFile() && /^(package\.json|tsconfig.*\.json|nest-cli\.json|babel\.config\.[cm]?js)$/.test(entry.name)) files.push(`packages/${name}/${entry.name}`);
  }
}
const sourceFiles = [...new Set(files)].sort();
if (sourceFiles.some(path => /(^|\/)(node_modules|secrets|\.env[^/]*|\.git)(\/|$)/.test(path) || path.includes('..'))) throw new Error('Unexpected release path');
const sourceList = join(output, 'source-files.txt');
await writeFile(sourceList, sourceFiles.join('\n') + '\n');
function tar(args) {
  const result = spawnSync('tar', args, { cwd: root, windowsHide: true, encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(`Archive failed: ${result.error?.message || result.stderr}`);
}
const sourceArchive = join(output, 'huaixu-ai-experience-source.tar.gz');
const clientArchive = join(output, 'huaixu-2.0.2-weapp-not-uploaded.zip');
tar(['-czf', sourceArchive, '-T', sourceList]);
tar(['-a', '-cf', clientArchive, 'project.config.json', 'packages/client/dist']);
async function describe(path) {
  const bytes = await readFile(path);
  return { file: relative(output, path).replaceAll('\\', '/'), bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex') };
}
const sourceManifest = await Promise.all(sourceFiles.map(async file => {
  const bytes = await readFile(resolve(root, file));
  return { file, sha256: createHash('sha256').update(bytes).digest('hex') };
}));
await writeFile(join(output, 'source-manifest.json'), JSON.stringify(sourceManifest, null, 2) + '\n');
const manifest = {
  status: 'LOCAL_CANDIDATE_NOT_DEPLOYED_OR_UPLOADED', createdAt: new Date().toISOString(),
  version: '2.0.2', branch: 'codex/full-optimization', baseline: 'c503962',
  includesExistingUncommittedV2Implementation: true,
  verifiedPreviousProduction: { image: 'huaixu-api:v2-20260923-0130', model: 'gpt-5.6-luna' },
  proposedConfiguration: { CPA_MODEL: 'gpt-6-luna', PLANNING_QUOTA_MODE: 'testing',
    PLANNING_PROVIDER_DAILY_LIMIT: 0, PLANNING_MAX_ACTIVE_PER_USER: 2, PLANNING_MAX_ACTIVE_GLOBAL: 20 },
  prerequisite: 'Deploy and verify this backend before uploading the matching client; production remains unchanged until approval.',
  excludes: ['credentials', 'environment files', 'node_modules', 'user databases', 'old release fragments', 'private developer settings'],
  sourceFileCount: sourceFiles.length,
  artifacts: await Promise.all([sourceArchive, clientArchive].map(describe)),
};
await writeFile(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify(manifest));

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

const distRoot = join(process.cwd(), 'packages', 'client', 'dist');
const mainLimit = Number(process.env.CLIENT_MAIN_PACKAGE_MAX_BYTES || 1 * 1024 * 1024);
const subpackageLimit = Number(process.env.CLIENT_SUBPACKAGE_MAX_BYTES || 2 * 1024 * 1024);
const totalLimit = Number(process.env.CLIENT_TOTAL_MAX_BYTES || 2 * 1024 * 1024);

if (!existsSync(join(distRoot, 'app.json'))) {
  throw new Error('Client dist/app.json is missing; run the client build first');
}

function filesBelow(directory) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...filesBelow(path));
    else if (entry.isFile() && !entry.name.endsWith('.map')) files.push(path);
  }
  return files;
}

const appConfig = JSON.parse(readFileSync(join(distRoot, 'app.json'), 'utf8'));
const roots = (appConfig.subPackages || appConfig.subpackages || [])
  .map(item => String(item.root || '').replace(/^\/+|\/+$/g, ''))
  .filter(Boolean);
const buckets = new Map([['main', []], ...roots.map(root => [`subpackage:${root}`, []])]);

for (const path of filesBelow(distRoot)) {
  const name = relative(distRoot, path).split(sep).join('/');
  const root = roots.find(candidate => name === candidate || name.startsWith(`${candidate}/`));
  buckets.get(root ? `subpackage:${root}` : 'main').push({ name, bytes: statSync(path).size });
}

const failures = [];
let total = 0;
for (const [name, files] of buckets) {
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  total += bytes;
  const limit = name === 'main' ? mainLimit : subpackageLimit;
  console.log(`[budget] ${name}: ${bytes} / ${limit} bytes`);
  if (bytes > limit) failures.push(`${name} exceeds budget by ${bytes - limit} bytes`);
}
console.log(`[budget] total: ${total} / ${totalLimit} bytes`);
if (total > totalLimit) failures.push(`total exceeds budget by ${total - totalLimit} bytes`);

if (failures.length) {
  const largest = [...buckets.values()].flat().sort((a, b) => b.bytes - a.bytes).slice(0, 10);
  console.error('[budget] largest files:');
  for (const file of largest) console.error(`  ${file.bytes}\t${file.name}`);
  throw new Error(failures.join('; '));
}

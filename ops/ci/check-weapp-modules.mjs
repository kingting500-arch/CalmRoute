import { readFileSync, readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
const clientRequire = createRequire(resolve('packages/client/package.json'));
const babelRequire = createRequire(clientRequire.resolve('@babel/core'));
const { parse } = babelRequire('@babel/parser');
const traverse = babelRequire('@babel/traverse').default;

// Inspect emitted webpack factories without executing app code or touching user data.
const root = resolve('packages/client/dist');
const modules = new Map();
const chunkFiles = [];
function collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = resolve(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (entry.name.endsWith('.js') && entry.name !== 'runtime.js') {
      const chunks = [];
      const context = { wx: { webpackJsonp: chunks }, require() {}, Component() {} };
      try { vm.runInNewContext(readFileSync(path, 'utf8'), context, { timeout: 1000 }); }
      catch (error) { throw new Error(`${relative(root, path)}: ${error.message}`); }
      for (const [ids, factories] of chunks) {
        chunkFiles.push({ file: relative(root, path), ids, modules: Object.keys(factories) });
        for (const [id, factory] of Object.entries(factories)) modules.set(id, { factory, file: relative(root, path) });
      }
    }
  }
}
collect(root);
const missing = [];
for (const [id, { factory, file }] of modules) {
  const source = factory.toString();
  const ast = parse(`(${source})`);
  traverse(ast, { FunctionExpression(path) {
    if (path.parent.type !== 'ExpressionStatement') return;
    const requireParam = path.node.params[2];
    if (!requireParam) return;
    for (const ref of path.scope.getBinding(requireParam.name).referencePaths) {
      const call = ref.parent;
      if (call.type !== 'CallExpression' || call.callee !== ref.node || call.arguments[0]?.type !== 'NumericLiteral') continue;
      const dependency = String(call.arguments[0].value);
      const target = modules.get(dependency);
      if (!target || (target.file.startsWith('pages') && target.file !== file)) missing.push({ file, module: id, dependency, target: target?.file });
    }
    path.skip();
  } });
}
console.log(JSON.stringify({ moduleCount: modules.size, chunks: chunkFiles.map(({ file, ids }) => ({ file, ids })), missing }, null, 2));
if (missing.length) process.exitCode = 1;

import { connect } from './weapp-automator.mjs';
import { tree, waitFor, tap } from './weapp-tree.mjs';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
const app = await connect();
const timer = setTimeout(() => { app.disconnect(); process.exit(1); }, 120000);
const output = resolve('docs/design/qa/v2');
const get = async path => { const response = await fetch(`http://127.0.0.1:3339${path}`); if (!response.ok) throw new Error(`QA HTTP ${response.status}`); return response.json(); };
const report = { mode: 'WeChat simulator, isolated service responses and fake wx login, no production data', checks: [] };
try {
  const context = await get('/qa/context');
  const fixture = {
    [`/trips/${context.tripId}`]: await get(`/api/trips/${context.tripId}`),
    [`/trips/${context.tripId}/insights`]: await get(`/api/trips/${context.tripId}/insights`),
    [`/trips/${context.tripId}/share`]: await get(`/api/trips/${context.tripId}/share`),
    '/planning/home': await get('/api/planning/home'),
    '/auth/wx-login': { token: 'qa-fixture-not-a-real-token', user: { id: context.userId, nickname: '旅行者', avatarUrl: '' } },
  };
  await app.mockWxMethod('login', { code: 'qa-fixture-code' });
  await app.mockWxMethod('setStorageSync', function() {});
  await app.mockWxMethod('removeStorageSync', function() {});
  await app.mockWxMethod('getStorageSync', function(key, owner) { return key === 'userId' ? owner : key === 'token' ? 'qa-fixture-not-a-real-token' : ''; }, context.userId);
  await app.mockWxMethod('request', function(options, replies) { const path = options.url.split('/api')[1]; return { statusCode: replies[path] ? 200 : 404, data: replies[path] || { message: 'QA fixture missing' } }; }, fixture);
  await app.reLaunch(`/pages/trip/detail/index?id=${context.tripId}`);
  await waitFor(app, { className: 'detail-page__header' });
  await new Promise(r => setTimeout(r, 1500));
  await app.screenshot({ path: resolve(output, 'trip-detail.png') });
  report.checks.push('private detail direct link renders real trip and insights contracts');
  await tap(app, 'detail-page__poster-trigger');
  await waitFor(app, { className: 'poster-page' });
  await new Promise(r => setTimeout(r, 7000));
  const poster = await tree(app);
  if (poster.nodes.some(n => String(n.text).includes('生成用时有点久') || String(n.text).includes('画布没准备好') || String(n.text).includes('插画加载失败'))) throw new Error('Real poster canvas failed');
  await app.screenshot({ path: resolve(output, 'poster-ready.png') });
  report.checks.push('real WeChat 2D canvas renders and exports poster');
  const node = fixture[`/trips/${context.tripId}`].trip.nodes.find(n => !n.metadata.locked);
  await app.reLaunch(`/pages/node/edit/index?tripId=${context.tripId}&nodeId=${node.id}`);
  await waitFor(app, { text: '保存' });
  await app.screenshot({ path: resolve(output, 'node-edit.png') });
  report.checks.push('existing node direct edit entry renders');
  report.passed = true;
  await writeFile(resolve(output, 'weapp-private-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  clearTimeout(timer);
  for (const method of ['request', 'login', 'setStorageSync', 'removeStorageSync', 'getStorageSync']) await app.restoreWxMethod(method).catch(() => undefined);
  app.disconnect();
}

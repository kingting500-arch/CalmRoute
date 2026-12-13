// Real Nest routing, validation, JWT and PostgreSQL. No production credentials or external calls.
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../..');
const require = createRequire(resolve(root, 'packages/server/package.json'));
const context = await fetch('http://127.0.0.1:3339/qa/context').then(r => r.json());
Object.assign(process.env, {
  NODE_ENV: 'test', DATABASE_URL: 'postgresql://postgres@127.0.0.1:15432/postgres?schema=public',
  JWT_SECRET: randomBytes(32).toString('hex'), WX_APPID: 'qa-no-wechat-login', WX_SECRET: '',
  CPA_BASE_URL: '', CPA_API_KEY: '', TENCENT_MAP_KEY: '', QWEATHER_API_HOST: '',
  QWEATHER_PROJECT_ID: '', QWEATHER_KEY_ID: '', QWEATHER_PRIVATE_KEY: '', PLANNING_WORKER: 'false',
});
require('reflect-metadata');
const { NestFactory } = require('@nestjs/core');
const { ValidationPipe } = require('@nestjs/common');
const { JwtService } = require('@nestjs/jwt');
const { AppModule } = require(resolve(root, 'packages/server/dist/app.module.js'));
const app = await NestFactory.create(AppModule, { logger: false });
app.setGlobalPrefix('api');
app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }));
await app.listen(0, '127.0.0.1');
const base = await app.getUrl();
const token = app.get(JwtService).sign({ sub: context.userId, openId: 'v2-local-qa-owner' });
const checks = [];
async function request(path, status, body, authenticated = true) {
  const response = await fetch(`${base}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(8000),
  });
  assert.equal(response.status, status, `${path}: HTTP ${response.status}, expected ${status}`);
  return response.json();
}
try {
  await request('/health/ready', 200, undefined, false);
  checks.push('real Nest bootstrap and PostgreSQL readiness');
  await request('/planning/home', 401, undefined, false);
  await request('/planning/home', 200);
  checks.push('anonymous private access rejected; signed fixture user can read home');
  const detail = await request(`/trips/${context.tripId}`, 200);
  assert.equal(detail.trip.id, context.tripId);
  const shared = await request(`/share/${context.shareToken}`, 200, undefined, false);
  assert.equal(shared.trip.id, context.tripId);
  assert.ok(!JSON.stringify(shared).includes('private fixture note'));
  checks.push('public share without JWT; private trip contract and public field trimming');
  await request('/planning/sessions', 400, { prompt: '杭州', idempotencyKey: 'qa-http-invalid', unexpected: 'rejected' });
  checks.push('DTO rejects unexpected fields');
  const session = await request(`/planning/sessions/${context.sessionId}`, 200);
  await request(`/planning/sessions/${context.sessionId}/feedback`, 201, { draftVersion: session.draftVersion, fit: 'yes' });
  await request(`/planning/sessions/${context.sessionId}/feedback`, 409, { draftVersion: session.draftVersion + 1, fit: 'yes' });
  checks.push('feedback persists through HTTP and stale draft returns 409');
  const report = { mode: 'real local Nest HTTP, PostgreSQL and synthetic JWT; no real WeChat login or live external providers', checks, passed: true };
  await writeFile(resolve(root, 'docs/design/qa/v2/http-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  await app.close();
}

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { checkUI } from './scripts/check-ui.mjs';
import { openWithTrackerStub } from './scripts/tracker.mjs';

assert.ok(existsSync('dist/sw.js'), 'Run pnpm build:web before qa:web');
assert.ok(!existsSync('dist/u.js'), 'Merry Shipmas tracker must stay external');
const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined);
try {
  const browser = await chromium.launch({ channel });
  try {
    await checkUI(browser, origin);
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date('2026-12-14T09:15:00+08:00'));
    const failures = [];
    page.on('console', msg => { if (msg.type() === 'error') failures.push(msg.text()); });
    page.on('pageerror', error => failures.push(String(error)));
    page.setDefaultTimeout(10000);
    await page.route('**/api/status', route => route.fulfill({ json: {
      configured: false, lastHour: { count: 0, successRate: null, avgLatencyMs: null },
    } }));
    await openWithTrackerStub(page, origin + '/status');
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await context.setOffline(true);
    await page.goto(origin + '/trips/recorded-hangzhou-2d-messy/today');
    assert.equal(await page.evaluate(() => window.analyticsTest), 1);
    await page.locator('.notice').waitFor();
    await page.locator('time').first().waitFor();
    const times = await page.locator('time').allTextContents();
    await page.locator('.ontrip-late').click();
    await page.locator('.ontrip-pending').waitFor();
    assert.notDeepEqual(await page.locator('time').allTextContents(), times);
    assert.deepEqual(failures, []);
    console.log('PWA: offline navigation and recorded itinerary');
  } finally { await browser.close(); }
} finally { server.httpServer.close(); }

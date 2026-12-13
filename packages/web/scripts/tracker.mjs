import assert from 'node:assert/strict';

const tracker = 'https://app.merryshipmas.com/u.js';

// Keep the real PWA active. Only replace the external script, including on offline reloads.
export async function openWithTrackerStub(page, url) {
  await page.route(tracker, route => route.fulfill({
    status: 200,
    contentType: 'application/javascript',
    headers: { 'Cache-Control': 'no-store' },
    body: 'window.analyticsTest = (window.analyticsTest || 0) + 1;',
  }));
  const [response] = await Promise.all([page.waitForResponse(tracker), page.goto(url)]);
  assert.equal(response.status(), 200);
  assert.match(response.headers()['content-type'], /^application\/javascript/);
  assert.equal(await page.locator('script[src="/u.js"]').count(), 0);
  assert.equal(await page.locator(`body > script[defer][src="${tracker}"][data-project="calmroute"]:last-child`).count(), 1);
  assert.equal(await page.evaluate(() => window.analyticsTest), 1);
}

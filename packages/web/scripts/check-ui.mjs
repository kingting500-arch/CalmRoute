import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stubMapTiles } from './map-tiles.mjs';
import { openWithTrackerStub } from './tracker.mjs';

const recordings = JSON.parse(await readFile(new URL('../src/lib/demo-recordings.json', import.meta.url)));
const hangzhou = recordings['hangzhou-2d-messy'];
const guest = hangzhou.trip.userId;

export async function checkUI(browser, origin, capture = async () => {}) {
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const context = await browser.newContext({ viewport: { width, height }, locale: 'zh-HK', serviceWorkers: 'block' });
    try {
      const page = await context.newPage();
      await stubMapTiles(page);
      await page.clock.setFixedTime(new Date(hangzhou.beforeSnapshot.nodes[0].startTime));
      page.setDefaultTimeout(6000);
      const errors = [];
      const calls = [];
      let unavailable = false;
      page.on('pageerror', error => errors.push(String(error)));
      page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
      await page.route('**/api/**', route => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        calls.push(path);
        if (unavailable) return route.fulfill({ status: 200, body: '' });
        if (request.method() !== 'GET' && request.headers()['x-calmroute'] !== '1') errors.push('Missing CSRF ' + path);
        if (path === '/api/auth/guest') return route.fulfill({ json: { user: { id: guest } } });
        if (path === '/api/trips') return route.fulfill({ json: [] });
        if (path === '/api/demos') {
          const locale = new URL(request.url()).searchParams.get('locale');
          return route.fulfill({ json: Object.values(recordings).map(demo => demo.localized[locale].summary) });
        }
        if (path === '/api/trips/sample') return route.fulfill({ json: { trip: {
          ...hangzhou.trip, id: 'sample', nodes: hangzhou.beforeSnapshot.nodes.map(n => ({ ...n, tripId: 'sample' })),
        } } });
        if (path === '/api/trips/sample/insights') return route.fulfill({ json: {
          tripId: 'sample', tripRevision: hangzhou.trip.revision, recommendations: [],
        } });
        if (path === '/api/trips/sample/optimize/opt') return route.fulfill({ json: {
          ...hangzhou, id: 'opt', tripId: 'sample', locale: 'en', verifiedReasons: hangzhou.localized.en.reasons,
        } });
        if (path === '/api/shares/link') return route.fulfill({ json: {
          trip: { ...hangzhou.trip, nodes: hangzhou.beforeSnapshot.nodes.map(({ id, tripId, startTime, endTime, title, type, location, sortOrder }) =>
            ({ id, tripId, startTime, endTime, title, type, location, sortOrder })) }, proof: hangzhou.proof,
        } });
        if (path === '/api/status') return route.fulfill({ json: {
          configured: false, lastHour: { count: 0, successRate: null, avgLatencyMs: null },
        } });
        // Empty upstream response reproduces an unavailable JSON API.
        if (path.startsWith('/api/trips/from-demo/')) return route.fulfill({ status: 200, body: '' });
        errors.push('Unexpected API call ' + path);
        return route.fulfill({ json: {} });
      });
      await openWithTrackerStub(page, origin);
      await page.locator('html[lang="zh-TW"] h1').waitFor();
      for (const [tag, label] of [['zh-CN', '简'], ['zh-TW', '繁'], ['en', 'EN']]) {
        await page.getByRole('button', { name: label, exact: true }).click();
        await page.locator('html[lang="' + tag + '"] h1').waitFor();
        await page.evaluate(async () => { await document.fonts.ready; });
        await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.metrics dd')).opacity) === 1);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
        assert.equal(await page.locator('.masthead').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
        assert.equal(await page.locator('.brand').textContent(), {
          'zh-CN': 'CalmRoute · 槐序行澜', 'zh-TW': 'CalmRoute · 槐序行瀾', en: 'CalmRoute',
        }[tag]);
        if (width < 640) {
          const [plan, sample] = await page.locator('.entries .tile').evaluateAll(tiles =>
            tiles.map(tile => tile.getBoundingClientRect().toJSON()));
          assert.ok(plan.left === sample.left && plan.width === sample.width && plan.bottom < sample.top);
        }
        assert.ok(await page.locator('.masthead').evaluate(el =>
          el.querySelector('nav').getBoundingClientRect().left - el.querySelector('.brand').getBoundingClientRect().right >= 8));
        assert.equal(await page.locator('.metrics').evaluate(el => getComputedStyle(el).fontVariantNumeric), 'tabular-nums');
        await capture(page, width + '-' + tag);
      }
      await page.reload();
      await page.locator('html[lang="en"] h1').waitFor();
      assert.equal(await page.locator('.cities button[aria-pressed=true]').innerText(), 'Hangzhou');
      assert.equal(await page.locator('.metrics strong').first().textContent(), String(hangzhou.proof.scoreAfter));
      await page.getByRole('button', { name: 'Before', exact: true }).click();
      assert.equal(await page.locator('.metrics strong').first().textContent(), String(hangzhou.proof.scoreBefore));
      assert.equal(await page.locator('.mini-before small').first().isVisible(), true);
      assert.equal(await page.locator('.mini-after').count(), 0);
      await page.locator('.cities button').first().click();
      await page.getByRole('button', { name: 'Before', exact: true }).click();
      assert.equal(await page.locator('.metrics strong').first().textContent(), String(hangzhou.proof.scoreBefore));
      await page.getByRole('button', { name: 'After', exact: true }).click();
      assert.equal(await page.locator('.metrics strong').first().textContent(), String(hangzhou.proof.scoreAfter));
      for (const [i, data] of Object.values(recordings).entries()) {
        await page.locator('.cities button').nth(i).click();
        assert.equal(await page.locator('.metrics strong').first().textContent(), String(data.proof.scoreAfter));
        assert.doesNotMatch(await page.locator('.preview').textContent(), /\p{Script=Han}/u);
        assert.ok(await page.locator('.mini-name').evaluateAll(names => names.every(el => el.scrollWidth <= el.clientWidth + 1)));
      }
      await page.locator('.cities button').first().click();
      await page.evaluate(() => window.dispatchEvent(new Event('beforeinstallprompt', { cancelable: true })));
      assert.equal(await page.locator('.banner').count(), 0);
      await page.locator('.sample').click();
      await page.getByText(/Recorded demo/).waitFor();
      await page.locator('.banner').waitFor();
      await page.getByRole('button', { name: 'Close' }).click();
      assert.ok(calls.includes('/api/trips/from-demo/hangzhou-2d-messy'));
      await page.getByRole('link', { name: 'On the go' }).click();
      await page.getByRole('button', { name: /30 minutes/ }).waitFor();
      const times = () => page.locator('time').allTextContents();
      const before = await times();
      await page.getByRole('button', { name: /30 minutes/ }).click();
      await page.locator('.ontrip-pending').waitFor();
      assert.notDeepEqual(await times(), before);
      await page.getByRole('button', { name: 'Reset times' }).click();
      await page.locator('.ontrip-pending').waitFor({ state: 'hidden' });
      assert.deepEqual(await times(), before);
      await page.getByRole('button', { name: '简', exact: true }).click();
      await page.goto(origin + '/trips/sample/today');
      await page.getByRole('button', { name: '我迟到了 30 分钟' }).waitFor();
      assert.equal(await page.locator('html').getAttribute('lang'), 'zh-CN');
      await page.getByRole('button', { name: 'EN', exact: true }).click();
      await page.goto(origin + '/trips/sample');
      await page.locator('time').first().waitFor();
      const workbenchTimes = await times();
      if (width < 640) await page.getByTestId('tab-route').click();
      await page.locator('.journal-map .leaflet-tile-loaded').first().waitFor();
      await page.getByRole('button', { name: 'Schematic view' }).click();
      await page.locator('.sketch-canvas > svg').waitFor();
      assert.equal(await page.locator('.leaflet-tile, .sketch-minutes line').count(), 0);
      await page.getByRole('button', { name: 'Map view' }).click();
      await page.locator('.journal-map .journal-pin').first().waitFor();
      await page.goto(origin + '/trips/sample/optimize/opt');
      await page.locator('.after time').first().waitFor();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
      await capture(page, width + '-proof');
      if (width < 640) {
        await page.locator('.collapse-proof').click();
        assert.ok(await page.locator('.proof-summary .metrics').isHidden());
        await page.getByRole('button', { name: 'Before', exact: true }).click();
        assert.ok(await page.locator('.before time').first().isVisible());
        assert.ok(await page.locator('.after time').first().isHidden());
        await page.getByRole('button', { name: 'Changes', exact: true }).click();
        await page.locator('.change-list').waitFor();
        await page.getByRole('button', { name: 'After', exact: true }).click();
      } else {
        const locks = await page.locator('article[data-tone="fixed"]').evaluateAll(elements =>
          elements.map(el => el.getBoundingClientRect().top));
        assert.equal(locks.length, 2);
        assert.equal(locks[0], locks[1]);
      }
      const optimized = await times();
      const publicCalls = calls.length;
      await page.goto(origin + '/status');
      await page.getByText('Gateway not configured').waitFor();
      await page.goto(origin + '/s/link');
      await page.locator('time').first().waitFor();
      const sharedTimes = await times();
      assert.deepEqual(calls.slice(publicCalls), ['/api/status', '/api/shares/link']);
      unavailable = true;
      for (const path of ['/trips/sample', '/trips/sample/optimize/opt', '/s/link']) {
        await page.goto(origin + path);
        await page.getByText(/Saved copy/).waitFor();
        assert.deepEqual(await times(), path.endsWith('/opt') ? optimized
          : path === '/trips/sample' ? workbenchTimes : sharedTimes);
      }
      assert.deepEqual(errors, []);
      console.log(width + 'px: locales, counters, recorded demos, local shift, IndexedDB recovery, zero console errors');
    } finally { await context.close(); }
  }
}

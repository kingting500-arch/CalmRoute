// Run after pnpm build. The built PWA (including its service worker) uses a
// same-origin local fixture server. No requests to a live gateway or map SDK.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { preview } from 'vite';
import { createApi, date, prompts, source } from './api.mjs';

const web = fileURLToPath(new URL('../', import.meta.url));
const artifacts = fileURLToPath(new URL('../../../artifacts/batch-b-screenshots/', import.meta.url));
const languages = {
  'zh-CN': ['zh-CN', '简', '让每一程，都留有余地。'],
  'zh-TW': ['zh-HK', '繁', '讓每一程，都留有餘地。'],
  en: ['en-GB', 'EN', 'Make room for the trip.'],
};
assert.ok(existsSync(join(web, 'dist/sw.js')), 'Run pnpm build first');
assert.ok(!existsSync(join(web, 'dist/u.js')), 'The deployment host owns /u.js');
await mkdir(artifacts, { recursive: true });

let api;
const server = await preview({
  root: web, configFile: false, preview: { host: '127.0.0.1', port: 0 },
  plugins: [{
    name: 'test-host',
    configurePreviewServer({ middlewares }) {
      middlewares.use((req, res, next) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/u.js') {
          res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-store' });
          return res.end('window.analyticsTest = (window.analyticsTest || 0) + 1;');
        }
        if (url.pathname.startsWith('/api/')) return api.serve(req, res, url);
        next();
      });
    },
  }],
});
const origin = 'http://127.0.0.1:' + server.httpServer.address().port;

async function exercise(browser, width, height, locale) {
  const mobile = width < 640;
  const size = mobile ? 'mobile' : 'desktop';
  const errors = [];
  api = createApi(locale, errors);
  const context = await browser.newContext({
    viewport: { width, height }, locale: languages[locale][0], timezoneId: 'Asia/Shanghai',
    isMobile: mobile, hasTouch: mobile, deviceScaleFactor: 1,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on('console', msg => { if (msg.type() === 'error') errors.push(msg.text()); });
  page.on('pageerror', error => errors.push(error.stack || error.message));
  await page.clock.setFixedTime(new Date(date + 'T09:15:00+08:00'));
  const by = name => page.getByTestId(name);
  const find = selector => page.locator(selector);
  const visible = selector => find(selector).first().waitFor();
  const timeline = by('timeline');
  const title = tag => find('html[lang="' + tag + '"] .landing h1').filter({ hasText: languages[tag][2] }).waitFor();
  const node = id => timeline.locator('[data-node-id="' + id + '"]');
  const contains = (locator, text) => locator.filter({ hasText: text }).first().waitFor();
  async function check(label, capture = false) {
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].filter(img => img.loading !== 'lazy').map(img => img.decode()));
    });
    const [inner, scroll] = await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
    assert.equal(inner, width, label);
    assert.ok(scroll <= inner, label + ' overflow: ' + scroll + ' > ' + inner);
    assert.deepEqual(errors, []);
    if (capture && locale === 'zh-CN') {
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: join(artifacts, size + '-' + label + '.png'), animations: 'disabled' });
    }
  }
  async function workspace(id) {
    await page.waitForURL(origin + '/trips/' + id);
    await by('workbench').waitFor();
    await timeline.locator('[data-node-id]').first().waitFor();
  }

  try {
    const script = page.waitForResponse(origin + '/u.js');
    await page.goto(origin);
    await title(locale); // Fresh context, no saved language.
    assert.equal((await script).status(), 200);
    assert.match((await script).headers()['content-type'], /^application\/javascript/);
    assert.equal(await find('script[defer][src="/u.js"]').count(), 1);
    assert.equal(await page.evaluate(() => window.analyticsTest), 1);
    for (const tag of [...Object.keys(languages).filter(tag => tag !== locale), locale]) {
      await page.getByRole('button', { name: languages[tag][1], exact: true }).click();
      await title(tag);
    }
    await page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await page.reload();
    await title(locale);
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.metrics dd')).opacity) === 1);
    await check('landing', !mobile);
    await find('.preview .segments button').first().click();
    assert.equal(await find('.metrics strong').first().textContent(), '54');
    await find('.preview .segments button').last().click();
    assert.equal(await find('.metrics strong').first().textContent(), '81');
    await find('.sample').click();
    await workspace('sample');
    assert.equal(api.calls.filter(key => key.startsWith('POST /trips/from-demo/')).length, 1);
    if (!mobile) {
      const widths = await find('.wb-grid').evaluate(el => getComputedStyle(el).gridTemplateColumns.split(' ').map(parseFloat));
      assert.equal(widths.length, 3);
      const total = widths.reduce((a, b) => a + b);
      [0.42, 0.30, 0.28].forEach((fraction, i) => assert.ok(Math.abs(widths[i] / total - fraction) < 0.015));
    }
    await check('workbench', true);
    if (!mobile && locale === 'zh-CN') {
      await page.setViewportSize({ width: 768, height: 1024 });
      const tablet = await find('.wb-grid').evaluate(el => ({
        columns: getComputedStyle(el).gridTemplateColumns.split(' ').length,
        overflow: document.documentElement.scrollWidth - innerWidth,
      }));
      assert.equal(tablet.columns, 2);
      assert.ok(tablet.overflow <= 0);
      await page.setViewportSize({ width, height });
    }
    if (mobile) await by('tab-route').click();
    const point = find('.route-sketch svg [data-stop-id="sample-1"] text').first();
    await visible('.sketch-coverage[data-coverage=sample]');
    await visible('.route-sketch .sketch-backtrack');
    await visible('.route-sketch .sketch-minutes');
    await check('route');
    if (!mobile) {
      await point.hover();
      await visible('[data-node-id="sample-1"][data-active=true]');
    }
    await point.click();
    if (mobile && !(await timeline.isVisible())) await by('tab-timeline').click();
    await visible('[data-node-id="sample-1"][data-active=true]');
    if (mobile) await by('optimize-open').click();
    await by('optimize-launch').waitFor();
    await find('.wb-launcher .segments button').first().click();
    assert.equal(await find('.wb-launcher .segments button').first().getAttribute('aria-pressed'), 'true');
    // Use the same pace that produced the verified Hangzhou recording.
    await find('.wb-launcher .segments button').nth(1).click();
    await find('.wb-launcher input').fill('Keep the train fixed');
    await check('launcher');
    await by('optimize-launch').click();
    await page.waitForURL(origin + '/trips/sample/optimize/opt');
    await visible('.progress-layout[data-streaming=true]');
    await check('stream');
    api.finishStream();
    await visible('.after time');
    await page.waitForFunction(() => Number(getComputedStyle(document.querySelector('.metrics dd')).opacity) === 1);
    assert.equal(await find('.metrics s').first().textContent(), String(api.proof.scoreBefore));
    assert.equal(await find('.metrics strong').first().textContent(), String(api.proof.scoreAfter));
    await check('proof', !mobile);
    if (mobile) {
      await find('.pane-switch button').first().click();
      await visible('.before time');
      assert.ok(await find('.after').isHidden());
      await check('before');
      await find('.pane-switch button').last().click();
    } else {
      const anchors = await find('article[data-tone="fixed"]').evaluateAll(els => els.map(el => el.getBoundingClientRect().top));
      assert.equal(anchors.length, 2);
      assert.equal(anchors[0], anchors[1]);
    }
    const boxes = find('.change-list input[type=checkbox]');
    assert.ok(await boxes.count() > 1);
    await boxes.last().uncheck();
    await visible('.decision p');
    await check('partial');
    await find('.decision .action').click();
    await workspace('sample');
    await contains(node('sample-0'), '11:40');
    await find('.undo-toast .action').click();
    await contains(node('sample-0'), '09:00');
    await find('.undo-toast .action').waitFor({ state: 'detached' });
    await by('day-tab').nth(1).click();
    await node('sample-8').locator('[data-testid=lock-toggle][aria-pressed=true]').waitFor();
    assert.equal(await node('sample-8').getAttribute('data-fixed'), 'true');
    assert.equal(await node('sample-8').locator('.wb-stub').evaluate(el => getComputedStyle(el).borderLeftStyle), 'dashed');
    await by('day-tab').first().click();
    const first = node('sample-0');
    for (const pressed of [true, false]) {
      await first.getByTestId('lock-toggle').click();
      await first.locator('[data-testid=lock-toggle][aria-pressed=' + pressed + ']').waitFor();
    }
    if (mobile) await by('tab-radar').click();
    await by('insight-apply').first().waitFor();
    assert.equal(await find('.wb-bars .wb-track').count(), 6);
    await find('.wb-gauge button').click();
    assert.equal(await find('.wb-bars').count(), 0);
    await find('.wb-gauge button').click();
    const levels = await find('.wb-risk').evaluateAll(items =>
      items.map(el => ['blocking', 'warning', 'tip'].indexOf(el.dataset.severity)));
    assert.deepEqual([...new Set(levels)], [0, 1, 2]);
    assert.deepEqual(levels, [...levels].sort());
    await check('radar');
    await by('insight-apply').first().click();
    if (mobile) await by('tab-timeline').click();
    await contains(node('sample-1'), '10:40');

    await find('.brand').click();
    await find('.entries [href="/import"]').click();
    await find('#import-source').fill(source);
    await check('import');
    await find('.import-entry .action').click();
    await find('.import-date input').fill(date);
    assert.equal(await find('.import-review tbody tr').count(), 3);
    assert.equal(await find('.import-lock input:checked').count(), 1);
    await check('review');
    await find('.import-review .action').click();
    await workspace('import');
    await check('committed');
    await by('insert-stop').last().click();
    await by('insert-submit').waitFor();
    await check('insert break');
    await by('insert-submit').click();
    await node('break').waitFor();
    assert.equal(await timeline.locator('[data-node-id]').count(), 4);
    assert.ok(api.calls.includes('POST /trips/import/nodes'));
    await find('.brand').click();
    await find('.entries [href="/plan"]').click();
    await find('#plan-prompt').fill('杭州一日，17:10 杭州东站高铁');
    await find('.plan-start .action').click();
    await find('.plan-choices button').first().click();
    await find('.planner .entry-panel > .action').click();
    await find('.plan-field input[name=date]').fill(date);
    await check('plan');
    await find('.plan-field .action').click();
    await workspace('plan');
    if (mobile) await by('adjust-open').click();
    assert.equal(await find('.wb-chips button').count(), 4);
    await find('.wb-chips button').first().click();
    assert.ok(await by('adjust-input').inputValue());
    await by('adjust-input').fill(prompts[locale]);
    await by('adjust-propose').click();
    await by('adjust-apply').waitFor();
    assert.equal(await find('.wb-diff li').count(), 2);
    await contains(find('.wb-dialog .source'), '1');
    assert.doesNotMatch(await find('.wb-diff').innerText(), /17:10|杭州东站高铁/);
    await check('adjustment');
    assert.ok(!api.calls.includes('POST /trips/plan/adjustments/later/apply'));
    await by('adjust-apply').click();
    await contains(node('plan-0'), '11:00');
    await contains(node('plan-1'), '13:30');
    await by('adjust-undo').click();
    await contains(node('plan-0'), '09:00');
    await contains(node('plan-1'), '11:30');

    await by('today-link').click();
    await visible('.ontrip-next');
    await visible('.ontrip-depart strong');
    const next = find('.ontrip-next time[datetime]').first();
    const nextTime = async () => Date.parse(await next.getAttribute('datetime'));
    const beforeDelay = await nextTime();
    assert.equal(beforeDelay, Date.parse(date + 'T11:30:00+08:00'));
    for (const host of ['apis.map.qq.com', 'uri.amap.com']) {
      assert.ok(await find('.ontrip a[href^="https://' + host + '/"]').count() > 0);
    }
    await check('today');
    await context.setOffline(true);
    await visible('.ontrip-offline');
    const onlineCalls = api.calls.length;
    await find('.ontrip-late').click();
    await visible('.ontrip-pending');
    assert.equal(await nextTime(), beforeDelay + 30 * 60000);
    await check('ontrip', mobile);
    await page.reload();
    await visible('.ontrip-pending');
    assert.equal(await nextTime(), beforeDelay + 30 * 60000);
    await contains(find('.ontrip [data-node-id="plan-2"]'), '17:10');
    assert.equal(api.calls.length, onlineCalls);
    await check('offline reload');
    await context.setOffline(false);
    await visible('.ontrip-synced');
    assert.ok(api.calls.includes('POST /trips/plan/adjustments/late/apply'));
    assert.equal(await nextTime(), beforeDelay + 30 * 60000);
    await find('.ontrip-current .ontrip-actions button').first().click();
    await visible('.ontrip-current[data-node-id="plan-1"]');
    await visible('.ontrip-synced');
    await contains(find('.ontrip-rest [data-node-id="plan-0"]'), /已完成|Done/);
    await find('.ontrip-current .ontrip-actions button').last().click();
    await visible('.ontrip-current[data-node-id="plan-2"]');
    await visible('.ontrip-synced');
    await contains(find('.ontrip-rest [data-node-id="plan-1"]'), /已跳过|已跳過|Skipped/);
    assert.deepEqual(api.calls.filter(path => path.startsWith('PATCH /trips/plan/nodes/')),
      ['PATCH /trips/plan/nodes/plan-0', 'PATCH /trips/plan/nodes/plan-1']);
    await check('done and skip');
    await find('.my-trips').click();
    await find('.trip-link[href="/trips/sample"]').click();
    await workspace('sample');
    await by('share-create').click();
    const shareURL = new URL(await by('share-link').getAttribute('href'), origin);
    assert.equal(shareURL.href, origin + '/s/' + api.token);
    const publicStart = api.calls.length;
    await page.goto(shareURL.href);
    await visible('.share-page .sketch-coverage[data-coverage=schematic]');
    await visible('.share-proof .metrics');
    await visible('.share-page time');
    assert.doesNotMatch(await find('.share-page').innerText(), /PRIVATE_NOTE|PRIVATE_RAW/);
    assert.deepEqual(api.calls.slice(publicStart), ['GET /shares/' + api.token]);
    await check('share');
    await find('.share-fork').click();
    await workspace('fork');
    await node('fork-0').waitFor();
    await check('fork');
    await find('footer a[href="/status"]').click();
    await visible('.gateway-status [data-circuit=responses][data-mode=closed]');
    await visible('.gateway-status [data-circuit=chat][data-mode=half-open]');
    const status = await find('.gateway-status').innerText();
    assert.match(status, /CharlieAPI/);
    assert.match(status, /95\s*%/);
    assert.match(status, /325/);
    await visible('.gateway-sources [href="https://lbs.qq.com/"]');
    await visible('.gateway-sources [href="https://www.qweather.com/"]');
    await check('status');
    await find('.gateway-status button').click();
    await visible('.gateway-status [data-configured=false]');
    assert.deepEqual(await find('.gateway-status .metrics dd').allTextContents(), ['0', '—', '—']);
    assert.deepEqual(errors, []);
    console.log(width + '×' + height, locale, 'full journey passed, zero errors or horizontal overflow');
  } catch (error) {
    console.error(size, locale, page.url(), errors, api.calls.slice(-8));
    throw error;
  } finally {
    await context.close();
  }
}

try {
  const channel = process.env.PLAYWRIGHT_CHANNEL || (process.platform === 'win32' ? 'chrome' : undefined);
  const browser = await chromium.launch({ channel });
  try {
    for (const [width, height] of [[1440, 900], [390, 844]]) {
      for (const locale of Object.keys(languages)) await exercise(browser, width, height, locale);
    }
  } finally { await browser.close(); }
} finally { server.httpServer.close(); }

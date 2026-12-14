// @vitest-environment jsdom
import { StrictMode } from 'react';
import { Link, Route, Routes } from 'react-router';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import { AppShell } from '../components/AppShell';
import { rememberLocale } from '../i18n/locale';
import { api, ApiError } from '../lib/api';
import { getDemoSummaries, getRecordedDemo } from '../lib/demo-bundle';
import { renderPage } from '../test/renderPage';
import { LandingPage, TryDemoPage } from './LandingPage';

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }));

beforeEach(async () => {
  rememberLocale('en');
  await i18next.changeLanguage('en');
});
afterEach(() => { vi.restoreAllMocks(); });

function openLanding() {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  vi.spyOn(api, 'listTrips').mockResolvedValue([]);
  return renderPage(<Routes>
    <Route element={<AppShell />}><Route index element={<LandingPage />} /></Route>
  </Routes>, '/', '/*');
}

it('switches the guest landing page between all three locales without losing its entry links', () => {
  openLanding();
  for (const [label, locale, headline, check, plan, trips] of [
    ['简', 'zh-CN', '让每一程，都留有余地。', /检查并优化我的行程/, /一句话帮我排/, /我的行程/],
    ['繁', 'zh-TW', '讓每一程，都留有餘地。', /檢查並最佳化我的行程/, /一句話幫我排/, /我的行程/],
    ['EN', 'en', 'Make room for the trip.', /Check my itinerary/, /Plan from a prompt/, /My Trips/],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(localStorage.getItem('calmroute.locale')).toBe(locale);
    expect(document.documentElement.lang).toBe(locale);
    const brand = { 'zh-CN': 'CalmRoute · 槐序行澜', 'zh-TW': 'CalmRoute · 槐序行瀾', en: 'CalmRoute' }[locale];
    expect(screen.getByRole('link', { name: brand }).textContent).toBe(brand);
    expect(document.title).toBe(brand);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(headline);
    expect(screen.getByRole('link', { name: check }).getAttribute('href')).toBe('/import');
    expect(screen.getByRole('link', { name: plan }).getAttribute('href')).toBe('/plan');
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: trips }).getAttribute('href')).toBe('/trips');
  }
});

it('starts on the active Hangzhou recording and toggles the schedule, risk tags and route with the metrics', () => {
  renderPage(<LandingPage />);
  const region = screen.getByRole('region', { name: 'Trip comparison' });
  const preview = within(region);
  const sketch = preview.getByRole('img', { name: 'Route sketch' });
  const figures = () => preview.getAllByText(/\d/, { selector: 'dd strong' }).map(element => element.textContent);
  const initial = figures();
  const active = preview.getByRole('button', { name: 'Hangzhou', pressed: true });
  expect(active.querySelector('svg')).toBeTruthy();
  expect(initial).toEqual(['92', '158m', '0']);
  expect(region.querySelector('.mini-name')?.textContent).toBe('Hefang Street');
  fireEvent.click(preview.getByRole('button', { name: 'Before' }));
  expect(figures()).toEqual(['10', '234m', '7']);
  expect(region.querySelector('.mini-name')?.textContent).toBe('West Lake Lakeside Park');
  expect(preview.getByText('May be closed')).toBeTruthy();
  expect(region.querySelector('.mini-after, .route-revised')).toBeNull();
  expect(sketch.getAttribute('data-focus')).toBe('before');
  fireEvent.click(preview.getByRole('button', { name: 'After' }));
  expect(figures()).toEqual(initial);
  expect(region.querySelector('.mini-before, .mini-stop small')).toBeNull();
  expect(region.querySelector('.route-revised')).toBeTruthy();
  expect(sketch.getAttribute('data-focus')).toBe('after');
  expect(preview.getByText(/-76 min/)).toBeTruthy();
  for (const { slug, destination: name } of getDemoSummaries('en').reverse()) {
    const { proof } = getRecordedDemo(slug, 'en').optimization;
    fireEvent.click(preview.getByRole('button', { name }));
    expect(preview.getByRole('heading', { name: name + ' · Recorded preview' })).toBeTruthy();
    expect(figures().slice(0, 3)).toEqual([String(proof!.scoreAfter), proof!.commuteMinutesAfter + 'm', String(proof!.blockedCountAfter)]);
    expect(preview.getByRole('link', { name: 'Full comparison' }).getAttribute('href')).toBe('/try/' + slug);
  }
  expect(figures()).toEqual(initial);
  expect(active.getAttribute('aria-pressed')).toBe('true');
});

it.each(['en', 'zh-TW'] as const)('localizes all three previews, including SVG titles and local calendar days in %s', locale => {
  const { container } = openLanding();
  const en = locale === 'en';
  fireEvent.click(screen.getByRole('button', { name: en ? 'EN' : '繁' }));
  const leak = en ? /\p{Script=Han}/u : /[澜滨园断桥残馆区灵隐国湿龙东铁猫宽锦锅宫颐坛圆动录制优后线调闭馆转场间叠赶车时长题冲减钟]/;
  const region = container.querySelector<HTMLElement>('.preview')!;
  const preview = within(region);
  const examples = en ? ['Broken Bridge in Winter', 'Kuanzhai Alleys', 'Temple of Heaven Park']
    : ['斷橋殘雪', '寬窄巷子', '天壇公園'];
  for (const [index, demo] of getDemoSummaries(locale).entries()) {
    expect([demo.title, demo.description, demo.destination].join(' ')).not.toMatch(leak);
    fireEvent.click(preview.getByRole('button', { name: demo.destination }));
    for (const after of [false, true]) {
      fireEvent.click(preview.getByRole('button', { name: i18next.t(after ? 'after' : 'before') }));
      expect(container.querySelector('.landing')?.textContent).not.toMatch(leak);
      expect(preview.getByText(examples[index], { selector: '.mini-name' })).toBeTruthy();
      const names = Array.from(region.querySelectorAll('.mini-name'), el => el.textContent);
      const svgNames = Array.from(region.querySelectorAll('.route-marker title'), el => el.textContent);
      expect(svgNames).toEqual(names);
      if (!after) expect(names).toHaveLength(demo.nodeCount);
      const tags = Array.from(region.querySelectorAll('.mini-day'), el => el.textContent);
      if (demo.days === 1) expect(tags).toEqual([]);
      else {
        expect(tags).toHaveLength(names.length);
        expect([...new Set(tags)]).toEqual(en ? ['D1', 'D2'] : ['第1天', '第2天']);
        if (index === 2) {
          const last = region.querySelector('.mini-stop:last-child')!;
          expect(last.querySelector('time')?.textContent).toBe(after ? '16:15' : '12:50');
          expect(last.querySelector('.mini-day')?.textContent).toBe(en ? 'D2' : '第2天');
        }
      }
    }
  }
});

it('reuses the same demo for repeated workbench and comparison links', async () => {
  const demo = getRecordedDemo('hangzhou-2d-messy', 'en');
  demo.trip.id = demo.optimization.tripId = 'same-trip';
  const clone = vi.spyOn(api, 'cloneDemo').mockResolvedValue(demo);
  renderPage(<Routes>
    <Route index element={<LandingPage />} />
    <Route path="try/:slug" element={<TryDemoPage />} />
    <Route path="trips/:id" element={<Link to="/">Back</Link>} />
    <Route path="trips/:id/optimize/:optId" element={<p>Comparison</p>} />
  </Routes>, '/', '/*');
  for (let i = 0; i < 2; i++) {
    fireEvent.click(screen.getByRole('link', { name: /Try a busy weekend/ }));
    fireEvent.click(await screen.findByRole('link', { name: 'Back' }));
  }
  fireEvent.click(screen.getByRole('link', { name: 'Full comparison' }));
  await screen.findByText('Comparison');
  expect(clone).toHaveBeenCalledTimes(1);
});

it('opens a single server clone with its existing optimization even under StrictMode', async () => {
  const demo = getRecordedDemo('hangzhou-2d-messy', 'en');
  demo.trip.id = demo.optimization.tripId = 'my-trip';
  demo.optimization.id = 'ready';
  const clone = vi.spyOn(api, 'cloneDemo').mockResolvedValue(demo);
  renderPage(<StrictMode><TryDemoPage /></StrictMode>, '/try/hangzhou-2d-messy', '/try/:slug');
  await screen.findByText('/trips/my-trip/optimize/ready');
  expect(clone).toHaveBeenCalledTimes(1);
  expect(clone).toHaveBeenCalledWith('hangzhou-2d-messy');
});

it.each([503, 429])('keeps the requested demo available from the bundle on HTTP %i', async status => {
  const clone = vi.spyOn(api, 'cloneDemo').mockRejectedValue(new ApiError(status));
  const { trip, optimization } = getRecordedDemo('chengdu-1d-foodie', 'en');
  renderPage(<TryDemoPage />, '/try/chengdu-1d-foodie', '/try/:slug');
  await screen.findByText('/trips/' + trip.id + '/optimize/' + optimization.id);
  expect(clone).toHaveBeenCalledWith('chengdu-1d-foodie');
});

it('rejects an unknown demo slug before creating a trip', () => {
  const clone = vi.spyOn(api, 'cloneDemo');
  renderPage(<TryDemoPage />, '/try/missing', '/try/:slug');
  expect(screen.getByRole('heading', { name: 'Trip not found' })).toBeTruthy();
  expect(clone).not.toHaveBeenCalled();
});

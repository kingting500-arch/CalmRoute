// @vitest-environment jsdom
import { StrictMode } from 'react';
import { Route, Routes } from 'react-router';
import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import { AppShell } from '../components/AppShell';
import { getLocale, rememberLocale } from '../i18n/locale';
import { api, ApiError } from '../lib/api';
import { getDemoSummaries, getRecordedDemo } from '../lib/demo-bundle';
import { renderPage } from '../test/renderPage';
import { LandingPage, TryDemoPage } from './LandingPage';

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }));

beforeEach(async () => {
  rememberLocale('en');
  await i18next.changeLanguage('en');
  vi.spyOn(api, 'demos').mockImplementation(async () => getDemoSummaries(getLocale()));
});
afterEach(() => { vi.restoreAllMocks(); });

it('switches the guest landing page between all three locales without losing its entry links', () => {
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  vi.spyOn(api, 'listTrips').mockResolvedValue([]);
  renderPage(<Routes>
    <Route element={<AppShell />}><Route index element={<LandingPage />} /></Route>
  </Routes>, '/', '/*');

  for (const [label, locale, headline, check, plan, trips] of [
    ['简', 'zh-CN', '让每一程，都留有余地。', /检查并优化我的行程/, /一句话帮我排/, /我的行程/],
    ['繁', 'zh-TW', '讓每一程，都留有餘地。', /檢查並最佳化我的行程/, /一句話幫我排/, /我的行程/],
    ['EN', 'en', 'Make room for the trip.', /Check my itinerary/, /Plan from a prompt/, /My Trips/],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    expect(document.documentElement.lang).toBe(locale);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toContain(headline);
    expect(screen.getByRole('link', { name: check }).getAttribute('href')).toBe('/import');
    expect(screen.getByRole('link', { name: plan }).getAttribute('href')).toBe('/plan');
    expect(within(screen.getByRole('navigation')).getByRole('link', { name: trips }).getAttribute('href')).toBe('/trips');
  }
});

it('toggles the illustrated comparison and switches to the selected city’s recorded figures and route', () => {
  renderPage(<LandingPage />);
  const preview = within(screen.getByRole('region', { name: 'Trip comparison' }));
  const sketch = preview.getByRole('img', { name: 'Route sketch' });
  const figures = () => preview.getAllByText(/\d/, { selector: 'dd strong' }).map(element => element.textContent);
  fireEvent.click(preview.getByRole('button', { name: 'Before' }));
  expect(figures()).toEqual(['54', '232m', '3']);
  expect(sketch.getAttribute('data-focus')).toBe('before');
  fireEvent.click(preview.getByRole('button', { name: 'After' }));
  expect(figures()).toEqual(['81', '158m', '0']);
  expect(sketch.getAttribute('data-focus')).toBe('after');
  expect(preview.getByText(/-74 min/)).toBeTruthy();
  for (const { slug } of getDemoSummaries('en')) {
    const name = i18next.t(slug.split('-')[0]);
    const { proof } = getRecordedDemo(slug, 'en').optimization;
    fireEvent.click(preview.getByRole('button', { name }));
    expect(preview.getByRole('heading', { name: name + ' · Recorded preview' })).toBeTruthy();
    expect(figures().slice(0, 3)).toEqual([String(proof!.scoreAfter), proof!.commuteMinutesAfter + 'm', String(proof!.blockedCountAfter)]);
    expect(preview.getByRole('link', { name: 'Full comparison' }).getAttribute('href')).toBe('/try/' + slug);
  }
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

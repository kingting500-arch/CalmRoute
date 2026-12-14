// @vitest-environment jsdom
import { act, fireEvent, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import type { ImportDraft, ImportRow, SupportedLocale } from '@huaixu/shared';
import { rememberLocale } from '../i18n/locale';
import { renderPage } from '../test/renderPage';
import { ImportPage } from './ImportPage';
import { completeDiagnosis } from '../lib/pwa';

vi.mock('../lib/pwa', () => ({ completeDiagnosis: vi.fn() }));

afterEach(() => { vi.unstubAllGlobals(); });

async function language(locale: SupportedLocale) {
  rememberLocale(locale);
  await act(async () => { await i18next.changeLanguage(locale); });
}

const lake = {
  dayIndex: 1, start: '09:00', end: '11:00', title: '西湖斷橋', type: 'ATTRACTION',
  quote: '09:00–11:00 西湖斷橋', isLocked: false, timeEstimated: false,
  confidence: 'high', latitude: 30.2, longitude: 120.2,
} as ImportRow;

function serveDraft(rows: ImportRow[], source: ImportDraft['source'], suggestedStartDate?: string) {
  const requests = vi.fn<typeof fetch>(async (url) => {
    if (url === '/api/auth/guest') return Response.json({ user: { id: 'visitor' } });
    if (url === '/api/import/extract') return Response.json({ draftId: 'draft', rows, source, suggestedStartDate });
    if (url === '/api/import/commit?locale=en') return Response.json({ trip: { id: 'saved', userId: 'visitor' } });
    throw new Error('Unexpected path ' + url);
  });
  vi.stubGlobal('fetch', requests);
  return (path: string) => JSON.parse(String(requests.mock.calls.find(([url]) => url === path)?.[1]?.body));
}

it('checks original quotes, surfaces rule and map fallback, edits and locks stops, then commits in the active locale', async () => {
  const request = serveDraft([lake, {
    ...lake, quote: '12:30 河坊街午餐', title: '河坊街午餐', start: '12:30', end: '13:30',
    timeEstimated: true, confidence: 'low', latitude: undefined, longitude: undefined,
  }], 'rules');
  await language('zh-TW');
  renderPage(<ImportPage />, '/import');
  const paste = screen.getByLabelText('行程原文') as HTMLTextAreaElement;
  expect(paste.maxLength).toBe(6000);
  fireEvent.click(screen.getByRole('button', { name: /杭州/ }));
  const text = paste.value;
  expect(text).toContain(lake.quote);
  fireEvent.click(screen.getByRole('button', { name: '擷取並健檢' }));
  const table = await screen.findByRole('table');
  expect(request('/api/import/extract')).toEqual({ text, locale: 'zh-TW' });
  expect(screen.getByText(/規則擷取/)).toBeTruthy();
  expect(within(table).getAllByText('原文已核對')).toHaveLength(2);
  expect(within(table).getByText(lake.quote)).toBeTruthy();
  expect(within(table).getByText('時間為估算')).toBeTruthy();
  expect(within(table).getByText('高可信度')).toBeTruthy();
  expect(within(table).getByText(/搜尋地名/)).toBeTruthy();
  await language('en');
  const stop = within(within(table).getAllByRole('row')[2]);
  const save = screen.getByRole('button', { name: 'Save trip' }) as HTMLButtonElement;
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-19' } });
  fireEvent.change(stop.getByLabelText('Day'), { target: { value: '2' } });
  fireEvent.change(stop.getByLabelText('Type'), { target: { value: 'DINING' } });
  fireEvent.change(stop.getByLabelText('Start time'), { target: { value: '22:40' } });
  expect(stop.queryByText('Estimated time')).toBeNull();
  expect(save.disabled).toBe(true);
  fireEvent.change(stop.getByLabelText('End time'), { target: { value: '24:00' } });
  fireEvent.click(stop.getByRole('checkbox', { name: 'Fixed stop' }));
  fireEvent.click(save);
  await screen.findByText('/trips/saved');
  expect(request('/api/import/commit?locale=en')).toEqual({
    draftId: 'draft', startDate: '2026-12-19', rows: [
      { title: lake.title, dayIndex: 1, type: 'ATTRACTION', start: '09:00', end: '11:00', isLocked: false, latitude: 30.2, longitude: 120.2 },
      { title: '河坊街午餐', dayIndex: 2, type: 'DINING', start: '22:40', end: '24:00', isLocked: true },
    ],
  });
  expect(completeDiagnosis).toHaveBeenCalled();
});

it('prefills the extracted date and preserves an explicit start and a preselected lock', async () => {
  const quote = '09:00 西湖斷橋';
  const request = serveDraft([{ ...lake, quote, isLocked: true }], 'rules', '2027-01-09');
  await language('en');
  renderPage(<ImportPage />, '/import');
  fireEvent.change(screen.getByLabelText('Itinerary text'), { target: { value: '2027-01-09\n' + quote } });
  fireEvent.click(screen.getByRole('button', { name: 'Extract and check' }));
  const date = await screen.findByLabelText('Start date') as HTMLInputElement;
  expect(date.value).toBe('2027-01-09');
  expect(date.required).toBe(true);
  expect(screen.getByText('*')).toBeTruthy();
  expect((screen.getByRole('checkbox', { name: 'Fixed stop' }) as HTMLInputElement).checked).toBe(true);
  expect(screen.queryByText('Estimated time')).toBeNull();
  fireEvent.change(date, { target: { value: '2027-01-10' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save trip' }));
  await screen.findByText('/trips/saved');
  expect(request('/api/import/commit?locale=en')).toMatchObject({
    startDate: '2027-01-10', rows: [{ isLocked: true, start: '09:00' }],
  });
});

it('focuses a missing date, translates the inline error and clears it after selection', async () => {
  const request = serveDraft([lake], 'ai');
  await language('en');
  renderPage(<ImportPage />, '/import');
  fireEvent.change(screen.getByLabelText('Itinerary text'), { target: { value: lake.quote } });
  fireEvent.click(screen.getByRole('button', { name: 'Extract and check' }));
  const date = await screen.findByLabelText('Start date') as HTMLInputElement;
  expect(date.value).toBe('');
  fireEvent.click(screen.getByRole('button', { name: 'Save trip' }));
  expect(document.activeElement).toBe(date);
  expect(date.getAttribute('aria-invalid')).toBe('true');
  expect(screen.getByRole('alert').textContent).toBe('Please select a start date.');
  expect(fetch).not.toHaveBeenCalledWith('/api/import/commit?locale=en', expect.anything());
  await language('zh-CN');
  expect(screen.getByRole('alert').textContent).toBe('请选择出发日期。');
  await language('zh-TW');
  expect(screen.getByRole('alert').textContent).toBe('請選擇出發日期。');
  fireEvent.change(date, { target: { value: '2027-01-10' } });
  expect(screen.queryByRole('alert')).toBeNull();
  await language('en');
  fireEvent.click(screen.getByRole('button', { name: 'Save trip' }));
  await screen.findByText('/trips/saved');
  expect(request('/api/import/commit?locale=en').startDate).toBe('2027-01-10');
});

it('rejects an invented quote and discards stale coordinates on a place edit', async () => {
  const request = serveDraft([lake, { ...lake, quote: '09:00–10:00 西湖斷橋' }], 'ai');
  await language('en');
  renderPage(<ImportPage />, '/import');
  fireEvent.change(screen.getByLabelText('Itinerary text'), { target: { value: lake.quote } });
  fireEvent.click(screen.getByRole('button', { name: 'Extract and check' }));
  await screen.findByRole('alert');
  expect(screen.getAllByText('Quote verified')).toHaveLength(1);
  const save = screen.getByRole('button', { name: 'Save trip' }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove stop' })[1]);
  fireEvent.change(screen.getByLabelText('Place'), { target: { value: 'West Lake Museum' } });
  expect(screen.getByText('Low confidence')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-12-19' } });
  fireEvent.click(save);
  await screen.findByText('/trips/saved');
  expect(request('/api/import/commit?locale=en').rows).toEqual([
    { title: 'West Lake Museum', dayIndex: 1, type: 'ATTRACTION', start: '09:00', end: '11:00', isLocked: false },
  ]);
});

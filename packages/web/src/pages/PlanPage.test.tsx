// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import type { PlanningJobView, PlanningQuestion, PlanningSessionView } from '@huaixu/shared';
import { rememberLocale } from '../i18n/locale';
import { api, ApiError } from '../lib/api';
import { renderPage } from '../test/renderPage';
import { PlanPage } from './PlanPage';

const session: PlanningSessionView = {
  id: 's', version: 2, draftVersion: 0, question: null, ready: true, draft: null,
  acceptedAt: null, adoptedTripId: null, job: null, updatedAt: '2026-12-13T00:00:00Z',
  profile: {
    destination: '杭州', days: 2, startDate: null, datesDecided: false, mood: 'slow',
    transport: 'public', companions: 'family', lateStart: true, notes: '',
  },
};
const job: PlanningJobView = {
  id: 'j', sessionId: 's', kind: 'generate', status: 'queued', stage: 'queued',
  deadline: '2026-12-13T00:01:00Z', errorCode: null,
};
const preview: PlanningSessionView = {
  ...session, version: 4, draftVersion: 1, profile: { ...session.profile, datesDecided: true },
  draft: {
    title: '杭州，慢慢来', days: 2, destination: '杭州', quality: 'basic', timeZone: 'Asia/Shanghai',
    planningMethod: 'fallback', rationale: '', notices: [], sources: [],
    items: [{ id: 'stop', dayIndex: 1, type: 'free', start: '13:00', end: '14:00', title: '午后休息', reason: '' }],
  },
};
const ask = (id: PlanningQuestion['id'], ...options: string[]): PlanningSessionView => ({
  ...session, ready: false, question: { id, title: '', hint: '', options: options.map(value => ({ value, label: value })) },
});
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
function start() {
  renderPage(<PlanPage />, '/plan');
  click(/Two days in Hangzhou/);
  click('Continue');
}

beforeEach(async () => {
  rememberLocale('en');
  await i18next.changeLanguage('en');
});
afterEach(() => { vi.restoreAllMocks(); });

it('lets Decide later save a fallback directly with tomorrow’s date in the trip time zone', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-31T16:30:00Z'));
  const create = vi.spyOn(api, 'createPlan').mockResolvedValue({ ...session, job: { ...job, kind: 'interpret' } });
  const jobs = vi.spyOn(api, 'job')
    .mockResolvedValueOnce({ ...job, kind: 'interpret', status: 'succeeded', session: ask('dates', 'undecided') })
    .mockResolvedValueOnce({ ...job, id: 'draft', status: 'degraded', session: preview });
  const answer = vi.spyOn(api, 'answer')
    .mockResolvedValueOnce({ ...ask('constraints', '[]', 'fixed'), version: 3 })
    .mockResolvedValueOnce({ ...session, version: 4 });
  const generate = vi.spyOn(api, 'generate').mockResolvedValue({ ...job, id: 'draft' });
  const adopt = vi.spyOn(api, 'adopt').mockResolvedValue({ session, tripId: 'my-trip' });
  start();
  fireEvent.click(await screen.findByRole('button', { name: 'Decide later' }));
  expect(create).toHaveBeenCalledWith(expect.stringMatching(/Two days/), expect.any(String));
  fireEvent.click(await screen.findByRole('button', { name: 'No fixed plans' }));
  expect(answer).toHaveBeenCalledWith('s', 2, 'dates', 'undecided');
  fireEvent.click(await screen.findByRole('button', { name: 'Plan my trip' }));
  expect(answer).toHaveBeenCalledWith('s', 3, 'constraints', '[]');
  expect(await screen.findByText(/Basic draft/)).toBeTruthy();
  expect(generate).toHaveBeenCalledWith('s', 4, expect.any(String));
  expect(jobs.mock.calls).toEqual([['j'], ['draft']]);
  expect(screen.getByText('Afternoon break')).toBeTruthy();
  expect((screen.getByLabelText('Start date') as HTMLInputElement).value).toBe('2027-01-02');
  expect(screen.getByText(/tentative start date/)).toBeTruthy();
  click('Save trip');
  expect(await screen.findByText('/trips/my-trip')).toBeTruthy();
  expect(adopt).toHaveBeenCalledWith('s', 1, '2027-01-02');
});

it('localizes the tentative date hint and saves the date chosen instead', async () => {
  vi.spyOn(api, 'createPlan').mockResolvedValue(preview);
  const adopt = vi.spyOn(api, 'adopt').mockResolvedValue({ session, tripId: 'my-trip' });
  start();
  const date = await screen.findByLabelText('Start date');
  await act(async () => { await i18next.changeLanguage('zh-CN'); });
  expect(screen.getByText(/出发日期暂定/)).toBeTruthy();
  await act(async () => { await i18next.changeLanguage('zh-TW'); });
  expect(screen.getByText(/出發日期暫定/)).toBeTruthy();
  await act(async () => { await i18next.changeLanguage('en'); });
  fireEvent.change(date, { target: { value: '2027-01-23' } });
  expect(screen.queryByText(/tentative start date/)).toBeNull();
  click('Save trip');
  expect(await screen.findByText('/trips/my-trip')).toBeTruthy();
  expect(adopt).toHaveBeenCalledWith('s', 1, '2027-01-23');
});

it('keeps a previously confirmed start date without a tentative hint', async () => {
  vi.spyOn(api, 'createPlan').mockResolvedValue({ ...preview, profile: { ...preview.profile, startDate: '2027-03-06' } });
  start();
  expect((await screen.findByLabelText('Start date') as HTMLInputElement).value).toBe('2027-03-06');
  expect(screen.queryByText(/tentative start date/)).toBeNull();
});

it('sends confirmed fixed bookings as structured constraints, preserving the destination and buffer', async () => {
  vi.spyOn(api, 'createPlan').mockResolvedValue(ask('constraints', '[]', 'fixed'));
  const answer = vi.spyOn(api, 'answer').mockResolvedValue({ ...session, version: 3 });
  start();
  fireEvent.click(await screen.findByRole('button', { name: 'Yes, lock a time' }));
  for (const [name, value] of [
    ['Trip day', '2'], ['Type', 'departure'], ['Booking', 'Return train'], ['Place', '杭州东站'],
    ['Start time', '17:10'], ['End time', '17:55'], ['Buffer (min)', '55'],
  ]) fireEvent.change(screen.getByLabelText(name), { target: { value } });
  click('Continue');
  expect(await screen.findByRole('button', { name: 'Plan my trip' })).toBeTruthy();
  const [id, version, question, payload] = answer.mock.calls[0];
  expect([id, version, question]).toEqual(['s', 2, 'constraints']);
  expect(JSON.parse(payload)).toEqual([{
    dayIndex: 2, kind: 'departure', title: 'Return train', location: '杭州东站', city: '杭州',
    start: '17:10', end: '17:55', bufferMinutes: 55,
  }]);
});

it('keeps the creation key on retry and refreshes a stale interview without overwriting it', async () => {
  const create = vi.spyOn(api, 'createPlan').mockRejectedValueOnce(new ApiError(0)).mockResolvedValue(ask('mood', 'food'));
  vi.spyOn(api, 'answer').mockRejectedValue(new ApiError(409));
  const load = vi.spyOn(api, 'plan').mockResolvedValue({ ...session, version: 5 });
  start();
  await screen.findByRole('alert');
  click('Continue');
  fireEvent.click(await screen.findByRole('button', { name: 'Food' }));
  expect(create.mock.calls[0][1]).toBe(create.mock.calls[1][1]);
  fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
  expect(await screen.findByText('Ready to plan')).toBeTruthy();
  expect(load).toHaveBeenCalledWith('s');
});

it('localizes duration chips and lets an expired generation retry with a fresh key', async () => {
  rememberLocale('zh-TW');
  await i18next.changeLanguage('zh-TW');
  vi.spyOn(api, 'createPlan').mockResolvedValue(ask('duration', '1', '2', '3'));
  const answer = vi.spyOn(api, 'answer').mockResolvedValue({ ...session, version: 3 });
  const generate = vi.spyOn(api, 'generate').mockResolvedValue({ ...job, status: 'expired', session: { ...session, version: 3 } });
  renderPage(<PlanPage />, '/plan');
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '想去杭州' } });
  click('繼續');
  fireEvent.click(await screen.findByRole('button', { name: '2 天' }));
  fireEvent.click(await screen.findByRole('button', { name: '產生行程' }));
  expect(answer).toHaveBeenCalledWith('s', 2, 'duration', '2');
  expect((await screen.findByRole('alert')).textContent).toMatch(/保留你的回答/);
  expect(screen.queryByRole('button', { name: '儲存行程' })).toBeNull();
  click('產生行程');
  await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
  expect(generate.mock.calls[0][2]).not.toBe(generate.mock.calls[1][2]);
});

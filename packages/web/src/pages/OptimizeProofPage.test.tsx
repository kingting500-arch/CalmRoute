// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import i18next from 'i18next';
import type { OptimizationPreview, OptStreamEvent, TripOptimization } from '@huaixu/shared';
import { rememberLocale } from '../i18n/locale';
import { api, ApiError } from '../lib/api';
import { getRecordedDemo } from '../lib/demo-bundle';
import { useShell } from '../lib/pwa';
import { AppShell } from '../components/AppShell';
import { renderPage } from '../test/renderPage';
import { OptimizeProofPage } from './OptimizeProofPage';

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }));

function proposal(): TripOptimization {
  const { optimization } = getRecordedDemo('hangzhou-2d-messy', 'en');
  optimization.beforeSnapshot.metadata = {};
  const nodes = optimization.beforeSnapshot.nodes;
  return {
    ...optimization, id: 'o', tripId: 't', appliedOps: optimization.appliedOps.slice(0, 4),
    changes: [
      { id: 'c:7', type: 'to_backup', nodeId: nodes[2].id, description: 'Keep the museum as a backup' },
      { id: 'c:4', type: 'reorder', nodeId: nodes[4].id, description: 'Visit Hefang Street first at 08:43' },
      { id: 'c:9', type: 'retime', nodeId: nodes[0].id, description: 'Start the lake walk at 10:00' },
    ],
  };
}

const acceptButton = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Accept and update trip' });
const metrics = () => Array.from(document.querySelectorAll('.proof-summary .metrics strong'), el => el.textContent);

const route = '/trips/:id/optimize/:optId';
function open(result: TripOptimization) {
  const read = vi.spyOn(api, 'optimization').mockResolvedValue(result);
  renderPage(<Routes>
    <Route element={<AppShell />}>
      <Route path={route} element={<OptimizeProofPage />} />
      <Route path="/trips/:id" element={<p>Trip detail</p>} />
    </Route>
  </Routes>, '/trips/t/optimize/o', '/*');
  return read;
}

beforeEach(async () => {
  rememberLocale('en');
  await i18next.changeLanguage('en');
  useShell.setState({ online: true, undo: undefined });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  vi.spyOn(api, 'listTrips').mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('previews each selection and applies final change IDs in proposal order, then undoes with the returned revision', async () => {
  const result = proposal();
  const preview = vi.spyOn(api, 'preview').mockResolvedValue({ proof: result.proof!, valid: true, blockers: [] });
  const applied = { ...result, status: 'applied' as const, appliedOps: [result.appliedOps[0], result.appliedOps[3]] };
  const apply = vi.spyOn(api, 'apply').mockResolvedValue({ optimization: applied, revision: 2, changeId: 'a' });
  const undo = vi.spyOn(api, 'undo').mockResolvedValue({ optimization: { ...applied, status: 'undone' }, revision: 3, changeId: 'a' });
  open(result);
  const accept = await screen.findByRole('button', { name: 'Accept and update trip' }) as HTMLButtonElement;
  expect(screen.getByText('Deterministic solver · AI unavailable')).toBeTruthy();
  expect(screen.getByText('QWeather forecast · Not requested')).toBeTruthy();
  expect(screen.getByText('Route matrix coverage 100%')).toBeTruthy();
  expect(screen.getAllByText('Fixed stop')).toHaveLength(2);
  const checks = screen.getAllByRole<HTMLInputElement>('checkbox');
  expect(checks.map(box => box.value)).toEqual(['c:7', 'c:4', 'c:9']);
  expect(screen.getByText(/Visit Hefang Street first at 08:43/)).toBeTruthy();
  expect(preview).not.toHaveBeenCalled();
  for (const box of checks) fireEvent.click(box);
  expect(accept.disabled).toBe(true);
  await waitFor(() => expect(preview).toHaveBeenLastCalledWith('t', 'o', { changeIds: [], locale: 'en' }));
  fireEvent.click(checks[2]);
  fireEvent.click(checks[0]);
  await waitFor(() => expect(accept.disabled).toBe(false));
  expect(preview).toHaveBeenCalledTimes(5);
  expect(preview).toHaveBeenLastCalledWith('t', 'o', { changeIds: ['c:7', 'c:9'], locale: 'en' });
  fireEvent.click(accept);
  await screen.findByText('Trip detail');
  expect(apply).toHaveBeenCalledWith('t', 'o', { expectedRevision: 1, changeIds: ['c:7', 'c:9'], locale: 'en' });
  const expires = useShell.getState().undo!.expires;
  expect(expires - Date.now()).toBeGreaterThan(9000);
  expect(expires - Date.now()).toBeLessThanOrEqual(10000);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByText('Original trip restored');
  expect(undo).toHaveBeenCalledWith('t', 'o', { expectedRevision: 2 });
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
});

it('replaces the full preference explanation with the verified checkbox selection', async () => {
  const result = proposal();
  const full = 'Preference applied. Flexible stops start at 10:00 or later.';
  const partial = 'Preference noted. The earliest flexible start is 09:00.';
  vi.spyOn(api, 'preview').mockResolvedValue({ proof: result.proof!, valid: true, blockers: [], verifiedReasons: [partial] });
  open({ ...result, verifiedReasons: [full] });
  expect(await screen.findByText(full)).toBeTruthy();
  fireEvent.click(screen.getAllByRole('checkbox')[0]);
  expect(await screen.findByText(partial)).toBeTruthy();
  expect(screen.queryByText(full)).toBeNull();
});

it.each([['en', 'Preference noted'], ['zh-CN', '已考虑你的偏好'], ['zh-TW', '已考慮你的偏好']] as const)(
  'shows the verified preference in %s even if the plan is unchanged', async (locale, reason) => {
    rememberLocale(locale);
    await i18next.changeLanguage(locale);
    open({ ...proposal(), locale, engineSource: 'no_significant_change', appliedOps: [], verifiedReasons: [reason, '—'] });
    expect((await screen.findByText(reason)).closest('.proof-summary')).toBeTruthy();
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

it('updates all four metrics for invalid selections and shows the exact localized blockers inline', async () => {
  rememberLocale('zh-TW');
  await i18next.changeLanguage('zh-TW');
  const result = proposal();
  const proof = { ...result.proof!, scoreAfter: 54, commuteMinutesAfter: 103, blockedCountAfter: 2, backtrackIndexAfter: 0.78 };
  const blockers = ['浙江省博物館（孤山館區）週一閉館。', '趕不上 17:10 的高鐵。'];
  const preview = vi.spyOn(api, 'preview').mockResolvedValue({ proof, valid: false, blockers });
  const apply = vi.spyOn(api, 'apply');
  open(result);
  fireEvent.click((await screen.findAllByRole('checkbox'))[0]);
  const alert = await screen.findByRole('alert');
  for (const line of blockers) expect(alert.contains(screen.getByText(line))).toBe(true);
  expect(metrics()).toEqual(['54', '103分', '2', '0.78']);
  expect(preview).toHaveBeenCalledWith('t', 'o', { changeIds: ['c:4', 'c:9'], locale: 'zh-TW' });
  const accept = screen.getByRole<HTMLButtonElement>('button', { name: '接受並更新行程' });
  expect(accept.disabled).toBe(true);
  fireEvent.click(accept);
  expect(apply).not.toHaveBeenCalled();
});

it('keeps the newest proof and validity when the first request for the same IDs finishes last', async () => {
  const result = proposal();
  let finish!: (response: OptimizationPreview) => void;
  const preview = vi.spyOn(api, 'preview')
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ proof: result.proof!, valid: true, blockers: [] })
    .mockResolvedValueOnce({ proof: { ...result.proof!, scoreAfter: 74 }, valid: true, blockers: [] });
  open(result);
  const box = (await screen.findAllByRole('checkbox'))[1];
  fireEvent.click(box);
  expect(acceptButton().disabled).toBe(true);
  fireEvent.click(box);
  fireEvent.click(box);
  await waitFor(() => expect(metrics()[0]).toBe('74'));
  expect(preview).toHaveBeenCalledTimes(3);
  expect(preview.mock.calls[0]).toEqual(preview.mock.calls[2]);
  expect(acceptButton().disabled).toBe(false);
  await act(async () => finish({ proof: { ...result.proof!, scoreAfter: 12 }, valid: false, blockers: ['Old response'] }));
  expect(metrics()[0]).toBe('74');
  expect(screen.queryByRole('alert')).toBeNull();
  expect(acceptButton().disabled).toBe(false);
});

it('keeps apply disabled after a failed preview until a retry for the same selection succeeds', async () => {
  const result = proposal();
  const preview = vi.spyOn(api, 'preview').mockRejectedValueOnce(new ApiError(0))
    .mockResolvedValueOnce({ proof: result.proof!, valid: true, blockers: [] });
  open(result);
  fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
  await screen.findByRole('alert');
  expect(acceptButton().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Retry verification' }));
  await waitFor(() => expect(acceptButton().disabled).toBe(false));
  expect(preview.mock.calls[1]).toEqual(preview.mock.calls[0]);
  expect(screen.queryByRole('alert')).toBeNull();
});

it('shows the localized apply 409 message and blockers until the user changes the selection', async () => {
  const result = proposal();
  const message = 'The updated route is no longer feasible.';
  const blockers = ['Arrive at the station 13 minutes too late.', 'Lunch overlaps with the lake walk.'];
  vi.spyOn(api, 'preview').mockResolvedValue({ proof: result.proof!, valid: true, blockers: [] });
  const apply = vi.spyOn(api, 'apply').mockRejectedValue(new ApiError(409, message, blockers));
  open(result);
  const checks = await screen.findAllByRole('checkbox');
  fireEvent.click(acceptButton());
  const alert = await screen.findByRole('alert');
  for (const line of [message, ...blockers]) expect(alert.contains(screen.getByText(line))).toBe(true);
  expect(acceptButton().disabled).toBe(true);
  expect(apply).toHaveBeenCalledWith('t', 'o', { expectedRevision: 1, changeIds: ['c:7', 'c:4', 'c:9'], locale: 'en' });
  fireEvent.click(checks[2]);
  await waitFor(() => expect(acceptButton().disabled).toBe(false));
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps an old proposal without per-stop change IDs read-only', async () => {
  open({ ...proposal(), changes: undefined });
  await screen.findByRole('alert');
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and update trip' })).toBeNull();
});

it('expires the undo option after ten seconds without replaying a write', async () => {
  vi.useFakeTimers();
  const undo = vi.spyOn(api, 'undo');
  useShell.setState({ undo: { tripId: 't', optId: 'o', revision: 2, expires: Date.now() + 10000 } });
  renderPage(<AppShell />);
  await act(() => vi.advanceTimersByTimeAsync(9999));
  expect(screen.getByRole('button', { name: 'Undo' })).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(undo).not.toHaveBeenCalled();
});

it.each(['no_significant_change', 'empty'])('does not offer synthetic changes for %s', async mode => {
  const result = proposal();
  if (mode === 'empty') result.appliedOps = [];
  else result.engineSource = result.proof!.engineSource = 'no_significant_change';
  open(result);
  await screen.findByText(/No changes needed/);
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and update trip' })).toBeNull();
});

it('does not submit a recording or open a live stream for it', async () => {
  const read = vi.spyOn(api, 'optimization');
  const stream = vi.spyOn(api, 'stream');
  const { trip, optimization } = getRecordedDemo('hangzhou-2d-messy', 'en');
  renderPage(<OptimizeProofPage />, '/trips/' + trip.id + '/optimize/' + optimization.id, route);
  await screen.findByText(/Recorded demo/);
  expect(screen.getByText(optimization.verifiedReasons[0])).toBeTruthy();
  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Accept and update trip' })).toBeNull();
  expect(read).not.toHaveBeenCalled();
  expect(stream).not.toHaveBeenCalled();
});

it.each(['done', 'error'] as const)('limits edge motion to the connected stream until %s', async terminal => {
  const result = proposal();
  let receive!: (event: OptStreamEvent) => void;
  let connect!: (connected: boolean) => void;
  const close = vi.fn();
  vi.spyOn(api, 'stream').mockImplementation((_id, _optId, event, _fail, connected) => {
    receive = event;
    connect = connected!;
    return close;
  });
  const read = open({ ...result, progress: result.progress.slice(0, 1), proof: null, afterSnapshot: null, appliedOps: [] });
  await screen.findByText('Optimizing your trip');
  const progress = document.querySelector('.progress-layout')!;
  expect(progress.querySelectorAll('li')).toHaveLength(6);
  expect(progress.getAttribute('data-streaming')).toBe('false');
  act(() => connect(true));
  expect(progress.getAttribute('data-streaming')).toBe('true');
  act(() => receive({ stage: 'ai_refining', skipped: true, at: result.updatedAt }));
  expect(screen.getByText('Skipped')).toBeTruthy();
  act(() => connect(false));
  expect(progress.getAttribute('data-streaming')).toBe('false');
  act(() => connect(true));
  read.mockResolvedValue(result);
  act(() => receive({ stage: terminal, at: result.updatedAt }));
  expect(progress.getAttribute('data-streaming')).toBe('false');
  if (terminal === 'done') {
    await screen.findByText('Comfort Score');
    expect(close).toHaveBeenCalledOnce();
    expect(read).toHaveBeenCalledTimes(2);
  } else {
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(read).toHaveBeenCalledOnce();
  }
});

it('refreshes the proof and current trip when a partial verification conflicts', async () => {
  const result = proposal();
  vi.spyOn(api, 'preview').mockResolvedValue({ proof: result.proof!, valid: true, blockers: [] });
  const getTrip = vi.spyOn(api, 'getTrip').mockResolvedValue({
    trip: { ...getRecordedDemo('hangzhou-2d-messy', 'en').trip, id: 't', revision: 5 },
  } as Awaited<ReturnType<typeof api.getTrip>>);
  vi.spyOn(api, 'apply').mockRejectedValue(new ApiError(409));
  const read = open(result);
  fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
  await waitFor(() => expect(acceptButton().disabled).toBe(false));
  fireEvent.click(acceptButton());
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await screen.findByText(/This trip changed/);
  expect(getTrip).toHaveBeenCalledWith('t');
  expect(screen.queryByRole('button', { name: 'Accept and update trip' })).toBeNull();
});

// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import i18next from 'i18next';
import type { OptStreamEvent, TripOptimization } from '@huaixu/shared';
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
  return { ...optimization, id: 'o', tripId: 't', appliedOps: optimization.appliedOps.slice(0, 3) };
}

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

it('applies just the checked operations in source order and undoes with the returned revision after navigation', async () => {
  const result = proposal();
  const applied = { ...result, status: 'applied' as const, appliedOps: [result.appliedOps[0], result.appliedOps[2]] };
  const apply = vi.spyOn(api, 'apply').mockResolvedValue({ optimization: applied, revision: 2, changeId: 'a' });
  const undo = vi.spyOn(api, 'undo').mockResolvedValue({ optimization: { ...applied, status: 'undone' }, revision: 3, changeId: 'a' });
  open(result);
  const accept = await screen.findByRole('button', { name: 'Accept and update trip' }) as HTMLButtonElement;
  expect(screen.getByText('Deterministic solver · AI unavailable')).toBeTruthy();
  expect(screen.getByText('QWeather forecast · Not requested')).toBeTruthy();
  expect(screen.getByText('Route matrix coverage 100%')).toBeTruthy();
  expect(screen.getAllByText('Fixed stop')).toHaveLength(2);
  const checks = screen.getAllByRole('checkbox');
  for (const box of checks) fireEvent.click(box);
  expect(accept.disabled).toBe(true);
  fireEvent.click(checks[2]);
  fireEvent.click(checks[0]);
  expect(screen.getByText(/Figures show the full proposal/)).toBeTruthy();
  fireEvent.click(accept);
  await screen.findByText('Trip detail');
  expect(apply).toHaveBeenCalledWith('t', 'o', { expectedRevision: 1, selectedOpIndices: [0, 2] });
  const expires = useShell.getState().undo!.expires;
  expect(expires - Date.now()).toBeGreaterThan(9000);
  expect(expires - Date.now()).toBeLessThanOrEqual(10000);
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByText('Original trip restored');
  expect(undo).toHaveBeenCalledWith('t', 'o', { expectedRevision: 2 });
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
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
  const getTrip = vi.spyOn(api, 'getTrip').mockResolvedValue({
    trip: { ...getRecordedDemo('hangzhou-2d-messy', 'en').trip, id: 't', revision: 5 },
  } as Awaited<ReturnType<typeof api.getTrip>>);
  vi.spyOn(api, 'apply').mockRejectedValue(new ApiError(409));
  const read = open(result);
  fireEvent.click((await screen.findAllByRole('checkbox'))[1]);
  fireEvent.click(screen.getByRole('button', { name: 'Accept and update trip' }));
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await screen.findByText(/This trip changed/);
  expect(getTrip).toHaveBeenCalledWith('t');
  expect(screen.queryByRole('button', { name: 'Accept and update trip' })).toBeNull();
});

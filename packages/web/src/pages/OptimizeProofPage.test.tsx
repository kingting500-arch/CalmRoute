// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Route, Routes } from 'react-router';
import i18next from 'i18next';
import type { OptimizationPreview, OptStreamEvent, TripOptimization } from '@huaixu/shared';
import { rememberLocale } from '../i18n/locale';
import { api, ApiError } from '../lib/api';
import { getRecordedDemo } from '../lib/demo-bundle';
import { rememberUndo, useShell } from '../lib/pwa';
import { AppShell } from '../components/AppShell';
import { renderPage } from '../test/renderPage';
import { OptimizeProofPage } from './OptimizeProofPage';
import { TripWorkbenchPage } from './TripWorkbenchPage';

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
  sessionStorage.clear();
  useShell.setState({ online: true, undo: undefined, lastUndo: new Map(), timelineRequest: undefined });
  vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
  vi.spyOn(api, 'listTrips').mockResolvedValue([]);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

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
  expect(expires - Date.now()).toBeGreaterThan(29_000);
  expect(expires - Date.now()).toBeLessThanOrEqual(30_000);
  expect(useShell.getState().undo?.backupCount).toBe(1);
  expect(screen.getByRole('link', { name: 'View backup' })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
  await screen.findByText('Original trip restored');
  expect(undo).toHaveBeenCalledWith('t', 'o', { expectedRevision: 2 });
  expect(useShell.getState().lastUndo.has('t')).toBe(false);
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

it('shows only selected backup moves, reviews the first checked item and prioritizes blockers', async () => {
  const result = proposal();
  const [lake, , museum] = result.beforeSnapshot.nodes;
  lake.title = 'Lake walk';
  museum.title = 'Zhejiang Provincial Museum';
  result.changes![2] = { id: 'c:9', type: 'to_backup', nodeId: lake.id, description: 'Set aside the lake walk' };
  const preview = vi.spyOn(api, 'preview').mockResolvedValue({ proof: result.proof!, valid: true, blockers: [] });
  open(result);
  const [first, other, last] = await screen.findAllByRole('checkbox');
  const warning = () => document.querySelector('.decision-status .backup-warning');
  expect(warning()?.querySelector('strong')?.textContent).toBe('Moving to Backup · Zhejiang Provincial Museum (+1)');
  fireEvent.click(first);
  expect(warning()?.querySelector('strong')?.textContent).toBe('Moving to Backup · Lake walk');
  expect(document.querySelector('.proof-grid')?.getAttribute('data-pane')).toBe('after');
  fireEvent.click(screen.getByRole('button', { name: 'Review changes' }));
  expect(document.querySelector('.proof-grid')?.getAttribute('data-pane')).toBe('changes');
  expect(document.activeElement).toBe(last);
  fireEvent.click(last);
  expect(warning()).toBeNull();
  fireEvent.click(first);
  expect(warning()?.querySelector('strong')?.textContent).toBe('Moving to Backup · Zhejiang Provincial Museum');
  await waitFor(() => expect(acceptButton().disabled).toBe(false));
  preview.mockResolvedValue({ proof: result.proof!, valid: false, blockers: ['Venue closed'] });
  fireEvent.click(other);
  await screen.findByText('Venue closed');
  expect(warning()).toBeNull();
});

const entry = { tripId: 't', optId: 'o', revision: 2, backupCount: 1 };

it('counts down silently and expires the toast after 30 seconds without replaying a write', async () => {
  vi.useFakeTimers();
  const undo = vi.spyOn(api, 'undo');
  rememberUndo(entry);
  renderPage(<AppShell />);
  const button = screen.getByRole('button', { name: 'Undo' });
  expect(button.textContent).toContain('(30s)');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.getByText('(28s)').getAttribute('aria-hidden')).toBe('true');
  expect(button.closest('[role=status]')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('1 stop saved in Backup');
  await act(() => vi.advanceTimersByTimeAsync(27_999));
  expect(screen.getByRole('button', { name: 'Undo' }).textContent).toContain('(1s)');
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(undo).not.toHaveBeenCalled();
  expect(useShell.getState().lastUndo.get('t')).toEqual(entry);
});

async function openBackups() {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
  const { trip, optimization } = getRecordedDemo('hangzhou-2d-messy', 'en');
  const original = { ...trip, id: 't', revision: 3 };
  const after = optimization.afterSnapshot!;
  const updated = { ...original, nodes: after.nodes, backupNodes: after.backupNodes, revision: 2 };
  const read = vi.spyOn(api, 'getTrip').mockResolvedValue({ trip: updated } as Awaited<ReturnType<typeof api.getTrip>>);
  vi.spyOn(api, 'insights').mockRejectedValue(new ApiError(0));
  renderPage(<Routes><Route element={<AppShell />}>
    <Route path="/trips/:id" element={<TripWorkbenchPage />} />
  </Route></Routes>, '/trips/t', '/*');
  const tab = await screen.findByRole('button', { name: 'Backup (1)' });
  expect(tab.getAttribute('aria-pressed')).toBe('false');
  expect(tab.getAttribute('data-has-items')).toBe('true');
  fireEvent.click(tab);
  const button = await screen.findByTestId('backup-undo');
  expect(button.textContent).toBe('Undo last optimization');
  return { button, read, original, updated };
}

it.each(['memory', 'reload'])('keeps the undo after toast expiry (%s) and returns to day one', async mode => {
  vi.useFakeTimers();
  rememberUndo(entry);
  const toast = renderPage(<AppShell />);
  await act(() => vi.advanceTimersByTimeAsync(30_000));
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  toast.unmount();
  vi.useRealTimers();
  if (mode === 'reload') useShell.setState({ lastUndo: new Map() });
  const { button, read, original } = await openBackups();
  expect(screen.getByText('The last optimization moved 1 stop to Backup.')).toBeTruthy();
  read.mockResolvedValue({ trip: original } as Awaited<ReturnType<typeof api.getTrip>>);
  const undo = vi.spyOn(api, 'undo').mockResolvedValue({
    optimization: { ...proposal(), status: 'undone' }, revision: 3, changeId: 'a',
  });
  fireEvent.click(button);
  await screen.findByRole('button', { name: 'Backup (0)' });
  expect(screen.getAllByTestId('day-tab')[0].getAttribute('aria-pressed')).toBe('true');
  expect(undo).toHaveBeenCalledWith('t', 'o', { expectedRevision: 2 });
  expect(screen.queryByTestId('backup-undo')).toBeNull();
  expect(sessionStorage.getItem('calmroute.undo.t')).toBeNull();
});

it('clears the backup action on an intervening edit without affecting another trip', async () => {
  rememberUndo({ ...entry, tripId: 'other' });
  rememberUndo(entry);
  const { read, updated } = await openBackups();
  const undo = vi.spyOn(api, 'undo');
  const edit = vi.spyOn(api, 'patchNode').mockResolvedValue({} as Awaited<ReturnType<typeof api.patchNode>>);
  read.mockResolvedValue({ trip: { ...updated, revision: 3 } } as Awaited<ReturnType<typeof api.getTrip>>);
  fireEvent.click(screen.getAllByTestId('day-tab')[0]);
  fireEvent.click(screen.getAllByTestId('lock-toggle')[0]);
  await waitFor(() => expect(useShell.getState().lastUndo.has('t')).toBe(false));
  expect(edit).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Backup (1)' }));
  expect(screen.queryByTestId('backup-undo')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  expect(undo).not.toHaveBeenCalled();
  expect(useShell.getState().lastUndo.has('other')).toBe(true);
});

it('discards a conflicting undo without retrying with a later revision', async () => {
  rememberUndo(entry);
  const { button } = await openBackups();
  const undo = vi.spyOn(api, 'undo').mockRejectedValue(new ApiError(409));
  fireEvent.click(button);
  await screen.findByRole('alert');
  expect(undo).toHaveBeenCalledOnce();
  expect(undo).toHaveBeenCalledWith('t', 'o', { expectedRevision: 2 });
  expect(screen.queryByTestId('backup-undo')).toBeNull();
  expect(sessionStorage.getItem('calmroute.undo.t')).toBeNull();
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

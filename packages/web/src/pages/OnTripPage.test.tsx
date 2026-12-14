// @vitest-environment jsdom
import 'fake-indexeddb/auto';
import { act, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18next from 'i18next';
import { rememberLocale } from '../i18n/locale';
import { api, type AdjustmentPreview } from '../lib/api';
import { getRecordedDemo } from '../lib/demo-bundle';
import { clearOnTrip, readOnTrip, readTrip, saveTrip } from '../lib/offline';
import { todayStops } from '../lib/ontrip';
import { useShell } from '../lib/pwa';
import { renderPage } from '../test/renderPage';
import { OnTripPage } from './OnTripPage';

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }));

const now = Date.parse('2026-12-14T01:15:00Z');
const { trip: demo } = getRecordedDemo('hangzhou-2d-messy', 'en');
const trip = {
  ...demo, id: 'sample-trip', userId: 'guest',
  nodes: [
    demo.nodes[0], demo.nodes[2],
    { ...demo.nodes[8], startTime: '2026-12-14T09:10:00Z', endTime: '2026-12-14T10:10:00Z' },
  ],
};
const { userId, id } = trip;
const open = () => renderPage(<OnTripPage />, '/trips/' + id + '/today', '/trips/:id/today');
const derived = {
  analysis: { comfortScore: null, risks: [] },
  overview: { completionPercent: 0, pendingCount: 0, riskCount: 0, unresolvedCount: 0, nodeCount: 3, checklist: [] },
};

beforeEach(async () => {
  rememberLocale('en');
  await i18next.changeLanguage('en');
  vi.spyOn(Date, 'now').mockReturnValue(now);
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
  useShell.setState({ online: false });
  localStorage.setItem('calmroute.lastGuest', userId);
  await saveTrip(userId, trip);
});
afterEach(async () => { vi.restoreAllMocks(); await clearOnTrip(userId, id); });

it.each([
  ['zh-CN', 'en-US', '我迟到了 30 分钟'],
  ['zh-TW', 'zh-CN', '我遲到了 30 分鐘'],
  ['en', 'zh-TW', "I'm 30 minutes late"],
] as const)('boots a direct /trips/:id/today load in saved %s ahead of browser %s', async (locale, browser, label) => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([browser]);
  vi.spyOn(navigator, 'language', 'get').mockReturnValue(browser);
  rememberLocale(locale);
  vi.resetModules();
  const { OnTripPage: DirectPage } = await import('./OnTripPage');
  renderPage(<DirectPage />, '/trips/' + demo.id + '/today', '/trips/:id/today');
  await screen.findByRole('button', { name: label });
  expect(document.documentElement.lang).toBe(locale);
  expect((await import('../i18n/locale')).getLocale()).toBe(locale);
});

it('persists a delay through an offline reload, then syncs it and subsequent actions in revision order', async () => {
  const first = open();
  await screen.findByText('Offline · Showing the trip synced at 09:15');
  fireEvent.click(screen.getByRole('button', { name: "I'm 30 minutes late" }));
  await screen.findByText('Saved here. Will sync when online.');
  const draft = (await readOnTrip(userId, id))!;
  expect(draft.value.nodes?.[2]).toEqual(trip.nodes[2]);
  expect(await readOnTrip('another-guest', id)).toBeUndefined();
  first.unmount();
  await saveTrip(userId, trip);
  expect((await readTrip(userId, id))?.value).toEqual(draft.value);
  open();
  await screen.findByText('09:30–11:10');
  expect(screen.getByText('11:45–13:10')).toBeTruthy();
  expect(screen.getByText('17:10–18:10')).toBeTruthy();
  fireEvent.click(screen.getAllByRole('button', { name: 'Mark done' })[0]);
  await screen.findByText('Done');
  const final = (await readOnTrip(userId, id))!;
  const preview: AdjustmentPreview = {
    id: 'preview', expectedRevision: 1, resultRevision: null, source: 'rules',
    changes: trip.nodes.slice(0, 2).map((before, i) => ({ nodeId: before.id, before, after: draft.value.nodes![i] })),
  };
  const propose = vi.spyOn(api, 'adjust').mockResolvedValue(preview);
  const apply = vi.spyOn(api, 'applyAdjustment').mockResolvedValue({ ...preview, resultRevision: 2 });
  const patch = vi.spyOn(api, 'patchNode').mockResolvedValue({ ...derived, node: final.value.nodes![0], tripId: id });
  vi.spyOn(api, 'getTrip').mockResolvedValue({ ...derived, trip: { ...final.value, revision: 3 } });
  act(() => { useShell.setState({ online: true }); });
  await screen.findByText('Trip synced');
  expect(propose).toHaveBeenCalledWith(id, expect.objectContaining({
    action: 'delay30', selectedDate: '2026-12-14', fromTime: new Date(now).toISOString(),
  }));
  expect(apply).toHaveBeenCalledExactlyOnceWith(id, 'preview', 1);
  expect(patch).toHaveBeenCalledExactlyOnceWith(id, trip.nodes[0].id, {
    expectedRevision: 2, metadata: { ...trip.nodes[0].metadata, executionStatus: 'done' },
  });
  expect(await readOnTrip(userId, id)).toBeUndefined();
});

it('keeps the offline snapshot and refuses a server proposal different from the local shift', async () => {
  const apply = vi.spyOn(api, 'applyAdjustment');
  vi.spyOn(api, 'adjust').mockResolvedValue({ id: 'stale', source: 'rules', expectedRevision: 1, resultRevision: null, changes: [] });
  open();
  fireEvent.click(await screen.findByRole('button', { name: "I'm 30 minutes late" }));
  await screen.findByText('09:30–11:10');
  act(() => { useShell.setState({ online: true }); });
  await screen.findByText(/The trip has changed/);
  expect(apply).not.toHaveBeenCalled();
  expect((await readOnTrip(userId, id))?.pending).toHaveLength(1);
});

it('includes the boarding buffer when recommending a departure for a fixed train', () => {
  const { next, minutes, leaveBy } = todayStops(trip, Date.parse('2026-12-14T03:20:00Z'));
  expect(next).toBe(trip.nodes[2]);
  expect(minutes).toBeGreaterThan(0);
  expect(leaveBy).toBe(Date.parse(next.startTime) - (minutes! + 35) * 60_000);
});

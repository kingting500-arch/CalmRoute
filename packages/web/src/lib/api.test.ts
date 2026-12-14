import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SupportedLocale } from '@huaixu/shared';

const getLocale = vi.hoisted(() => vi.fn<() => SupportedLocale>());
vi.mock('../i18n/locale', () => ({ getLocale }));

const fetchMock = vi.fn<typeof fetch>();
const guest = (id: string) => Response.json({ user: { id, locale: getLocale() }, csrfHint: 'X-CalmRoute: 1' });
const body = (index: number) => JSON.parse(String(fetchMock.mock.calls[index][1]?.body));

beforeEach(() => {
  vi.resetModules();
  getLocale.mockReturnValue('zh-TW');
  vi.stubGlobal('fetch', fetchMock.mockReset());
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reads public data without creating a visitor and encodes path segments', async () => {
  const { api } = await import('./api');
  fetchMock.mockImplementation(async () => Response.json({}));
  await Promise.all([api.demos(), api.status(), api.share('a/b?c')]);
  expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
    '/api/demos?locale=zh-TW', '/api/status', '/api/shares/a%2Fb%3Fc',
  ]);
});

it('shares guest initialization, sends the active locale and protects every mutation including bootstrap', async () => {
  const { api, getGuestId } = await import('./api');
  fetchMock.mockImplementation(async url => url === '/api/auth/guest' ? guest('alice') : Response.json({}));
  const auth = api.guest();
  expect(api.guest()).toBe(auth);
  await Promise.all([
    auth, api.cloneDemo('hangzhou-2d-messy'), api.extract('西湖'), api.createPlan('杭州兩日'),
    api.generate('plan', 2), api.adjust('trip', { expectedRevision: 1, action: 'later' }),
    api.optimize('trip', { expectedRevision: 1 }),
  ]);
  expect(getGuestId()).toBe('alice');
  expect(fetchMock).toHaveBeenCalledTimes(7);
  fetchMock.mock.calls.forEach((_, index) => expect(body(index)).toMatchObject({ locale: 'zh-TW' }));
  getLocale.mockReturnValue('en');
  const draft = { draftId: 'd', startDate: '2026-12-13', rows: [{ title: '西湖', dayIndex: 1, start: '09:00', end: '10:00' }] };
  await api.commit(draft);
  expect(fetchMock.mock.calls[7][0]).toBe('/api/auth/guest');
  expect(body(7)).toEqual({ locale: 'en' });
  expect(fetchMock.mock.calls[8][0]).toBe('/api/import/commit?locale=en');
  expect(body(8)).toEqual(draft);
  await api.answer('p', 1, 'duration', '2');
  expect(fetchMock.mock.calls[9][1]?.method).toBe('PATCH');
  await api.adopt('p', 2);
  await api.job('j');
  await api.plan('p');
  await api.optimization('t', 'o');
  await api.apply('t', 'o', { expectedRevision: 1, selectedOpIndices: [0] });
  await api.undo('t', 'o', { expectedRevision: 2 });
  for (const [url] of fetchMock.mock.calls.slice(9)) expect(url).toMatch(/\?locale=en$/);
  expect(body(14)).toEqual({ expectedRevision: 1, selectedOpIndices: [0] });
  expect(body(15)).toEqual({ expectedRevision: 2 });
  for (const [, options] of fetchMock.mock.calls) {
    if (options?.method === 'GET') continue;
    expect(options?.credentials).toBe('include');
    expect(new Headers(options?.headers).get('X-CalmRoute')).toBe('1');
  }
});

it('coalesces simultaneous 401s, changes the snapshot owner and replays the original optimization key once', async () => {
  const { api, getGuestId } = await import('./api');
  let logins = 0;
  fetchMock.mockImplementation(async url => {
    if (url === '/api/auth/guest') return guest(String(++logins));
    return logins === 1 ? new Response(null, { status: 401 }) : Response.json({});
  });
  await Promise.all([api.optimize('trip'), api.getTrip('trip')]);
  expect(logins).toBe(2);
  expect(getGuestId()).toBe('2');
  const attempts = fetchMock.mock.calls.filter(([url]) => url === '/api/trips/trip/optimize');
  expect(attempts).toHaveLength(2);
  expect(attempts[0][1]?.body).toEqual(attempts[1][1]?.body);
  expect(JSON.parse(String(attempts[0][1]?.body))).toMatchObject({ stream: true, idempotencyKey: expect.any(String) });
  fetchMock.mockImplementation(async url => url === '/api/auth/guest' ? guest('3') : new Response(null, { status: 401 }));
  await expect(api.listTrips()).rejects.toMatchObject({ status: 401 });
  expect(getGuestId()).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(9);
});

it('previews even an empty selection and preserves the localized apply conflict and blockers', async () => {
  const { api } = await import('./api');
  const locale = 'zh-TW';
  const blockers = ['靈隱寺和午餐重疊 15 分鐘。', '趕不上 17:10 的高鐵。'];
  const message = '所選變動未通過核對。';
  const preview = { proof: { scoreAfter: 61 }, valid: false, blockers };
  fetchMock.mockResolvedValueOnce(guest('alice')).mockResolvedValueOnce(Response.json(preview))
    .mockResolvedValueOnce(Response.json({ message, blockers }, { status: 409 }));
  const changeIds = ['change-2', 'change-7'];
  await expect(api.preview('t/1', 'o?', { changeIds: [], locale })).resolves.toEqual(preview);
  await expect(api.apply('t/1', 'o?', { expectedRevision: 4, changeIds, locale }))
    .rejects.toMatchObject({ status: 409, message, blockers });
  expect(fetchMock.mock.calls[1][0]).toBe('/api/trips/t%2F1/optimize/o%3F/preview');
  expect(fetchMock.mock.calls[2][0]).toMatch(/^\/api\/trips\/t%2F1\/optimize\/o%3F\/apply\b/);
  expect(body(1)).toEqual({ changeIds: [], locale });
  expect(body(2)).toEqual({ changeIds, locale, expectedRevision: 4 });
  for (const [, options] of fetchMock.mock.calls.slice(1)) {
    expect(options?.method).toBe('POST');
    expect(new Headers(options?.headers).get('X-CalmRoute')).toBe('1');
  }
});

it('releases a failed bootstrap and distinguishes network loss from a revision conflict', async () => {
  const { api, isUnavailable } = await import('./api');
  fetchMock.mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(guest('alice')).mockResolvedValueOnce(new Response(null, { status: 409 }));
  await expect(api.guest().catch(isUnavailable)).resolves.toBe(true);
  await expect(api.apply('t', 'o', { expectedRevision: 1 }).catch(isUnavailable)).resolves.toBe(false);
  expect(fetchMock).toHaveBeenCalledTimes(3);
});

it('releases a stalled guest request or detail read after three seconds for offline fallback', async () => {
  const { api, isUnavailable } = await import('./api');
  vi.useFakeTimers();
  fetchMock.mockImplementation((_, options) => new Promise<Response>((_, reject) => {
    options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
  }));
  const auth = api.guest().catch(isUnavailable);
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(auth).resolves.toBe(true);
  fetchMock.mockResolvedValueOnce(guest('alice'));
  const read = api.getTrip('t').catch(isUnavailable);
  await vi.advanceTimersByTimeAsync(3_000);
  await expect(read).resolves.toBe(true);
});

it.each(['done', 'error'])('lets EventSource reconnect, then closes on %s', async stage => {
  const { api } = await import('./api');
  fetchMock.mockResolvedValueOnce(guest('alice'));
  await api.guest();
  const source = { onmessage: vi.fn(), onerror: vi.fn(), close: vi.fn(), readyState: 0 };
  const ctor = vi.fn(function () { return source; });
  vi.stubGlobal('EventSource', Object.assign(ctor, { CLOSED: 2 }));
  const receive = vi.fn();
  const stop = api.stream('t', 'o', receive);
  await Promise.resolve();
  expect(ctor).toHaveBeenCalledWith('/api/trips/t/optimize/o/stream?locale=zh-TW', { withCredentials: true });
  source.onerror();
  const event = { stage: 'ai_refining', at: '2026-12-13T10:00:00Z', skipped: true };
  source.onmessage({ data: JSON.stringify(event) });
  expect(receive).toHaveBeenCalledWith(event);
  expect(source.close).not.toHaveBeenCalled();
  source.onmessage({ data: JSON.stringify({ stage, at: event.at }) });
  expect(receive).toHaveBeenLastCalledWith({ stage, at: event.at });
  expect(source.close).toHaveBeenCalledOnce();
  stop();
});

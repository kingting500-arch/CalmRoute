import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import type { PlanningJob } from '@prisma/client';
import type { PlanDraft, PlanningCandidate, PlanningProfile } from '@huaixu/shared';
import { CpaAdapter, parseSelection } from '../src/planning/cpa.adapter';
import type { ModelScheduleItem, ModelSelection } from '../src/planning/cpa.adapter';
import { answerProfile, initialProfile } from '../src/planning/interview-policy';
import { assertDraft, buildDraft } from '../src/planning/scheduler';
import { PlanningWorker } from '../src/planning/planning.worker';

const poi = (id: string, title: string, category = '旅游景点'): PlanningCandidate => ({
  id, title, category, address: `杭州${title}`, city: '杭州', latitude: 30.25, longitude: 120.13,
  source: 'tencent_map', checkedAt: '2026-10-11T00:00:00Z',
});
const museum = poi('museum', '杭州博物馆');
const bar = poi('bar', '湖边酒馆', '餐饮服务:酒吧');
const candidates = [museum, bar];
const ready = (notes = '杭州一天，我希望晚点逛酒馆', days = 1): PlanningProfile => ({
  ...initialProfile(notes), destination: '杭州', days, mood: 'culture', datesDecided: true, constraintsReviewed: true,
});
const activity = (candidateId: string, start: string, end: string, reason = '回应你的旅行想法。'): ModelScheduleItem => ({ type: 'attraction', candidateId, start, end, reason });
const free = (start: string, end: string): ModelScheduleItem => ({ type: 'free', title: '留给自己的时间', start, end, reason: '这段自由时间由规划助手安排。' });
const payload = (...items: ModelScheduleItem[][]) => ({ days: items.map(dayItems => ({ items: dayItems })), rationale: '按你最新的想法决定活动顺序、时段与留白；营业要求仍需确认。' });
const parse = (profile: PlanningProfile, value: ReturnType<typeof payload>): ModelSelection => parseSelection(JSON.stringify(value), candidates, profile.days!, profile);
const draftFor = (profile: PlanningProfile, value: ReturnType<typeof payload>) => {
  const draft = buildDraft(profile, candidates, parse(profile, value));
  assertDraft(draft);
  return draft;
};
const shape = (draft: PlanDraft) => draft.items.map(item => ({ type: item.type, start: item.start, end: item.end, reason: item.reason, ...(item.place ? { candidateId: item.place.id } : { title: item.title }) }));
const fakeResponse = (value: unknown) => new Response([
  'event: response.output_text.delta', 'data: ' + JSON.stringify({ delta: JSON.stringify(value) }), '',
  'event: response.completed', 'data: {"response":{"usage":{"input_tokens":120,"output_tokens":80}}}', '', '',
].join('\n'));
const adapter = () => new CpaAdapter(new ConfigService({ CPA_BASE_URL: 'https://example.test', CPA_API_KEY: 'synthetic-test-key', CPA_MODEL: 'gpt-6-luna' }));
const anchor = { dayIndex: 1, kind: 'activity', city: '杭州', title: '用户确认的下午安排', location: '用户确认的地点', start: '15:00', end: '16:00', bufferMinutes: 30 };
const anchoredProfile = () => answerProfile(ready(), 'constraints', JSON.stringify([anchor]));
const fixed = (): ModelScheduleItem => ({ type: 'attraction', anchorIndex: 0, start: '15:00', end: '16:00', reason: '保留你已确认的固定安排。' });

afterEach(() => vi.unstubAllGlobals());

describe('the complete model schedule is executed without local scheduling', () => {
  it('keeps the exact 20:30–21:15 visit and 21:15–22:25 free time, order and reasons', () => {
    const items = [activity('bar', '20:30', '21:15', '晚点逛酒馆，按你的想法留一段夜间停留。'), free('21:15', '22:25')];
    const value = payload(items), profile = ready();
    const before = structuredClone({ value, profile, candidates });
    const draft = draftFor(profile, value);
    expect(shape(draft)).toEqual(items);
    expect(draft.rationale).toBe(value.rationale);
    expect({ value, profile, candidates }).toEqual(before);
    expect(draft.notices.some(text => /营业时间.*尚未核实/.test(text))).toBe(true);
  });

  it.each([false, true])('preserves ordinary 11:47–13:12 timing with lateStart=%s and adds no meal', lateStart => {
    const items = [activity('museum', '11:47', '13:12', '给这次展馆停留留出85分钟。')];
    const draft = draftFor({ ...ready('杭州一天，看博物馆'), lateStart }, payload(items));
    expect(shape(draft)).toEqual(items);
    expect(draft.items).toHaveLength(1);
    expect(draft.items.some(item => item.type === 'dining')).toBe(false);
  });

  it('retains a valid bar-first night sequence instead of sorting by venue category', () => {
    const items = [activity('bar', '20:30', '21:15'), activity('museum', '21:15', '22:25', '保留你选择的夜间顺序，开放时间未核实。')];
    expect(shape(draftFor(ready(), payload(items)))).toEqual(items);
  });

  it('does not turn the model activity into lunch because the map category says catering', () => {
    const items = [activity('bar', '20:30', '21:15')];
    expect(shape(draftFor(ready(), payload(items)))).toEqual(items);
  });

  it('does not impose a locally invented 20:00 start or 23:30 end on vague late wording', () => {
    const earlyChoice = [activity('bar', '19:17', '19:53')];
    const lateChoice = [activity('bar', '23:37', '23:59')];
    expect(shape(draftFor(ready(), payload(earlyChoice)))).toEqual(earlyChoice);
    expect(shape(draftFor(ready(), payload(lateChoice)))).toEqual(lateChoice);
  });

  it('accepts the same verified venue in separate nonoverlapping model time slots', () => {
    const items = [activity('bar', '20:30', '21:15'), activity('bar', '21:15', '22:25', '按你的想法继续停留。')];
    expect(shape(draftFor(ready(), payload(items)))).toEqual(items);
  });

  it('retains model free and transport items without inventing a POI or extra node', () => {
    const items: ModelScheduleItem[] = [free('10:17', '11:03'), { type: 'transport', start: '11:03', end: '11:47', title: '按实际导航前往展馆', reason: '交通尚未核实，出发前确认导航。' }, activity('museum', '11:47', '13:12')];
    expect(shape(draftFor(ready('杭州一天，看博物馆'), payload(items)))).toEqual(items);
  });

  it('uses the model reason first sentence for missing free, dining and transport display titles', async () => {
    const items: ModelScheduleItem[] = [
      { type: 'free', start: '10:17', end: '11:03', reason: '留一段午前自由时间。按你的偏好临时决定怎么走。' },
      { type: 'dining', start: '12:13', end: '13:09', reason: '就近自选午餐！无需为了固定餐厅绕路。' },
      { type: 'transport', start: '20:17', end: '21:00', reason: '前往酒馆；交通尚未核实，出发前确认导航。' },
      activity('bar', '21:00', '22:30', '按你的想法安排晚点逛酒馆，营业未核实。'),
    ];
    const value = payload(items), before = structuredClone(value);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse(value)));
    const result = await adapter().plan(ready(), candidates, new AbortController().signal);
    const draft = buildDraft(ready(), candidates, result.selection);
    assertDraft(draft);
    expect(draft.items.map(item => item.title)).toEqual(['留一段午前自由时间', '就近自选午餐', '前往酒馆', bar.title]);
    expect(draft.items.map(({ type, start, end, reason }) => ({ type, start, end, reason })))
      .toEqual(items.map(({ type, start, end, reason }) => ({ type, start, end, reason })));
    expect(draft.items.slice(0, 3).every(item => item.place === undefined)).toBe(true);
    expect(value).toEqual(before);
  });

  it('bounds a reason-derived title while preserving the full reason and rejects an ungrounded attraction', () => {
    const reason = `${'自主选择这段休息时间'.repeat(12)}。完整理由仍然保留。`;
    const draft = draftFor(ready(), payload([{ type: 'free', start: '19:17', end: '20:03', reason }]));
    expect(draft.items[0].title).toBe(reason.split('。')[0].slice(0, 80));
    expect(draft.items[0].title).toHaveLength(80);
    expect(draft.items[0].reason).toBe(reason);
    expect(() => draftFor(ready(), payload([{ type: 'attraction', start: '19:17', end: '20:03', reason: '一个未检索到的景点。' }])))
      .toThrow('MODEL_PLACE_INVALID');
  });

  it('preserves each day independently rather than repeating a daily template', () => {
    const profile = ready('杭州两天，第二天想晚些活动', 2);
    const first = [activity('museum', '11:47', '13:12')], second = [activity('bar', '21:15', '22:25')];
    const draft = draftFor(profile, payload(first, second));
    expect(shape(draft)).toEqual([...first, ...second]);
    expect(draft.items.map(item => item.dayIndex)).toEqual([1, 2]);
  });
});

describe('user-confirmed anchors are validated without moving model items', () => {
  it('keeps the exact anchor, buffer gaps and late bar, without inserting more nodes', () => {
    const profile = anchoredProfile();
    const items = [activity('museum', '11:47', '13:12'), fixed(), activity('bar', '20:30', '21:15')];
    const draft = draftFor(profile, payload(items));
    expect(draft.items).toHaveLength(items.length);
    expect(draft.items[1]).toMatchObject({ type: 'attraction', start: '15:00', end: '16:00', title: anchor.title, location: anchor.location, locked: true, reason: fixed().reason });
    expect(draft.items[2]).toMatchObject({ start: '20:30', end: '21:15', place: bar, reason: items[2].reason });
  });

  it.each([
    { label: 'changed anchor time', items: [activity('museum', '11:47', '13:12'), { ...fixed(), start: '15:01' }] },
    { label: 'changed anchor type', items: [activity('museum', '11:47', '13:12'), { ...fixed(), type: 'dining' as const }] },
    { label: 'missing anchor', items: [activity('bar', '20:30', '21:15')] },
    { label: 'duplicate anchor', items: [fixed(), fixed()] },
    { label: 'before-anchor buffer invasion', items: [activity('museum', '13:50', '14:45'), fixed()] },
    { label: 'after-anchor buffer invasion', items: [fixed(), activity('bar', '16:15', '17:00')] },
  ])('rejects $label without repairing times or mutating inputs', ({ items }) => {
    const profile = anchoredProfile(), value = payload(items), before = structuredClone({ profile, value });
    expect(() => draftFor(profile, value)).toThrow();
    expect({ profile, value }).toEqual(before);
  });

  it('rejects a night visit after the confirmed 18:00 departure instead of moving it into the afternoon', () => {
    const departure = { ...anchor, kind: 'departure', title: '18点返程', location: '杭州东站', start: '18:00', end: '18:15', bufferMinutes: 60 };
    const profile = answerProfile(ready(), 'constraints', JSON.stringify([departure]));
    const value = payload([{ type: 'transport', anchorIndex: 0, start: '18:00', end: '18:15', reason: '保留你确认的返程。' }, activity('bar', '20:30', '21:15')]);
    const before = structuredClone(value);
    expect(() => draftFor(profile, value)).toThrow();
    expect(value).toEqual(before);
    expect(profile.anchors?.[0]).toMatchObject({ start: '18:00', end: '18:15' });
  });

  it('uses global zero-based anchor indexes across multiple days', () => {
    const profile = answerProfile(ready('杭州两天，保留每天固定安排', 2), 'constraints', JSON.stringify([anchor, { ...anchor, dayIndex: 2, title: '第二天固定安排' }]));
    const second = { ...fixed(), anchorIndex: 1 };
    const draft = draftFor(profile, payload([fixed()], [second]));
    expect(draft.items.map(item => ({ day: item.dayIndex, title: item.title, start: item.start, end: item.end, locked: item.locked }))).toEqual([
      { day: 1, title: anchor.title, start: '15:00', end: '16:00', locked: true },
      { day: 2, title: '第二天固定安排', start: '15:00', end: '16:00', locked: true },
    ]);
  });
});

describe('model output validation never silently falls back to local scheduling', () => {
  it.each([
    { label: 'unknown POI', items: [activity('invented', '20:30', '21:15')] },
    { label: 'invalid HH:mm', items: [activity('bar', '20:99', '21:15')] },
    { label: 'overlap', items: [activity('bar', '20:30', '21:15'), free('21:14', '22:25')] },
    { label: 'unordered times', items: [activity('bar', '20:30', '21:15'), activity('museum', '11:47', '13:12')] },
  ])('rejects $label instead of sorting, clamping or replacing the model schedule', ({ items }) => {
    expect(() => draftFor(ready(), payload(items))).toThrow();
  });

  it('rejects more than 40 total items', () => {
    const items = Array.from({ length: 41 }, (_, index) => free(`00:${String(index).padStart(2, '0')}`, `00:${String(index + 1).padStart(2, '0')}`));
    expect(() => draftFor(ready(), payload(items))).toThrow();
  });

  it('passes the latest raw supplement into a real adapter request and executes that complete response', async () => {
    const initial = ready('杭州一天，想看博物馆');
    const profile = answerProfile(initial, 'notes', `${initial.notes}\n补充：我希望晚点逛酒馆，白天的顺序也请你一起安排`);
    const items = [activity('museum', '11:47', '13:12'), activity('bar', '20:30', '21:15'), free('21:15', '22:25')];
    const fetchMock = vi.fn().mockResolvedValue(fakeResponse(payload(items)));
    vi.stubGlobal('fetch', fetchMock);
    const result = await adapter().plan(profile, candidates, new AbortController().signal);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(JSON.parse(body.input).profile.notes).toBe(profile.notes);
    expect(body.model).toBe('gpt-6-luna');
    expect(result.selection.days[0].items).toEqual(items);
    expect(shape(buildDraft(profile, candidates, result.selection))).toEqual(items);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keeps ID-only parsing compatibility while the real adapter rejects the missing schedule', async () => {
    const old = { days: [{ candidateIds: ['bar'] }], rationale: '旧版只选择了地点。' };
    expect(parseSelection(JSON.stringify(old), candidates, 1).days[0]).toEqual({ candidateIds: ['bar'] });
    const fetchMock = vi.fn().mockResolvedValue(fakeResponse(old));
    vi.stubGlobal('fetch', fetchMock);
    await expect(adapter().plan(ready(), candidates, new AbortController().signal)).rejects.toThrow('MODEL_SCHEDULE_MISSING');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('records missing model schedule as degraded fallback rather than a successful LLM plan', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(fakeResponse({ days: [{ candidateIds: ['bar'] }], rationale: '只有地点选择。' })));
    const jobUpdates: Array<Record<string, unknown>> = [], sessionUpdates: Array<Record<string, unknown>> = [];
    const delegates = {
      planningJob: { updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { jobUpdates.push(data); return { count: 1 }; }) },
      planningSession: { updateMany: vi.fn(async ({ data }: { data: Record<string, unknown> }) => { sessionUpdates.push(data); return { count: 1 }; }) },
    };
    const db = { ...delegates, $transaction: async (callback: (tx: typeof delegates) => Promise<unknown>) => callback(delegates) };
    const worker = new PlanningWorker(db as never, new ConfigService(), { search: vi.fn().mockResolvedValue(candidates) } as never, adapter(), {} as never);
    const job = { id: 'synthetic-job', userId: 'synthetic-owner', sessionId: 'synthetic-session', kind: 'generate', status: 'running', fence: 1, attempts: 0, input: ready(), inputVersion: 1, deadline: new Date(Date.now() + 60000) } as unknown as PlanningJob;
    await (worker as unknown as { run(value: PlanningJob): Promise<void> }).run(job);
    expect(jobUpdates.some(update => update.status === 'degraded' && update.errorCode === 'MODEL_SCHEDULE_MISSING')).toBe(true);
    expect(jobUpdates.some(update => update.status === 'succeeded')).toBe(false);
    const draft = sessionUpdates.find(update => update.draft)?.draft as PlanDraft;
    expect(draft).toBeDefined();
    expect(draft.planningMethod).toBe('fallback');
    expect(draft.quality).toBe('basic');
    expect(draft.notices.some(text => /完整|可用方案/.test(text))).toBe(true);
  });
});

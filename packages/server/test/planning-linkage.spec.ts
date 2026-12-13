import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanningCandidate, PlanningProfile } from '@huaixu/shared';
import { ConfigService } from '@nestjs/config';
import { CpaAdapter, parseSelection } from '../src/planning/cpa.adapter';
import { CandidateService, requestedPlaceKeywords } from '../src/planning/candidate.service';
import { answerProfile, hasUnresolvedPlaceAvoidance, initialProfile, mergeInterpretation } from '../src/planning/interview-policy';
import { assertDraft, buildDraft } from '../src/planning/scheduler';

const poi = (id: string, title: string, category = '旅游景点'): PlanningCandidate => ({ id, title, category, address: `杭州${title}`, city: '杭州', latitude: 30.25, longitude: 120.13, source: 'tencent_map', checkedAt: '2026-10-11T00:00:00Z' });
const places = [poi('lake', '西湖'), poi('temple', '灵隐寺'), poi('museum', '杭州博物馆'), poi('food', '当地餐厅', '美食:中餐馆')];
const ready = (text: string): PlanningProfile => ({ ...initialProfile(text), days: 1, destination: '杭州', datesDecided: true, constraintsReviewed: true });
afterEach(() => vi.unstubAllGlobals());

describe('answers are carried into factual model planning', () => {
  it('keeps actual model explanation and separate place reasons in the resulting draft', () => {
    const selection = parseSelection(JSON.stringify({ days: [{ candidateIds: ['lake', 'temple'], rationale: '围绕西湖与寺院安排同一天。', reasons: { lake: '你点名想看西湖，先留一段湖边停留。', temple: '你点名想去灵隐寺，接下来留出寺院参观时间。' } }], rationale: '你和妈妈同行且不想太累，因此今天只安排两个点，午后保留较长休息。' }), places, 1);
    const profile = ready('杭州一天，和妈妈一起，不想太累，想去西湖和灵隐寺');
    const draft = buildDraft(profile, places, selection);
    assertDraft(draft);
    expect(draft.rationale).toBe(selection.rationale);
    expect(draft.items.filter(item => item.place).map(item => item.reason)).toEqual([selection.days[0].reasons!.lake, selection.days[0].reasons!.temple]);
    expect(draft.preferenceSummary).toContain('和家人同行，多留休息');
    const rest = draft.items.find(item => item.title === '坐下来歇一会儿')!;
    expect(Date.parse(`2026-10-11T${rest.end}:00Z`) - Date.parse(`2026-10-11T${rest.start}:00Z`)).toBe(60 * 60_000);
  });

  it('makes food, culture, companions and start-time answers affect real plan items', () => {
    const food = buildDraft(ready('杭州一天，想吃美食'), places, { days: [{ candidateIds: ['food'], reasons: { food: '以当地味道作为这一天的主要体验。' } }], rationale: '围绕你选的美食体验安排。' });
    const cultureProfile = { ...ready('杭州一天，看博物馆，一个人，早起'), lateStart: false };
    const culture = buildDraft(cultureProfile, places, { days: [{ candidateIds: ['museum'] }], rationale: '给展馆留出时间。' });
    expect(food.items.find(item => item.place?.id === 'food')).toMatchObject({ type: 'dining', start: '11:30', end: '12:50' });
    expect(culture.items.find(item => item.place?.id === 'museum')).toMatchObject({ type: 'attraction', start: '09:00', end: '10:50' });
    expect(food.title).not.toBe(culture.title);
    assertDraft(food); assertDraft(culture);
  });

  it('does not present a basic fallback as a model explanation', () => {
    const draft = buildDraft(ready('杭州一天，想去西湖'), places, null);
    expect(draft.quality).toBe('basic');
    expect(draft.items.some(item => item.place)).toBe(false);
    expect(draft.rationale).toContain('暂时没能完成个性化规划');
    expect(draft.sources).toEqual(['本地基础节奏']);
  });

  it('rejects unsupported reason identifiers without breaking compatible ID-only model replies', () => {
    expect(() => parseSelection('{"days":[{"candidateIds":["lake"],"reasons":{"fake":"随便推荐"}}],"rationale":"安排"}', places, 1)).toThrow('MODEL_SCHEMA_INVALID');
    expect(() => parseSelection('{"days":[null],"rationale":"安排"}', places, 1)).toThrow('MODEL_SCHEMA_INVALID');
    expect(parseSelection('{"days":[{"candidateIds":["lake"]}],"rationale":"安排"}', places, 1).days[0]).toEqual({ candidateIds: ['lake'] });
  });

  it('uses the requested model for interpretation and planning and sends the complete current preference context', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: '{"fields":{"mood":{"value":"food","quote":"美食"}}}' } }] }) }).mockResolvedValueOnce({ ok: true, json: async () => ({ choices: [{ message: { content: '{"days":[{"items":[{"type":"dining","start":"12:10","end":"13:25","candidateId":"food","reason":"回应你想吃美食的偏好。"}],"reasons":{"food":"回应你想吃美食的偏好。"}}],"rationale":"按你的回答安排美食体验。"}' } }], usage: { prompt_tokens: 120, completion_tokens: 80 } }) });
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new CpaAdapter(new ConfigService({ CPA_BASE_URL: 'https://example.test', CPA_API_KEY: 'synthetic-test-key' }));
    const profile = { ...ready('杭州一天，美食，不去西湖'), transport: 'drive' as const, companions: 'family' as const, lateStart: false };
    await adapter.interpret(profile, new AbortController().signal);
    const planned = await adapter.plan(profile, places, new AbortController().signal);
    const bodies = fetchMock.mock.calls.map(call => JSON.parse(call[1].body));
    expect(bodies.map(body => body.model)).toEqual(['gpt-6-luna', 'gpt-6-luna']);
    const input = JSON.parse(bodies[1].messages[1].content);
    expect(input.profile).toMatchObject({ mood: 'food', transport: 'drive', companions: 'family', lateStart: false, notes: profile.notes });
    expect(input.candidates.some((item: { id: string }) => item.id === 'food')).toBe(true);
    expect(input.profile.avoidPlaces).toEqual(['西湖']);
    expect(input.candidates.some((item: { id: string }) => item.id === 'lake')).toBe(false);
    expect(planned.selection.days[0].reasons?.food).toContain('美食');
    expect(planned.model).toBe('gpt-6-luna');
  });
});

describe('the latest idea can revise an earlier answer', () => {
  it('removes stale inferred preferences and preserves direct answers unless they are explicitly corrected', () => {
    const initial = answerProfile(initialProfile('杭州两天，带妈妈，吃美食，自驾'), 'duration', '2');
    const revised = answerProfile(initial, 'notes', '上海，看博物馆，一个人');
    expect(revised).toMatchObject({ destination: '上海', days: 2, mood: 'culture', companions: 'solo', transport: 'public' });
    expect(revised.origins?.duration?.confirmed).toBe(true);
    expect(revised.origins?.transport).toBeUndefined();
  });

  it('accepts explicit destination and duration corrections made later in free text', () => {
    const initial = answerProfile(answerProfile(initialProfile('杭州两天'), 'destination', '杭州'), 'duration', '2');
    const revised = answerProfile(initial, 'notes', '目的地改成成都，时间改为一天，想看博物馆');
    expect(revised).toMatchObject({ destination: '成都', days: 1, mood: 'culture', constraintsReviewed: false });
  });

  it('lets quoted model corrections replace old answers while incidental or unquoted text cannot', () => {
    const initial = answerProfile(answerProfile(initialProfile('这次改去成都，杭州是原来的想法'), 'destination', '杭州'), 'duration', '2');
    const revised = mergeInterpretation(initial, JSON.stringify({ fields: { destination: { value: '成都', quote: '这次改去成都' }, duration: { value: 1, quote: '用户没有说过一天' } } }));
    expect(revised.destination).toBe('成都'); expect(revised.days).toBe(2);
    const incidental = answerProfile(initialProfile('朋友推荐成都'), 'destination', '杭州');
    expect(mergeInterpretation(incidental, '{"fields":{"destination":{"value":"成都","quote":"成都"}}}').destination).toBe('杭州');
  });

  it('keeps an explicit ISO departure date and understands not wanting to get up early', () => {
    expect(initialProfile('杭州一天，2026-10-20出发，不早起')).toMatchObject({ startDate: '2026-10-20', datesDecided: true, lateStart: true });
    expect(initialProfile('杭州一天，2026-02-30出发').startDate).toBeNull();
  });
});

describe('the candidate pool follows answers rather than a fixed scenic template', () => {
  it('searches named places and food and retains multiple themes within the candidate limit', async () => {
    const keywords: string[] = [];
    let active = 0; let peak = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      active++; peak = Math.max(peak, active);
      const keyword = new URL(url).searchParams.get('keyword')!; keywords.push(keyword);
      await Promise.resolve(); active--;
      const source = keyword === '西湖' ? places[0] : keyword === '灵隐寺' ? places[1] : /美食|餐厅/.test(keyword) ? places[3] : places[2];
      return { ok: true, json: async () => ({ status: 0, data: [{ id: source.id, title: source.title, category: source.category, address: source.address, location: { lat: source.latitude, lng: source.longitude }, ad_info: { city: '杭州市' } }, { id: 'wrong-city', title: '异地地点', location: { lat: 30, lng: 120 }, ad_info: { city: '苏州市' } }, { id: 'wrong-coordinate', title: '错误坐标', location: { lat: 300, lng: 120 }, ad_info: { city: '杭州市' } }] }) };
    }));
    const cache = { key: (_provider: string, _type: string, value: unknown) => JSON.stringify(value), get: vi.fn(async () => null), put: vi.fn(async () => undefined) };
    const service = new CandidateService(new ConfigService({ TENCENT_MAP_KEY: 'synthetic-test-key' }), cache as never);
    const results = await service.search(ready('杭州一天，想去西湖和灵隐寺，吃美食'), new AbortController().signal);
    expect(keywords).toEqual(expect.arrayContaining(['西湖', '灵隐寺', '美食街', '特色餐厅']));
    expect(results.map(item => item.id)).toEqual(['lake', 'temple', 'food', 'museum']);
    expect(peak).toBeLessThanOrEqual(3);
  });

  it('recognizes common place shorthand without searching rejected places or general preferences', () => {
    expect(requestedPlaceKeywords('杭州两天，西湖和灵隐寺，带妈妈', '杭州')).toEqual(['西湖', '灵隐寺']);
    expect(requestedPlaceKeywords('我想去西湖，灵隐寺', '杭州')).toEqual(['西湖', '灵隐寺']);
    expect(requestedPlaceKeywords('不想去灵隐寺，不要西湖，想去杭州，好好吃美食', '杭州')).toEqual([]);
  });

  it('recognizes exact supplement payloads produced by the planning client', () => {
    expect(requestedPlaceKeywords('杭州两天，不赶路\n补充：想去灵隐寺', '杭州')).toEqual(['灵隐寺']);
    expect(requestedPlaceKeywords('杭州两天，不赶路\n补充：我想去灵隐寺', '杭州')).toEqual(['灵隐寺']);
    expect(requestedPlaceKeywords('杭州两天，不赶路\n补充：灵隐寺', '杭州')).toEqual(['灵隐寺']);
    expect(requestedPlaceKeywords('杭州两天\n补充：不要去灵隐寺', '杭州')).toEqual([]);
    expect(requestedPlaceKeywords('北京两天，想去颐和园', '北京')).toEqual(['颐和园']);
    expect(requestedPlaceKeywords('长沙两天，想去文和友', '长沙')).toEqual(['文和友']);
    expect(requestedPlaceKeywords('杭州两天，想去西湖和灵隐寺\n补充：想去浙江省博物馆', '杭州')).toEqual(['浙江省博物馆', '西湖']);
  });

  it('fetches nightlife facts from the original supplement and retains them in the bounded pool', async () => {
    const keywords: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const keyword = new URL(url).searchParams.get('keyword')!; keywords.push(keyword);
      return { ok: true, json: async () => ({ status: 0, data: Array.from({ length: 20 }, (_, index) => ({
        id: `${keyword}-${index}`, title: `${keyword}测试${index}`, address: '杭州', category: keyword,
        location: { lat: 30.25, lng: 120.13 }, ad_info: { city: '杭州市' },
      })) }) };
    }));
    const cache = { key: (_provider: string, _type: string, value: unknown) => JSON.stringify(value), get: vi.fn(async () => null), put: vi.fn(async () => undefined) };
    const service = new CandidateService(new ConfigService({ TENCENT_MAP_KEY: 'synthetic-test-key' }), cache as never);
    const profile = ready('杭州一天，想看西湖\n补充：我希望晚点逛酒馆');
    const results = await service.search(profile, new AbortController().signal);
    expect(keywords).toEqual(expect.arrayContaining(['酒馆', '酒吧', '西湖']));
    expect(results).toHaveLength(30);
    expect(results.some(item => item.category === '酒馆')).toBe(true);
    expect(results.some(item => item.category === '酒吧')).toBe(true);
    expect(profile).not.toHaveProperty('activityTimePreferences');

    keywords.length = 0;
    await service.search(ready('杭州一天，不想逛酒馆'), new AbortController().signal);
    expect(keywords).not.toContain('酒馆'); expect(keywords).not.toContain('酒吧');
  });
});

describe('explicit avoided places are respected without claiming unsupported constraints are solved', () => {
  it('extracts each concrete negative clause and removes old exclusions when the idea is replaced', () => {
    const profile = initialProfile('杭州一天，不能去西湖，也不去灵隐寺');
    expect(profile.avoidPlaces).toEqual(['西湖', '灵隐寺']);
    expect(hasUnresolvedPlaceAvoidance(profile)).toBe(false);
    expect(answerProfile(profile, 'notes', '杭州一天，想看博物馆').avoidPlaces).toEqual([]);
    for (const connective of ['还有', '或', '或者', '和']) {
      const joined = initialProfile(`杭州一天，不去西湖${connective}不去灵隐寺`);
      expect(joined.avoidPlaces).toEqual(['西湖', '灵隐寺']);
      expect(hasUnresolvedPlaceAvoidance(joined)).toBe(false);
    }
    expect(initialProfile('北京一天，不去颐和园').avoidPlaces).toEqual(['颐和园']);
    expect(initialProfile('长沙一天，不去文和友').avoidPlaces).toEqual(['文和友']);
    const compound = initialProfile('北京一天，不去颐和园和故宫');
    expect(compound.avoidPlaces).toEqual(['颐和园', '故宫']);
    expect(hasUnresolvedPlaceAvoidance(compound)).toBe(false);
  });

  it('keeps fuzzy, uncovered, double-negative and contradictory restrictions unresolved', () => {
    for (const notes of ['不去那么远的地方', '不去西湖以外的地方', '不能不去西湖', '不是不去西湖', '不去西湖了现在又想去', '不去西湖，还是想去西湖', '不去高海拔', '不去博物馆']) {
      expect(hasUnresolvedPlaceAvoidance({ ...ready(`杭州一天，${notes}`), avoidPlaces: ['西湖', '那么远的地方', '高海拔', '博物馆'] })).toBe(true);
    }
    expect(hasUnresolvedPlaceAvoidance({ ...ready('杭州一天，不去西湖'), avoidPlaces: ['灵隐寺'] })).toBe(true);
    expect(hasUnresolvedPlaceAvoidance({ ...ready('杭州一天，不去西湖，也不去灵隐寺'), avoidPlaces: ['西湖'] })).toBe(true);
  });

  it('requires literal negative evidence for model-provided exclusions', () => {
    const profile = { ...ready('杭州一天，不去三潭印月和曲院风荷'), avoidPlaces: [] };
    const accepted = mergeInterpretation(profile, '{"fields":{"avoidPlaces":{"value":["三潭印月","曲院风荷"],"quote":"不去三潭印月和曲院风荷"}}}');
    expect(accepted.avoidPlaces).toEqual(['三潭印月', '曲院风荷']);
    expect(hasUnresolvedPlaceAvoidance(accepted)).toBe(false);
    const positive = { ...ready('杭州一天，想去西湖'), avoidPlaces: [] };
    expect(mergeInterpretation(positive, '{"fields":{"avoidPlaces":{"value":["西湖"],"quote":"想去西湖"}}}').avoidPlaces).toEqual([]);
    expect(mergeInterpretation(profile, '{"fields":{"avoidPlaces":{"value":["西湖"],"quote":"不去三潭印月和曲院风荷"}}}').avoidPlaces).toEqual([]);
  });

  it('filters fresh and cached candidates per user without contaminating the shared map cache', async () => {
    const cache = { key: (_provider: string, _type: string, value: unknown) => JSON.stringify(value), get: vi.fn(async () => places), put: vi.fn() };
    const service = new CandidateService(new ConfigService({ TENCENT_MAP_KEY: 'synthetic-test-key' }), cache as never);
    const avoiding = ready('杭州一天，不去西湖');
    const filtered = await service.search(avoiding, new AbortController().signal);
    expect(filtered.some(item => item.id === 'lake')).toBe(false);
    expect((await service.search(ready('杭州一天'), new AbortController().signal)).some(item => item.id === 'lake')).toBe(true);
    cache.get.mockResolvedValue(null as never);
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ status: 0, data: places.map(item => ({ id: item.id, title: item.title, address: item.address, category: item.category, ad_info: { city: '杭州市' }, location: { lat: item.latitude, lng: item.longitude } })) }) })));
    expect((await service.search(avoiding, new AbortController().signal)).some(item => item.id === 'lake')).toBe(false);
    expect(cache.put.mock.calls.some(call => call[0].payload.some((item: PlanningCandidate) => item.id === 'lake'))).toBe(true);
  });

  it('rejects a model selecting an avoided place and explains the precise supported boundary', () => {
    const profile = ready('杭州一天，不去西湖');
    expect(() => parseSelection('{"days":[{"candidateIds":["lake"]}],"rationale":"安排"}', places, 1, profile)).toThrow('MODEL_AVOIDED_PLACE');
    expect(() => buildDraft(profile, places, { days: [{ candidateIds: ['lake'] }], rationale: '安排' })).toThrow('MODEL_AVOIDED_PLACE');
    const draft = buildDraft(profile, places, { days: [{ candidateIds: ['museum'] }], rationale: '排除西湖后安排展馆。' });
    expect(draft.preferenceSummary).toContain('推荐地点避开：西湖');
    expect(draft.notices.some(notice => notice.includes('交通途经路线尚未核实'))).toBe(true);
    assertDraft(draft);
  });
});

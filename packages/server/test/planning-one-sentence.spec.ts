import { buildCoreInsight, type PlanDraft, type PlanningAnchor, type PlanningCandidate, type TripSnapshot } from '@huaixu/shared';
import { describe, expect, it } from 'vitest';
import { parseSelection } from '../src/planning/cpa.adapter';
import { answerProfile, initialProfile, mergeInterpretation, nextQuestion } from '../src/planning/interview-policy';
import { materializeDraft } from '../src/planning/materialize';
import { assertDraft, buildDraft } from '../src/planning/scheduler';

const prompt = '杭州两天，和妈妈慢慢逛，不想早起赶路，第二天下午五点高铁返程';
const departure = { dayIndex: 2, kind: 'departure', start: '17:00', end: '18:00', bufferMinutes: 90, locked: true };
const lake: PlanningCandidate = {
  id: 'lake', title: '西湖', city: '杭州', category: '景区', address: '杭州西湖区', latitude: 30.25, longitude: 120.13,
  source: 'tencent_map', checkedAt: '2026-12-01T00:00:00Z',
};
const food = { ...lake, id: 'food', title: '湖滨美食街', category: '餐饮', longitude: 120.16 };
const places = [lake, food];

function verifyAdopted(draft: PlanDraft, anchors?: PlanningAnchor[]) {
  assertDraft(draft);
  const startDate = '2026-12-20';
  const nodes = materializeDraft(draft, startDate, anchors).map((item, index) => ({
    ...item, id: String(index), tripId: 'trip', startTime: item.startTime.toISOString(), endTime: item.endTime.toISOString(),
    createdAt: lake.checkedAt, updatedAt: lake.checkedAt,
  }));
  const snapshot: TripSnapshot = { tripId: 'trip', revision: 1, startDate, endDate: '2026-12-21', timeZone: draft.timeZone, nodes, metadata: { preferredTransport: 'public', pace: 'relaxed' } };
  const insight = buildCoreInsight(snapshot, { snapshotId: 's', inputHash: 'h', generatedAt: lake.checkedAt, engineVersion: 'test' });
  expect(insight.analysis.risks.filter(risk => ['time_overlap', 'insufficient_commute'].includes(risk.type))).toEqual([]);
  expect(insight.pitfalls?.filter(pitfall => ['missed_deadline', 'missing_buffer', 'insufficient_commute'].includes(pitfall.category))).toEqual([]);
  return nodes;
}

describe('one-sentence planning', () => {
  it.each(['不想早起', '不想早起赶路', '晚点出门', '不要太早', 'sleep in', 'no early start'])('keeps %s even when the model misreads it', text => {
    const profile = initialProfile(text);
    const result = mergeInterpretation(profile, JSON.stringify({ fields: { lateStart: { value: false, quote: text.includes('早起') ? '早起' : text } } }));
    expect(result.lateStart).toBe(true);
    expect(result.origins?.lateStart?.quote).toBe(text);
    expect(answerProfile(result, 'lateStart', 'false').lateStart).toBe(false);
    expect(initialProfile('我想早起看日出').lateStart).toBe(false);
  });

  it.each([prompt, '杭州 2 days, sleep in, Day 2 17:00 high-speed train', '杭州 2 days no early start Day 2 17:00 high-speed train'])('persists the locked departure from %s through questionnaire and fallback', text => {
    let profile = initialProfile(text);
    expect(profile.anchors).toMatchObject([departure]);
    profile = answerProfile(answerProfile(profile, 'dates', 'undecided'), 'mood', 'slow');
    expect(nextQuestion(profile)).toBeNull();
    expect(profile.anchors?.[0].location).not.toContain('杭州东');
    const draft = buildDraft(profile, [], null);
    const nodes = verifyAdopted(draft, profile.anchors);
    expect(draft.items.filter(item => item.dayIndex === 2 && !item.locked).every(item => item.end <= '15:30')).toBe(true);
    expect(draft.items.find(item => item.dayIndex === 2 && item.type === 'dining')?.start).toBe('12:00');
    expect(draft.items.find(item => item.title === '高铁返程')).toMatchObject({ dayIndex: 2, start: '17:00', end: '18:00', locked: true });
    expect(nodes.find(node => node.title === '高铁返程')?.metadata.locked).toBe(true);
  });

  it('does not infer a day from weekdays, trust invented departures, or revive deleted constraints', () => {
    for (const text of ['周日下午五点高铁返程', '第三天下午五点高铁返程', '第二天17:00高铁抵达', '第二天25:00高铁返程', '第二天17:00去高铁站附近吃饭']) {
      expect(initialProfile('杭州两天，' + text).anchors).toBeUndefined();
    }
    expect(answerProfile(initialProfile(prompt), 'notes', '杭州两天慢游').anchors).toBeUndefined();
    expect(answerProfile(initialProfile(prompt), 'notes', prompt + '\n补充：取消第二天高铁返程').anchors).toBeUndefined();
    const quote = '第二天，17:00高铁返程';
    const profile = initialProfile('杭州两天，' + quote);
    const interpret = (start: string) => JSON.stringify({ fields: { anchors: { quote, value: [{ ...departure, start, location: '编造的车站' }] } } });
    expect(mergeInterpretation(profile, interpret('16:00')).anchors).toBeUndefined();
    const merged = mergeInterpretation(profile, interpret('17:00'));
    expect(answerProfile(merged, 'dates', 'undecided').anchors).toMatchObject([{ ...departure, location: '车站待确认' }]);
    expect(mergeInterpretation(answerProfile(profile, 'constraints', '[]'), interpret('17:00')).anchors).toEqual([]);
  });

  it('repairs a rushed model lunch, protects rest and train time, and counts explicit transport once', () => {
    const profile = initialProfile(prompt);
    const selection = parseSelection(JSON.stringify({ rationale: '留足休息', days: [
      { items: [
        { type: 'attraction', candidateId: 'lake', start: '09:00', end: '11:00', reason: '湖边散步' },
        { type: 'dining', title: '湖边午餐', start: '11:00', end: '12:00', reason: '就近吃饭' },
        { type: 'free', title: '小憩', start: '12:00', end: '12:30', reason: '给妈妈留出休息时间' },
        { type: 'attraction', candidateId: 'lake', start: '12:30', end: '13:30', reason: '继续游览' },
      ] },
      { items: [
        { type: 'attraction', candidateId: 'lake', start: '10:00', end: '11:00', reason: '散步' },
        { type: 'transport', title: '步行去吃饭', start: '11:00', end: '11:30', reason: '转场' },
        { type: 'dining', candidateId: 'food', start: '11:30', end: '12:30', reason: '美食街用餐' },
        { type: 'transport', anchorIndex: 0, start: '17:00', end: '18:00', reason: '按计划返程' },
      ] },
    ] }), places, 2, profile, true);
    const draft = buildDraft(profile, places, selection);
    expect(draft.items.map(item => item.start)).toEqual(['10:00', '12:30', '13:30', '14:30', '10:00', '11:00', '11:30', '17:00']);
    const nodes = verifyAdopted(draft, profile.anchors);
    expect(nodes[1].metadata.flexibleMeal).toBe(true);
    expect(nodes[5].metadata.kind).toBe('commute');
    expect(nodes[6].metadata.placeId).toBe('food');
    expect(nodes[7].metadata).toMatchObject({ locked: true, anchorKind: 'departure', bufferMinutes: 90 });
  });

  it('leaves time before the local scheduler’s generic meal and honors known travel durations in a model schedule', () => {
    const profile = initialProfile('杭州一天慢游');
    const local = buildDraft(profile, places, { rationale: '湖边散步', days: [{ candidateIds: ['lake'] }] });
    expect(local.items.find(item => item.type === 'dining')?.start).toBe('12:30');
    verifyAdopted(local);
    const model = buildDraft(profile, places, { rationale: '散步和当地美食', days: [{ candidateIds: ['lake', 'food'], items: [
      { type: 'attraction', candidateId: 'lake', start: '10:00', end: '11:30', reason: '散步' },
      { type: 'dining', candidateId: 'food', start: '11:30', end: '12:30', reason: '午饭' },
    ] }] }, [{ fromNodeId: 'lake', toNodeId: 'food', source: 'tencent_map', confidence: 'high', durationMinutes: 43 }]);
    expect(model.items[1].start).toBe('12:30');
    verifyAdopted(model);
  });

  it('uses a nearby verified dining candidate for a flexible meal without claiming a reservation', () => {
    const nearby = { ...food, longitude: 120.133 };
    const profile = initialProfile('杭州一天慢游');
    const draft = buildDraft(profile, [lake, nearby], { rationale: '就近用餐', days: [{ candidateIds: ['lake'] }] });
    expect(draft.items.find(item => item.type === 'dining')).toMatchObject({ title: nearby.title, place: nearby });
    const meal = verifyAdopted(draft).find(node => node.title === nearby.title);
    expect(meal?.metadata).toMatchObject({ source: 'tencent_map', placeId: nearby.id, locked: false });
  });
});

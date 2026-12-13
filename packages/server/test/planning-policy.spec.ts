import { describe, expect, it } from 'vitest';
import { answerProfile, initialProfile, mergeInterpretation, nextQuestion } from '../src/planning/interview-policy';
import { assertDraft, buildDraft } from '../src/planning/scheduler';
import { parseSelection } from '../src/planning/cpa.adapter';
import type { PlanningCandidate } from '@huaixu/shared';

describe('short, factual planning flow', () => {
  it('accepts quoted model interpretation but never overwrites explicit answers or invents relative dates', () => {
    const profile = answerProfile(initialProfile('想去杭州，下周末出发，朋友一起'), 'companions', 'family');
    const merged = mergeInterpretation(profile, JSON.stringify({ fields: { companions: { value: 'friends', quote: '朋友一起' }, dates: { value: '2026-10-10', quote: '下周末' }, mood: { value: 'culture', quote: '用户没有说过的内容' }, destination: { value: '杭州', quote: '杭州' } } }));
    expect(merged.companions).toBe('family'); expect(merged.startDate).toBeNull(); expect(merged.mood).toBeNull();
    expect(merged.origins?.destination).toMatchObject({ origin: 'inferred', confirmed: false });
  });
  it('only asks for missing information and does not invent departure dates', () => {
    let profile = initialProfile('想去杭州两天，不想太累');
    expect(profile.destination).toBe('杭州'); expect(profile.days).toBe(2);
    expect(nextQuestion(profile)?.id).toBe('dates');
    profile = answerProfile(profile, 'dates', 'undecided');
    expect(nextQuestion(profile)?.id).toBe('constraints');
    profile = answerProfile(profile, 'constraints', '[]');
    expect(nextQuestion(profile)).toBeNull(); expect(profile.startDate).toBeNull();
    const draft = buildDraft(profile, [], null);
    assertDraft(draft);
    expect(draft.quality).toBe('basic');
    expect(draft.items.every(item => !item.place)).toBe(true);
  });
  it('rejects invalid calendar dates and unsupported duration', () => {
    expect(() => answerProfile(initialProfile(), 'dates', '2026-02-30')).toThrow();
    expect(() => answerProfile(initialProfile(), 'duration', '30')).toThrow();
  });
  it('never accepts invented or duplicate POI identifiers from a model', () => {
    const candidates = [{ id: 'real' }] as PlanningCandidate[];
    expect(() => parseSelection('{"days":[{"candidateIds":["fake"]}],"rationale":"fine"}', candidates, 1)).toThrow('MODEL_PLACE_INVALID');
    expect(() => parseSelection('{"days":[{"candidateIds":["real","real"]}],"rationale":"fine"}', candidates, 1)).toThrow();
  });
  it('rejects overlapping schedules', () => {
    const profile = answerProfile(answerProfile(initialProfile('杭州一天'), 'dates', 'undecided'), 'mood', 'slow');
    const draft = buildDraft(profile, [], null);
    draft.items[1].start = '09:00';
    expect(() => assertDraft(draft)).toThrow('PLAN_TIME_CONFLICT');
  });
});

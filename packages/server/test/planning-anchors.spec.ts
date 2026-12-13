import { describe, it, expect } from 'vitest';
import { initialProfile, answerProfile, nextQuestion } from '../src/planning/interview-policy';
import { buildDraft, assertDraft } from '../src/planning/scheduler';
import { materializeDraft } from '../src/planning/materialize';

const profile = { ...initialProfile('杭州两天，带妈妈，不想太累，周日下午五点返程'), datesDecided: true };
const fixed = { dayIndex: 2, kind: 'departure', title: '杭州东站返程车', location: '杭州东站', city: '杭州', start: '17:00', end: '17:15', bufferMinutes: 90 };
describe('confirmed fixed arrangements', () => {
  it('asks instead of guessing a relative date or return station', () => {
    expect(profile.startDate).toBeNull(); expect(nextQuestion(profile)?.id).toBe('constraints');
  });
  it('retains the return window, buffers it and creates locked real nodes', () => {
    const confirmed = answerProfile(profile, 'constraints', JSON.stringify([fixed]));
    const draft = buildDraft(confirmed, [], null); assertDraft(draft);
    expect(draft.items.find(i => i.title === fixed.title)).toMatchObject({ start: '17:00', end: '17:15', locked: true, location: fixed.location });
    expect(draft.items.filter(i => i.dayIndex === 2 && !i.locked).every(i => i.end <= '15:30')).toBe(true);
    expect(materializeDraft(draft, '2026-10-01').find(i => i.title === fixed.title)).toMatchObject({ location: fixed.location, metadata: { locked: true } });
  });
  it('rejects overlap, an out-of-range day and a station in a different city', () => {
    for (const anchors of [[fixed, fixed], [{ ...fixed, dayIndex: 3 }], [{ ...fixed, city: '苏州' }]]) expect(() => answerProfile(profile, 'constraints', JSON.stringify(anchors))).toThrow();
  });
  it('requires reconfirmation after destination, duration or date changes', () => {
    const confirmed = answerProfile(profile, 'constraints', JSON.stringify([fixed]));
    expect(answerProfile(confirmed, 'destination', '苏州').constraintsReviewed).toBe(false);
    expect(answerProfile(confirmed, 'duration', '1').constraintsReviewed).toBe(false);
    expect(answerProfile(confirmed, 'dates', '2026-10-01').constraintsReviewed).toBe(false);
  });
});

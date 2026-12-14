import { describe, expect, it } from 'vitest';
import { applyOptimizeOps, SUPPORTED_LOCALES, verifyScheduleCandidate } from '@huaixu/shared';
import { getDemoSummaries, getRecordedDemo } from './demo-bundle';
import recordings from './demo-recordings.json';

// The original scores are part of the dated recording. Fix-1 changed the six weighted
// checks, so lock down both scores and still require exact agreement on all other facts.
const scores = {
  'hangzhou-2d-messy': { recorded: [10, 92], current: [46, 85] },
  'chengdu-1d-foodie': { recorded: [0, 90], current: [67, 80] },
  'beijing-2d-family': { recorded: [0, 93], current: [43, 88] },
};

describe('recorded demos', () => {
  it.each(getDemoSummaries('zh-CN'))('can replay and independently verify $slug offline', ({ slug, nodeCount }) => {
    const { trip, optimization } = getRecordedDemo(slug, 'zh-CN');
    const { beforeSnapshot, afterSnapshot, appliedOps, proof } = optimization;
    expect(trip.nodes).toHaveLength(nodeCount);
    expect(beforeSnapshot.nodes).toEqual(trip.nodes);
    expect(optimization.progress.at(-1)?.stage).toBe('done');
    expect(optimization.progress).toContainEqual(expect.objectContaining({ stage: 'ai_refining', skipped: true }));
    const { facts } = recordings[slug];
    const replay = applyOptimizeOps(beforeSnapshot, appliedOps, facts);
    expect(replay).toEqual(afterSnapshot);
    const verification = verifyScheduleCandidate(beforeSnapshot, replay, facts, 'solver');
    expect(verification.hardViolations).toEqual([]);
    const { recorded: [from, to], current: [scoreBefore, scoreAfter] } = scores[slug];
    expect(proof).toMatchObject({ scoreBefore: from, scoreAfter: to, scoreDelta: to - from });
    expect(verification.proof).toEqual({ ...proof, scoreBefore, scoreAfter, scoreDelta: scoreAfter - scoreBefore });
    expect(verification.proof.scoreDelta).toBeGreaterThan(0);
  });

  it.each(SUPPORTED_LOCALES)('returns independent copies and localized proof text for %s', locale => {
    const list = getDemoSummaries(locale);
    expect(list.map(item => item.slug)).toEqual(['hangzhou-2d-messy', 'chengdu-1d-foodie', 'beijing-2d-family']);
    for (const { slug, title } of list) {
      const { trip, optimization } = getRecordedDemo(slug, locale);
      expect(trip.title).toBe(title);
      expect(optimization.locale).toBe(locale);
      expect(optimization.verifiedReasons[0]).toContain({ en: 'Comfort score', 'zh-CN': '舒适度', 'zh-TW': '舒適度' }[locale]);
      trip.nodes.length = 0;
      expect(optimization.beforeSnapshot.nodes.length).toBeGreaterThan(0);
      expect(getRecordedDemo(slug, locale).trip.nodes.length).toBeGreaterThan(0);
    }
  });
});

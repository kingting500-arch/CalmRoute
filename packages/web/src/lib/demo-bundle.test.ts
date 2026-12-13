import { describe, expect, it } from 'vitest';
import { applyOptimizeOps, SUPPORTED_LOCALES, verifyScheduleCandidate } from '@huaixu/shared';
import { getDemoSummaries, getRecordedDemo } from './demo-bundle';
import recordings from './demo-recordings.json';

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
    expect(verification.proof).toEqual(proof);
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

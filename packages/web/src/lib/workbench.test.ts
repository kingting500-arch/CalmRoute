import { expect, it } from 'vitest';
import { buildCoreInsight, evaluateSchedule, weightedComfortScore, type ComfortBars } from '@huaixu/shared';
import { getRecordedDemo } from './demo-bundle';
import { diagnose } from './workbench';

it('uses the six server checks for the matching trip revision and the shared evaluator offline', () => {
  const { trip, optimization } = getRecordedDemo('hangzhou-2d-messy', 'zh-CN');
  const imported = { ...trip, origin: 'import' as const };
  const insight = buildCoreInsight(optimization.beforeSnapshot, {
    snapshotId: 'test', generatedAt: trip.createdAt, engineVersion: 'v2', inputHash: 'test',
  });
  const bars: ComfortBars = [100, 30, 90, 70, null, 80];
  const score = weightedComfortScore(bars);
  insight.comfort = { ...insight.comfort, bars, score };
  expect(diagnose(imported, insight)).toMatchObject({ bars, score });
  const local = evaluateSchedule(optimization.beforeSnapshot);
  expect(diagnose(imported, { ...insight, tripRevision: 0 })).toMatchObject({ bars: local.bars, score: local.score });
  expect(diagnose({ ...imported, nodes: [] }).score).toBeNull();
});

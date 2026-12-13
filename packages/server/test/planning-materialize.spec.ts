import { describe, expect, it } from 'vitest';
import { NodeType } from '@huaixu/shared';
import type { TripNode } from '@prisma/client';
import { initialProfile } from '../src/planning/interview-policy';
import { buildDraft, assertDraft } from '../src/planning/scheduler';
import { materializeDraft } from '../src/planning/materialize';
import { proposeChanges } from '../src/planning/adjustment.service';

describe('planning adoption and protected adjustments', () => {
  it('materializes the existing enum and exact local calendar contract', () => {
    const draft = buildDraft(initialProfile('杭州两天慢游'), [], null);
    const nodes = materializeDraft(draft, '2026-09-30');
    expect(nodes.every(node => Object.values(NodeType).includes(node.type))).toBe(true);
    expect(nodes[0].startTime.toISOString()).toBe('2026-09-30T02:00:00.000Z');
    expect(nodes[nodes.length - 1].endTime.toISOString().slice(0, 10)).toBe('2026-10-01');
    expect(nodes.every(node => node.metadata.executionStatus === 'pending')).toBe(true);
  });
  it('does not interpret thirteen days as three, and remembers family and driving', () => {
    expect(initialProfile('杭州十三天').days).toBeNull();
    expect(initialProfile('杭州13天').days).toBeNull();
    expect(initialProfile('带妈妈开车去杭州两天')).toMatchObject({ days: 2, companions: 'family', transport: 'drive' });
  });
  it('rejects invalid relative days and clock minutes before creating a trip', () => {
    const draft = buildDraft(initialProfile('杭州两天'), [], null);
    draft.items[0].dayIndex = 4;
    expect(() => assertDraft(draft)).toThrow('PLAN_ITEM_INVALID');
    draft.items[0].dayIndex = 1; draft.items[0].start = '10:99';
    expect(() => assertDraft(draft)).toThrow('PLAN_TIME_CONFLICT');
  });
  it('relaxes only mutable attractions using the existing free-time type', () => {
    const nodes = [0, 1, 2].map(index => ({ id: String(index), type: NodeType.ATTRACTION, title: `地点 ${index}`, location: '', latitude: null, longitude: null, notes: '', startTime: new Date(`2026-09-30T${10 + index * 2}:00:00+08:00`), endTime: new Date(`2026-09-30T${11 + index * 2}:00:00+08:00`), metadata: index === 2 ? { locked: true } : {} })) as TripNode[];
    const changes = proposeChanges(nodes, 'relax', 'Asia/Shanghai');
    expect(changes.map(change => change.nodeId)).toEqual(['1']);
    expect(changes[0].after.type).toBe(NodeType.FREE_TIME);
    nodes[1].metadata = { executionStatus: 'done' };
    expect(() => proposeChanges(nodes, 'relax', 'Asia/Shanghai')).toThrow();
  });
});

import { isDeepStrictEqual } from 'node:util';
import {
  compareTripNodes, dayKey, isRest, isStop, OptimizationChange, OptimizeOp, SupportedLocale, TripNode, TripSnapshot,
} from '@huaixu/shared';

/** Collapse temporary moves and cascades into exactly the final state of each affected node. */
export function optimizationDiff(before: TripSnapshot, after: TripSnapshot, locale: SupportedLocale) {
  const originals = new Map(before.nodes.map(n => [n.id, n]));
  const targets = new Map(after.nodes.map(n => [n.id, n]));
  const ops: OptimizeOp[] = [];
  const changes: OptimizationChange[] = [];
  const clock = new Intl.DateTimeFormat('en-GB', { timeZone: before.timeZone, hourCycle: 'h23', hour: '2-digit', minute: '2-digit' });
  const span = (n: TripNode) => clock.format(Date.parse(n.startTime)) + '–' + clock.format(Date.parse(n.endTime));
  const local = (cn: string, tw: string, en: string) => ({ 'zh-CN': cn, 'zh-TW': tw, en })[locale];
  function add(node: TripNode, type: OptimizationChange['type'], text: string, op: OptimizeOp) {
    const date = dayKey(node.startTime, before.timeZone);
    changes.push({ id: node.id, nodeId: node.id, type, description: date + ' · ' + node.title + ' · ' + text });
    ops.push({ ...op, final: true });
  }
  // Compare ranks among surviving stops only. Removing a closed museum
  // should not turn every later stop into a reorder.
  function ranks(nodes: TripNode[]) {
    const counts = new Map<string, number>();
    const positions = new Map<string, number>();
    for (const n of [...nodes].sort(compareTripNodes)) {
      if (!isStop(n) || !targets.has(n.id) || !originals.has(n.id)) continue;
      const date = dayKey(n.startTime, before.timeZone);
      const index = (counts.get(date) ?? 0) + 1;
      positions.set(n.id, index);
      counts.set(date, index);
    }
    return positions;
  }
  const initial = ranks(before.nodes), final = ranks(after.nodes);
  const removed = before.nodes.filter(node => !targets.has(node.id));
  for (const node of [...after.nodes, ...removed].sort(compareTripNodes)) {
    const old = originals.get(node.id);
    const nodeId = node.id;
    if (!targets.has(nodeId)) {
      add(node, 'to_backup', span(node) + local(' 移至备选', ' 移至備選', ' moved to backup'), { type: 'to_backup', nodeId });
    } else if (!old) {
      add(node, isRest(node) ? 'insert_rest' : 'insert', span(node), { type: 'insert', node });
    } else {
      const { startTime, endTime, sortOrder } = node;
      const replacement = !isDeepStrictEqual({ ...old, startTime, endTime, sortOrder, updatedAt: node.updatedAt }, node);
      const moved = initial.get(nodeId) !== final.get(nodeId);
      const shifted = Date.parse(old.startTime) !== Date.parse(startTime) || Date.parse(old.endTime) !== Date.parse(endTime);
      if (!replacement && !shifted && (!moved || sortOrder === old.sortOrder)) continue;
      const details = [];
      if (replacement) details.push(old.title !== node.title
        ? local('替换了', '取代了', 'replaces ') + old.title : local('更新路段', '更新路段', 'Update route'));
      if (moved && final.has(nodeId)) {
        const rank = final.get(nodeId);
        details.push(local('调整至第 ' + rank + ' 站', '調整至第 ' + rank + ' 站', 'Move to stop ' + rank));
      }
      details.push(shifted ? span(old) + ' → ' + span(node) : span(node));
      add(node, replacement ? 'replace' : moved ? 'reorder' : 'retime', details.join(' · '),
        replacement ? { type: 'replace', nodeId, node } : { type: 'retime', nodeId, startTime, endTime, sortOrder });
    }
  }
  return { ops, changes };
}

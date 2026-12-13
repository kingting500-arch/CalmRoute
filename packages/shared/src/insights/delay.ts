import type { TripNode } from '../types/node';
import { transferBuffer } from './comfort';
import { dayKey, isLocked, MINUTE_MS } from './schedule';

/** Walk backwards so a fixed stop also protects the time needed to reach it.
 * Unchanged stops retain their references. The result stays in input order. */
export function delayUnlockedNodes(nodes: TripNode[], fromTime: string, timeZone: string): TripNode[] {
  const delay = 30 * MINUTE_MS;
  const now = Date.parse(fromTime);
  const today = dayKey(fromTime, timeZone);
  const result = [...nodes];
  const order = nodes.map((node, i) => ({ i, start: Date.parse(node.startTime), end: Date.parse(node.endTime) }))
    .sort((a, b) => b.start - a.start);
  let nextStart = Infinity;
  for (const { i, start, end } of order) {
    const node = nodes[i];
    if (isLocked(node)) {
      nextStart = Math.min(nextStart, start - transferBuffer(node, 'before') * MINUTE_MS);
    } else if (end > now && end + delay <= nextStart && dayKey(node.startTime, timeZone) === today
      && dayKey(new Date(end + delay - 1).toISOString(), timeZone) === today) {
      // Ends are exclusive. Ending exactly at local midnight is allowed.
      result[i] = {
        ...node,
        startTime: new Date(start + delay).toISOString(),
        endTime: new Date(end + delay).toISOString(),
      };
      nextStart = start + delay;
    } else {
      nextStart = Math.min(nextStart, start);
    }
  }
  return result;
}

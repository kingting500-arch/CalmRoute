import type { TripSnapshot } from '../types/insight';
import type { TripNode } from '../types/node';
import { OptimizeOp, OptimizeOpSchema, ScheduleFacts } from '../types/optimization';
import { transferBuffer } from './comfort';
import {
  compareTripNodes, dayKey, durationMs, isBuffer, isCommute, isLocked, isStop, MINUTE_MS, routeBetween,
} from './schedule';

export class ScheduleConflictError extends Error {
  constructor(
    readonly code: 'locked_node' | 'invalid_target' | 'day_boundary' | 'time_overlap',
    readonly nodeIds: string[],
  ) {
    super(`${code}: ${nodeIds.join(', ')}`);
    this.name = 'ScheduleConflictError';
  }
}

function indexOfNode(nodes: TripNode[], id: string): number {
  const index = nodes.findIndex(node => node.id === id);
  if (index === -1) throw new ScheduleConflictError('invalid_target', [id]);
  return index;
}

function assertMutable(node: TripNode): void {
  if (isLocked(node)) throw new ScheduleConflictError('locked_node', [node.id]);
}

function checkDay(node: TripNode, start: number, zone: string): void {
  if (dayKey(new Date(start).toISOString(), zone) !== dayKey(node.startTime, zone)) {
    throw new ScheduleConflictError('day_boundary', [node.id]);
  }
}

function atTime(node: TripNode, start: number, zone: string, duration = durationMs(node)): TripNode {
  if (isLocked(node)) {
    if (start > Date.parse(node.startTime) || duration !== durationMs(node)) assertMutable(node);
    return node; // A fixed slot absorbs any spare time.
  }
  checkDay(node, start, zone);
  return { ...node, startTime: new Date(start).toISOString(), endTime: new Date(start + duration).toISOString() };
}

// Carry the initial delay through the rest of this day, preserving existing gaps.
// A fixed slot can absorb the delay only if the preceding node still fits.
function cascade(nodes: TripNode[], index: number, zone: string, delay = 0): void {
  const date = dayKey(nodes[index].startTime, zone);
  for (let i = index + 1; i < nodes.length; i++) {
    const next = nodes[i];
    const start = Date.parse(next.startTime);
    const overlap = Date.parse(nodes[i - 1].endTime) - start;
    if (isLocked(next)) {
      if (overlap > 0) throw new ScheduleConflictError('locked_node', [next.id]);
      break;
    }
    if (dayKey(next.startTime, zone) !== date) {
      if (overlap > 0) throw new ScheduleConflictError('day_boundary', [next.id]);
      break;
    }
    delay = Math.max(overlap, delay);
    if (delay === 0) break;
    nodes[i] = atTime(next, start + delay, zone);
  }
}

function checkPrevious(nodes: TripNode[], index: number): void {
  if (!index || Date.parse(nodes[index - 1].endTime) <= Date.parse(nodes[index].startTime)) return;
  assertMutable(nodes[index - 1]);
  assertMutable(nodes[index]);
  throw new ScheduleConflictError('time_overlap', [nodes[index - 1].id, nodes[index].id]);
}

/** Rebuild an affected edge, including a materialized transport slot when one exists. */
function rebuildLeg(
  from: TripNode, to: TripNode, between: TripNode[], snapshot: TripSnapshot, facts: ScheduleFacts,
): TripNode[] {
  const { timeZone } = snapshot;
  const route = routeBetween(from, to, facts, snapshot.metadata?.preferredTransport);
  const travel = (route.minutes ?? 30) * MINUTE_MS;
  const reserve = (transferBuffer(from, 'after') + transferBuffer(to, 'before')) * MINUTE_MS;
  const buffers = between.filter(isBuffer).reduce((sum, node) => sum + durationMs(node), 0);
  let cursor = Date.parse(from.endTime);
  const result: TripNode[] = [];
  let materialized = false;
  let implicitTravel = between.some(isCommute) ? 0 : travel;
  for (const slot of between) {
    let next: TripNode;
    if (isCommute(slot)) {
      assertMutable(slot);
      if (materialized || travel === 0) continue;
      materialized = true;
      next = {
        ...atTime(slot, cursor, timeZone, travel),
        title: `前往${to.title}`, location: [from.location, to.location].filter(Boolean).join(' → '),
        latitude: null, longitude: null,
        metadata: { kind: 'commute', fromNodeId: from.id, toNodeId: to.id, durationMinutes: travel / MINUTE_MS },
      };
    } else {
      // Reach the departure point before its reserved buffer starts.
      if (isBuffer(slot) && transferBuffer(to, 'before') > 0) {
        cursor += implicitTravel;
        implicitTravel = 0;
      }
      next = atTime(slot, cursor, timeZone);
    }
    result.push(next);
    cursor = Date.parse(next.endTime);
  }
  cursor += implicitTravel + Math.max(0, reserve - buffers);
  result.push(atTime(to, cursor, timeZone));
  return result;
}

/** Permute stop slots within one local day. Only legs incident to changed slots are rerouted. */
export function reorderNodes(snapshot: TripSnapshot, orderedNodeIds: readonly string[], facts: ScheduleFacts = {}): TripSnapshot {
  const nodes = [...snapshot.nodes].sort(compareTripNodes);
  const ids = new Set(orderedNodeIds);
  if (!ids.size || ids.size !== orderedNodeIds.length) throw new ScheduleConflictError('invalid_target', [...ids]);
  const ordered = orderedNodeIds.map(id => nodes[indexOfNode(nodes, id)]);
  const date = dayKey(ordered[0].startTime, snapshot.timeZone);
  const slots = nodes.map((node, i) => ({ node, i }))
    .filter(({ node }) => isStop(node) && dayKey(node.startTime, snapshot.timeZone) === date);
  if (slots.filter(({ node }) => ids.has(node.id)).length !== ids.size) {
    throw new ScheduleConflictError('invalid_target', [...ids]);
  }
  let n = 0;
  const stops = slots.map(({ node }) => ids.has(node.id) ? { ...ordered[n++], sortOrder: node.sortOrder } : node);
  const changed = slots.map(({ node }, i) => node.id !== stops[i].id);
  const first = changed.indexOf(true);
  if (first < 0) return { ...snapshot, nodes };
  const last = changed.lastIndexOf(true);
  nodes.slice(slots[first].i, slots[last].i + 1).forEach(assertMutable);

  const result = nodes.slice(0, slots[first].i + 1);
  if (first === 0) {
    result[slots[0].i] = atTime(stops[0], Date.parse(slots[0].node.startTime), snapshot.timeZone);
  } else {
    result.length = slots[first - 1].i + 1;
  }
  const end = Math.min(last + 1, slots.length - 1);
  for (let i = Math.max(1, first); i <= end; i++) {
    const from = result[result.length - 1];
    const middle = nodes.slice(slots[i - 1].i + 1, slots[i].i);
    if (changed[i - 1] || changed[i]) {
      result.push(...rebuildLeg(from, stops[i], middle, snapshot, facts));
    } else {
      const index = result.length - 1;
      result.push(...middle, stops[i]);
      const delay = Date.parse(from.endTime) - Date.parse(slots[i - 1].node.endTime);
      cascade(result, index, snapshot.timeZone, Math.max(0, delay));
    }
  }
  const index = result.length - 1;
  const delay = Date.parse(result[index].endTime) - Date.parse(slots[end].node.endTime);
  result.push(...nodes.slice(slots[end].i + 1));
  cascade(result, index, snapshot.timeZone, Math.max(0, delay));
  return { ...snapshot, nodes: result };
}

function move(snapshot: TripSnapshot, op: Extract<OptimizeOp, { type: 'move' }>, facts: ScheduleFacts): TripSnapshot {
  const stops = snapshot.nodes.filter(isStop);
  const from = indexOfNode(stops, op.nodeId);
  const anchor = op.beforeNodeId ?? op.afterNodeId;
  const to = indexOfNode(stops, anchor);
  if (from === to) throw new ScheduleConflictError('invalid_target', [op.nodeId]);
  const ids = stops.slice(Math.min(from, to), Math.max(from, to) + 1).map(node => node.id);
  ids.splice(ids.indexOf(op.nodeId), 1);
  ids.splice(ids.indexOf(anchor) + (op.afterNodeId ? 1 : 0), 0, op.nodeId);
  return reorderNodes(snapshot, ids, facts);
}

// A checkbox selects a final window, not an intermediate solver step. Keep
// unchecked nodes untouched, including when the subset creates an overlap.
// The verifier needs that exact overlap to report both affected stops.
function applyTargets(snapshot: TripSnapshot, ops: readonly OptimizeOp[]): TripSnapshot {
  const nodes = new Map(snapshot.nodes.map(node => [node.id, node]));
  const backupNodes = [...(snapshot.backupNodes ?? [])];
  const seen = new Set<string>();
  for (const raw of ops) {
    const op = OptimizeOpSchema.parse(raw);
    if (!op.final || op.type === 'move' || op.type === 'set_pace') throw new ScheduleConflictError('invalid_target', []);
    const id = op.type === 'insert' ? op.node.id : op.nodeId;
    if (seen.has(id)) throw new ScheduleConflictError('invalid_target', [id]);
    seen.add(id);
    const original = nodes.get(id);
    if (op.type === 'insert') {
      if (original || op.node.tripId !== snapshot.tripId || backupNodes.some(n => n.id === id)) {
        throw new ScheduleConflictError('invalid_target', [id]);
      }
      nodes.set(id, op.node);
      continue;
    }
    if (!original) throw new ScheduleConflictError('invalid_target', [id]);
    assertMutable(original);
    if (op.type === 'to_backup') {
      nodes.delete(id);
      backupNodes.push(original);
      continue;
    }
    const next = op.type === 'replace' ? op.node : { ...original, startTime: op.startTime, endTime: op.endTime,
      sortOrder: op.sortOrder ?? original.sortOrder };
    if (next.id !== id || next.tripId !== snapshot.tripId) throw new ScheduleConflictError('invalid_target', [id]);
    checkDay(original, Date.parse(next.startTime), snapshot.timeZone);
    nodes.set(id, next);
  }
  return { ...snapshot, nodes: [...nodes.values()].sort(compareTripNodes), ...(backupNodes.length ? { backupNodes } : {}) };
}

/** Apply ops in order without mutating the input. Conflicts discard the entire tentative result. */
export function applyOptimizeOps(snapshot: TripSnapshot, ops: readonly OptimizeOp[], facts: ScheduleFacts = {}): TripSnapshot {
  if (ops.some(op => op.final)) return applyTargets(snapshot, ops);
  let result = { ...snapshot, nodes: [...snapshot.nodes].sort(compareTripNodes) };
  const zone = snapshot.timeZone;
  for (const raw of ops) {
    const op = OptimizeOpSchema.parse(raw);
    const nodes = result.nodes;
    if (op.type === 'set_pace') {
      result.metadata = { ...result.metadata, pace: op.pace };
      continue;
    }
    if (op.type === 'move') {
      result = move(result, op, facts);
      continue;
    }
    if (op.type === 'insert' || op.type === 'replace') {
      const id = op.node.id;
      if (op.node.tripId !== snapshot.tripId || result.backupNodes?.some(item => item.id === id)
        || (nodes.some(item => item.id === id) && (op.type !== 'replace' || op.nodeId !== id))) {
        throw new ScheduleConflictError('invalid_target', [id]);
      }
    }
    let index: number;
    if (op.type === 'insert') {
      const start = Date.parse(op.node.startTime);
      index = op.afterNodeId ? indexOfNode(nodes, op.afterNodeId) + 1
        : nodes.findIndex(node => Date.parse(node.startTime) >= start);
      if (index < 0) index = nodes.length;
      if (op.afterNodeId) checkDay(nodes[index - 1], start, zone);
      nodes.splice(index, 0, op.node);
    } else {
      index = indexOfNode(nodes, op.nodeId);
      const node = nodes[index];
      assertMutable(node);
      if (op.type === 'to_backup') {
        nodes.splice(index, 1);
        result.backupNodes = [...(result.backupNodes ?? []), node];
        continue;
      }
      const next = op.type === 'replace' ? op.node : { ...node, startTime: op.startTime, endTime: op.endTime };
      checkDay(node, Date.parse(next.startTime), zone);
      nodes[index] = next;
    }
    checkPrevious(nodes, index);
    cascade(nodes, index, zone);
  }
  return result;
}

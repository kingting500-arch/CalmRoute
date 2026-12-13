import type { PreferredTransport, ScheduleFacts, TripNode } from '@huaixu/shared';
import { isLocked as sharedIsLocked, routeBetween } from '@huaixu/shared/dist/insights/schedule';

// These predicates are used by T1's verifier but aren't in the public barrel.
// Keep one definition of a fixed stop, a transfer and a local calendar day.
export {
  dayKey, distanceKm, groupDays, isBuffer, isCommute, isRest, isStop, minuteOfDay, parseClock, routeBetween,
} from '@huaixu/shared/dist/insights/schedule';
export { transferBuffer } from '@huaixu/shared/dist/insights/comfort';

// Lock checks on Prisma rows do not need a full timestamp conversion.
export function isLocked(node: Pick<TripNode, 'isLocked' | 'metadata'>) {
  return sharedIsLocked(node as TripNode);
}

export function travelMinutes(from: TripNode, to: TripNode, facts: ScheduleFacts, mode?: PreferredTransport) {
  return routeBetween(from, to, facts, mode).minutes;
}

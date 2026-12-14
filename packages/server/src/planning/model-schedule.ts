import type { PlanDraft, PlanItem, PlanningCandidate, PlanningProfile, RouteFact } from '@huaixu/shared';
import type { ModelSelection } from './cpa.adapter';
import { parseAnchors } from './anchors';
import { isAvoidedPlace } from './interview-policy';
import { reserveTransfers } from './schedule-spacing';

const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const validTime = (value: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

/** Validate the complete schedule before reserving any missing travel time.
 * Fixed arrangements always keep their original windows. */
export function buildModelSchedule(profile: PlanningProfile, candidates: PlanningCandidate[], selection: ModelSelection, routes: RouteFact[] = []): PlanDraft {
  if (selection.days.length !== profile.days || selection.days.some(day => !Array.isArray(day.items) || !day.items.length)) throw new Error('MODEL_SCHEDULE_MISSING');
  const lookup = new Map(candidates.map(place => [place.id, place]));
  const anchors = profile.anchors || [];
  if (anchors.length) parseAnchors(JSON.stringify(anchors), profile);
  const usedAnchors = new Set<number>();
  const items: PlanItem[] = [];
  selection.days.forEach((day, index) => {
    let previousEnd = '00:00';
    for (const entry of day.items!) {
      if (!validTime(entry.start) || !validTime(entry.end) || entry.start >= entry.end || entry.start < previousEnd) throw new Error('MODEL_SCHEDULE_INVALID');
      previousEnd = entry.end;
      if (!['attraction', 'dining', 'free', 'transport'].includes(entry.type) || typeof entry.reason !== 'string' || !entry.reason.trim()) throw new Error('MODEL_SCHEDULE_INVALID');
      const base = { id: `d${index + 1}-${items.length}`, dayIndex: index + 1, start: entry.start, end: entry.end, type: entry.type, reason: entry.reason };
      if (entry.anchorIndex !== undefined) {
        const anchor = anchors[entry.anchorIndex];
        if (!Number.isInteger(entry.anchorIndex) || !anchor || usedAnchors.has(entry.anchorIndex) || anchor.dayIndex !== index + 1
          || entry.start !== anchor.start || entry.end !== anchor.end || entry.type !== (anchor.kind === 'activity' ? 'attraction' : 'transport') || entry.candidateId !== undefined) throw new Error('MODEL_ANCHOR_CONFLICT');
        usedAnchors.add(entry.anchorIndex);
        items.push({ ...base, title: anchor.title, location: anchor.location, locked: true });
      } else if (entry.candidateId !== undefined) {
        const place = lookup.get(entry.candidateId);
        if (!place || isAvoidedPlace(place.title, profile)) throw new Error('MODEL_PLACE_INVALID');
        items.push({ ...base, title: place.title, place });
      } else {
        if (typeof entry.title !== 'string' || !entry.title.trim()) throw new Error('MODEL_SCHEDULE_INVALID');
        items.push({ ...base, title: entry.title });
      }
    }
  });
  if (items.length > 40) throw new Error('PLAN_TOO_LARGE');
  if (usedAnchors.size !== anchors.length) throw new Error('MODEL_ANCHOR_CONFLICT');
  for (const anchor of anchors) {
    const reservedStart = Math.max(0, minutes(anchor.start) - anchor.bufferMinutes);
    const reservedEnd = Math.min(1440, minutes(anchor.end) + anchor.bufferMinutes);
    for (const item of items.filter(value => value.dayIndex === anchor.dayIndex && !value.locked)) {
      const start = minutes(item.start); const end = minutes(item.end);
      if ((start < reservedEnd && end > reservedStart) || (anchor.kind === 'arrival' && start < reservedEnd) || (anchor.kind === 'departure' && end > reservedStart)) throw new Error('MODEL_ANCHOR_CONFLICT');
    }
  }
  return reserveTransfers({
    title: `${profile.destination}，按你的想法出发`, destination: profile.destination, days: profile.days!, timeZone: 'Asia/Shanghai', quality: 'partial',
    rationale: selection.rationale,
    preferenceSummary: selection.preferenceSummary || selection.days.map(day => day.rationale).filter((value): value is string => Boolean(value)),
    notices: ['营业时间、门票与预约要求尚未核实，请在出发前确认。', '交通为规划预估，出发时请以实时导航为准。', ...(!profile.startDate ? ['日期未定：当前是相对日程，尚未查询天气。'] : ['尚未查询出行天气；采用后可主动刷新行程建议。'])],
    items, sources: [...(items.some(item => item.place) ? ['腾讯位置服务'] : []), 'CPA 规划助手'],
  }, profile, routes, candidates);
}

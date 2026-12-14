import { distanceKm, estimateMinutes, type PlanDraft, type PlanItem, type PlanningCandidate, type PlanningProfile, type RouteFact } from '@huaixu/shared';
import { isAvoidedPlace } from './interview-policy';

const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const clock = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;

function transferMinutes(from: PlanItem, to: PlanItem, profile: PlanningProfile, routes: RouteFact[]) {
  if (!from.place || !to.place) return 30;
  const fact = routes.find(route => route.fromNodeId === from.place!.id && route.toNodeId === to.place!.id
    && Number.isFinite(route.durationMinutes) && route.durationMinutes > 0);
  const travel = fact?.durationMinutes ?? estimateMinutes(from.place, to.place, profile.transport);
  if (travel == null) return 30;
  return travel === 0 ? 0 : Math.ceil(travel / 5) * 5 + 15;
}

/** Keep valid schedules intact. When a transfer is too tight, absorb the delay
 * in the next open gap. A rest takes time, a transport already covers travel. */
export function reserveTransfers(draft: PlanDraft, profile: PlanningProfile, routes: RouteFact[], candidates: PlanningCandidate[]): PlanDraft {
  const items: PlanItem[] = [];
  const used = new Set(draft.items.map(item => item.place?.id));
  const dining = candidates.filter(place => place.city === profile.destination && /餐馆|餐饮|餐厅|小吃|美食街/.test(place.category + place.title)
    && !/酒吧|酒馆/.test(place.category + place.title) && !isAvoidedPlace(place.title, profile));
  const notices = [...draft.notices];
  let adjusted = false;
  for (let day = 1; day <= draft.days; day++) {
    const fixed = profile.anchors?.filter(anchor => anchor.dayIndex === day) || [];
    let cursor = profile.lateStart ? 600 : 0;
    let previous: PlanItem | undefined;
    let rest = 0;
    for (let item of draft.items.filter(item => item.dayIndex === day)) {
      if (item.locked) {
        items.push(item);
        previous = undefined;
        cursor = Math.max(cursor, minutes(item.end));
        continue;
      }
      // Do not recommend a restaurant near the origin after leaving it on a transfer.
      const origin = items[items.length - 1] === previous ? previous?.place : undefined;
      if (origin && item.type === 'dining' && !item.location && !item.place && /附近|就近|自选|自由选择|自由用餐/.test(item.title)) {
        const nearby = dining.filter(place => !used.has(place.id))
          .map(place => ({ place, km: distanceKm(origin, place) ?? Infinity }))
          .filter(({ km }) => km <= 1).sort((a, b) => a.km - b.km)[0];
        if (nearby) {
          item = { ...item, title: nearby.place.title, place: nearby.place, reason: '就近用餐，出发前请确认营业时间和座位。' };
          used.add(nearby.place.id);
        }
      }
      const duration = minutes(item.end) - minutes(item.start);
      const stop = item.type !== 'transport' && (item.type !== 'free' || !!item.place);
      const earliest = previous && stop ? minutes(previous.end) + rest + transferMinutes(previous, item, profile, routes) : 0;
      const start = Math.max(minutes(item.start), cursor, earliest);
      const deadline = Math.min(1439, ...fixed.filter(anchor => anchor.start >= item.end)
        .map(anchor => minutes(anchor.start) - anchor.bufferMinutes));
      const end = Math.min(start + duration, deadline);
      if (end - start < Math.min(duration, 30)) {
        notices.push(`第 ${day} 天的“${item.title}”没有足够时间，已为固定安排和路程让出时间。`);
        continue;
      }
      const planned = { ...item, start: clock(start), end: clock(end) };
      if (planned.start !== item.start || planned.end !== item.end) adjusted = true;
      items.push(planned);
      cursor = end;
      if (stop) { previous = planned; rest = 0; }
      else if (item.type === 'free') rest += end - start;
    }
  }
  if (adjusted) notices.push('为留出早晨或地点间的路程，部分活动已顺延或缩短，请以时间表为准。');
  if (profile.origins?.constraints?.origin === 'inferred') notices.push('返程按你给出的发车时间锁定，暂留 90 分钟前往车站和进站，行车时长暂按 1 小时显示。请以车票和当天导航为准。');
  return { ...draft, items, notices };
}

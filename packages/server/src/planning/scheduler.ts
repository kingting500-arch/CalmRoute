import type { PlanDraft, PlanItem, PlanningCandidate, PlanningProfile, RouteFact } from '@huaixu/shared';
import type { ModelSelection } from './cpa.adapter';
import { preserveAnchors } from './anchors';
import { isAvoidedPlace } from './interview-policy';
import { buildModelSchedule } from './model-schedule';
import { reserveTransfers } from './schedule-spacing';

const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const moodLabels = { slow: '放空慢游', culture: '人文街巷与展馆', food: '当地味道', nature: '自然山水' };
const companionLabels = { solo: '一个人自在走走', couple: '两个人一起', family: '和家人同行，多留休息', friends: '和朋友同行' };

export function preferenceSummary(profile: PlanningProfile): string[] {
  return [
    `${profile.destination} · ${profile.days} 天`, ...(profile.mood ? [`以${moodLabels[profile.mood]}为主`] : []),
    companionLabels[profile.companions], profile.lateStart ? '每天 10 点左右开始，留出早晨' : '每天 9 点左右开始',
    profile.transport === 'drive' ? '按自驾衔接地点' : profile.transport === 'mixed' ? '步行和其他交通灵活搭配' : '按公共交通衔接地点',
    ...(profile.anchors?.length ? [`保留 ${profile.anchors.length} 项固定安排`] : []),
    ...(profile.avoidPlaces?.length ? [`推荐地点避开：${profile.avoidPlaces.join('、')}`] : []),
  ];
}

const diningPlace = (place: PlanningCandidate) => /餐饮|餐厅|餐馆|中餐|西餐|小吃|咖啡|美食街/.test(`${place.category} ${place.title}`);

export function buildDraft(profile: PlanningProfile, candidates: PlanningCandidate[], selection: ModelSelection | null, routes: RouteFact[] = []): PlanDraft {
  if (selection?.days.some(day => day.items !== undefined)) return buildModelSchedule(profile, candidates, selection, routes);
  const days = profile.days!;
  const lookup = new Map(candidates.map(item => [item.id, item]));
  const items: PlanItem[] = [];
  const notices = ['营业时间、门票与预约要求尚未核实，请在出发前确认。', '不含交通票、酒店或餐厅预订；推荐用餐地点仍需自行确认与预订。'];
  if (!profile.startDate) notices.push('日期未定：当前是相对日程，尚未查询天气。');
  else notices.push('尚未查询出行天气；采用后可主动刷新行程建议。');
  if (profile.avoidPlaces?.length) notices.push('已从推荐地点中筛除你点名避开的地方；交通途经路线尚未核实是否绕开这些区域。');
  let allRoutes = true;
  const visitMinutes = profile.mood === 'slow' ? 120 : profile.mood === 'culture' ? 110 : profile.mood === 'nature' || profile.companions === 'family' ? 100 : 90;
  const restMinutes = profile.companions === 'family' ? 60 : profile.mood === 'slow' ? 50 : 40;
  for (let dayIndex = 1; dayIndex <= days; dayIndex++) {
    const daySelection = selection?.days[dayIndex - 1];
    const places = (daySelection?.candidateIds || []).map(id => lookup.get(id)).filter((p): p is PlanningCandidate => Boolean(p));
    if (places.some(place => isAvoidedPlace(place.title, profile))) throw new Error('MODEL_AVOIDED_PLACE');
    let cursor = profile.lateStart ? 600 : 540;
    const add = (type: PlanItem['type'], title: string, minutes: number, reason: string, place?: PlanningCandidate) => {
      items.push({ id: `d${dayIndex}-${items.length}`, dayIndex, start: clock(cursor), end: clock(cursor + minutes), type, title, reason, ...(place ? { place } : {}) }); cursor += minutes;
    };
    if (!places.length) {
      add('free', '从住处附近慢慢出发', 90, '基础节奏草案，尚未匹配到可靠地点，不提供虚构导航。');
      cursor = Math.max(cursor, 720); add('dining', '午餐 · 自由选择', 60, '留足吃饭时间，选择附近合适的餐厅。');
      add('free', '午后休息', 60, '不用一直赶路，也可以什么都不做。');
      add('free', '留给喜欢的街巷', 90, '具体地点待补充，可在采用后手动添加。');
      allRoutes = false;
      continue;
    }
    for (let index = 0; index < places.length; index++) {
      const place = places[index];
      const isDining = diningPlace(place);
      const activityMinutes = isDining ? (profile.mood === 'food' ? 80 : 60) : visitMinutes;
      if (index > 0) {
        const previous = places[index - 1];
        const fact = routes.find(item => item.fromNodeId === previous.id && item.toNodeId === place.id && Number.isFinite(item.durationMinutes) && item.durationMinutes > 0);
        if (!fact) allRoutes = false;
        const minutes = fact ? Math.ceil(fact.durationMinutes / 5) * 5 + 15 : 60;
        const mealAndRest = !isDining && cursor + minutes >= 690 && !items.some(item => item.dayIndex === dayIndex && item.type === 'dining') ? 60 + restMinutes : 0;
        if (minutes > 150 || cursor + minutes + mealAndRest + activityMinutes > 1140) { notices.push(`${place.title}及后续地点未排入：交通耗时过长或当天时间不足。`); break; }
        add('transport', `前往${place.title}`, minutes, fact ? '腾讯地图估算，另留 15 分钟缓冲；当天以实时导航为准。' : '暂留 60 分钟缓冲，真实交通时间待核实。');
      }
      if (!isDining && cursor >= 690 && !items.some(item => item.dayIndex === dayIndex && item.type === 'dining')) {
        add('dining', '午餐 · 就近吃一点', 60, '不指定未经核实的餐厅，给当下的心情留些选择。');
        add('free', '坐下来歇一会儿', restMinutes, profile.companions === 'family' ? '和家人同行，多留一段坐下休息的时间。' : profile.mood === 'slow' ? '按你选的慢游节奏，午后留一段不赶路的空白。' : '休息也是这趟旅行的一部分。');
      }
      if (isDining && !items.some(item => item.dayIndex === dayIndex && item.type === 'dining')) cursor = Math.max(cursor, 690);
      const reason = daySelection?.reasons?.[place.id] || daySelection?.rationale || (isDining ? '按你选的偏好，留一段品尝当地味道的时间；营业与消费请自行确认。' : `按${profile.mood ? `「${moodLabels[profile.mood]}」` : '本次旅行'}的偏好，为这个地点留 ${activityMinutes} 分钟；实际体验可现场调整。`);
      if (cursor + activityMinutes <= 1140) {
        add(isDining ? 'dining' : 'attraction', place.title, activityMinutes, reason, place);
        if (isDining && cursor + restMinutes <= 1140) add('free', '吃完歇一会儿', restMinutes, profile.companions === 'family' ? '和家人同行，用餐后多留一点休息时间。' : '留出消化、休息和临时调整的余地。');
      } else notices.push(`${place.title}未排入：当天时间不足，已优先留出用餐与休息。`);
    }
    if (!items.some(item => item.dayIndex === dayIndex && item.type === 'dining')) { cursor = Math.max(cursor, 720); add('dining', '午餐 · 自由选择', 60, '选择附近合适的餐厅。'); }
    if (cursor < 1110) add('free', '剩下的时间，交给自己', 45, '可以回住处休息，或再随意走走。');
  }
  if (!allRoutes) notices.push('部分交通时间未核实，当前仅为基础/部分校验草案。');
  const draft = preserveAnchors({ title: `${profile.destination}，${profile.mood === 'food' ? '慢慢尝' : profile.mood === 'culture' ? '慢慢认识' : profile.mood === 'nature' ? '走进山水' : '慢慢来'}`, destination: profile.destination, days, timeZone: 'Asia/Shanghai', quality: selection ? 'partial' : 'basic', rationale: selection ? selection.rationale : '暂时没能完成个性化规划，先为你保留一份不赶路的基础节奏。', preferenceSummary: preferenceSummary(profile), notices: [...new Set(notices)], items, sources: selection ? ['腾讯位置服务', 'CPA 规划助手', '本地时间校验'] : ['本地基础节奏'] }, profile);
  return reserveTransfers(draft, profile, routes, candidates);
}

export function assertDraft(draft: PlanDraft): void {
  if (!Number.isInteger(draft.days) || draft.days < 1 || draft.days > 3 || !draft.items.length || draft.items.length > 40 || draft.timeZone !== 'Asia/Shanghai') throw new Error('PLAN_TOO_LARGE');
  const ids = new Set<string>();
  for (const item of draft.items) {
    if (!Number.isInteger(item.dayIndex) || item.dayIndex < 1 || item.dayIndex > draft.days || ids.has(item.id) || !['attraction', 'dining', 'free', 'transport'].includes(item.type)) throw new Error('PLAN_ITEM_INVALID');
    ids.add(item.id);
    if (item.place && (!Number.isFinite(item.place.latitude) || Math.abs(item.place.latitude) > 90 || !Number.isFinite(item.place.longitude) || Math.abs(item.place.longitude) > 180 || item.place.city !== draft.destination || item.place.source !== 'tencent_map')) throw new Error('PLAN_PLACE_INVALID');
  }
  for (let day = 1; day <= draft.days; day++) {
    let end = '00:00';
    for (const item of draft.items.filter(value => value.dayIndex === day)) {
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(item.start) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(item.end) || item.start < end || item.end <= item.start) throw new Error('PLAN_TIME_CONFLICT');
      end = item.end;
    }
  }
}

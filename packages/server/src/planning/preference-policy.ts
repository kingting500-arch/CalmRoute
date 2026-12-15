import { compareTripNodes, evaluateSchedule, mealWindow, NodeType, ScheduleFacts, SupportedLocale, TripNode, TripSnapshot } from '@huaixu/shared';
import { groupDays, isBuffer, isCommute, isLocked, isStop, minuteOfDay, parseClock, transferBuffer, travelMinutes } from './schedule-utils';

export interface ParsedPreference {
  raw: string;
  lateStart: boolean;
  minStartMinute?: number;
  afternoonRest: boolean;
  restMinutes: number;
  relaxedBias: boolean;
}

export const afternoon = { start: 780, end: 990, minimum: 45 };

export function parseOptimizePreference(raw = ''): ParsedPreference {
  raw = Array.from(raw.trim()).slice(0, 120).join('').trim();
  const text = raw.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
  const clock = /\bafter\s+(\d{1,2})(?::([0-5]\d))?(?![\d:]|\s*(?:min|hours?|days?))/.exec(text)
    ?? /(?<!\d)(\d{1,2})\s*(?::([0-5]\d)|[点點]\s*(半|[0-5]?\d)?分?)\s*(?:以|之)?[后後]/.exec(text);
  const lateStart = !!clock || /\b(?:(?:avoid|no) early starts?|later? starts?|start later|sleep in|not too early|don['’]t start early)\b|不想早起|不早起|晚[点點]出[门門]|(?:不要|[别別])太早|睡[懒懶][觉覺]/.test(text);
  const requested = clock ? Number(clock[1]) * 60 + (clock[3] === '半' ? 30 : Number(clock[2] ?? clock[3] ?? 0)) : 600;
  return {
    raw, lateStart, minStartMinute: lateStart ? Math.max(540, Math.min(720, requested)) : undefined,
    afternoonRest: /\b(?:afternoon (?:rest|break|nap|downtime|free time)|leave (?:the )?afternoon|rest in the afternoon|midday (?:rest|break))\b|下午(?:留白|休息|空[档檔]|放[松鬆])|午休|中午休息/.test(text),
    restMinutes: 60,
    relaxedBias: /\b(?:relaxed|less rushed|slower|easy pace)\b|[轻輕][松鬆]|[别別]太[赶趕]|不要太[满滿]|慢一[点點]/.test(text),
  };
}

const duration = (node: TripNode) => (Date.parse(node.endTime) - Date.parse(node.startTime)) / 60000;
const booking = (node: TripNode) => isLocked(node) || node.type === NodeType.ACCOMMODATION;
const explicitRest = (node: TripNode) => !isBuffer(node) && (node.type === NodeType.FREE_TIME || node.metadata.kind === 'rest');

/** Check the affected day, so an improvement elsewhere cannot justify an early move. */
export function unsafeMorningMove(before: TripSnapshot, candidate: TripSnapshot, pref: ParsedPreference, facts: ScheduleFacts) {
  if (!pref.lateStart) return;
  const zone = before.timeZone;
  const original = groupDays([...before.nodes].sort(compareTripNodes).filter(isStop), zone);
  const start = (node: TripNode) => minuteOfDay(node.startTime, zone);
  for (const [date, stops] of groupDays([...candidate.nodes].sort(compareTripNodes).filter(isStop), zone)) {
    const previous = original.get(date) ?? [];
    const moved = stops.find(n => !booking(n) && n.type !== NodeType.DINING && start(n) < 750
      && previous.some(old => old.id === n.id && start(old) >= 750));
    if (!moved) continue;
    const reordered = previous.filter(n => stops.some(stop => n.id === stop.id)).some((n, i) => n.id !== stops[i]?.id);
    if (!reordered || stops.some(n => !booking(n) && start(n) < Math.max(600, pref.minStartMinute ?? 600))) return moved.id;
    const prior = evaluateSchedule({ ...before, nodes: previous }, facts);
    const after = evaluateSchedule({ ...candidate, nodes: stops }, facts);
    const overlaps = (result: typeof prior) => result.pitfalls.filter(p => p.category === 'time_overlap').length;
    if (after.backtrackIndex >= prior.backtrackIndex && overlaps(after) >= overlaps(prior)) return moved.id;
  }
}

export function evaluatePreferenceFit(before: TripSnapshot, candidate: TripSnapshot, pref: ParsedPreference, facts: ScheduleFacts = {}) {
  const zone = before.timeZone;
  const start = (node: TripNode) => minuteOfDay(node.startTime, zone);
  const end = (node: TripNode) => start(node) + duration(node);
  const original = new Map(before.nodes.map(node => [node.id, node]));
  const target = pref.minStartMinute ?? 600;
  const days = [...groupDays([...candidate.nodes].sort(compareTripNodes), zone)].map(([date, nodes]) => {
    const stops = nodes.filter(isStop);
    const flexible = stops.find(node => !booking(node));
    const earliestFlexibleStart = flexible && start(flexible);
    const anchor = stops.find(node => isLocked(node) && node.type !== NodeType.ACCOMMODATION && start(node) < target);
    const lunch = stops.find(node => mealWindow(original.get(node.id) ?? node, zone)?.open === 660);
    const afterLunch = Math.max(afternoon.start, lunch ? end(lunch) : 0);
    const overlap = (a: number, b: number) => Math.max(0, Math.min(b, afternoon.end) - Math.max(a, afterLunch));
    const inAfternoon = (node: TripNode) => end(node) > afternoon.start && start(node) < afternoon.end;
    // Moving an afternoon stop outside the window cannot earn a rest break.
    const hasAfternoon = nodes.some(node => (isStop(node) || explicitRest(node)) && node.type !== NodeType.ACCOMMODATION
      && node !== lunch && (inAfternoon(node) || inAfternoon(original.get(node.id) ?? node)));
    let gapMinutes = 0, unmeasured = false;
    function recordGap(minutes: number, unknownTravel = false) {
      if (minutes > gapMinutes || (minutes === gapMinutes && !unknownTravel)) {
        gapMinutes = minutes;
        unmeasured = unknownTravel;
      }
    }
    let from: TripNode | undefined;
    let middle: TripNode[] = [];
    for (const node of nodes) {
      if (explicitRest(node)) recordGap(overlap(start(node), end(node)));
      if (!isStop(node)) {
        middle.push(node);
        continue;
      }
      if (from) {
        // Count a single continuous interval. A materialized leg consumes its own
        // slot, so deduct only the remaining travel and transfer reserve.
        const sum = (test: (n: TripNode) => boolean) => middle.filter(test).reduce((n, item) => n + duration(item), 0);
        const commute = sum(isCommute);
        const minutes = travelMinutes(from, node, facts, candidate.metadata?.preferredTransport);
        const unknownTravel = minutes == null && commute === 0;
        const travel = minutes ?? (commute || 30);
        const reserve = transferBuffer(from, 'after') + transferBuffer(node, 'before');
        let cursor = end(from) + Math.max(0, travel - commute) + Math.max(0, reserve - sum(isBuffer));
        for (const item of middle) {
          if (explicitRest(item)) continue;
          recordGap(overlap(cursor, start(item)), unknownTravel);
          cursor = Math.max(cursor, end(item));
        }
        recordGap(overlap(cursor, start(node)), unknownTravel);
      }
      middle = [];
      from = node;
    }
    gapMinutes = Math.floor(gapMinutes);
    const earlyBy = pref.lateStart ? Math.max(0, target - (earliestFlexibleStart ?? target)) : 0;
    const restShortfall = pref.afternoonRest && hasAfternoon ? Math.max(0, pref.restMinutes - gapMinutes) : 0;
    const constrained = !!(earlyBy || restShortfall || (pref.lateStart && anchor));
    const fixedStart = anchor && start(anchor);
    const closing = constrained && stops.some(node => {
      const close = parseClock(node.metadata.closeTime);
      return close != null && end(node) + earlyBy + restShortfall > close;
    });
    return { date, earliestFlexibleStart, fixedStart, hasAfternoon, gapMinutes, unmeasured,
      lateStartMet: !earlyBy, restMet: !hasAfternoon || gapMinutes >= afternoon.minimum,
      fixed: constrained && stops.some(booking), closing, earlyBy, restShortfall };
  });
  // Compare minutes short of the requested times. Extra padding on one day
  // cannot offset a shortfall on another day.
  const score = days.reduce((total, day) => total - day.earlyBy - day.restShortfall, 0);
  return { days, score };
}

function clock(minute: number) {
  return [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function buildPreferenceReason(before: TripSnapshot, candidate: TripSnapshot, pref: ParsedPreference,
  locale: SupportedLocale, facts: ScheduleFacts = {}) {
  if (!pref.raw) return '';
  const en = locale === 'en';
  const local = (cn: string, tw: string, english: string) => en ? english : locale === 'zh-TW' ? tw : cn;
  const quote = en ? (/\p{Script=Han}/u.test(pref.raw) ? '' : ' ("' + pref.raw + '")') : '（「' + pref.raw + '」）';
  const { days } = evaluatePreferenceFit(before, candidate, pref, facts);
  const parts: string[] = [];
  let met = true;
  if (pref.lateStart) {
    const first = Math.min(...days.map(day => day.earliestFlexibleStart ?? Infinity));
    const fixed = Math.min(...days.map(day => day.fixedStart ?? Infinity));
    const target = clock(pref.minStartMinute ?? 600);
    if (first !== Infinity) {
      const actual = clock(first);
      const late = days.every(day => day.lateStartMet);
      met = late;
      parts.push(late
        ? local('可调行程均在 ' + target + ' 或之后开始', '可調行程均在 ' + target + ' 或之後開始', 'flexible stops start at ' + target + ' or later')
        : local('可调行程最早 ' + actual + ' 开始', '可調行程最早 ' + actual + ' 開始', 'the earliest flexible start is ' + actual));
    }
    if (fixed !== Infinity) {
      met = false;
      parts.push(local('固定安排仍在 ', '固定安排仍在 ', 'a fixed booking remains at ') + clock(fixed));
    }
  }
  if (pref.afternoonRest) {
    const applicable = days.filter(day => day.hasAfternoon);
    const gap = Math.min(...applicable.map(day => day.gapMinutes));
    met &&= gap !== Infinity && gap >= afternoon.minimum && !applicable.some(day => day.restShortfall && (day.fixed || day.closing));
    if (!applicable.length) parts.push(local('午后没有安排可供核验', '午後沒有安排可供核驗', 'there are no afternoon stops to check'));
    else if (!gap) parts.push(applicable.length === 1
      ? local('午后没有可用休息空档', '午後沒有可用休息空檔', 'there is no afternoon rest gap')
      : local('未能每天留出午后空档', '未能每天留出午後空檔', 'some afternoons have no rest gap'));
    else {
      const n = (applicable.length > 1 ? local('至少 ', '至少 ', 'at least ') : '') + gap;
      parts.push(local('午后有 ' + n + ' 分钟休息空档', '午後有 ' + n + ' 分鐘休息空檔', 'the afternoon rest gap is ' + n + ' min'));
      if (applicable.some(day => day.unmeasured)) {
        parts.push(local('未知路程按 30 分钟预留', '未知路程按 30 分鐘預留', 'allowing 30 min for unmeasured travel'));
      }
    }
  }
  if (!met && days.some(day => day.closing)) parts.push(local('需遵守闭馆时间', '需遵守閉館時間', 'venue closing hours apply'));
  if (!met && days.some(day => day.fixed) && !days.some(day => pref.lateStart && day.fixedStart != null)) {
    parts.push(local('已保留固定安排', '已保留固定安排', 'fixed bookings are unchanged'));
  }
  if (pref.relaxedBias && candidate.metadata?.pace === 'relaxed') {
    parts.push(local('已按轻松节奏核对时间和路线', '已按輕鬆節奏核對時間和路線', 'time and route constraints were checked at a relaxed pace'));
    if (!pref.lateStart && !pref.afternoonRest) met = false;
  }
  if (!parts.length) {
    met = false;
    parts.push(local('已结合时间和路线限制检查行程，未核实具体的时间调整',
      '已依時間和路線限制檢查行程，未核實具體的時間調整',
      'reviewed against time and route constraints without a verified timing change for this preference'));
  }
  const label = met ? local('已落实你的偏好', '已落實你的偏好', 'Preference applied')
    : local('已考虑你的偏好', '已考慮你的偏好', 'Preference noted');
  return label + quote + (en ? ': ' : '：') + parts.join(en ? ', ' : '，') + (en ? '.' : '。');
}

import type { PlanningProfile, PlanningQuestion } from '@huaixu/shared';
import { BadRequestException } from '@nestjs/common';
import { parseIsoDate } from '../common/date-contract';
import { inferDeparture, parseAnchors } from './anchors';

export const EMPTY_PROFILE: PlanningProfile = {
  destination: '', days: null, startDate: null, datesDecided: false, mood: null,
  transport: 'public', companions: 'couple', lateStart: true, notes: '',
};
export const PLANNING_CITIES: readonly string[] = ['杭州', '苏州', '上海', '北京', '成都', '南京', '西安', '厦门', '广州', '深圳', '重庆', '武汉', '长沙', '青岛', '天津', '宁波', '无锡', '扬州', '昆明', '大理', '丽江', '福州', '泉州', '济南', '郑州', '合肥', '南昌', '贵阳', '南宁', '海口', '三亚'];

function explicitlyCorrects(text: string, quote: string): boolean {
  const correction = /改成|改为|改去|改到|换成|换去|换到|这次|现在|重新|只(?:去|玩|留|待)/;
  return text.split(/[，。；;\n]/).some(clause => clause.includes(quote) && correction.test(clause)) || correction.test(quote);
}

const avoidanceVerb = /不能去|不要去|不想去|不去|避开|别去|不要安排|不安排/g;
const genericPlace = /太远|那么远|很远|远的|远一点|远一些|太累|累的|耗时|花钱|贵的|收费|高海拔|危险|刺激|户外|室外|室内|人多|热门|网红|拥挤|排队|赶路|爬山|徒步|费力|无障碍|轮椅|过敏|不能吃|不要吃|随便|未知|那里|这里|这些|那些|什么|哪些|某个|某些|所有|全部|任何|以外|之外|地方|地点|的景点|上午|下午|晚上|早上|小时|分钟|\d+点/;
const categoryOnly = /^(?:地方|地点|景点|景区|博物馆|美术馆|寺庙|公园|餐厅|酒吧|咖啡馆|商场|山|山区|郊区|市区|远处|远|路|那里|这里)$/;

function cleanAvoidanceBody(value: string): string {
  return value.split(/因为|由于|以免|免得|不然|但是|不过|但(?:我|还|想|要)|改(?:去|成|为)/)[0]
    .trim().replace(/^(?:那个|这个)/, '').replace(/(?:这个地方|那个地方|这个景点|那个景点|这两个地方|这几个地方|这几处|了吧|了|就行|即可|等地方|等景点)$/, '').replace(/(?<!酒)吧$/, '').trim();
}

function specificPlace(value: string, city: string): boolean {
  const name = value.replace(/^[“"「『《]|[”"」』》]$/g, '').trim();
  return name !== city && name !== `${city}市` && /^[\u4e00-\u9fffA-Za-z0-9·（）()\- ]{2,24}$/.test(name)
    && !genericPlace.test(name) && !categoryOnly.test(name) && !/^(?:我|你|他|她|它|我们|你们|他们)/.test(name);
}

function avoidanceClauses(text: string): { bodies: string[]; ambiguous: boolean } {
  const matches = [...text.matchAll(avoidanceVerb)];
  const bodies = matches.map((match, index) => {
    const start = match.index! + match[0].length;
    const next = index + 1 < matches.length ? matches[index + 1].index! : text.length;
    const segment = text.slice(start, next);
    const tail = segment.split(/[，。！？!?；;\n]/)[0];
    const adjacentVerb = index + 1 < matches.length && !/[，。！？!?；;\n]/.test(segment);
    let body = cleanAvoidanceBody(adjacentVerb ? tail.replace(/(?:并且|以及|同时|还有|或者|也|还|或|和|与|及)$/, '') : tail);
    // Also accept a simple suffix statement: "西湖不去了".
    if (!body) body = cleanAvoidanceBody((text.slice(0, match.index).split(/[，。！？!?；;\n]/).slice(-1)[0] || '').replace(/(?:都|也)$/, ''));
    return body;
  });
  const ambiguous = /不能不去|不得不去|不是不去|并非不去|不是不能去|不是不要去/.test(text)
    || bodies.some(body => /现在.*(?:又)?想去|又想去|又要去|还是.*去/.test(body));
  return { bodies, ambiguous };
}

export function splitPlacePhrases(body: string): string[] {
  return body.split(/以及|还有|、|与|及|\//).flatMap(part => {
    const result: string[] = [];
    let start = 0;
    for (let index = 0; index < part.length; index++) if (part[index] === '和') {
      const before = part.slice(start, index).trim();
      const after = part.slice(index + 1).trim();
      // Keep 和 inside 颐和园、文和友 and compounds such as 和平/和田.
      // A conjunction needs a complete name on both sides.
      if (before.length < 2 || after.length < 2 || /^[友平田合]/.test(after)) continue;
      result.push(before); start = index + 1;
    }
    result.push(part.slice(start));
    return result.map(value => value.trim().replace(/^[“"「『《]|[”"」』》]$/g, ''));
  });
}

export function extractAvoidPlaces(text: string, city: string): string[] {
  const parsed = avoidanceClauses(text);
  if (parsed.ambiguous) return [];
  return [...new Set(parsed.bodies.flatMap(splitPlacePhrases).filter(name => specificPlace(name, city)))].slice(0, 5);
}

function normalizedPlace(value: string, city: string): string {
  let name = value.replace(/[\s“”"「」『』《》()（）·-]/g, '').toLowerCase().replace(/(?:风景名胜区|风景区|景区|景点)$/, '');
  const withoutCity = name.replace(new RegExp(`^${city}(?:市)?`), '');
  if (withoutCity.length >= 2 && !categoryOnly.test(withoutCity)) name = withoutCity;
  return name;
}

export function isAvoidedPlace(title: string, profile: PlanningProfile): boolean {
  const normalizedTitle = normalizedPlace(title, profile.destination);
  return (profile.avoidPlaces || []).some(name => specificPlace(name, profile.destination)
    && normalizedTitle.includes(normalizedPlace(name, profile.destination)));
}

function coversAvoidanceBody(body: string, names: string[], city: string): boolean {
  if (!body || genericPlace.test(body)) return false;
  let remaining = normalizedPlace(body, city);
  let matched = false;
  for (const name of [...names].filter(value => specificPlace(value, city)).sort((a, b) => b.length - a.length)) {
    const normalizedName = normalizedPlace(name, city);
    if (remaining.includes(normalizedName)) { matched = true; remaining = remaining.split(normalizedName).join(''); }
  }
  return matched && /^(?:和|与|及|以及|还有|或|或者|都|也|、|\/)*$/.test(remaining);
}

/** Every negative place clause must be grounded and represented. Ambiguous,
 * category-wide and double-negative restrictions are not silently "solved". */
export function hasUnresolvedPlaceAvoidance(profile: PlanningProfile): boolean {
  const parsed = avoidanceClauses(profile.notes);
  if (parsed.ambiguous) return true;
  if (parsed.bodies.some(body => !coversAvoidanceBody(body, profile.avoidPlaces || [], profile.destination))) return true;
  const positive = [...profile.notes.matchAll(/(?:又想去|又要去|现在(?:又)?想去|还是(?:想)?去)\s*([^，。！？!?；;\n]+)/g)];
  return positive.some(match => (profile.avoidPlaces || []).some(name => match[1].includes(name)));
}

function lateStartQuote(text: string) {
  return text.match(/睡到自然醒|晚(?:一?点|一?些)(?:出发|出门)|(?:不(?:想|用|要|愿)?|别)(?:太)?早起(?:赶路)?|(?:不想|不要|别)太早(?:出发|出门)?|\bsleep\s+in\b|\bno\s+early\s+starts?\b/i)?.[0];
}

function refreshDeparture(profile: PlanningProfile, modelQuote?: string) {
  if (profile.origins?.constraints?.confirmed) return;
  const quote = modelQuote || profile.origins?.constraints?.quote;
  const inferred = inferDeparture(profile) || (quote && /[，,]/.test(quote) && profile.notes.includes(quote) && inferDeparture(profile, quote));
  if (inferred) {
    profile.anchors = [inferred.anchor];
    profile.origins = { ...profile.origins, constraints: { origin: 'inferred', confirmed: false, quote: inferred.quote } };
    profile.constraintsReviewed = true;
  } else if (profile.origins?.constraints?.origin === 'inferred') {
    delete profile.anchors;
    profile.origins = { ...profile.origins };
    delete profile.origins.constraints;
    profile.constraintsReviewed = false;
  }
}

/** Only obvious, user-supplied values; relative dates are never silently made concrete. */
export function initialProfile(prompt = ''): PlanningProfile {
  const found = PLANNING_CITIES.filter(city => prompt.includes(city));
  const duration = prompt.match(/(?:^|[^\d一二三四五六七八九十两])([一二三两]|\d+)\s*[天日]/)?.[1] ?? prompt.match(/\b([123])\s*days?\b/i)?.[1];
  const parsedDays = duration ? ({ 一: 1, 二: 2, 两: 2, 三: 3 }[duration] || Number(duration)) : null;
  const days = parsedDays && parsedDays >= 1 && parsedDays <= 3 ? parsedDays : null;
  const moodQuote = prompt.match(/美食|小吃|吃吃|好吃|吃饭/) || prompt.match(/博物馆|人文|历史/) || prompt.match(/自然|山水/) || prompt.match(/慢|轻松|不[^，。；\n]*累|不赶路/);
  const companionsQuote = prompt.match(/妈妈|爸爸|父母|孩子|带娃|家人/) || prompt.match(/一个人|独自|自己去/) || prompt.match(/朋友|闺蜜/);
  const transportQuote = prompt.match(/自驾|开车/) || prompt.match(/地铁|公交|公共交通/);
  const lateQuote = lateStartQuote(prompt);
  const earlyQuote = prompt.match(/早点出发|早起|看日出/)?.[0];
  const result: PlanningProfile = {
    ...EMPTY_PROFILE, notes: prompt, destination: found.length === 1 ? found[0] : '', days,
    mood: /美食|小吃|吃吃|好吃|吃饭/.test(prompt) ? 'food' : /博物馆|人文|历史/.test(prompt) ? 'culture' : /自然|山水/.test(prompt) ? 'nature' : /慢|轻松|不[^，。；\n]*累|不赶路/.test(prompt) ? 'slow' : null,
    companions: /妈妈|爸爸|父母|孩子|带娃|家人/.test(prompt) ? 'family' : /一个人|独自|自己去/.test(prompt) ? 'solo' : /朋友|闺蜜/.test(prompt) ? 'friends' : EMPTY_PROFILE.companions,
    transport: /自驾|开车/.test(prompt) ? 'drive' : EMPTY_PROFILE.transport,
    lateStart: Boolean(lateQuote) || !earlyQuote,
    origins: {},
  };
  const quoted: Record<string, string | undefined> = {
    destination: result.destination || undefined, duration: days ? duration : undefined,
    mood: moodQuote?.[0], companions: companionsQuote?.[0], transport: transportQuote?.[0], lateStart: lateQuote || earlyQuote,
  };
  for (const [field, quote] of Object.entries(quoted)) if (quote) result.origins![field] = { origin: 'inferred', confirmed: false, quote };
  const date = prompt.match(/\b\d{4}-\d{2}-\d{2}\b/)?.[0];
  if (date) {
    try {
      result.startDate = parseIsoDate(date, '出发日期').toISOString().slice(0, 10);
      result.datesDecided = true;
      result.origins!.dates = { origin: 'inferred', confirmed: false, quote: date };
    } catch { /* Invalid dates still need an explicit answer. */ }
  }
  result.avoidPlaces = extractAvoidPlaces(prompt, result.destination);
  if (result.avoidPlaces.length) result.origins!.avoidPlaces = { origin: 'inferred', confirmed: false };
  refreshDeparture(result);
  return result;
}

export function nextQuestion(profile: PlanningProfile): PlanningQuestion | null {
  if (!profile.destination) return { id: 'destination', title: '这一次，想去哪里？', hint: '先从国内一座城市开始。复杂路线也可以自己创建。', options: ['杭州', '苏州', '成都', '上海'].map(value => ({ value, label: value })) };
  if (!profile.days) return { id: 'duration', title: '留几天，慢慢感受它？', hint: '先安排 1–3 天，给旅行留一点余地。', options: [1, 2, 3].map(value => ({ value: String(value), label: `${value} 天` })) };
  if (!profile.datesDecided) return { id: 'dates', title: '出发日期定了吗？', hint: '没定也没关系，先为你安排相对日程。', options: [{ value: 'undecided', label: '还没定，先看看安排' }] };
  if (!profile.mood) return { id: 'mood', title: '这趟旅行，你最想收获什么？', hint: '不用面面俱到，选最有感觉的那个。', options: [
    { value: 'slow', label: '放空一下', description: '睡到自然醒，走走停停' },
    { value: 'culture', label: '感受人文', description: '在街巷与展馆里认识一座城' },
    { value: 'food', label: '好好吃一顿', description: '让当地味道成为旅行的一部分' },
    { value: 'nature', label: '亲近自然', description: '看看山水，呼吸新鲜空气' },
  ] };
  if (!profile.constraintsReviewed) return { id: 'constraints', title: '有什么一定要保留的安排？', hint: '比如返程车、已经预约的活动。没定日期时，请明确是第几天，不会替你猜“周日”。', options: [{ value: '[]', label: '没有，交给你安排', description: '本次不计入往返交通或预订项目' }, { value: 'fixed', label: '有，留住这段时间', description: '返程、抵达或已订活动' }] };
  return null;
}

export function answerProfile(profile: PlanningProfile, questionId: string, value: string): PlanningProfile {
  const p = { ...profile };
  switch (questionId) {
    case 'destination': {
      const destination = value.trim().replace(/市$/, '');
      if (!PLANNING_CITIES.includes(destination)) throw new BadRequestException('这座城市暂未开放智能规划，请使用手动创建。');
      p.destination = destination; break;
    }
    case 'duration': if (![1, 2, 3].includes(Number(value))) throw new BadRequestException('请选择 1–3 天'); else p.days = Number(value); break;
    case 'dates': p.startDate = value === 'undecided' ? null : parseIsoDate(value, '出发日期').toISOString().slice(0, 10); p.datesDecided = true; break;
    case 'mood': if (!['slow', 'culture', 'food', 'nature'].includes(value)) throw new BadRequestException('请选择一种旅行感受'); else p.mood = value as PlanningProfile['mood']; break;
    case 'transport': if (!['public', 'drive', 'mixed'].includes(value)) throw new BadRequestException('交通方式无效'); else p.transport = value as PlanningProfile['transport']; break;
    case 'companions': if (!['solo', 'couple', 'family', 'friends'].includes(value)) throw new BadRequestException('同行人数类型无效'); else p.companions = value as PlanningProfile['companions']; break;
    case 'lateStart': p.lateStart = value !== 'false'; break;
    case 'notes': {
      // Re-reading a changed idea must not keep an inference from the previous
      // text. Explicit questionnaire answers remain the user's source of truth.
      const refreshed = initialProfile(value.trim());
      const fields = { destination: 'destination', duration: 'days', dates: 'startDate', mood: 'mood', transport: 'transport', companions: 'companions', lateStart: 'lateStart' } as const;
      p.origins = { ...p.origins };
      for (const [question, field] of Object.entries(fields)) {
        const quote = refreshed.origins?.[question]?.quote;
        if (profile.origins?.[question]?.confirmed && (!quote || !explicitlyCorrects(refreshed.notes, quote))) continue;
        Object.assign(p, { [field]: refreshed[field] });
        if (question === 'dates') p.datesDecided = refreshed.datesDecided;
        delete p.origins[question];
        if (refreshed.origins?.[question]) p.origins[question] = refreshed.origins[question];
      }
      p.notes = refreshed.notes;
      p.avoidPlaces = extractAvoidPlaces(p.notes, p.destination);
      delete p.origins.avoidPlaces;
      if (p.avoidPlaces.length) p.origins.avoidPlaces = { origin: 'inferred', confirmed: false };
      p.constraintsReviewed = false; break;
    }
    case 'constraints': p.anchors = parseAnchors(value, p); p.constraintsReviewed = true; break;
    default: throw new BadRequestException('问题无效');
  }
  if (['destination', 'duration', 'dates'].includes(questionId) && p.anchors?.length) p.constraintsReviewed = false;
  p.origins = { ...p.origins, [questionId]: { origin: 'user', confirmed: true } };
  if (['destination', 'duration', 'dates', 'notes'].includes(questionId)) refreshDeparture(p);
  return p;
}

/** Interpret only fields grounded in a literal quote; direct answers always win. */
export function mergeInterpretation(profile: PlanningProfile, raw: string): PlanningProfile {
  const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')) as { fields?: Record<string, { value?: unknown; quote?: unknown }> };
  let result = { ...profile };
  const fields = parsed?.fields;
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) throw new Error('MODEL_SCHEMA_INVALID');
  for (const [key, detail] of Object.entries(fields)) {
    if (!['destination', 'duration', 'dates', 'mood', 'transport', 'companions', 'lateStart', 'avoidPlaces'].includes(key) || !detail || typeof detail.quote !== 'string' || !detail.quote.trim() || !profile.notes.includes(detail.quote)) continue;
    if (key === 'avoidPlaces') {
      const quote = detail.quote;
      if (!Array.isArray(detail.value) || detail.value.length < 1 || detail.value.length > 5 || !detail.value.every(name => typeof name === 'string' && specificPlace(name, result.destination) && quote.includes(name))) continue;
      const names = detail.value as string[];
      const parsedQuote = avoidanceClauses(detail.quote);
      if (!parsedQuote.bodies.length || parsedQuote.ambiguous || !parsedQuote.bodies.every(body => coversAvoidanceBody(body, names, result.destination))) continue;
      result.avoidPlaces = [...new Set([...(result.avoidPlaces || []), ...names])].slice(0, 5);
      result.origins = { ...result.origins, avoidPlaces: { origin: 'inferred', confirmed: false, quote: detail.quote.slice(0, 120) } };
      continue;
    }
    if (profile.origins?.[key]?.confirmed && !explicitlyCorrects(profile.notes, detail.quote)) continue;
    if (key === 'duration' && profile.anchors?.some(anchor => anchor.dayIndex > Number(detail.value))) continue;
    // A relative date cannot become a concrete calendar date without an explicit answer.
    if (key === 'dates' && (typeof detail.value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(detail.value) || !profile.notes.includes(detail.value))) continue;
    if (key === 'lateStart' && (typeof detail.value !== 'boolean' || lateStartQuote(profile.notes))) continue;
    try {
      result = answerProfile(result, key, String(detail.value));
      result.origins = { ...result.origins, [key]: { origin: 'inferred', confirmed: false, quote: detail.quote.slice(0, 120) } };
    } catch { /* ambiguous/unsupported values remain unanswered */ }
  }
  // A quoted span may join an explicit day and a departure across a comma.
  // Reconstruct the reservation from the quote, never from unverified model locations or times.
  const { value, quote } = fields.anchors || {};
  if (!result.anchors?.length && typeof quote === 'string' && quote && result.notes.includes(quote) && Array.isArray(value) && value.length === 1) {
    const inferred = inferDeparture(result, quote);
    if (inferred && value[0]?.kind === 'departure' && value[0].dayIndex === inferred.anchor.dayIndex && value[0].start === inferred.anchor.start) {
      refreshDeparture(result, quote);
    }
  }
  return result;
}

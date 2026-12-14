import { NodeType, type ImportRow } from '@huaixu/shared';
import { parseIsoDate } from '../common/date-contract';
import { dayKey, parseClock } from './schedule-utils';

const CLOCK_RANGE = /(?<!\d)((?:[01]?\d|2[0-3])[:：][0-5]\d)(?!\d)(?:\s*[-~～—–至到]\s*((?:[01]?\d|2[0-3])[:：][0-5]\d|24[:：]00)(?!\d))?/g;
const DAY = /^(?:(?:day\s*|d)(\d+)|第([一二三四五六七八九十]|\d+)[天日])\s*[:：-]?\s*/i;
const DATE = /(?<!\d)(\d{4}-\d{2}-\d{2})(?!\d)|(?<!\d)(?:(\d{4})年)?(\d{1,2})月(\d{1,2})日|今天|明天|明日|后天|後日|\btomorrow\b/i;
const DAY_PART = /(?:凌晨|早上|清晨|早晨|上午|中午|下午|傍晚|晚上|夜间)\s*$/;
const LOCK = /已买票|已购票|不能改|不可改|别动|不要动|(?<!不|非)固定|已锁定|已预订|订好了|(?<!未|没|没有)出票|(?<!\bnot )\b(?:booked|locked|fixed|non-refundable|cannot change|don['’]t move)\b/i;
const clock = (minute: number) => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
type Stop = Pick<ImportRow, 'dayIndex' | 'quote' | 'title' | 'type' | 'isLocked'>;

/** Use the first date in the paste, before any slow provider calls cross midnight. */
export function suggestImportStartDate(text: string, now = new Date()): string | undefined {
  const match = text.match(DATE);
  if (!match) return;
  const [label, iso, year, month, day] = match;
  if (iso || month) {
    const localYear = year ?? dayKey(now.toISOString(), 'Asia/Shanghai').slice(0, 4);
    const date = iso ?? [localYear, month.padStart(2, '0'), day.padStart(2, '0')].join('-');
    try {
      parseIsoDate(date, 'startDate');
      return date;
    } catch {
      return; // Impossible dates stay editable without suggesting a different day.
    }
  }
  const offset = label === '今天' ? 0 : /后天|後日/.test(label) ? 2 : 1;
  return dayKey(new Date(now.getTime() + offset * 86_400_000).toISOString(), 'Asia/Shanghai');
}

function category(title: string) {
  if (/酒店|宾馆|賓館|民宿|hotel/i.test(title)) return NodeType.ACCOMMODATION;
  if (/机场|機場|[车車东西南北東]站|高铁|高鐵|航班|airport|station/i.test(title)) return NodeType.TRANSPORT;
  if (/餐|饭|飯|火锅|火鍋|lunch|dinner/i.test(title)) return NodeType.DINING;
  if (/休息|午睡|\brest\b/i.test(title)) return NodeType.FREE_TIME;
  return NodeType.ATTRACTION;
}

/** Keep independent windows intact, including conflicts. Only fill missing times. */
function rowsFrom(stops: Stop[]): ImportRow[] {
  const next = new Map<number, number>();
  return stops.map(stop => {
    const [, from, to] = stop.quote.replace(/：/g, ':').matchAll(CLOCK_RANGE).next().value ?? [];
    const start = parseClock(from) ?? next.get(stop.dayIndex) ?? 9 * 60;
    const end = to === '24:00' ? 1440 : parseClock(to) ?? Math.min(start + 60, 1440);
    next.set(stop.dayIndex, Math.min(end + 30, 1439));
    return {
      ...stop, start: clock(start), end: clock(end), timeEstimated: !from, confidence: 'low',
    };
  });
}

function sourceStops(text: string) {
  const stops: Pick<Stop, 'dayIndex' | 'quote'>[] = [];
  let dayIndex = 1;
  for (const part of text.split(/[\r\n;；→]|->/)) {
    let line = part.trim().replace(/^(?:[-*•]|\d+[.、)])\s*/, '');
    const day = line.match(DAY);
    if (day) {
      const n = Number(day[1] ?? day[2]) || '一二三四五六七八九十'.indexOf(day[2]) + 1;
      if (n > 0 && Number.isSafeInteger(n)) dayIndex = n;
      line = line.slice(day[0].length);
    }
    // Multiple timed stops may share a line. Preserve the original text for review.
    const times = Array.from(line.matchAll(CLOCK_RANGE));
    const cuts = [0, ...times.slice(1).map(m => {
      const prefix = line.slice(0, m.index).match(DAY_PART)?.[0] ?? '';
      return m.index! - prefix.length;
    }), line.length];
    for (let i = 1; i < cuts.length; i++) {
      const quote = line.slice(cuts[i - 1], cuts[i]).trim();
      if (quote) stops.push({ dayIndex, quote });
    }
  }
  return stops;
}

export function parseImportRules(text: string): ImportRow[] {
  const stops: Stop[] = [];
  for (const { dayIndex, quote } of sourceStops(text)) {
    // Keep the original evidence intact, but don't send a booking note to the geocoder.
    const body = quote.replace(/[（(][^（）()]*[）)][，,。]?\s*$/, note => LOCK.test(note) ? '' : note).trim();
    const time = body.matchAll(CLOCK_RANGE).next().value;
    if (!time && (DATE.exec(body)?.[0] === body || /[一二两三四五六七八九十\d]+日游[：:，,。]?$/.test(body))) continue;
    // Removing an embedded clock can splice unrelated words into a fabricated title.
    const before = body.slice(0, time?.index).trim();
    const after = time ? body.slice(time.index! + time[0].length).trim() : '';
    const label = before && LOCK.exec(after)?.index === 0 ? before : after || before;
    const title = label.replace(/^[\s,:：，-]+|[\s,:：，。-]+$/g, '');
    if (!title || title.length > 120) continue;
    stops.push({ dayIndex, quote, title, type: category(title), isLocked: LOCK.test(quote) });
  }
  return rowsFrom(stops);
}

export function parseImportModel(text: string, output: string): ImportRow[] {
  const decoded = JSON.parse(output.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  if (!Array.isArray(decoded?.stops)) return [];
  const lines = sourceStops(text);
  const stops: Stop[] = [];
  for (const item of decoded.stops) {
    let quote = item?.quote;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    // A genuine quote paired with an invented name is just as unsafe as a fake quote.
    if (!title || title.length > 120 || typeof quote !== 'string' || !quote.includes(title) || !text.includes(quote)) continue;
    // A model sometimes cites only the place name. Recover its actual time
    // from an unambiguous source line instead of accepting model-supplied times.
    const matches = lines.filter(row => row.quote.includes(quote) || (quote.includes(row.quote) && row.quote.includes(title)));
    const original = matches.length === 1 ? matches[0] : undefined;
    if (original) quote = original.quote;
    const dayIndex = Number.isSafeInteger(item.dayIndex) && item.dayIndex > 0 ? item.dayIndex : original?.dayIndex ?? 1;
    const type = Object.values(NodeType).includes(item.type) ? item.type : category(title);
    // A model can flag other reservation wording, but cannot lock an unrelated stop.
    const isLocked = LOCK.test(quote) || (item.isLocked === true && /已预约|已付款|不可退|不能调整|\b(?:prepaid|reserved|confirmed reservation)\b/i.test(quote));
    stops.push({ title, quote, type, dayIndex, isLocked });
  }
  return rowsFrom(stops);
}

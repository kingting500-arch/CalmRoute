import { NodeType, type ImportRow } from '@huaixu/shared';
import { parseClock } from './schedule-utils';

const CLOCK_RANGE = /(?<!\d)((?:[01]?\d|2[0-3])[:：][0-5]\d)(?!\d)(?:\s*[-~～—–至到]\s*((?:[01]?\d|2[0-3])[:：][0-5]\d|24[:：]00)(?!\d))?/g;
const DAY = /^(?:(?:day\s*|d)(\d+)|第([一二三四五六七八九十]|\d+)[天日])\s*[:：-]?\s*/i;
const clock = (minute: number) => [Math.floor(minute / 60), minute % 60].map(n => String(n).padStart(2, '0')).join(':');
type Stop = Pick<ImportRow, 'dayIndex' | 'quote' | 'title' | 'type'>;

function category(title: string) {
  if (/酒店|宾馆|賓館|民宿|hotel/i.test(title)) return NodeType.ACCOMMODATION;
  if (/机场|機場|车站|車站|高铁|高鐵|航班|airport|station/i.test(title)) return NodeType.TRANSPORT;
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
      ...stop, start: clock(start), end: clock(end), timeEstimated: !to,
      isLocked: false, confidence: 'low',
    };
  });
}

export function parseImportRules(text: string): ImportRow[] {
  const stops: Stop[] = [];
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
    const cuts = [0, ...times.slice(1).map(m => m.index!), line.length];
    for (let i = 1; i < cuts.length; i++) {
      const quote = line.slice(cuts[i - 1], cuts[i]).trim();
      const title = quote.replace(CLOCK_RANGE, '').replace(/^[\s,:：，-]+|[\s,:：，-]+$/g, '');
      if (!title || title.length > 120 || !quote.includes(title)) continue;
      stops.push({ dayIndex, quote, title, type: category(title) });
    }
  }
  return rowsFrom(stops);
}

export function parseImportModel(text: string, output: string): ImportRow[] {
  const decoded = JSON.parse(output.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
  if (!Array.isArray(decoded?.stops)) return [];
  const lines = parseImportRules(text);
  const stops: Stop[] = [];
  for (const item of decoded.stops) {
    let quote = item?.quote;
    const title = typeof item?.title === 'string' ? item.title.trim() : '';
    // A genuine quote paired with an invented name is just as unsafe as a fake quote.
    if (!title || title.length > 120 || typeof quote !== 'string' || !quote.includes(title) || !text.includes(quote)) continue;
    // A model sometimes cites only the place name. Recover its actual time
    // from an unambiguous source line instead of accepting model-supplied times.
    const matches = lines.filter(row => row.quote.includes(quote));
    const original = matches.length === 1 ? matches[0] : undefined;
    if (original && !quote.match(CLOCK_RANGE)) quote = original.quote;
    const dayIndex = Number.isSafeInteger(item.dayIndex) && item.dayIndex > 0 ? item.dayIndex : original?.dayIndex ?? 1;
    const type = Object.values(NodeType).includes(item.type) ? item.type : category(title);
    stops.push({ title, quote, type, dayIndex });
  }
  return rowsFrom(stops);
}

import { BadRequestException } from '@nestjs/common';
import type { PlanDraft, PlanItem, PlanningAnchor, PlanningProfile } from '@huaixu/shared';

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const clock = (value: number) => `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
export function parseAnchors(value: string, profile: PlanningProfile): PlanningAnchor[] {
  let raw: unknown;
  try { raw = JSON.parse(value); } catch { throw new BadRequestException('请重新填写固定安排'); }
  if (!Array.isArray(raw) || raw.length > 3) throw new BadRequestException('最多保留 3 项固定安排；更复杂的预订请使用手动创建');
  const anchors: PlanningAnchor[] = raw.map(item => {
    if (!item || typeof item !== 'object' || !Number.isInteger(item.dayIndex) || item.dayIndex < 1 || item.dayIndex > (profile.days || 0)
      || !['arrival', 'departure', 'activity'].includes(item.kind) || item.city !== profile.destination
      || typeof item.title !== 'string' || !item.title.trim() || item.title.length > 60
      || typeof item.location !== 'string' || !item.location.trim() || item.location.length > 120
      || typeof item.start !== 'string' || !TIME.test(item.start) || typeof item.end !== 'string' || !TIME.test(item.end) || item.end <= item.start
      || !Number.isInteger(item.bufferMinutes) || item.bufferMinutes < 30 || item.bufferMinutes > 120) {
      throw new BadRequestException('请确认固定安排的城市、天数、地点和起止时间，缓冲需为 30–120 分钟');
    }
    return { dayIndex: item.dayIndex, kind: item.kind, city: item.city, title: item.title.trim(), location: item.location.trim(), start: item.start, end: item.end, bufferMinutes: item.bufferMinutes };
  });
  anchors.sort((a, b) => a.dayIndex - b.dayIndex || a.start.localeCompare(b.start));
  for (let day = 1; day <= (profile.days || 0); day++) {
    const fixed = anchors.filter(a => a.dayIndex === day);
    if (fixed.filter(a => a.kind === 'arrival').length > 1 || fixed.filter(a => a.kind === 'departure').length > 1
      || fixed.some((a, i) => (i > 0 && a.start < fixed[i - 1].end) || (a.kind === 'arrival' && i > 0) || (a.kind === 'departure' && i !== fixed.length - 1))) {
      throw new BadRequestException('固定安排有时间冲突；到达应在当天最前，返程应在最后');
    }
    if (fixed.some((a, i) => i > 0 && minutes(a.start) - a.bufferMinutes < minutes(fixed[i - 1].end) + fixed[i - 1].bufferMinutes)) {
      throw new BadRequestException('两项固定安排之间没有足够缓冲，请核对时间或缓冲长度');
    }
  }
  return anchors;
}

/** Fixed windows are user-confirmed facts. Free activities may move or be omitted,
 * but the engine never moves an anchor or claims its travel time was verified. */
export function preserveAnchors(draft: PlanDraft, profile: PlanningProfile): PlanDraft {
  if (!profile.anchors?.length) return draft;
  const anchors = parseAnchors(JSON.stringify(profile.anchors), profile);
  const result: PlanItem[] = [];
  let omitted = 0;
  for (let day = 1; day <= draft.days; day++) {
    const fixed = anchors.filter(a => a.dayIndex === day);
    if (!fixed.length) { result.push(...draft.items.filter(i => i.dayIndex === day)); continue; }
    const windows: Array<{ start: number; end: number }> = [];
    let cursor = profile.lateStart ? 600 : 540;
    for (const anchor of fixed) {
      const reserveStart = Math.max(0, minutes(anchor.start) - anchor.bufferMinutes);
      if (anchor.kind !== 'arrival' && reserveStart > cursor) windows.push({ start: cursor, end: Math.min(1140, reserveStart) });
      cursor = anchor.kind === 'departure' ? 1440 : Math.max(cursor, minutes(anchor.end) + anchor.bufferMinutes);
      result.push({ id: `fixed-${day}-${anchor.start}`, dayIndex: day, start: anchor.start, end: anchor.end, type: anchor.kind === 'activity' ? 'attraction' : 'transport', title: anchor.title, location: anchor.location, locked: true, reason: '你确认的固定安排，不会被自动移动。地点与预订信息以你的原始凭证为准。' });
      if (anchor.kind !== 'arrival' && reserveStart < minutes(anchor.start)) result.push({ id: `buffer-before-${day}-${anchor.start}`, dayIndex: day, start: clock(reserveStart), end: anchor.start, type: 'transport', title: `为${anchor.title}预留缓冲`, locked: true, reason: `按你确认的 ${anchor.bufferMinutes} 分钟预留，尚未核实到该地点的实际路程；若不足请增大缓冲。` });
      if (anchor.kind !== 'departure' && minutes(anchor.end) + anchor.bufferMinutes < 1440) result.push({ id: `buffer-after-${day}-${anchor.start}`, dayIndex: day, start: anchor.end, end: clock(minutes(anchor.end) + anchor.bufferMinutes), type: 'free', title: '抵达与转换安排的余地', locked: true, reason: `预留 ${anchor.bufferMinutes} 分钟，实际交通耗时仍需确认。` });
    }
    if (cursor < 1140) windows.push({ start: cursor, end: 1140 });
    let windowIndex = 0;
    for (const item of draft.items.filter(i => i.dayIndex === day)) {
      const duration = minutes(item.end) - minutes(item.start);
      // A map route from the original draft is no longer evidence after anchors
      // change the start/end places. Keep it as an explicitly unverified buffer.
      while (windows[windowIndex] && windows[windowIndex].start + duration > windows[windowIndex].end) windowIndex++;
      const window = windows[windowIndex];
      if (!window) { if (item.place) omitted++; continue; }
      result.push({ ...item, start: clock(window.start), end: clock(window.start + duration), ...(item.type === 'transport' ? { title: '地点间转场缓冲', reason: '固定安排改变了当天路线，此段时间尚未重新核实，请出发前确认导航。' } : {}) });
      window.start += duration;
    }
  }
  return { ...draft, quality: draft.quality === 'basic' ? 'basic' : 'partial', items: result.sort((a, b) => a.dayIndex - b.dayIndex || a.start.localeCompare(b.start)), notices: [...draft.notices, '固定安排按你确认的时间保留；与固定地点之间的交通未核实，已按你选择的缓冲预留。', ...(omitted ? [`为保留固定安排，${omitted} 个推荐地点未排入。`] : [])] };
}

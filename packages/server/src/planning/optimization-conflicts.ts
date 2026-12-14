import type { PitfallItem, SupportedLocale, TripSnapshot } from '@huaixu/shared';
import type { VerificationIssue } from './optimizer.service';

type Conflict = { code: PitfallItem['category'] | VerificationIssue['code'] | 'invalid_target' | 'day_boundary' | 'unchanged';
  nodeIds: string[]; date?: string };

const messages = {
  attraction_closed: ['与开放时间冲突，请勾选该项或调整日期。', '與開放時間衝突，請勾選該項或調整日期。', 'is closed at this time. Select the change or adjust the date.'],
  time_overlap: ['时间重叠，请一起调整时段。', '時間重疊，請一起調整時段。', 'have overlapping times. Adjust both time slots together.'],
  insufficient_commute: ['之间的路程时间不足。', '之間的交通時間不足。', 'need more travel time between stops.'],
  missing_buffer: ['没有留够换乘缓冲时间。', '沒有留夠轉乘緩衝時間。', 'need more transfer time.'],
  missed_deadline: ['按当前路程会错过固定班次。', '按目前路程會錯過固定班次。', 'would miss the fixed departure.'],
  locked_node: ['是固定安排，请保留原时段。', '是固定安排，請保留原時段。', 'is locked. Keep the original time.'],
  invalid_schedule: ['的时段无效。', '的時段無效。', 'has an invalid time slot.'],
  outside_trip_dates: ['超出行程日期。', '超出行程日期。', 'falls outside the trip dates.'],
  day: ['不能跨天调整。', '不能跨天調整。', 'cannot move to another day.'],
  start: ['会导致出发过早。', '會導致出發過早。', 'would start too early.'],
  meal: ['超出原用餐时段。', '超出原用餐時段。', 'falls outside the original meal window.'],
  route: ['之间的交通无法核实，请一起勾选相关路段。', '之間的交通無法核實，請一起勾選相關路段。', 'have an unverified connection. Select the related transfers.'],
  commute: ['会增加通勤时间。', '會增加通勤時間。', 'would increase travel time.'],
  backtracking: ['会增加折返。', '會增加折返。', 'would increase backtracking.'],
  comfort: ['会降低舒适度。', '會降低舒適度。', 'would reduce comfort.'],
  missing: ['缺少关联的安排，请一起勾选。', '缺少關聯的安排，請一起勾選。', 'needs a related change. Select both.'],
  unchanged: ['未产生可核验的改善，请勾选其他变更。', '未產生可核驗的改善，請勾選其他變更。', 'has no verified improvement. Select another change.'],
} as const;

export function describeConflicts(before: TripSnapshot, conflicts: Conflict[], locale: SupportedLocale, changed: string[]) {
  const names = new Map(before.nodes.map(node => [node.id, node]));
  const lang = locale === 'en' ? 2 : locale === 'zh-TW' ? 1 : 0;
  const reasons = conflicts.map(({ code, nodeIds, date }) => {
    const ids = nodeIds.length ? nodeIds : changed;
    const nodes = ids.map(id => names.get(id)).filter(node => node !== undefined);
    const title = nodes.map(node => lang === 2 ? '“' + node.title + '”' : '「' + node.title + '」').join(' → ')
      || ['当前选择', '目前選擇', 'This selection'][lang];
    if (code === 'attraction_closed' && date && new Date(date).getUTCDay() === 1
      && nodes.some(node => Array.isArray(node.metadata.closedWeekdays) && node.metadata.closedWeekdays.includes(1))) {
      return [
        '保留' + title + '会重新触发周一闭馆冲突，请勾选该项或调整日期。',
        '保留' + title + '會再次觸發週一閉館衝突，請勾選該項或調整日期。',
        title + ' is closed on Monday. Select the change or adjust the date.',
      ][lang];
    }
    const key = code === 'day_boundary' ? 'day' : code in messages ? code as keyof typeof messages : 'missing';
    return title + (lang === 2 ? ' ' : '') + messages[key][lang];
  });
  return [...new Set(reasons)];
}

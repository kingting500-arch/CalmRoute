import { BadRequestException } from '@nestjs/common';
export type AdjustmentAction = 'later' | 'relax' | 'rest_afternoon' | 'replace' | 'text' | 'delay30';

interface RuleCommand {
  action: 'later' | 'relax' | 'rest_afternoon';
  selectedDate?: string;
}

/** An unknown phrase may need the model. A known but impossible date is always an error. */
export function matchAdjustment(text: string, startDate: Date, endDate: Date, selectedDate?: string): RuleCommand | undefined {
  const value = text.trim().replace(/[，。！？,!.\s]/g, '');
  if (/^(?:晚點出門|晚一小時出發|startlater|leaveanhourlater)$/i.test(value)) return { action: 'later', selectedDate };
  if (/^(?:下午輕鬆點|下午轻松点|easierafternoon)$/i.test(value)) return { action: 'rest_afternoon', selectedDate };
  // A trailing instruction to keep an existing booking is compatible with
  // rest. Do not swallow requests to change the booking or other extra edits.
  const match = value.match(/^(?:第([一二三123])天)?(下午(?:不逛景点了?|休息|轻松点|留白(?:喝茶)?|喝茶)|晚一小时出发|晚点出门|轻松一点|轻松点|少安排点|慢一点|少走路)(?:(?:[01]?\d|2[0-3])[:：][0-5]\d(?:的)?(?:高铁|火车|航班)(?:别动|不要动|不变|照旧))?$/);
  if (!match) return;
  const index = match[1] ? ({ 一: 1, 二: 2, 三: 3 }[match[1]] || Number(match[1])) - 1 : null;
  const date = index === null ? selectedDate : new Date(startDate.getTime() + index * 86400_000).toISOString().slice(0, 10);
  if (date && (date < startDate.toISOString().slice(0, 10) || date > endDate.toISOString().slice(0, 10))) throw new BadRequestException('行程里没有这一天，请重新选择');
  return { action: match[2].startsWith('下午') ? 'rest_afternoon' : match[2].startsWith('晚') ? 'later' : 'relax', selectedDate: date };
}

export function understandAdjustment(text: string, startDate: Date, endDate: Date, selectedDate?: string): RuleCommand {
  const command = matchAdjustment(text, startDate, endDate, selectedDate);
  if (!command) throw new BadRequestException('这句话还不够明确。可以说“第二天下午不逛景点了”“晚一小时出发”或“轻松一点”，也可选择一个地点替换。');
  return command;
}

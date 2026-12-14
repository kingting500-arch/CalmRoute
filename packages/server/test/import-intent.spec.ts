import { describe, expect, it } from 'vitest';
import { parseImportModel, parseImportRules, suggestImportStartDate } from '../src/planning/import-parser';

describe('pasted local dates', () => {
  const shanghaiMidnight = new Date('2026-12-30T16:00:00Z');
  it.each([
    ['今天', '2026-12-31'], ['明天杭州一日游', '2027-01-01'], ['明日', '2027-01-01'],
    ['TOMORROW', '2027-01-01'], ['后天', '2027-01-02'], ['後日', '2027-01-02'],
    ['出发 2028-02-29', '2028-02-29'], ['12月31日出发', '2026-12-31'],
    ['今天西湖，明天灵隐寺', '2026-12-31'],
  ])('resolves %s using the Shanghai calendar', (text, expected) => {
    expect(suggestImportStartDate(text, shanghaiMidnight)).toBe(expected);
  });

  it('uses the Shanghai year for a month and day', () => {
    expect(suggestImportStartDate('1月2日', new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-02');
  });

  it.each(['明年', '第一天 18:00 西湖', '2027-02-29', '2月30日', '13月1日'])('omits missing or invalid dates in %s', text => {
    expect(suggestImportStartDate(text, shanghaiMidnight)).toBeUndefined();
  });
});

describe('source-grounded import locks and start times', () => {
  it.each([
    '已买票', '已购票', '不能改', '不可改', '别动', '不要动', '固定', '已锁定', '已预订', '订好了', '出票',
    'BOOKED', 'locked', 'fixed', 'non-refundable', 'cannot change', "don't move",
  ])('keeps the %s instruction local to its stop, even with a short model quote', marker => {
    const text = '上午09:00西湖，晚上18:00杭州东站高铁返程（' + marker + '）';
    const model = JSON.stringify({ stops: [
      { title: '西湖', quote: '西湖', isLocked: true },
      { title: '杭州东站', quote: '18:00杭州东站', isLocked: false },
    ] });
    for (const rows of [parseImportRules(text), parseImportModel(text, model)]) {
      expect(rows).toMatchObject([
        { title: '西湖', start: '09:00', timeEstimated: false, isLocked: false },
        { type: 'TRANSPORT', start: '18:00', end: '19:00', timeEstimated: false, isLocked: true },
      ]);
      expect(rows[1].quote).toContain(marker);
      expect(rows.every(row => text.includes(row.quote) && row.quote.includes(row.title))).toBe(true);
    }
  });

  it('keeps a place written before the time when the trailing text is a lock note', () => {
    expect(parseImportRules('杭州东站 18:00 已买票不能改')).toMatchObject([
      { title: '杭州东站', type: 'TRANSPORT', start: '18:00', timeEstimated: false, isLocked: true },
    ]);
  });

  it('grounds a model lock in a reservation without extending it to an ordinary activity', () => {
    const text = '灵隐寺（已预约）\n西湖\n23：30-24：00 休息';
    const model = JSON.stringify({ stops: ['灵隐寺', '西湖', '休息'].map(title => ({ title, quote: title, isLocked: true })) });
    expect(parseImportModel(text, model)).toMatchObject([
      { title: '灵隐寺', isLocked: true, timeEstimated: true },
      { title: '西湖', isLocked: false, timeEstimated: true },
      { title: '休息', isLocked: false, timeEstimated: false, start: '23:30', end: '24:00' },
    ]);
  });

  it('does not infer a lock from a transport mode, a negative statement or a substring', () => {
    const rows = parseImportRules('18:00 高铁返程\n尚未出票\n时间不固定\nnot booked\nunlocked');
    expect(rows.map(row => row.isLocked)).toEqual([false, false, false, false, false]);
  });
});

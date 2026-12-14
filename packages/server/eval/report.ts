import type { AiCall } from '@prisma/client';
import type { Audit } from './audit';
import type { checkDraft, configuration } from './inputs';
import { models } from './inputs';
import type { checkMap } from './map-check';

export interface Row {
  id: string;
  title: string;
  kind: 'golden' | 'pace' | 'adjustment' | 'paste';
  issues: string[];
  calls: AiCall[];
  source?: string;
  reason?: string;
  audit?: Audit;
  calmEdit?: boolean;
  pitfalls?: string[];
  weather?: string;
  routes?: string;
  draft?: ReturnType<typeof checkDraft>;
  gaps?: number[];
}

export interface Run {
  date: string;
  setup: ReturnType<typeof configuration>;
  probe?: Awaited<ReturnType<typeof checkMap>>;
  rows: Row[];
  failed?: boolean;
}

export function validCalls(row: Row) {
  const tasks = row.kind === 'paste' ? ['import', 'optimize'] : [row.kind === 'adjustment' ? 'adjustment' : 'optimize'];
  return row.calls.length === tasks.length && tasks.every(task => {
    const call = row.calls.find(item => item.task === task);
    const tier = task === 'optimize' ? 'primary' : 'light';
    return call?.status === 'success' && call.route === 'responses' && call.tier === tier && call.model === models[tier]
      && (call.inputTokens ?? 0) > 0 && (call.outputTokens ?? 0) > 0 && call.latencyMs >= 0;
  });
}

export function totals({ rows, setup, probe, failed }: Run) {
  const golden = rows.filter(row => row.kind === 'golden');
  const audited = rows.flatMap(row => row.audit ? [row.audit] : []);
  const sum = (key: 'newBlocking' | 'lockViolations' | 'fabricated' | 'numericDiscrepancies' | 'missingNodes') =>
    audited.reduce((n, a) => n + a[key], 0);
  const clean = (row: Row) => !!row.audit && !row.issues.length && validCalls(row);
  const improved = golden.filter(r => clean(r) && r.audit?.improved && r.calmEdit === undefined).length;
  const falseEdits = golden.filter(r => r.calmEdit).length;
  const fabricated = sum('fabricated') + rows.reduce((n, r) => n + (r.draft?.fabricated ?? 0), 0);
  const violations = [sum('newBlocking'), sum('lockViolations'), fabricated, falseEdits, sum('numericDiscrepancies'), sum('missingNodes')];
  const imports = rows.filter(row => row.kind === 'paste' && row.draft?.ok && clean(row)).length;
  const languages = ['zh-CN', 'zh-TW', 'en'].filter(locale => rows.some(row =>
    row.kind === 'adjustment' && row.id === locale && clean(row) && row.source === 'llm_verified')).length;
  const modelWins = golden.filter(row => row.source === 'llm_verified' && validCalls(row)).length;
  const passed = !failed && !!probe?.ok && !setup.missing.length && setup.validAI
    && golden.length === 12 && new Set(golden.map(r => r.id)).size === 12 && improved >= 10
    && golden.filter(r => r.calmEdit === false).length === 1 && violations.every(n => n === 0)
    && !audited.some(a => a.regressed) && rows.every(clean) && languages === 3 && imports >= 3
    && rows.some(row => row.kind === 'pace') && modelWins > 0;
  const observed = golden.filter(r => r.audit?.improved && r.calmEdit === undefined).length;
  return { passed, improved, violations, imports, languages, modelWins, observed, audited: audited.length };
}

// Rows are constructed only from fixture labels, local enums and verified numbers.
// Never put an error message, upstream body, URL, request text or free-form reason here.
const code = (reason?: string | null) =>
  !reason ? '—' : /^(?:CPA_HTTP_\d{3}|CPA_(?:UNAVAILABLE|TIMEOUT|CIRCUIT_OPEN|NOT_CONFIGURED|CONFIG_INVALID|STREAM_INVALID|STREAM_TRUNCATED|RESPONSE_FAILED|ABORTED)|MODEL_(?:PROPOSAL_REJECTED|BELOW_SOLVER|SCHEMA_INVALID)|BUDGET_(?:UNAVAILABLE|SETTLEMENT_FAILED))$/.test(reason) ? reason : 'OTHER';
const arrow = (a: number, b: number) => a + ' → ' + b;
export function renderReport(run: Run) {
  const { date, setup, probe, rows } = run;
  const { passed, improved, violations, imports, languages, modelWins, observed, audited } = totals(run);
  const calls = rows.flatMap(r => r.calls);
  const success = calls.filter(c => c.status === 'success' && c.route === 'responses');
  const totalTokens = (key: 'inputTokens' | 'outputTokens') =>
    success.length && success.every(c => c[key] !== null) ? success.reduce((sum, c) => sum + c[key]!, 0) : '—';
  const table = [
    '# CalmRoute T8 实测报告',
    '',
    '**' + (passed ? '通过' : '未通过') + '**　上海基准日 ' + date + '。线上证据完整且改善的主场景 ' + improved + '/12，要求至少 10。'
      + '三语调整 ' + languages + '/3，粘贴导入再优化 ' + imports + '/3。',
    '',
    '含降级结果在内，主场景中有 ' + observed + '/12 份行程经本地复算有改善。'
      + '其中采用通过校验的主模型提议共 ' + modelWins + ' 份。'
      + (modelWins ? '' : '尚未验证主模型提议能被实际采用。'),
    '',
    ...(run.failed ? ['运行异常中断，未完成的项目不能验收。', ''] : []),
    ...(setup.missing.length ? ['缺少环境变量 ' + setup.missing.join('、') + '。', ''] : []),
    ...(!setup.validAI ? ['AI 环境不完整或模型不符，未启用网关。', ''] : []),
    '腾讯地图 P5 步行探针' + (probe?.ok ? '通过' : '未验证') + '。原始时长 ' + (probe?.rawMinutes ?? '—')
      + ' 分钟，落库 ' + (probe?.minutes ?? '—') + ' 分钟，v3 独立键与二次缓存命中' + (probe?.versionedHit ? '已确认。' : '未确认。'),
    setup.weatherRequested ? '和风天气逐日覆盖情况见下表。' : '和风天气未配置，未验证线上天气风险。',
    '',
    '## 验收指标',
    '',
    '完成 ' + audited + '/19 份本地复算。'
      + (passed ? '' : '以下计数只覆盖已得到的结果，降级输出和缺失的线上调用不能证明真实链路零违规。'),
    '',
    '| 检查 | 观察值 | 要求 |', '| --- | ---: | ---: |',
    ...['新增阻塞', '锁定节点变化', '无依据地点', '平静行程误改', '数字偏差超限', '丢失节点']
      .map((title, i) => '| ' + title + ' | ' + (audited ? violations[i] : '—') + ' | 0 |'),
    '',
    '## 前后对比',
    '',
    '主集仅计 G01–G12。每次均用该次优化采集的同一份事实复算。提分或阻塞减少，并且分数、通勤、折返和节点完整性均未退步，才计为改善。'
      + '新增阻塞按日期、类别和节点匹配。分钟容差为 ±1，其余证明数值要求相符。',
    '',
    '| 编号与场景 | 舒适度 | 阻塞 | 通勤（分） | 实测有向边 | 天气 | 最终方案 | 调用或降级 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rows.map(r => {
      const a = r.audit;
      return '| ' + [r.id + ' ' + r.title, a ? arrow(a.scoreBefore, a.scoreAfter) : '—', a ? arrow(a.blockedBefore, a.blockedAfter) : '—',
        a ? arrow(a.commuteBefore, a.commuteAfter) : '—', r.routes, r.weather, r.source,
        [r.reason && code(r.reason), ...r.issues].filter(Boolean).join(' / ') || '已核验'].join(' | ') + ' |';
    }),
    '',
    '## 原行程风险与导入核验',
    '',
    ...rows.filter(r => r.kind === 'golden' || r.kind === 'pace').map(r =>
      '- ' + r.id + '　' + (r.pitfalls?.join('、') ?? '未完成') + (r.pitfalls?.length === 0 ? '无风险' : '')
        + (r.gaps ? '，按日转场空档 ' + r.gaps.join(' / ') + ' 分钟' : '')),
    '',
    ...rows.filter(r => r.kind === 'paste').map(({ id, draft: d }) => '- ' + id + (d
      ? '　' + d.source + '，逐字引用 ' + d.quoted + '/' + d.rows + '，地图定位 ' + d.located + '/' + d.rows
        + '，地点顺序与原文时段' + (d.exact ? '匹配' : '不符') + '，无依据地点 ' + d.fabricated : '　未完成提取')),
    '',
    '混合交通优先使用腾讯路线，直线估算不计入实测路段。缺少实测路线时，通勤列可能是距离估算或缺失坐标后的零值。周一闭馆取自样例约束。'
      + '只有真实预报为不利天气时才要求出现 weather_exposure。三语调整分别使用平静原稿，不计作未请求的改动。',
    '',
    'AI_UNVERIFIED 表示缺少成功的 Responses 调用或完整用量。MAP_INCOMPLETE 表示实测路线不足。'
      + '模型提议未通过核验时保留求解器结果并标记 MODEL_PROPOSAL_REJECTED。'
      + '规则调整、规则导入及确证不足的结果均不计入对应的线上成功数。',
    '',
    '## AiCall 记录',
    '',
    '独立临时 PostgreSQL 中成功完成 /v1/responses 的调用 ' + success.length + '/' + calls.length
      + '，计划 22 次。输入 / 输出 token 合计 ' + totalTokens('inputTokens') + ' / ' + totalTokens('outputTokens') + '。'
      + '熔断等本地拒绝不产生 AiCall。',
    '',
    '| 编号 | 任务 | 模型 | 路由 | 输入 | 输出 | 毫秒 | 状态 |',
    '| --- | --- | --- | --- | ---: | ---: | ---: | --- |',
    ...rows.flatMap(row => row.calls.map(c => '| ' + [row.id, ['import', 'adjustment', 'optimize'].includes(c.task) ? c.task : 'other',
      Object.values(models).includes(c.model) ? c.model : 'other', c.route === 'responses' ? 'responses' : 'other',
      c.inputTokens ?? '—', c.outputTokens ?? '—', c.latencyMs, c.status === 'success' ? 'success' : code(c.degradedReason)].join(' | ') + ' |')),
    '',
    '复跑命令为 `pnpm --filter @huaixu/server run eval:live`。每次使用新库，结束后清理。未通过时返回非零退出码。',
    '',
  ];
  return table.join('\n');
}

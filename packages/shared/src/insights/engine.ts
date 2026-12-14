import { NodeType } from '../enums/nodeType';
import { Risk, TripChecklistItem, TripDerived } from '../types/analysis';
import {
  InsightBuildContext,
  InsightEnrichments,
  InsightPriority,
  RouteFact,
  TripInsight,
  TripRecommendation,
  TripSnapshot,
} from '../types/insight';
import { TripNode } from '../types/node';
import {
  compareTripNodes, dayKey, estimateMinutes, getDaySpan, groupDays, isLocked, isStop, MINUTE_MS, minuteOfDay, parseClock,
} from './schedule';
import { dayLoad, evaluateSchedule } from './comfort';

export { compareTripNodes } from './schedule';

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

function recommendationId(kind: string, nodeIds: string[], discriminator = ''): string {
  return `rec_${stableHash([kind, ...nodeIds, discriminator].join('|'))}`;
}

function metadata(node: TripNode): Record<string, unknown> {
  return node.metadata && typeof node.metadata === 'object' && !Array.isArray(node.metadata)
    ? node.metadata
    : {};
}

function buildChecklist(snapshot: TripSnapshot, nodes: TripNode[]): TripChecklistItem[] {
  const days = getDaySpan(snapshot.startDate, snapshot.endDate);
  const hasNode = (type: NodeType, date: string) =>
    nodes.some(node => node.type === type && dayKey(node.startTime, snapshot.timeZone) === date);
  const hasAnchor = nodes.some(node =>
    [NodeType.ATTRACTION, NodeType.DINING, NodeType.FREE_TIME].includes(node.type),
  );

  return [
    {
      key: 'outbound_transport',
      title: '去程交通',
      description: '先确认抵达时间，后续安排才有可靠锚点。',
      done: hasNode(NodeType.TRANSPORT, snapshot.startDate),
    },
    {
      key: 'accommodation',
      title: '住宿安排',
      description: days > 1 ? '多日行程需要至少一处住宿。' : '当天往返无需住宿。',
      done: days === 1 || nodes.some(node => node.type === NodeType.ACCOMMODATION),
    },
    {
      key: 'core_anchor',
      title: '核心安排',
      description: '至少选择一个景点、餐饮或自由活动作为核心。',
      done: hasAnchor,
    },
    {
      key: 'return_transport',
      title: '返程交通',
      description: '确认返程时间，避免最后一天失去边界。',
      done: days === 1 || hasNode(NodeType.TRANSPORT, snapshot.endDate),
    },
  ];
}

function pushRecommendation(
  recommendations: TripRecommendation[],
  value: Omit<TripRecommendation, 'id'> & { discriminator?: string },
): void {
  const { discriminator = '', ...recommendation } = value;
  const id = recommendationId(recommendation.kind, recommendation.affectedNodeIds, discriminator);
  if (!recommendations.some(item => item.id === id)) recommendations.push({ id, ...recommendation });
}

function priorityRank(priority: InsightPriority): number {
  return priority === 'blocking' ? 0 : priority === 'important' ? 1 : 2;
}


export function buildCoreInsight(snapshot: TripSnapshot, context: InsightBuildContext): TripInsight {
  const nodes = [...snapshot.nodes].sort(compareTripNodes);
  const risks: Risk[] = [];
  const recommendations: TripRecommendation[] = [];

  for (let index = 0; index < nodes.length; index += 1) {
    const node = nodes[index];
    const nodeDay = dayKey(node.startTime, snapshot.timeZone);
    if (nodeDay < snapshot.startDate || nodeDay > snapshot.endDate) {
      pushRecommendation(recommendations, {
        kind: 'outside_trip_dates',
        priority: 'blocking',
        sources: ['rules'],
        confidence: 'high',
        title: `${node.title} 不在行程日期内`,
        reason: `该安排落在 ${nodeDay}，超出了 ${snapshot.startDate} 至 ${snapshot.endDate}。`,
        affectedNodeIds: [node.id],
        evidence: [{ code: 'node_day', label: '安排日期', value: nodeDay }],
        action: { mode: 'open_editor', label: '修改日期' },
      });
    }

    const flexibleMeal = node.type === NodeType.DINING && (!isLocked(node) || node.metadata.flexibleMeal === true);
    if (!node.location.trim() && !(Number.isFinite(node.latitude) && Number.isFinite(node.longitude))
      && node.type !== NodeType.FREE_TIME && !flexibleMeal && isStop(node)) {
      pushRecommendation(recommendations, {
        kind: 'complete_location',
        priority: 'optional',
        sources: ['rules'],
        confidence: 'high',
        title: `补充 ${node.title} 的地点`,
        reason: '缺少地点时无法核对通勤时间。',
        affectedNodeIds: [node.id],
        evidence: [{ code: 'missing_location', label: '地点', value: '未填写' }],
        action: { mode: 'open_editor', label: '去选地点' },
      });
    }

    if (node.type === NodeType.ATTRACTION) {
      const meta = metadata(node);
      const open = parseClock(meta.openTime);
      const close = parseClock(meta.closeTime);
      const start = minuteOfDay(node.startTime, snapshot.timeZone);
      const end = minuteOfDay(node.endTime, snapshot.timeZone);
      if (open != null && start < open) {
        risks.push({ level: 'warning', type: 'attraction_closed', message: `“${node.title}”到达时可能尚未开放。`, nodeIds: [node.id] });
        pushRecommendation(recommendations, {
          kind: 'adjust_open_hours', priority: 'important', sources: ['rules'], confidence: 'high',
          title: `把 ${node.title} 调到开放后`, reason: `计划到达早于填写的开放时间 ${String(meta.openTime)}。`,
          affectedNodeIds: [node.id], evidence: [{ code: 'open_time', label: '开放时间', value: String(meta.openTime) }],
          action: { mode: 'open_editor', label: '调整时间' }, discriminator: 'open',
        });
      }
      if (close != null && end > close) {
        risks.push({ level: 'warning', type: 'attraction_closed', message: `“${node.title}”结束时可能已经关闭。`, nodeIds: [node.id] });
        pushRecommendation(recommendations, {
          kind: 'adjust_open_hours', priority: 'important', sources: ['rules'], confidence: 'high',
          title: `让 ${node.title} 在关闭前结束`, reason: `计划结束晚于填写的关闭时间 ${String(meta.closeTime)}。`,
          affectedNodeIds: [node.id], evidence: [{ code: 'close_time', label: '关闭时间', value: String(meta.closeTime) }],
          action: { mode: 'open_editor', label: '调整时间' }, discriminator: 'close',
        });
      }
    }

    const next = nodes[index + 1];
    if (!next) continue;
    const gapMinutes = Math.floor((Date.parse(next.startTime) - Date.parse(node.endTime)) / MINUTE_MS);
    if (gapMinutes < 0) {
      const overlap = Math.abs(gapMinutes);
      const locked = isLocked(next);
      risks.push({ level: 'error', type: 'time_overlap', message: `“${node.title}”和“${next.title}”时间重叠。`, nodeIds: [node.id, next.id] });
      pushRecommendation(recommendations, {
        kind: 'resolve_overlap', priority: 'blocking', sources: ['rules'], confidence: 'high',
        title: locked ? `避开固定安排 ${next.title}` : `将 ${next.title} 后移 ${overlap} 分钟`, reason: `前一项尚未结束，已重叠 ${overlap} 分钟。`,
        affectedNodeIds: [node.id, next.id], evidence: [{ code: 'overlap', label: '重叠时长', value: overlap, unit: '分钟' }],
        action: locked ? { mode: 'open_editor', label: '调整前一项' }
          : { mode: 'one_tap', label: '后移后一项', operation: 'shift_node', params: { nodeId: next.id, shiftMinutes: overlap } },
      });
      continue;
    }
    if (node.type === NodeType.TRANSPORT || next.type === NodeType.TRANSPORT || !isStop(node) || !isStop(next)
      || nodeDay !== dayKey(next.startTime, snapshot.timeZone)) continue;
    const estimated = estimateMinutes(node, next, snapshot.metadata?.preferredTransport);
    const required = estimated ?? 30;
    if (gapMinutes < required) {
      risks.push({ level: 'warning', type: 'insufficient_commute', message: `“${node.title}”到“${next.title}”的路上时间可能不足。`, nodeIds: [node.id, next.id] });
      pushRecommendation(recommendations, {
        kind: 'add_commute', priority: 'important', sources: ['rules'], confidence: estimated == null ? 'low' : 'medium',
        title: `给 ${node.title} 和 ${next.title} 留出路程`,
        reason: estimated == null ? `目前只留了 ${gapMinutes} 分钟，且地点坐标不完整。` : `直线距离粗估需要约 ${required} 分钟，目前只留了 ${gapMinutes} 分钟。`,
        affectedNodeIds: [node.id, next.id], evidence: [
          { code: 'available_gap', label: '已有间隔', value: gapMinutes, unit: '分钟' },
          { code: 'estimated_commute', label: '粗估通勤', value: required, unit: '分钟' },
        ],
        action: estimated == null || isLocked(next)
          ? { mode: 'open_editor', label: '补地点或时间' }
          : { mode: 'preview', label: '预览补路程', operation: 'insert_commute_and_shift', params: { fromNodeId: node.id, toNodeId: next.id, durationMinutes: required } },
      });
    }
  }

  const checklist = buildChecklist(snapshot, nodes);
  const pending = checklist.filter(item => !item.done);
  const missingKinds: Record<string, TripRecommendation['kind']> = {
    outbound_transport: 'fill_missing_transport',
    accommodation: 'fill_missing_accommodation',
    core_anchor: 'fill_missing_anchor',
    return_transport: 'fill_missing_transport',
  };
  pending.forEach(item => pushRecommendation(recommendations, {
    kind: missingKinds[item.key], priority: 'important', sources: ['rules'], confidence: 'high',
    title: `补齐${item.title}`, reason: item.description, affectedNodeIds: [],
    evidence: [{ code: item.key, label: item.title, value: '待补' }],
    action: { mode: 'open_editor', label: '接着安排' }, discriminator: item.key,
  }));

  groupDays(nodes, snapshot.timeZone).forEach((dayNodes, date) => {
    const { active, hours, limit, scenic, scenicLimit, first, last, early, late } = dayLoad(snapshot, dayNodes);
    if (hours > limit || scenic > scenicLimit) pushRecommendation(recommendations, {
      kind: 'reduce_day_load', priority: 'optional', sources: ['rules'], confidence: 'high',
      title: `${date} 的安排偏满`, reason: hours > limit
        ? `活动总时长约 ${hours.toFixed(1)} 小时，超过当前节奏的 ${limit} 小时参考线。`
        : `共安排 ${scenic} 个景点，超过当前节奏建议的 ${scenicLimit} 个。`,
      affectedNodeIds: active.map(node => node.id), evidence: [{ code: 'scheduled_hours', label: '安排时长', value: Number(hours.toFixed(1)), unit: '小时' }],
      action: { mode: 'open_editor', label: '查看当天' }, discriminator: date,
    });
    if (first < early || last > late) pushRecommendation(recommendations, {
      kind: 'protect_rest', priority: 'optional', sources: ['rules'], confidence: 'high',
      title: `${date} 注意休息时间`, reason: first < early ? '当天开始得比较早。' : '当天结束得比较晚。',
      affectedNodeIds: active.map(node => node.id), evidence: [{ code: 'day_window', label: '活动跨度', value: `${Math.floor(first / 60)}:${String(first % 60).padStart(2, '0')}-${Math.floor(last / 60)}:${String(last % 60).padStart(2, '0')}` }],
      action: { mode: 'open_editor', label: '查看当天' }, discriminator: date,
    });
  });

  const { score, bars, pitfalls } = evaluateSchedule(snapshot);
  const comfortScore = nodes.length ? score : null;
  for (const pitfall of pitfalls) {
    if (pitfall.category === 'attraction_closed'
      && !risks.some(risk => risk.type === 'attraction_closed' && risk.nodeIds[0] === pitfall.nodeIds[0])) {
      risks.push({ type: 'attraction_closed', level: 'error', message: pitfall.message, nodeIds: pitfall.nodeIds });
    }
  }
  const completionPercent = Math.round((checklist.length - pending.length) / checklist.length * 100);
  const overview = {
    completionPercent,
    pendingCount: pending.length,
    riskCount: risks.length,
    unresolvedCount: pending.length + risks.length,
    nodeCount: nodes.length,
    checklist,
  };
  recommendations.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.id.localeCompare(b.id));

  return {
    schemaVersion: 1,
    engineVersion: context.engineVersion,
    snapshotId: context.snapshotId,
    inputHash: context.inputHash,
    tripId: snapshot.tripId,
    tripRevision: snapshot.revision,
    generatedAt: context.generatedAt,
    status: 'complete',
    readiness: { score: completionPercent, missingKeys: pending.map(item => item.key) },
    comfort: { score: comfortScore, bars, confidence: nodes.length > 0 ? 'high' : 'low' },
    analysis: { risks, comfortScore },
    pitfalls,
    overview,
    recommendations,
    coverage: {
      rules: { status: 'complete', checkedAt: context.generatedAt },
      map: { status: 'not_requested' },
      weather: { status: 'not_requested' },
      ai: { status: 'not_configured' },
    },
    attributions: [],
  };
}

function routeRecommendation(snapshot: TripSnapshot, fact: RouteFact): TripRecommendation | null {
  const from = snapshot.nodes.find(node => node.id === fact.fromNodeId);
  const to = snapshot.nodes.find(node => node.id === fact.toNodeId);
  if (!from || !to) return null;
  const gap = Math.floor((Date.parse(to.startTime) - Date.parse(from.endTime)) / MINUTE_MS);
  if (gap >= fact.durationMinutes) return null;
  return {
    id: recommendationId('add_commute', [from.id, to.id], fact.source),
    kind: 'add_commute',
    priority: 'important',
    sources: ['map'],
    confidence: fact.confidence,
    title: `为 ${from.title} 到 ${to.title} 预留路程`,
    reason: `地图估算约 ${fact.durationMinutes} 分钟，目前只有 ${Math.max(0, gap)} 分钟。`,
    affectedNodeIds: [from.id, to.id],
    evidence: [
      { code: 'available_gap', label: '已有间隔', value: Math.max(0, gap), unit: '分钟' },
      { code: 'map_commute', label: '地图通勤', value: fact.durationMinutes, unit: '分钟' },
    ],
    action: isLocked(to) ? { mode: 'open_editor', label: '调整前一项' } : {
      mode: 'preview',
      label: '预览补路程',
      operation: 'insert_commute_and_shift',
      params: { fromNodeId: from.id, toNodeId: to.id, durationMinutes: fact.durationMinutes },
    },
  };
}

function routeOptimizationRecommendation(
  snapshot: TripSnapshot,
  fact: NonNullable<InsightEnrichments['routeOptimizations']>[number],
): TripRecommendation | null {
  const byId = new Map(snapshot.nodes.map(node => [node.id, node]));
  const current = fact.currentNodeIds.map(nodeId => byId.get(nodeId));
  const suggested = fact.suggestedNodeIds.map(nodeId => byId.get(nodeId));
  if (current.some(node => !node) || suggested.some(node => !node)) return null;
  const currentTitles = current.map(node => node!.title);
  const suggestedTitles = suggested.map(node => node!.title);
  if (fact.estimatedSavingsMinutes <= 0 || currentTitles.join('\u0000') === suggestedTitles.join('\u0000')) return null;
  return {
    id: recommendationId('route_reorder', fact.currentNodeIds, fact.suggestedNodeIds.join('|')),
    kind: 'route_reorder',
    priority: 'optional',
    sources: ['map'],
    confidence: fact.confidence,
    title: '这组地点可以少走一些回头路',
    reason: `地图坐标粗排预计可节省约 ${fact.estimatedSavingsMinutes} 分钟。应用前会校验行程版本，并保留每个地点原有时长和节点间隔。`,
    affectedNodeIds: fact.currentNodeIds,
    evidence: [
      { code: 'current_order', label: '当前顺序', value: currentTitles.join(' → ') },
      { code: 'suggested_order', label: '建议顺序', value: suggestedTitles.join(' → ') },
      { code: 'estimated_savings', label: '预计节省', value: fact.estimatedSavingsMinutes, unit: '分钟' },
    ],
    action: {
      mode: 'preview',
      label: '预览并应用顺序',
      operation: 'reorder_nodes',
      params: {
        currentNodeIds: fact.currentNodeIds.join(','),
        orderedNodeIds: fact.suggestedNodeIds.join(','),
      },
    },
  };
}

export function mergeInsightEnrichments(
  core: TripInsight,
  snapshot: TripSnapshot,
  enrichments: InsightEnrichments,
): TripInsight {
  const coveredPairs = new Set((enrichments.routes ?? []).map(route => `${route.fromNodeId}:${route.toNodeId}`));
  const { score, bars, pitfalls } = evaluateSchedule(snapshot, enrichments);
  const comfortScore = snapshot.nodes.length ? score : null;
  const risks = core.analysis.risks.filter(risk =>
    risk.type !== 'insufficient_commute' || !coveredPairs.has(risk.nodeIds.join(':')),
  );
  for (const item of pitfalls) {
    if (item.category === 'insufficient_commute' && coveredPairs.has(item.nodeIds.join(':'))) {
      risks.push({ level: 'warning', type: item.category, message: item.message, nodeIds: item.nodeIds });
    }
  }
  const located = new Set(enrichments.places?.map(place => place.nodeId));
  const recommendations = core.recommendations.filter(item => {
    if (item.kind === 'complete_location') return !located.has(item.affectedNodeIds[0]);
    return item.kind !== 'add_commute' || !coveredPairs.has(`${item.affectedNodeIds[0]}:${item.affectedNodeIds[1]}`);
  });
  (enrichments.routes ?? []).forEach(fact => {
    const recommendation = routeRecommendation(snapshot, fact);
    if (recommendation) recommendations.push(recommendation);
  });
  (enrichments.routeOptimizations ?? []).forEach(fact => {
    const recommendation = routeOptimizationRecommendation(snapshot, fact);
    if (recommendation) recommendations.push(recommendation);
  });

  (enrichments.weather ?? []).filter(fact => fact.adverse).forEach(fact => {
    const affected = snapshot.nodes.filter(node =>
      [NodeType.ATTRACTION, NodeType.FREE_TIME].includes(node.type)
      && node.metadata.outdoor !== false && node.metadata.isOutdoor !== false
      && dayKey(node.startTime, snapshot.timeZone) === fact.date,
    );
    if (affected.length === 0) return;
    pushRecommendation(recommendations, {
      kind: 'weather_swap', priority: 'optional', sources: ['weather'], confidence: 'medium',
      title: `${fact.date} 准备一个室内备选`, reason: `预报为${fact.summary}，户外安排可能受影响。`,
      affectedNodeIds: affected.map(node => node.id), evidence: [{ code: 'weather_summary', label: '天气预报', value: fact.summary }],
      action: { mode: 'open_editor', label: '查看户外安排' }, discriminator: fact.date,
    });
  });

  recommendations.sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || a.id.localeCompare(b.id));
  const mapCoverage = enrichments.coverage?.map ?? core.coverage.map;
  const weatherCoverage = enrichments.coverage?.weather ?? core.coverage.weather;
  const degraded = [mapCoverage.status, weatherCoverage.status].some(status =>
    status === 'partial' || status === 'unavailable' || status === 'timeout',
  );
  const attributions = [mapCoverage.attribution, weatherCoverage.attribution]
    .filter((value): value is NonNullable<typeof value> => Boolean(value));

  return {
    ...core,
    generatedAt: enrichments.refreshedAt ?? core.generatedAt,
    status: degraded ? 'partial' : 'complete',
    pitfalls,
    comfort: { ...core.comfort, score: comfortScore, bars },
    analysis: { risks, comfortScore },
    overview: { ...core.overview, riskCount: risks.length, unresolvedCount: core.overview.pendingCount + risks.length },
    recommendations,
    coverage: { ...core.coverage, map: mapCoverage, weather: weatherCoverage },
    attributions: [...new Map(attributions.map(item => [item.provider, item])).values()],
  };
}

export function insightToDerived(insight: TripInsight): TripDerived {
  return { analysis: insight.analysis, overview: insight.overview };
}

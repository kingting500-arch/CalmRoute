import { NodeType, type PlanDraft, type PlanItem, type PlanningAnchor } from '@huaixu/shared';
import { parseIsoDate } from '../common/date-contract';
import { assertDraft } from './scheduler';

export const NODE_TYPES: Record<PlanItem['type'], NodeType> = { attraction: NodeType.ATTRACTION, dining: NodeType.DINING, transport: NodeType.TRANSPORT, free: NodeType.FREE_TIME };
/** V2 drafts use relative days, while the existing Trip contract uses enum types and RFC3339. */
export function materializeDraft(draft: PlanDraft, startDate: string, anchors: PlanningAnchor[] = []) {
  assertDraft(draft);
  const start = parseIsoDate(startDate, '出发日期');
  return draft.items.map((item, sortOrder) => {
    const date = new Date(start.getTime() + (item.dayIndex - 1) * 86400_000).toISOString().slice(0, 10);
    const anchor = item.locked && anchors.find(a => a.dayIndex === item.dayIndex && a.start === item.start && a.end === item.end);
    const metadata = {
      locked: Boolean(item.locked), executionStatus: 'pending',
      ...(anchor ? { anchorKind: anchor.kind, bufferMinutes: anchor.bufferMinutes } : {}),
      ...(item.place ? { source: 'tencent_map', placeId: item.place.id, checkedAt: item.place.checkedAt } : {}),
      ...(item.type === 'transport' && !item.locked ? { kind: 'commute' } : {}),
      ...(item.type === 'dining' && !item.locked && !item.place && !item.location ? { flexibleMeal: true } : {}),
    };
    return { type: NODE_TYPES[item.type], title: item.title, location: item.place?.address || item.location || '', latitude: item.place?.latitude, longitude: item.place?.longitude, startTime: new Date(`${date}T${item.start}:00+08:00`), endTime: new Date(`${date}T${item.end}:00+08:00`), sortOrder, notes: item.reason, metadata };
  });
}

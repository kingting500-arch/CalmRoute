import { Prisma, TripNode, Trip } from '@prisma/client';
import { NodeType } from '@huaixu/shared';

/**
 * Parse TripNode.metadata from JSON string back to object.
 * Prisma stores metadata as a stringified JSON to keep SQLite-compatible;
 * API responses MUST return it as an object so clients don't have to parse.
 * Malformed JSON is treated as empty object rather than 500.
 */
export function jsonObject(value: Prisma.JsonValue | string | null | undefined): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== 'string') return {};
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : {};
  } catch {
    return {};
  }
}

export function serializeNode(node: TripNode) {
  return {
    ...node,
    type: node.type as NodeType,
    startTime: node.startTime.toISOString(),
    endTime: node.endTime.toISOString(),
    createdAt: node.createdAt.toISOString(),
    updatedAt: node.updatedAt.toISOString(),
    metadata: jsonObject(node.metadata),
  };
}

type TripWithOptionalNodes = Trip & { nodes?: TripNode[] };

/**
 * Normalise Trip response shape:
 * - nullable fields (comfortScore, shareToken, shareExpiresAt) stay explicit null (never undefined)
 * - nested nodes go through serializeNode so metadata is an object
 */
export function serializeTrip<T extends TripWithOptionalNodes>(trip: T) {
  const { nodes, ...rest } = trip as TripWithOptionalNodes & Record<string, unknown>;
  return {
    ...rest,
    startDate: trip.startDate.toISOString().slice(0, 10),
    endDate: trip.endDate.toISOString().slice(0, 10),
    createdAt: trip.createdAt.toISOString(),
    updatedAt: trip.updatedAt.toISOString(),
    metadata: jsonObject(trip.metadata),
    comfortScore: trip.comfortScore ?? null,
    shareToken: trip.shareToken ?? null,
    shareExpiresAt: trip.shareExpiresAt?.toISOString() ?? null,
    nodes: nodes ? nodes.map(serializeNode) : undefined,
  };
}

export function tripNodeOrderBy() {
  return [{ startTime: 'asc' as const }, { sortOrder: 'asc' as const }, { id: 'asc' as const }];
}

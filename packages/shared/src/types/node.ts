import { NodeType } from '../enums/nodeType';

export interface TripNode {
  id: string;
  isLocked?: boolean;
  type: NodeType;
  title: string;
  location: string;
  latitude?: number | null;
  longitude?: number | null;
  startTime: string;
  endTime: string;
  sortOrder: number;
  notes: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  tripId: string;
}

export interface CreateNodeDto {
  type: NodeType;
  title: string;
  location?: string;
  latitude?: number;
  longitude?: number;
  startTime: string;
  endTime: string;
  notes?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateNodeDto {
  type?: NodeType;
  title?: string;
  location?: string;
  latitude?: number | null;
  longitude?: number | null;
  startTime?: string;
  endTime?: string;
  notes?: string;
  metadata?: Record<string, unknown>;
}

export interface ReorderNodesDto {
  orderedIds: string[];
}

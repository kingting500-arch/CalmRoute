import { CreateNodeDto, TripNode } from './node';
import { TripAnalysis, TripOverview } from './analysis';

export type TravelPace = 'relaxed' | 'balanced' | 'packed';
export type TravelerProfile = 'solo' | 'couple' | 'family' | 'friends';
export type PreferredTransport = 'public' | 'drive' | 'mixed';
export type TripOrigin = 'demo' | 'import' | 'plan' | 'custom' | 'share_fork';

export interface TripMetadata {
  pace?: TravelPace;
  lateStart?: boolean;
  travelerProfile?: TravelerProfile;
  preferredTransport?: PreferredTransport;
  origin?: string;
  firstVisit?: boolean;
  planningSource?: string;
  planningQuality?: 'basic' | 'partial' | 'validated';
  planningNotices?: string[];
  planningSources?: string[];
}

export interface Trip {
  id: string;
  origin?: TripOrigin;
  title: string;
  destination: string;
  startDate: string;
  endDate: string;
  coverImage: string;
  metadata?: TripMetadata;
  /** Always returned by the current API; optional for rolling client compatibility. */
  timeZone?: string;
  /** Optimistic-concurrency revision, incremented by every itinerary mutation. */
  revision?: number;
  shareToken?: string | null;
  shareExpiresAt?: string | null;
  comfortScore?: number | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  userId: string;
  nodes?: TripNode[];
  backupNodes?: TripNode[];
  analysis?: TripAnalysis;
  overview?: TripOverview;
}

export interface CreateTripDto {
  title: string;
  destination?: string;
  startDate: string;
  endDate: string;
  coverImage?: string;
  metadata?: TripMetadata;
  timeZone?: string;
  initialNodes?: CreateNodeDto[];
}

export interface UpdateTripDto {
  title?: string;
  destination?: string;
  startDate?: string;
  endDate?: string;
  coverImage?: string;
  metadata?: TripMetadata;
  timeZone?: string;
  status?: string;
}

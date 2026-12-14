import type { TripDerived } from './analysis';
import type { SupportedLocale } from './locale';
import type { TripNode } from './node';
import type { CalmProof } from './optimization';
import type { Trip, TripMetadata } from './trip';
import type { User } from './user';

/** Include X-CalmRoute: 1 on POST /auth/guest and every cookie-authenticated mutation. */
export interface GuestAuthRequest {
  locale?: SupportedLocale;
}

export interface GuestAuthResponse {
  user: Pick<User, 'id' | 'nickname' | 'avatarUrl'> & { kind: 'guest'; locale: SupportedLocale };
  csrfHint: 'X-CalmRoute: 1';
}

export type SharedTripNode = Pick<TripNode,
  'id' | 'tripId' | 'type' | 'title' | 'location' | 'startTime' | 'endTime' | 'sortOrder' | 'latitude' | 'longitude'
> & {
  /** Public place provenance only. Accommodation has no coordinates or place identifiers. */
  metadata?: Partial<Record<'source' | 'placeId' | 'checkedAt', string>>;
};

export interface ShareView extends TripDerived {
  trip: Pick<Trip, 'id' | 'title' | 'destination' | 'startDate' | 'endDate' | 'coverImage' | 'status'> & {
    timeZone: string;
    metadata: Pick<TripMetadata, 'pace' | 'travelerProfile' | 'preferredTransport' | 'firstVisit'>;
    comfortScore: number | null;
    nodes: SharedTripNode[];
  };
  proof: CalmProof | null;
  user: Pick<User, 'nickname' | 'avatarUrl'>;
}

export interface ShareForkResponse {
  trip: Trip & { origin: 'share_fork'; nodes: TripNode[] };
}

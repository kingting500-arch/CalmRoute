import type { PreferredTransport, TripNode } from '@huaixu/shared';

type Place = Pick<TripNode, 'title' | 'location' | 'latitude' | 'longitude'>;

export function hasCoordinates<T extends Place>(place: T): place is T & { latitude: number; longitude: number } {
  const { latitude, longitude } = place;
  return latitude != null && longitude != null && Number.isFinite(latitude) && Number.isFinite(longitude)
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180;
}

// Both providers use GCJ-02. Tencent takes latitude first, Amap longitude first.
// Pass only the public destination, never a trip ID, share URL, notes or credentials.
export function mapLinks(node: Place, mode?: PreferredTransport) {
  const place = node.location?.trim();
  const name = encodeURIComponent(place || node.title.trim());
  const tencent = 'https://apis.map.qq.com/uri/v1/';
  const amap = 'https://uri.amap.com/';
  if (!hasCoordinates(node)) return place ? {
    tencent: tencent + 'search?keyword=' + name + '&referer=CalmRoute',
    amap: amap + 'search?keyword=' + name + '&src=CalmRoute&callnative=1',
  } : null;
  const { latitude, longitude } = node;
  const bus = mode === 'public';
  return {
    tencent: tencent + 'routeplan?type=' + (bus ? 'bus' : 'drive') + '&fromcoord=CurrentLocation&to=' + name
      + '&tocoord=' + latitude + ',' + longitude + '&referer=CalmRoute',
    amap: amap + 'navigation?to=' + longitude + ',' + latitude + ',' + name + '&mode=' + (bus ? 'bus' : 'car')
      + '&coordinate=gaode&src=CalmRoute&callnative=1',
  };
}

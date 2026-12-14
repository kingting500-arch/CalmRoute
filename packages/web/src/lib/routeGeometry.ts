import type { RouteFact, SharedTripNode, TripNode } from '@huaixu/shared';

export type Coordinate = [number, number];
export type MapStop = {
  node: TripNode | SharedTripNode;
  index: number;
  day: number;
  position: Coordinate;
  ghost?: boolean;
};
export type MapLeg = {
  from: MapStop;
  to: MapStop;
  path: Coordinate[];
  flagged?: boolean;
  minutes?: number | null;
  before?: boolean;
};

export function roadPath(from: MapStop, to: MapStop, routes?: RouteFact[]): Coordinate[] {
  const line = routes?.find(r => r.fromNodeId === from.node.id && r.toNodeId === to.node.id)?.polyline;
  if (!line || line.length < 2) return [from.position, to.position];
  // Provider routes may start at a nearby road entrance. Preserve those turns
  // and connect to the actual stops without editing the cached facts.
  const path = line.slice();
  const same = (a: Coordinate, b: Coordinate) => a[0] === b[0] && a[1] === b[1];
  if (!same(path[0], from.position)) path.unshift(from.position);
  if (!same(path[path.length - 1], to.position)) path.push(to.position);
  return path;
}

export function midpoint(path: Coordinate[]): Coordinate {
  // Sampled road vertices can cluster at junctions. Bisect the distance travelled.
  const cos = Math.cos(path[0][0] * Math.PI / 180);
  const lengths = path.slice(1).map(([lat, lng], i) =>
    Math.hypot(lat - path[i][0], (lng - path[i][1]) * cos));
  let remaining = lengths.reduce((sum, length) => sum + length, 0) / 2;
  for (const [i, length] of lengths.entries()) {
    if (length > 0 && remaining <= length) {
      const [a, b] = path[i], [c, d] = path[i + 1];
      return [a + (c - a) * remaining / length, b + (d - b) * remaining / length];
    }
    remaining -= length;
  }
  return path[0];
}

export function projection(vertices: Coordinate[], width: number, height: number, padX: number, padY: number) {
  const lat = vertices.map(p => p[0]), lng = vertices.map(p => p[1]);
  const cx = (Math.min(...lng) + Math.max(...lng)) / 2, cy = (Math.min(...lat) + Math.max(...lat)) / 2;
  const correction = Math.cos(cy * Math.PI / 180);
  const spanX = (Math.max(...lng) - Math.min(...lng)) * correction, spanY = Math.max(...lat) - Math.min(...lat);
  const scale = Math.min((width - 2 * padX) / Math.max(1e-8, spanX), (height - 2 * padY) / Math.max(1e-8, spanY));
  const project = ([y, x]: Coordinate) => ({
    x: width / 2 + (x - cx) * correction * scale,
    y: height / 2 - (y - cy) * scale,
  });
  const draw = (path: Coordinate[]) => path.map((point, i) => {
    const { x, y } = project(point);
    return (i ? 'L' : 'M') + x.toFixed(2) + ' ' + y.toFixed(2);
  }).join(' ');
  return { project, draw, wideRoute: spanX > spanY };
}

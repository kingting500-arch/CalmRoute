type Coordinate = [number, number];

const a = 6378245;
const eccentricitySquared = 0.006693421622965943;
const rad = Math.PI / 180;
const outsideChina = (lat: number, lng: number) =>
  lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;

export function wgs84ToGcj02(lat: number, lng: number): Coordinate {
  if (outsideChina(lat, lng)) return [lat, lng];
  const x = lng - 105, y = lat - 35;
  const sx = Math.PI * x, sy = Math.PI * y;
  const wave = (20 * Math.sin(6 * sx) + 20 * Math.sin(2 * sx)) * 2 / 3;
  const dLat = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x))
    + wave + (20 * Math.sin(sy) + 40 * Math.sin(sy / 3)
      + 160 * Math.sin(sy / 12) + 320 * Math.sin(sy / 30)) * 2 / 3;
  const dLng = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x))
    + wave + (20 * Math.sin(sx) + 40 * Math.sin(sx / 3)
      + 150 * Math.sin(sx / 12) + 300 * Math.sin(sx / 30)) * 2 / 3;
  const k = 1 - eccentricitySquared * Math.sin(lat * rad) ** 2;
  return [
    lat + dLat * k ** 1.5 / (a * (1 - eccentricitySquared) * rad),
    lng + dLng * Math.sqrt(k) / (a * Math.cos(lat * rad) * rad),
  ];
}

export function gcj02ToWgs84(lat: number, lng: number): Coordinate {
  if (outsideChina(lat, lng)) return [lat, lng];
  let y = lat, x = lng;
  for (let i = 0; i < 3; i++) {
    const [forwardLat, forwardLng] = wgs84ToGcj02(y, x);
    y += lat - forwardLat;
    x += lng - forwardLng;
  }
  return [y, x];
}

export function convertPathToWgs84(points: ReadonlyArray<readonly [number, number]>): Coordinate[] {
  return points.map(([lat, lng]) => gcj02ToWgs84(lat, lng));
}

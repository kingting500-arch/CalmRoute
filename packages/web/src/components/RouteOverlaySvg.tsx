import { useMemo } from 'react';
import type { TripNode } from '@huaixu/shared';
import { useLocale } from '../i18n';
import '../styles/route-overlay.css';

interface RouteProps {
  before: TripNode[];
  after?: TripNode[];
  timeZone?: string;
  compact?: boolean;
  focus?: 'before' | 'after';
  activeId?: string;
  onActive?: (id?: string) => void;
}

interface Point {
  node: TripNode;
  day: string;
  start: boolean;
  x: number;
  y: number;
}

function places(nodes: TripNode[], calendar: Intl.DateTimeFormat) {
  const points: Point[] = [];
  let previousDay: string | undefined;
  for (const node of [...nodes].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder)) {
    const { latitude, longitude, metadata } = node;
    if (metadata.kind === 'commute' || metadata.kind === 'buffer' || metadata.kind === 'rest'
      || metadata.isCommute || metadata.isBuffer) continue;
    if (latitude == null || longitude == null || !Number.isFinite(latitude) || !Number.isFinite(longitude)
      || Math.abs(latitude) > 90 || Math.abs(longitude) > 180) {
      if (node.type === 'FREE_TIME' && !node.location) continue;
      // An unmapped stop breaks the line, just like an overnight gap.
      previousDay = undefined;
      continue;
    }
    const day = calendar.format(Date.parse(node.startTime));
    points.push({ node, day, start: previousDay !== day, x: longitude, y: -latitude });
    previousDay = day;
  }
  return points;
}

function project(before: TripNode[], after: TripNode[], timeZone: string, compact: boolean) {
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone });
  const original = places(before, calendar);
  const revised = places(after, calendar);
  const points = [...original, ...revised];
  if (!points.some(p => !p.start)) return;

  const [width, height, pad] = compact ? [180, 96, 9] : [360, 154, 16];
  const xs = points.map(p => p.x);
  const ys = points.map(p => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  const correction = Math.cos(cy * Math.PI / 180);
  // Both paths share an equirectangular projection, including on toggle.
  const scale = Math.min(
    (width - 2 * pad) / ((Math.max(...xs) - Math.min(...xs)) * correction),
    (height - 2 * pad) / (Math.max(...ys) - Math.min(...ys)),
  );
  if (!Number.isFinite(scale)) return;
  for (const point of points) {
    point.x = width / 2 + (point.x - cx) * correction * scale;
    point.y = height / 2 + (point.y - cy) * scale;
  }
  return { original, revised, width, height };
}

function path(points: Point[]) {
  return points.map(p => (p.start ? 'M' : 'L') + p.x.toFixed(1) + ' ' + p.y.toFixed(1)).join(' ');
}

// Only move labels, never route vertices. A leader marks the real location.
function labelPositions(points: Point[], width: number, height: number) {
  const labels: { x: number; y: number }[] = [];
  for (const point of points) {
    let position = { x: point.x, y: point.y };
    for (let i = 0; i <= 8; i++) {
      const angle = i * Math.PI / 4;
      const x = point.x + (i ? 24 * Math.cos(angle) : 0);
      const y = point.y + (i ? 24 * Math.sin(angle) : 0);
      if (x < 13 || y < 13 || x > width - 13 || y > height - 13) continue;
      if (labels.every(p => Math.hypot(x - p.x, y - p.y) >= 22)) {
        position = { x, y };
        break;
      }
    }
    labels.push(position);
  }
  return labels;
}

export function RouteOverlaySvg({
  before, after, timeZone = 'Asia/Shanghai', compact = false, focus, activeId, onActive,
}: RouteProps) {
  const { t } = useLocale();
  const map = useMemo(() => project(before, after ?? [], timeZone, compact), [before, after, timeZone, compact]);
  if (!map) return <p className="route-unavailable">{t('routeUnavailable')}</p>;
  const { original, revised, width, height } = map;
  const showBefore = focus === 'before' || !revised.length;
  const [primary, secondary] = showBefore ? [original, revised] : [revised, original];
  const ids = new Set(primary.map(p => p.node.id));
  const labels = compact ? primary : labelPositions(primary, width, height);
  const days = [...new Set(primary.map(p => p.day))];
  const interactions = (node: TripNode) => onActive && ({
    tabIndex: 0, 'aria-label': node.title,
    onMouseEnter: () => onActive(node.id), onMouseLeave: () => onActive(),
    onFocus: () => onActive(node.id), onBlur: () => onActive(),
  });
  return <svg className="route-overlay" data-focus={showBefore ? 'before' : 'after'}
    role={onActive ? 'group' : 'img'} aria-label={t('routeSketch')} viewBox={`0 0 ${width} ${height}`}>
    <path className="route-original" d={path(original)} />
    {!!revised.length && <path className="route-revised" d={path(revised)} />}
    {secondary.filter(p => !ids.has(p.node.id)).map(({ x, y, node }) =>
      <circle key={node.id} cx={x} cy={y} r={activeId === node.id ? 7 : 4} className="route-ghost"
        role="img" {...interactions(node)}>
        <title>{node.title}</title>
      </circle>)}
    {primary.map(({ x, y, node, day }, i) => {
      const label = labels[i];
      const active = activeId === node.id;
      return <g key={node.id} className="route-marker" role="img" {...interactions(node)}
        data-active={active} data-alternate={days.indexOf(day) % 2 === 1}>
        <title>{node.title}</title>
        {(label.x !== x || label.y !== y) && <line x1={x} y1={y} x2={label.x} y2={label.y} />}
        <circle cx={label.x} cy={label.y} r={compact ? 4.5 : 10.5} />
        {!compact && <text x={label.x} y={label.y} dy=".35em" textAnchor="middle">{i + 1}</text>}
      </g>;
    })}
  </svg>;
}

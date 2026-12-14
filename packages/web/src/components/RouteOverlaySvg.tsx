import { lazy, Suspense, useMemo, useState } from 'react';
import { Map as MapIcon } from 'lucide-react';
import type { RouteFact, TripNode } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { publicText } from '../i18n/public';
import { hasCoordinates } from '../lib/navigation';
import { projection, roadPath, type Coordinate, type MapLeg, type MapStop } from '../lib/routeGeometry';
import { useJournalMap } from './useJournalMap';
import '../styles/route-overlay.css';

const JournalOverlayMap = lazy(() => import('./JournalMap').then(m => ({ default: m.JournalOverlayMap })));

interface RouteProps {
  before: TripNode[];
  after?: TripNode[];
  timeZone?: string;
  compact?: boolean;
  routes?: RouteFact[];
  focus?: 'before' | 'after';
  activeId?: string;
  onActive?: (id?: string) => void;
}

function places(nodes: TripNode[], calendar: Intl.DateTimeFormat, before: boolean, routes?: RouteFact[]) {
  const points: (MapStop & { node: TripNode })[] = [];
  const legs: MapLeg[] = [];
  const days = new Set<string>();
  let previous: MapStop | undefined;
  for (const node of [...nodes].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder)) {
    const { metadata } = node;
    if (metadata.kind === 'commute' || metadata.kind === 'buffer' || metadata.kind === 'rest'
      || metadata.isCommute || metadata.isBuffer) continue;
    if (!hasCoordinates(node)) {
      if (node.type === 'FREE_TIME' && !node.location) continue;
      previous = undefined;
      continue;
    }
    days.add(calendar.format(Date.parse(node.startTime)));
    const point = { node, day: days.size - 1, index: points.length,
      position: [node.latitude, node.longitude] as Coordinate };
    if (previous && previous.day === point.day) {
      const from = previous;
      const fact = routes?.find(r => r.fromNodeId === from.node.id && r.toNodeId === node.id);
      legs.push({ from, to: point, before, path: roadPath(from, point, routes), minutes: fact?.durationMinutes });
    }
    points.push(point);
    previous = point;
  }
  return { points, legs };
}

function project(before: TripNode[], after: TripNode[], timeZone: string, compact: boolean,
  focus?: RouteProps['focus'], routes?: RouteFact[]) {
  const calendar = new Intl.DateTimeFormat('en-CA', { timeZone });
  const original = places(before, calendar, true, routes);
  const revised = places(after, calendar, false, routes);
  const legs = [...original.legs, ...revised.legs];
  const showBefore = focus === 'before' || !revised.points.length;
  const [main, other] = showBefore ? [original, revised] : [revised, original];
  const ids = new Set(main.points.map(p => p.node.id));
  const ghosts = other.points.filter(p => !ids.has(p.node.id));
  const stops = [...main.points, ...ghosts.map(point => ({ ...point, ghost: true }))];
  if (!stops.length || (compact && !legs.length)) return;
  const [width, height, pad] = compact ? [180, 96, 9] : [360, 154, 16];
  const { project, draw } = projection([
    ...original.points.map(p => p.position), ...revised.points.map(p => p.position),
    ...legs.flatMap(leg => leg.path),
  ], width, height, pad, pad);
  const path = (list: MapLeg[]) => list.map(leg => draw(leg.path)).join(' ');
  const primary = main.points.map(point => ({ ...point, ...project(point.position) }));
  const secondary = ghosts.map(point => ({ ...point, ...project(point.position) }));
  return { primary, secondary, stops, legs, showBefore, width, height,
    original: path(original.legs), revised: path(revised.legs) };
}

// Only move labels, never route vertices. A leader marks the real location.
function labelPositions(points: { x: number; y: number }[], width: number, height: number) {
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
  before, after, timeZone = 'Asia/Shanghai', compact = false, focus, routes, activeId, onActive,
}: RouteProps) {
  const { t, locale } = useLocale();
  const text = publicText(locale);
  const { available, setTileFailed } = useJournalMap();
  const [localActive, setLocalActive] = useState<string>();
  const [preferSchematic, setPreferSchematic] = useState(false);
  const map = useMemo(() => project(before, after ?? [], timeZone, compact, focus, routes),
    [before, after, timeZone, compact, focus, routes]);
  if (!map) return <p className="route-unavailable">{t('routeUnavailable')}</p>;
  const { original, revised, width, height, primary, secondary, showBefore, stops, legs } = map;
  if (!compact && available && !preferSchematic) return <Suspense fallback={null}>
    <JournalOverlayMap stops={stops} legs={legs} activeId={onActive ? activeId : localActive}
      onHover={onActive ?? setLocalActive} onSelect={onActive ?? setLocalActive}
      onSchematic={() => setPreferSchematic(true)} onTileError={() => setTileFailed(true)} />
  </Suspense>;
  const labels = compact ? primary : labelPositions(primary, width, height);
  const interactions = (node: TripNode) => onActive && ({
    tabIndex: 0, 'aria-label': node.title,
    onMouseEnter: () => onActive(node.id), onMouseLeave: () => onActive(),
    onFocus: () => onActive(node.id), onBlur: () => onActive(),
  });
  const diagram = <svg className="route-overlay" data-focus={showBefore ? 'before' : 'after'}
    role={onActive ? 'group' : 'img'} aria-label={t('routeSketch')} viewBox={`0 0 ${width} ${height}`}>
    <path className="route-original" d={original} />
    {!!revised.length && <path className="route-revised" d={revised} />}
    {secondary.map(({ x, y, node }) =>
      <circle key={node.id} cx={x} cy={y} r={activeId === node.id ? 7 : 4} className="route-ghost"
        role="img" {...interactions(node)}>
        <title>{node.title}</title>
      </circle>)}
    {primary.map(({ x, y, node, day }, i) => {
      const label = labels[i];
      const active = activeId === node.id;
      return <g key={node.id} className="route-marker" role="img" {...interactions(node)}
        data-stop-id={node.id} data-active={active} data-alternate={day % 2 === 1}>
        <title>{node.title}</title>
        {(label.x !== x || label.y !== y) && <line x1={x} y1={y} x2={label.x} y2={label.y} />}
        <circle cx={label.x} cy={label.y} r={compact ? 4.5 : 10.5} />
        {!compact && <text x={label.x} y={label.y} dy=".35em" textAnchor="middle">{i + 1}</text>}
      </g>;
    })}
  </svg>;
  if (compact || !available) return diagram;
  return <div className="overlay-diagram">
    <button type="button" className="journal-return" aria-label={text('mapView')} title={text('mapView')}
      onClick={() => setPreferSchematic(false)}><MapIcon size={17} /></button>
    {diagram}
  </div>;
}

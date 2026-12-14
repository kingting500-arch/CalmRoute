import { lazy, Suspense, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, Compass, Map as MapIcon, MapPin, Navigation, Route } from 'lucide-react';
import {
  dayKey, distanceKm, isStop, routeBetween,
  type PreferredTransport, type ScheduleFacts, type SharedTripNode, type TripNode,
} from '@huaixu/shared';
import { useLocale } from '../i18n';
import { publicText } from '../i18n/public';
import { hasCoordinates, mapLinks } from '../lib/navigation';
import { midpoint, projection, roadPath, type MapStop } from '../lib/routeGeometry';
import { useJournalMap } from './useJournalMap';
import lake from '../assets/v2/hangzhou-cover-420.webp';
import hills from '../assets/v2/home-hero-420.webp';
import '../styles/sketch.css';

const JournalMap = lazy(() => import('./JournalMap'));

type Stop = SharedTripNode | TripNode;
interface Props {
  nodes: Stop[];
  zone: string;
  schematic?: boolean;
  destination?: string;
  facts?: ScheduleFacts;
  mode?: PreferredTransport;
  dayIndex?: number;
  activeId?: string;
  onSelect?: (id: string) => void;
  onHover?: (id?: string) => void;
}
type Point = { x: number; y: number };
type Box = Point & { w: number; h: number };

const lineHeight = 18;

// Estimate the 13px semibold glyphs conservatively, including the halo. Keep
// parenthesized branch names on their own line instead of dropping them.
function placeName(title: string, width: number) {
  const lines: string[] = [];
  const limit = Math.min(126, width - 24);
  let line = '', length = 0, longest = 0;
  const measure = (text: string) => [...text].reduce((sum, char) =>
    sum + (/[a-z0-9 ]/.test(char) && !/[mw]/.test(char) ? 9 : 14), 0);
  function append(text: string) {
    const advance = measure(text);
    if (line && (length + advance > limit || /[（(]/.test(text))) {
      lines.push(line);
      line = '';
      length = 0;
    }
    line += text;
    length += advance;
    longest = Math.max(longest, length);
  }
  for (const part of title.trim().match(/[a-zA-Z0-9’'-]+|./gu) ?? []) {
    if (measure(part) <= limit) append(part);
    else for (const char of part) append(char);
  }
  lines.push(line);
  return { lines, w: longest / 2 + 4, h: lines.length * lineHeight / 2 + 3 };
}

function itinerary({ nodes, zone, facts = {}, mode, dayIndex = 0, schematic: forceDiagram }: Props) {
  const ordered = nodes.filter(node => !('metadata' in node) || isStop(node))
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder);
  const days = [...new Set(ordered.map(node => dayKey(node.startTime, zone)))];
  const located = ordered.filter(node => hasCoordinates(node));
  const schematic = !!forceDiagram || located.length === 0 || (located.length === 1 && ordered.length > 1);
  const points: MapStop[] = ordered.flatMap((node, index) => {
    const day = dayIndex + days.indexOf(dayKey(node.startTime, zone));
    if (hasCoordinates(node)) return [{ node, index, day, position: [node.latitude, node.longitude] }];
    return schematic ? [{ node, index, day, position: [0, 0] }] : [];
  });
  const legs = points.flatMap((to, i) => {
    const from = points[i - 1], prev = points[i - 2];
    // Never bridge overnight breaks or gaps in the coordinates.
    if (!from || from.day !== to.day || from.index + 1 !== to.index) return [];
    let backtrack = false, verified = false, minutes: number | null = null;
    if (!schematic && 'metadata' in from.node && 'metadata' in to.node) {
      const travel = routeBetween(from.node, to.node, facts, mode);
      verified = travel.verified;
      minutes = travel.minutes;
      if (prev && prev.day === to.day && prev.index + 1 === from.index && 'metadata' in prev.node) {
        // Same two-leg avoidable share and threshold as shared's Comfort v2.
        const ab = distanceKm(prev.node, from.node)!, bc = distanceKm(from.node, to.node)!;
        const ac = distanceKm(prev.node, to.node)!;
        backtrack = ab + bc > 0 && 1 - ac / (ab + bc) > 0.25;
      }
    }
    const flagged = backtrack || (minutes != null && minutes >= 45);
    return [{ from, to, path: roadPath(from, to, schematic ? undefined : facts.routes), verified, flagged, minutes }];
  });
  const measured = legs.filter(leg => leg.verified).length;
  const coverage = schematic ? 'schematic' : located.length < ordered.length ? 'missing' : !legs.length ? 'noLegs'
    : !measured ? 'estimated' : facts.travelMinutes ? 'sample' : measured === legs.length ? 'measured' : 'mixed';
  return { points, legs, coverage, schematic, measured } as const;
}

// Project the entire road, including turns outside the stop bounding box.
function layout({ points, legs, schematic }: ReturnType<typeof itinerary>, width: number, height: number) {
  const { project, draw, wideRoute } = projection([
    ...points.map(p => p.position), ...legs.flatMap(leg => leg.path),
  ], width, height, 46, 52);
  const projected = points.map(point => {
    if (!schematic) return { ...point, ...project(point.position) };
    const cols = Math.min(points.length, width < 300 ? 2 : 3);
    const row = Math.floor(point.index / cols), col = point.index % cols;
    return { ...point, x: width * ((row % 2 ? cols - 1 - col : col) + 0.5) / cols,
      y: height * (row + 0.5) / Math.ceil(points.length / cols) };
  });
  const occupied: Box[] = [];
  let viewHeight = height;
  function fits({ x, y, w, h }: Box) {
    return x >= 6 + w && x <= width - 6 - w && y >= 6 + h && y <= viewHeight - 6 - h
      && occupied.every(b => Math.abs(x - b.x) >= w + b.w || Math.abs(y - b.y) >= h + b.h);
  }
  function place(origin: Point, w: number, h: number, name?: ReturnType<typeof placeName>) {
    const labelAt = (x: number, y: number, side: number) => name && ({
      ...name, x: Math.max(6 + name.w, Math.min(width - 6 - name.w, x)), y: y + side * (h + name.h),
    });
    // Reserve a stop and its full name together, before fitting transfer badges.
    // Prefer the axis with more spare room around the projected route.
    for (let ring = 0; ring * 6 <= Math.max(width, height); ring++) {
      const count = Math.max(1, ring * 6);
      for (let i = 0; i < count; i++) {
        const angle = i * 2 * Math.PI / count - Math.PI / 2;
        const x = origin.x + ring * (wideRoute ? 6 : 10) * Math.cos(angle);
        const y = origin.y + ring * (wideRoute ? 10 : 6) * Math.sin(angle);
        const box = { x, y, w, h };
        if (!fits(box)) continue;
        if (name && ring && projected.some(p => Math.hypot(x - p.x, y - p.y) < 20)) continue;
        const side = y < height / 2 ? -1 : 1;
        for (const direction of [side, -side]) {
          const label = labelAt(x, y, direction);
          if (label && !fits(label)) continue;
          occupied.push(box);
          if (label) occupied.push(label);
          return { box, label };
        }
      }
    }
    // A dense day may need another row. Extend the paper instead of reusing
    // an occupied position or shrinking the 44px keyboard/touch targets.
    const box = { x: Math.max(w + 6, Math.min(width - w - 6, origin.x)), y: viewHeight + h, w, h };
    const label = labelAt(box.x, box.y, 1);
    viewHeight = box.y + h + 2 * (name?.h ?? 0) + 6;
    occupied.push(box);
    if (label) occupied.push(label);
    return { box, label };
  }
  const markers = projected.map(point => {
    const { box: marker, label } = place(point, 22, 22, placeName(point.node.title, width));
    return { ...point, marker, label };
  });
  const byId = new Map(projected.map(p => [p.node.id, p]));
  const paths = legs.map(leg => {
    const from = byId.get(leg.from.node.id)!, to = byId.get(leg.to.node.id)!;
    const { flagged, minutes } = leg;
    const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
    const bend = flagged ? Math.min(0.35, 44 / Math.max(1, length)) : 0;
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const control = { x: mid.x - dy * bend, y: mid.y + dx * bend };
    const road = leg.path.length > 2;
    const path = road ? draw(leg.path)
      : 'M' + from.x + ' ' + from.y + ' Q' + control.x + ' ' + control.y + ' ' + to.x + ' ' + to.y;
    const anchor = road ? project(midpoint(leg.path)) : { x: (mid.x + control.x) / 2, y: (mid.y + control.y) / 2 };
    const badge = flagged && minutes != null ? place(anchor, 34, 15).box : null;
    return { ...leg, path, badge, length };
  });
  return { markers, paths, viewHeight };
}

export function RouteSketch({ nodes, zone, facts, mode, dayIndex = 0, schematic: forceDiagram, destination, activeId, onHover, onSelect }: Props) {
  const { t, locale } = useLocale();
  const text = publicText(locale);
  const id = useId().replace(/:/g, '');
  const canvas = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 340, height: 330 });
  const [selected, setSelected] = useState<string>();
  useLayoutEffect(() => {
    if (!canvas.current || !window.ResizeObserver) return;
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width && height) setSize({ width, height });
    });
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, []);
  const { available, setTileFailed } = useJournalMap();
  const [preferSchematic, setPreferSchematic] = useState(false);
  const route = useMemo(() => itinerary({ nodes, zone, facts, mode, dayIndex, schematic: forceDiagram }),
    [nodes, zone, facts, mode, dayIndex, forceDiagram]);
  const { points, legs, coverage, schematic, measured } = route;
  const showMap = available && !schematic && !preferSchematic;
  const diagram = useMemo(() => showMap ? null : layout(route, size.width, size.height), [route, size, showMap]);
  const active = points.find(p => p.node.id === activeId) ?? points.find(p => p.node.id === selected) ?? points[0];
  const links = active && mapLinks(active.node, mode);
  const select = (key: string) => {
    setSelected(key);
    onSelect?.(key);
  };
  const hover = (key?: string) => {
    if (onHover) onHover(key);
    else if (key) select(key);
  };
  return <section className="route-sketch" aria-label={t('routeSketch')}>
    <h2 className="sketch-heading"><Route size={16} />{t('day', { n: dayIndex + 1 })} · {t('routeSketch')}</h2>
    <div className="sketch-cover">
      <img src={destination?.includes('杭州') || /hangzhou/i.test(destination ?? '') ? lake : hills} alt="" />
    </div>
    <div className="sketch-paper">
      <div className="sketch-caption">
        {legs.some(leg => leg.flagged) && <span><i />{text('detour')}</span>}
        {!schematic && <Compass size={24} aria-hidden="true" />}
      </div>
      <div ref={canvas} className="sketch-canvas" style={{ paddingBottom: diagram ? diagram.viewHeight - size.height : 0 }}>
        {available && !schematic && preferSchematic &&
          <button className="journal-return" aria-label={text('mapView')} title={text('mapView')}
            onClick={() => setPreferSchematic(false)}><MapIcon size={17} /></button>}
        {!points.length ? <p>{t('routeUnavailable')}</p> : !diagram ?
          <Suspense fallback={null}>
            <JournalMap stops={points} legs={legs} activeId={active?.node.id} onHover={hover} onSelect={select}
              onSchematic={() => setPreferSchematic(true)} onTileError={() => setTileFailed(true)} />
          </Suspense> :
          <svg role="group" aria-label={t('routeSketch')} viewBox={'0 0 ' + size.width + ' ' + diagram.viewHeight}>
            <defs>
              <marker id={id} viewBox="0 0 10 10" refX="24" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M0 0L10 5L0 10L2 5Z" fill="var(--risk-blocking)" />
              </marker>
            </defs>
            {diagram.paths.map(({ to, from, path, flagged, length }) =>
              <path key={to.node.id} className={flagged ? 'sketch-backtrack' : 'sketch-leg'}
                data-day={from.day % 2} d={path} markerEnd={flagged && length >= 40 ? 'url(#' + id + ')' : undefined} />)}
            {diagram.markers.map(({ x, y, marker, node }) => (x !== marker.x || y !== marker.y) &&
              <g className="sketch-leader" key={node.id}>
                <line x1={x} y1={y} x2={marker.x} y2={marker.y} /><circle cx={x} cy={y} r="3" />
              </g>)}
            {diagram.paths.map(({ to, badge, minutes }) => badge &&
              <g key={to.node.id} className="sketch-minutes" transform={'translate(' + badge.x + ' ' + badge.y + ')'}>
                <rect x="-32" y="-12" width="64" height="24" rx="7" />
                <text dy=".35em">{minutes} {t('minute')}</text>
              </g>)}
            {diagram.markers.map(({ node, label }) => label &&
              <text key={node.id} className="sketch-place" x={label.x} y={label.y} aria-hidden="true">
                {label.lines.map((line, i) => <tspan key={i} x={label.x}
                  y={label.y + (i - (label.lines.length - 1) / 2) * lineHeight} dy=".35em">{line}</tspan>)}
              </text>)}
            {diagram.markers.map(({ node, day, marker, index }) => {
              return <g key={node.id} role="button" tabIndex={0} className="sketch-stop"
                data-stop-id={node.id} data-day={day % 2} aria-pressed={node.id === active?.node.id}
                aria-label={(index + 1) + ' · ' + node.title}
                onMouseEnter={() => hover(node.id)} onMouseLeave={() => hover()}
                onFocus={() => hover(node.id)} onBlur={() => hover()}
                onClick={() => select(node.id)}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(node.id);
                  }
                }}>
                <title>{node.title}</title>
                <circle className="sketch-hit" cx={marker.x} cy={marker.y} r="22" />
                <circle className="sketch-dot" cx={marker.x} cy={marker.y} r="15" />
                <text x={marker.x} y={marker.y} dy=".35em">{index + 1}</text>
              </g>;
            })}
          </svg>}
      </div>
      {active && <div className="sketch-target">
        <strong><MapPin size={16} /><span>{active.index + 1} · {active.node.title}</span></strong>
        {links && <div className="sketch-links">
          <a href={links.tencent} target="_blank" rel="noreferrer"><Navigation size={14} />{text('tencent')}</a>
          <a href={links.amap} target="_blank" rel="noreferrer"><Navigation size={14} />{text('amap')}</a>
        </div>}
      </div>}
      {!!points.length && <p className="sketch-coverage" data-coverage={coverage}>
        {coverage === 'measured' && <CircleCheck size={16} />}
        {coverage === 'sample' ? t('methodSample') + (measured < legs.length ? ' · ' + text('mixed') : '') : text(coverage)}
        {coverage === 'mixed' && ' · ' + text('tencent') + ' ' + measured + '/' + legs.length}
      </p>}
    </div>
  </section>;
}

import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { CircleCheck, Compass, MapPin, Navigation, Route } from 'lucide-react';
import {
  dayKey, distanceKm, isStop, routeBetween,
  type PreferredTransport, type ScheduleFacts, type SharedTripNode, type TripNode,
} from '@huaixu/shared';
import { useLocale } from '../i18n';
import { publicText } from '../i18n/public';
import { hasCoordinates, mapLinks } from '../lib/navigation';
import lake from '../assets/v2/hangzhou-cover-420.webp';
import hills from '../assets/v2/home-hero-420.webp';
import '../styles/sketch.css';

type Stop = SharedTripNode | TripNode;
interface Props {
  nodes: Stop[];
  zone: string;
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

// Keep true GCJ-02 vertices in place. If two numbered markers would overlap,
// move only their labels and connect them back to their projected location.
function layout({ nodes, zone, facts = {}, mode, dayIndex = 0 }: Props, width: number, height: number) {
  const ordered = nodes.filter(node => !('metadata' in node) || isStop(node))
    .sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder);
  const days = [...new Set(ordered.map(node => dayKey(node.startTime, zone)))];
  const located = ordered.filter(node => hasCoordinates(node));
  const schematic = located.length === 0 || (located.length === 1 && ordered.length > 1);
  const lng = located.length ? located.map(p => p.longitude) : [0];
  const lat = located.length ? located.map(p => p.latitude) : [0];
  const cx = (Math.min(...lng) + Math.max(...lng)) / 2, cy = (Math.min(...lat) + Math.max(...lat)) / 2;
  const correction = Math.cos(cy * Math.PI / 180);
  const spanX = (Math.max(...lng) - Math.min(...lng)) * correction, spanY = Math.max(...lat) - Math.min(...lat);
  const scale = Math.min((width - 92) / Math.max(1e-8, spanX), (height - 104) / Math.max(1e-8, spanY));
  const projected = ordered.flatMap((node, index) => {
    const day = dayIndex + days.indexOf(dayKey(node.startTime, zone));
    let x, y;
    if (schematic) {
      // Public shares omit coordinates. Draw an explicitly ordered diagram only.
      const cols = Math.min(ordered.length, width < 300 ? 2 : 3);
      const row = Math.floor(index / cols), col = index % cols;
      x = width * ((row % 2 ? cols - 1 - col : col) + 0.5) / cols;
      y = height * (row + 0.5) / Math.ceil(ordered.length / cols);
    } else if (hasCoordinates(node)) {
      x = width / 2 + (node.longitude - cx) * correction * scale;
      y = height / 2 - (node.latitude - cy) * scale;
    } else return [];
    return [{ node, day, x, y, index }];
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
    const wideRoute = spanX > spanY;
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
  const points = projected.map(point => {
    const { box: marker, label } = place(point, 22, 22, placeName(point.node.title, width));
    return { ...point, marker, label };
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
    const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
    const bend = flagged ? Math.min(0.35, 44 / Math.max(1, length)) : 0;
    const mid = { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    const control = { x: mid.x - dy * bend, y: mid.y + dx * bend };
    const path = 'M' + from.x + ' ' + from.y + ' Q' + control.x + ' ' + control.y + ' ' + to.x + ' ' + to.y;
    const anchor = { x: (mid.x + control.x) / 2, y: (mid.y + control.y) / 2 };
    const badge = flagged && minutes != null ? place(anchor, 34, 15).box : null;
    return [{ from, to, path, verified, flagged, minutes, anchor, badge, length }];
  });
  const measured = legs.filter(leg => leg.verified).length;
  const coverage = schematic ? 'schematic' : located.length < ordered.length ? 'missing' : !legs.length ? 'noLegs'
    : !measured ? 'estimated' : facts.travelMinutes ? 'sample' : measured === legs.length ? 'measured' : 'mixed';
  return { points, legs, viewHeight, coverage, schematic, measured } as const;
}

export function RouteSketch({ nodes, zone, facts, mode, dayIndex = 0, destination, activeId, onHover, onSelect }: Props) {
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
  const { points, legs, viewHeight, coverage, schematic, measured } = useMemo(
    () => layout({ nodes, zone, facts, mode, dayIndex }, size.width, size.height),
    [nodes, zone, facts, mode, dayIndex, size],
  );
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
      <div ref={canvas} className="sketch-canvas" style={{ paddingBottom: viewHeight - size.height }}>
        {!points.length ? <p>{t('routeUnavailable')}</p> :
          <svg role="group" aria-label={t('routeSketch')} viewBox={'0 0 ' + size.width + ' ' + viewHeight}>
            <defs>
              <marker id={id} viewBox="0 0 10 10" refX="24" refY="5" markerWidth="5" markerHeight="5" orient="auto">
                <path d="M0 0L10 5L0 10L2 5Z" fill="var(--risk-blocking)" />
              </marker>
            </defs>
            {legs.map(({ to, from, path, flagged, length }) =>
              <path key={to.node.id} className={flagged ? 'sketch-backtrack' : 'sketch-leg'}
                data-day={from.day % 2} d={path} markerEnd={flagged && length >= 40 ? 'url(#' + id + ')' : undefined} />)}
            {points.map(({ x, y, marker, node }) => (x !== marker.x || y !== marker.y) &&
              <g className="sketch-leader" key={node.id}>
                <line x1={x} y1={y} x2={marker.x} y2={marker.y} /><circle cx={x} cy={y} r="3" />
              </g>)}
            {legs.map(({ to, anchor, badge, minutes }) => badge &&
              <g key={to.node.id} className="sketch-minutes" transform={'translate(' + badge.x + ' ' + badge.y + ')'}>
                {(anchor.x !== badge.x || anchor.y !== badge.y) &&
                  <line x1="0" y1="0" x2={anchor.x - badge.x} y2={anchor.y - badge.y} />}
                <rect x="-32" y="-12" width="64" height="24" rx="7" />
                <text dy=".35em">{minutes} {t('minute')}</text>
              </g>)}
            {points.map(({ node, label }) => label &&
              <text key={node.id} className="sketch-place" x={label.x} y={label.y} aria-hidden="true">
                {label.lines.map((line, i) => <tspan key={i} x={label.x}
                  y={label.y + (i - (label.lines.length - 1) / 2) * lineHeight} dy=".35em">{line}</tspan>)}
              </text>)}
            {points.map(({ node, day, marker, index }) => {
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

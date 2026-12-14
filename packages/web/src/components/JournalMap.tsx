import { useLayoutEffect, useRef } from 'react';
import { Maximize, Minus, Plus, Route } from 'lucide-react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useLocale } from '../i18n';
import { publicText } from '../i18n/public';
import { convertPathToWgs84, gcj02ToWgs84 } from '../lib/coords';
import { midpoint, type MapLeg, type MapStop } from '../lib/routeGeometry';
import '../styles/sketch.css';

interface Props {
  stops: MapStop[];
  legs: MapLeg[];
  activeId?: string;
  onHover?: (id?: string) => void;
  onSelect?: (id: string) => void;
  onSchematic: () => void;
  onTileError: () => void;
}

function addTiles(map: L.Map, failed: () => void) {
  let loaded = 0, errors = 0;
  const tiles = L.tileLayer('https://{s}.basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png', {
    subdomains: 'abcd', maxZoom: 19, crossOrigin: true,
  });
  tiles.on('tileloadstart', ({ tile }) => { (tile as HTMLImageElement).loading = 'lazy'; });
  tiles.on('tileload', () => { loaded++; });
  tiles.on('tileerror', ({ tile }) => {
    tile.style.visibility = 'hidden';
    if (++errors === 3 && !loaded) failed();
  });
  tiles.addTo(map);
}

function pinPositions(stops: MapStop[]) {
  const positions = stops.map(stop => L.latLng(gcj02ToWgs84(...stop.position)));
  return positions.map(point => {
    const peers = positions.filter(other => point.distanceTo(other) < 15);
    if (peers.length === 1) return point;
    const angle = 2 * Math.PI * peers.indexOf(point) / peers.length;
    const radius = 12 / 111320;
    return L.latLng(point.lat + Math.sin(angle) * radius,
      point.lng + Math.cos(angle) * radius / Math.cos(point.lat * Math.PI / 180));
  });
}

function drawLegs(map: L.Map, legs: MapLeg[], bounds: L.LatLngBounds, minute: string, overlay: boolean) {
  const badges: L.Marker[] = [];
  for (const { from, to, path, flagged, minutes, before } of legs) {
    const line = convertPathToWgs84(path);
    bounds.extend(L.latLngBounds(line));
    L.polyline(line, { color: '#FFFEFA', opacity: 0.82, weight: 6, interactive: false }).addTo(map);
    const route = L.polyline(line, {
      color: before ? '#966455' : flagged ? '#B83B2E' : !overlay && from.day % 2 ? '#D4814E' : '#1F4E43',
      weight: flagged || before ? 3.2 : 3.4, dashArray: flagged || before ? '7 7' : undefined,
      className: overlay ? before ? 'route-original' : 'route-revised' : flagged ? 'sketch-backtrack' : 'sketch-leg',
    }).addTo(map);
    const duration = minutes == null ? '' : minutes + ' ' + minute;
    route.bindTooltip((from.index + 1) + ' → ' + (to.index + 1) + (duration && ' · ' + duration),
      { sticky: true, className: 'journal-tip' });
    if (!flagged || !duration) continue;
    const anchor = L.latLng(midpoint(line));
    if (badges.some(badge => badge.getLatLng().distanceTo(anchor) < 250)) continue;
    const icon = L.divIcon({ className: 'sketch-minutes', html: duration, iconSize: [64, 24] });
    badges.push(L.marker(anchor, { icon, interactive: false, keyboard: false, zIndexOffset: -1000 }));
  }
  // Two distant midpoints can still occupy the same pixels at city scale.
  function arrangeBadges() {
    const placed: L.Point[] = [];
    for (const badge of badges) {
      const point = map.latLngToLayerPoint(badge.getLatLng());
      if (placed.some(p => Math.abs(p.x - point.x) < 68 && Math.abs(p.y - point.y) < 28)) badge.remove();
      else {
        badge.addTo(map);
        placed.push(point);
      }
    }
  }
  map.on('zoomend', arrangeBadges);
}

function JournalMap(props: Props & { overlay?: boolean }) {
  const { stops, legs, activeId, overlay = false, onSchematic } = props;
  const { t, locale } = useLocale();
  const text = publicText(locale);
  const minute = t('minute');
  const container = useRef<HTMLDivElement>(null);
  const controls = useRef<{ map: L.Map; fit: () => void; highlight: () => void }>();
  // Changing selection or timeline callbacks must not reset pan, zoom or keyboard focus.
  const current = useRef(props);
  useLayoutEffect(() => { current.current = props; });

  useLayoutEffect(() => {
    const element = container.current!;
    const map = L.map(element, { zoomControl: false, attributionControl: false, scrollWheelZoom: false, zoomSnap: 0.1 });
    addTiles(map, () => current.current.onTileError());
    const positions = pinPositions(stops);
    const bounds = L.latLngBounds(positions);
    drawLegs(map, legs, bounds, minute, overlay);
    const pins = stops.map(({ node, index, day, ghost }, i) => {
      const icon = L.divIcon(ghost
        ? { className: 'journal-pin journal-ghost', iconSize: [16, 16], html: '<span></span>' }
        : { className: 'journal-pin sketch-stop', iconSize: [28, 28], html: '<span>' + (index + 1) + '</span>' });
      const pin = L.marker(positions[i], { icon, keyboard: true, autoPanOnFocus: false });
      const select = () => current.current.onSelect?.(node.id);
      const hover = () => current.current.onHover?.(node.id);
      const leave = () => current.current.onHover?.();
      pin.on('add', () => {
        const button = pin.getElement()!;
        button.dataset.stopId = node.id;
        button.dataset.day = String(day % 2);
        button.setAttribute('aria-label', ghost ? node.title : (index + 1) + ' · ' + node.title);
        button.addEventListener('focus', hover);
        button.addEventListener('blur', leave);
        button.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            select();
          }
        });
      });
      pin.on({ mouseover: hover, mouseout: leave, click: select }).addTo(map);
      return pin;
    });
    const title = document.createElement('span');
    const tip = L.tooltip({ direction: 'top', className: 'journal-tip' }).setContent(title);
    function positionTip() {
      const point = tip.getLatLng();
      if (!point || !map.hasLayer(tip)) return;
      const { x, y } = map.latLngToContainerPoint(point);
      const pad = tip.getElement()!.offsetWidth / 2 + 5;
      const dx = x < 0 || x > element.clientWidth ? 0 : Math.max(pad, Math.min(element.clientWidth - pad, x)) - x;
      // Keep short labels inside the frame and below the floating controls.
      const below = y < 53 || (y < 94 && x + pad > element.clientWidth - 145);
      tip.options.direction = below ? 'bottom' : 'top';
      tip.options.offset = L.point(dx, below ? 18 : -18);
      tip.update();
    }
    map.on('moveend', positionTip);
    let ready = false;
    function highlight() {
      if (!ready) return;
      const active = stops.findIndex(p => p.node.id === current.current.activeId);
      pins.forEach((pin, i) => {
        pin.getElement()!.setAttribute('aria-pressed', String(i === active));
        pin.setZIndexOffset(i === active ? 1000 : 0);
      });
      if (active < 0) { tip.remove(); return; }
      const point = positions[active];
      title.textContent = stops[active].node.title;
      tip.setLatLng(point).addTo(map);
      positionTip();
      if (!map.getBounds().contains(point)) map.panTo(point, { animate: true, duration: 0.3 });
    }
    function fit() {
      map.fitBounds(bounds, { padding: [34, 34], maxZoom: 15, animate: false });
      const underControls = positions.some(point => {
        const { x, y } = map.latLngToContainerPoint(point);
        return x > element.clientWidth - 158 && y < 60;
      });
      if (underControls) map.fitBounds(bounds, {
        paddingTopLeft: [34, 62], paddingBottomRight: [34, 34], maxZoom: 15, animate: false,
      });
    }
    function resize() {
      if (!element.clientWidth || !element.clientHeight) return;
      map.invalidateSize({ animate: false });
      fit();
      ready = true;
      highlight();
    }
    controls.current = { map, fit, highlight };
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => {
      observer.disconnect();
      controls.current = undefined;
      map.remove();
    };
  }, [stops, legs, minute, overlay]);
  useLayoutEffect(() => { controls.current?.highlight(); }, [activeId]);

  return <div className="journal-map-frame">
    <div className="journal-map" role="group" aria-label={t('routeSketch')} ref={container} />
    <div className="journal-controls">
      <button type="button" aria-label={text('zoomIn')} title={text('zoomIn')}
        onClick={() => controls.current?.map.zoomIn()}><Plus size={16} /></button>
      <button type="button" aria-label={text('zoomOut')} title={text('zoomOut')}
        onClick={() => controls.current?.map.zoomOut()}><Minus size={16} /></button>
      <button type="button" aria-label={text('fitRoute')} title={text('fitRoute')}
        onClick={() => controls.current?.fit()}><Maximize size={15} /></button>
      <button type="button" aria-label={text('schematicView')} title={text('schematicView')}
        onClick={onSchematic}><Route size={16} /></button>
    </div>
    <div className="journal-credit" role="group" aria-label={text('tileAttribution')}>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OSM</a>
      <a href="https://carto.com/attributions" target="_blank" rel="noreferrer">© CARTO</a>
    </div>
  </div>;
}

export default JournalMap;
export function JournalOverlayMap(props: Props) {
  return <JournalMap {...props} overlay />;
}

// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { getRecordedDemo } from '../lib/demo-bundle';
import { useShell } from '../lib/pwa';
import { midpoint } from '../lib/routeGeometry';
import { RouteOverlaySvg } from './RouteOverlaySvg';
import { mapLinks } from '../lib/navigation';
import { demoFacts } from '../lib/workbench';
import { renderPage } from '../test/renderPage';
import { RouteSketch } from './RouteSketch';

const { trip } = getRecordedDemo('hangzhou-2d-messy', 'en');
const zone = trip.timeZone!;
const [first, second, third] = trip.nodes;

function checkLabels(container: HTMLElement, titles: string[]) {
  const svg = container.querySelector('.sketch-canvas svg')!;
  const [, , width, height] = svg.getAttribute('viewBox')!.split(' ').map(Number);
  const labels = [...svg.querySelectorAll('.sketch-place')];
  expect(labels.map(label => label.textContent)).toEqual(titles);
  // jsdom lacks SVG getBBox. Check the 13px CJK lines against the actual hit
  // areas and duration badges, without depending on specific coordinates.
  const boxes = [
    ...[...svg.querySelectorAll('.sketch-hit')].map(dot => ({
      x: Number(dot.getAttribute('cx')), y: Number(dot.getAttribute('cy')), w: 22, h: 22,
    })),
    ...[...svg.querySelectorAll('.sketch-minutes')].map(badge => {
      const [x, y] = badge.getAttribute('transform')!.slice(10, -1).split(' ').map(Number);
      return { x, y, w: 32, h: 12 };
    }),
    ...labels.flatMap(label => [...label.querySelectorAll('tspan')].map(line => ({
      x: Number(line.getAttribute('x')), y: Number(line.getAttribute('y')), w: line.textContent!.length * 6.5, h: 8,
    }))),
  ];
  for (const [i, a] of boxes.entries()) {
    expect(a.x - a.w >= 0 && a.x + a.w <= width && a.y - a.h >= 0 && a.y + a.h <= height).toBe(true);
    for (const b of boxes.slice(i + 1)) {
      expect(Math.abs(a.x - b.x) >= a.w + b.w || Math.abs(a.y - b.y) >= a.h + b.h).toBe(true);
    }
  }
}

it('keeps all six Hangzhou labels, including branch names, clear of markers and transfer badges', () => {
  const stops = trip.nodes.slice(0, 6);
  const { container } = renderPage(<RouteSketch nodes={stops} zone={zone} facts={demoFacts(trip)} />);
  expect(container.querySelectorAll('.sketch-minutes').length).toBeGreaterThan(0);
  checkLabels(container, stops.map(stop => stop.title));
});

it('expands the viewBox instead of clipping labels when many stops share a coordinate', () => {
  const stops = Array.from({ length: 12 }, (_, index) => ({ ...third, id: 'stop-' + index, sortOrder: index }));
  const { container } = renderPage(<RouteSketch nodes={stops} zone={zone} />);
  const viewBox = container.querySelector('.sketch-canvas svg')!.getAttribute('viewBox')!;
  expect(Number(viewBox.split(' ')[3])).toBeGreaterThan(330);
  checkLabels(container, stops.map(stop => stop.title));
});

it('wraps English map labels between words without shortening the name', () => {
  const title = 'Xixi National Wetland Park';
  const { container } = renderPage(<RouteSketch nodes={[{ ...first, title }]} zone={zone} />);
  const lines = [...container.querySelectorAll('.sketch-place tspan')].map(line => line.textContent!.trim());
  expect(lines.length).toBeGreaterThan(1);
  expect(lines.join(' ')).toBe(title);
});

it('marks a reversal with a directed, verified transfer time and supports keyboard selection', () => {
  const onHover = vi.fn(), onSelect = vi.fn();
  const stops = [first, second, { ...third, latitude: first.latitude, longitude: first.longitude }];
  const routes = [first, second].map((from, i) => ({
    fromNodeId: from.id, toNodeId: stops[i + 1].id, durationMinutes: [16, 38][i],
    source: 'tencent_map' as const, confidence: 'high' as const,
  }));
  const { container } = renderPage(<RouteSketch nodes={stops} zone={zone} facts={{ routes }}
    onHover={onHover} onSelect={onSelect} />);
  expect(container.querySelector('.sketch-backtrack')?.getAttribute('marker-end')).toMatch(/^url\(#/);
  expect(container.querySelector('.sketch-minutes')?.textContent).toBe('38 min');
  expect(container.querySelector('[data-coverage="measured"]')).toBeTruthy();
  const markers = screen.getAllByRole('button');
  const dot = (i: number) => markers[i].querySelector('.sketch-dot')?.getAttribute('cy');
  expect(dot(0)).not.toBe(dot(2));
  fireEvent.mouseEnter(markers[1]);
  expect(onHover).toHaveBeenCalledWith(second.id);
  fireEvent.mouseLeave(markers[1]);
  expect(onHover).toHaveBeenLastCalledWith(undefined);
  fireEvent.focus(markers[2]);
  expect(onHover).toHaveBeenLastCalledWith(third.id);
  fireEvent.keyDown(markers[2], { key: ' ' });
  expect(onSelect).toHaveBeenCalledWith(third.id);
  fireEvent.keyDown(markers[1], { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledWith(second.id);
  expect(markers[1].getAttribute('aria-pressed')).toBe('true');
});

it('keeps unmapped and overnight gaps open even with a matrix', () => {
  const stops = [first, { ...second, longitude: null }, third, trip.nodes.at(-1)!];
  const { container } = renderPage(<RouteSketch nodes={stops} zone={zone} facts={{ travelMinutes: {} }} />);
  expect(container.querySelector('[data-coverage="missing"]')).toBeTruthy();
  expect(container.querySelectorAll('.sketch-stop')).toHaveLength(3);
  expect(container.querySelectorAll('.sketch-leg, .sketch-backtrack')).toHaveLength(0);
});

it('distinguishes recorded times from Tencent coverage', () => {
  const { container } = renderPage(<RouteSketch nodes={[first, second]} zone={zone}
    facts={{ travelMinutes: { [first.id]: { [second.id]: 48 } } }} />);
  expect(container.querySelector('.sketch-minutes')?.textContent).toBe('48 min');
  expect(container.querySelector('[data-coverage="sample"]')).toBeTruthy();
});

it('encodes place names and uses each map provider’s coordinate order, falling back to search', () => {
  const place = { title: 'Station', location: 'A&B #3', longitude: 120.25, latitude: 30.9 };
  const links = mapLinks(place, 'public')!;
  expect(new URL(links.tencent).searchParams.get('tocoord')).toBe('30.9,120.25');
  expect(new URL(links.amap).searchParams.get('to')).toBe('120.25,30.9,A&B #3');
  const fallback = mapLinks({ ...place, latitude: null })!;
  expect(new URL(fallback.tencent).searchParams.get('keyword')).toBe(place.location);
  expect(new URL(fallback.amap).pathname).toBe('/search');
  expect(mapLinks({ title: 'Break', location: '' })).toBeNull();
});

it('projects the complete road in both diagrams and preserves GCJ-02 links and mixed coverage', () => {
  const polyline: [number, number][] = [
    [first.latitude!, first.longitude!], [30.29, 120.17], [second.latitude!, second.longitude!],
  ];
  const routes = [{ fromNodeId: first.id, toNodeId: second.id, durationMinutes: 45,
    source: 'tencent_map' as const, confidence: 'high' as const, polyline }];
  const stops = [first, second, third];
  const { container } = renderPage(<>
    <RouteSketch nodes={stops} zone={zone} facts={{ routes }} />
    <RouteOverlaySvg before={stops} after={stops.slice(0, 2)} routes={routes} />
  </>);
  expect(container.querySelector('[data-coverage="mixed"]')).toBeTruthy();
  for (const selector of ['.sketch-backtrack', '.route-original', '.route-revised']) {
    const path = container.querySelector(selector)!.getAttribute('d')!;
    expect(path.split('M')[1].match(/L/g)).toHaveLength(2);
    expect(path).not.toMatch(/NaN|Infinity/);
  }
  expect(container.querySelector('.sketch-minutes')?.textContent).toBe('45 min');
  expect(container.querySelector('.sketch-minutes line')).toBeNull();
  const links = container.querySelectorAll('.sketch-links a');
  expect(new URL(links[0].getAttribute('href')!).searchParams.get('tocoord')).toBe(polyline[0].join(','));
  expect(new URL(links[1].getAttribute('href')!).searchParams.get('to')!.split(',').slice(0, 2))
    .toEqual([String(first.longitude), String(first.latitude)]);
  expect(container.querySelector('.leaflet-container')).toBeNull();
  expect(midpoint([[30, 120], [30, 120.01], [30, 120.1]])).toEqual([30, 120.05]);
});

it('keeps offline, public and compact views tile-free even with browser SVG support', () => {
  const online = useShell.getState().online;
  const prototype = SVGSVGElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, 'createSVGRect');
  Object.defineProperty(prototype, 'createSVGRect', { value: vi.fn(), configurable: true });
  try {
    useShell.setState({ online: false });
    const stops = [first, second];
    const offline = renderPage(<>
      <RouteSketch nodes={stops} zone={zone} />
      <RouteOverlaySvg before={stops} />
    </>);
    expect(offline.container.querySelectorAll('.sketch-canvas > svg, svg.route-overlay')).toHaveLength(2);
    expect(offline.container.querySelector('.journal-map, .leaflet-tile')).toBeNull();
    offline.unmount();
    useShell.setState({ online: true });
    const { container } = renderPage(<>
      <RouteSketch schematic nodes={stops} zone={zone} />
      <RouteOverlaySvg compact before={stops} />
    </>);
    expect(container.querySelector('[data-coverage="schematic"]')).toBeTruthy();
    expect(container.querySelectorAll('.sketch-canvas > svg, svg.route-overlay')).toHaveLength(2);
    expect(container.querySelector('.journal-map, .leaflet-tile')).toBeNull();
  } finally {
    if (descriptor) Object.defineProperty(prototype, 'createSVGRect', descriptor);
    else Reflect.deleteProperty(prototype, 'createSVGRect');
    useShell.setState({ online });
  }
});

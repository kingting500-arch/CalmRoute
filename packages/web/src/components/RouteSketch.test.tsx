// @vitest-environment jsdom
import { fireEvent, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { getRecordedDemo } from '../lib/demo-bundle';
import { mapLinks } from '../lib/navigation';
import { renderPage } from '../test/renderPage';
import { RouteSketch } from './RouteSketch';

const { trip } = getRecordedDemo('hangzhou-2d-messy', 'en');
const zone = trip.timeZone!;
const [first, second, third] = trip.nodes;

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

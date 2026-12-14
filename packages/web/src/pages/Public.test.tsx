// @vitest-environment jsdom
import type { ShareView } from '@huaixu/shared';
import { screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { api, ApiError } from '../lib/api';
import { getRecordedDemo } from '../lib/demo-bundle';
import { renderPage } from '../test/renderPage';
import { SharePage } from './SharePage';
import { StatusPage } from './StatusPage';

vi.mock('virtual:pwa-register', () => ({ registerSW: vi.fn() }));
afterEach(() => { vi.restoreAllMocks(); });

it('only draws the public stop order even if a stale response includes private fields', async () => {
  const { trip, optimization } = getRecordedDemo('hangzhou-2d-messy', 'en');
  const view: ShareView = {
    trip: { ...trip, timeZone: 'Asia/Shanghai', metadata: {}, comfortScore: null,
      nodes: trip.nodes.map(node => ({ ...node, notes: 'PRIVATE_NOTE', metadata: { source: 'tencent_map', raw: 'PRIVATE_RAW' } })) },
    user: { nickname: 'Guest', avatarUrl: '' }, proof: optimization.proof,
    analysis: { comfortScore: null, risks: [] },
    overview: { completionPercent: 0, pendingCount: 0, riskCount: 0, unresolvedCount: 0, nodeCount: 0, checklist: [] },
  };
  vi.spyOn(api, 'share').mockResolvedValue(view);
  const { container } = renderPage(<SharePage />, '/s/public', '/s/:token');
  await screen.findByRole('heading', { name: trip.title });
  expect(screen.getByRole('button', { name: 'Copy to my trips' })).toBeTruthy();
  expect(container.querySelector('[data-coverage="schematic"]')).toBeTruthy();
  expect(container.innerHTML).not.toMatch(/PRIVATE_NOTE|PRIVATE_RAW|tocoord=|latitude|longitude/);
  expect(container.querySelectorAll('.share-proof .metrics strong')).toHaveLength(4);
});

it('hides the trip and the copy button on an expired share', async () => {
  vi.spyOn(api, 'share').mockRejectedValue(new ApiError(410));
  const { container } = renderPage(<SharePage />, '/s/expired', '/s/:token');
  await screen.findByRole('heading', { level: 2 });
  expect(container.querySelector('.share-fork, .route-sketch')).toBeNull();
});

it('shows missing one-hour metrics as unavailable, without claiming a live provider check', async () => {
  vi.spyOn(api, 'status').mockResolvedValue({
    configured: false, circuitBreaker: { responses: 'open', chat: 'half-open' },
    lastHour: { count: 0, successRate: null, avgLatencyMs: null },
  });
  const { container } = renderPage(<StatusPage />, '/status');
  await screen.findByText('Chat');
  expect(Array.from(container.querySelectorAll('.metrics dd'), el => el.textContent)).toEqual(['0', '—', '—']);
  expect(container.querySelector('[data-configured="false"]')).toBeTruthy();
  expect(container.querySelector('[data-circuit="responses"][data-mode="open"]')).toBeTruthy();
});

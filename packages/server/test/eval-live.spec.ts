import { generateKeyPairSync, randomUUID } from 'node:crypto';
import type { ConfigService } from '@nestjs/config';
import { afterEach, expect, it, vi } from 'vitest';
import { withEvalDatabase } from '../eval/database';
import { pastes } from '../eval/golden-set';
import { checkDraft, models } from '../eval/inputs';
import { renderReport, Run, totals } from '../eval/report';
import { execute } from '../eval/run-live-eval';
import { parseImportRules } from '../src/planning/import-parser';

afterEach(() => vi.unstubAllGlobals());

it('rejects filtered hallucinations, partial quotes, wrong days and a silent rules fallback', () => {
  const paste = pastes[2];
  const rows = parseImportRules(paste.text).map((row, i) => ({ ...row, latitude: 31, longitude: 121 + i / 100 }));
  const raw = { rows: rows.length, unsupported: 0 };
  const draft = { source: 'ai', locale: 'zh-CN', rows, draftId: 'draft', expiresAt: '' } as const;
  expect(checkDraft(paste, draft, raw).ok).toBe(true);
  expect(checkDraft(paste, draft, { rows: 4, unsupported: 1 })).toMatchObject({ ok: false, fabricated: 1 });
  expect(checkDraft(paste, { ...draft, source: 'rules' }, raw).ok).toBe(false);
  expect(checkDraft(paste, { ...draft, rows: rows.slice(1) }, raw).ok).toBe(false);
  rows[2].dayIndex = 1;
  expect(checkDraft(paste, draft, raw).ok).toBe(false);
  rows[2].quote = '不存在的引用';
  expect(checkDraft(paste, draft, raw).fabricated).toBe(1);
});

// Exercise the CLI's actual pipeline against deterministic HTTP fixtures. Never
// load the operator's configuration, make a network call or write the live report.
it.skipIf(process.getuid?.() === 0)('checks T8 gates with simulated wire responses and migrated PostgreSQL', async () => {
  const marker = randomUUID();
  const values: Record<string, string> = {
    AI_BASE_URL: 'https://gateway.test/v1', AI_API_KEY: marker,
    AI_MODEL_PRIMARY: models.primary, AI_MODEL_LIGHT: models.light, TENCENT_MAP_KEY: marker,
    QWEATHER_API_HOST: 'weather.test', QWEATHER_PROJECT_ID: marker, QWEATHER_KEY_ID: marker,
    QWEATHER_PRIVATE_KEY: generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
  const config = { get: (name: string) => values[name] } as ConfigService;
  const date = '2026-12-15';
  const run: Run = { date, setup: { config, missing: [], validAI: true, weatherRequested: true }, rows: [] };
  const days = Array.from({ length: 10 }, (_, i) => ({
    forecastStartTime: new Date(Date.parse(date) + 86400000 * i).toISOString(), daytime: { condition: { text: '阵雨' } },
  }));
  const titles = pastes.flatMap(p => p.expected);
  const locales = new Set<string>();
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    if (pathname.includes('/geocoder/')) {
      const i = titles.indexOf(searchParams.get('address')!);
      return Response.json({ status: 0, result: { reliability: 9, location: { lat: 31, lng: 121 + i / 100 } } });
    }
    if (pathname.includes('/direction/')) {
      const [a, b] = ['from', 'to'].map(k => searchParams.get(k)!.split(',').map(Number));
      const distance = Math.round(Math.hypot(a[0] - b[0], a[1] - b[1]) * 100000);
      return Response.json({ status: 0, result: { routes: [{ distance, duration: distance / 420 + 3.2 }] } });
    }
    if (pathname.includes('/weather/')) return Response.json({ days });
    if (pathname !== '/v1/responses') throw new Error('Unexpected request');
    const body = JSON.parse(String(init.body));
    const input = JSON.parse(body.input);
    let result: object;
    if (!input.nodes) result = { stops: parseImportRules(input.text) };
    else if (input.text) {
      if (body.instructions.includes('[' + input.locale + ']')) locales.add(input.locale);
      const action = { en: 'later', 'zh-CN': 'relax', 'zh-TW': 'rest_afternoon' }[input.locale as string];
      result = { action, selectedDate: input.selectedDate };
    } else result = { ops: input.solverHint, reasons: ['保留固定安排。'] };
    const response = { output_text: JSON.stringify(result), usage: { input_tokens: 101, output_tokens: 25 } };
    return new Response('event: response.completed\ndata: ' + JSON.stringify({ response }) + '\n\n');
  });
  await withEvalDatabase(db => execute(db, run));
  expect(run.rows.map(r => [r.id, r.issues]).filter(([, issues]) => issues.length)).toEqual([]);
  expect(run.rows.flatMap(r => r.calls)).toHaveLength(22);
  expect(run.rows.find(r => r.id === 'G08')?.routes).toBe('2/2');
  expect(run.rows.find(r => r.id === 'G09')?.pitfalls).toContain('weather_exposure');
  expect(locales).toEqual(new Set(['zh-CN', 'zh-TW', 'en']));
  expect(totals(run)).toMatchObject({ passed: true, improved: 11, languages: 3, imports: 3 });
  const report = renderReport(run);
  expect(report.includes(marker) || report.includes('PRIVATE KEY') || report.includes('gateway.test')).toBe(false);
  run.rows[0].audit!.improved = false;
  expect(totals(run).passed).toBe(true);
  run.rows[1].audit!.improved = false;
  expect(totals(run).passed).toBe(false);
  run.rows[1].audit!.improved = true;
  run.rows[0].calls[0].inputTokens = null;
  expect(totals(run).passed).toBe(false);
  run.rows[0].calls[0].inputTokens = 101;
  run.rows[0].audit!.numericDiscrepancies = 1;
  expect(totals(run).passed).toBe(false);
}, 45_000);

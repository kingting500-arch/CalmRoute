import type { ConfigService } from '@nestjs/config';
import type { ImportDraft } from '@huaixu/shared';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { parseEnv } from 'node:util';
import { CpaAdapter } from '../src/planning/cpa.adapter';
import type { pastes } from './golden-set';

export const models = { primary: 'gpt-6-luna', light: 'gpt-5.6-luna' };
const ai = ['AI_BASE_URL', 'AI_API_KEY', 'AI_MODEL_PRIMARY', 'AI_MODEL_LIGHT'];
const weather = ['QWEATHER_API_HOST', 'QWEATHER_PROJECT_ID', 'QWEATHER_KEY_ID', 'QWEATHER_PRIVATE_KEY'];
const allowed = [...ai, 'TENCENT_MAP_KEY', ...weather];

/** Only copy the requested variables, with the actual process environment taking precedence.
 * A normal ConfigService also reads legacy credentials and fallback models from process.env. */
export function configuration() {
  for (const root of [join(__dirname, '..'), join(__dirname, '../../..')]) {
    for (const name of ['.env.local', '.env']) {
      const path = join(root, name);
      if (!existsSync(path)) continue;
      const file = parseEnv(readFileSync(path, 'utf8'));
      for (const key of allowed) if (file[key] !== undefined) process.env[key] ??= file[key];
    }
  }
  const get = (key: string) => allowed.includes(key) ? process.env[key]?.trim() : undefined;
  const weatherRequested = weather.some(key => get(key));
  const missing = [...ai, 'TENCENT_MAP_KEY', ...(weatherRequested ? weather : [])].filter(key => !get(key));
  const validAI = ai.every(key => get(key)) && get('AI_MODEL_PRIMARY') === models.primary && get('AI_MODEL_LIGHT') === models.light;
  // Never send tokens to an implicit default host when the base URL is missing.
  const config = { get: (key: string) => !validAI && ai.includes(key) ? undefined : get(key) } as ConfigService;
  return { config, missing, weatherRequested, validAI };
}

type Paste = typeof pastes[number];
type Citation = { title?: unknown; quote?: unknown };

function grounded(text: string, row?: Citation) {
  return typeof row?.title === 'string' && !!row.title.trim() && typeof row.quote === 'string'
    && text.includes(row.quote) && row.quote.includes(row.title);
}

// Check the unfiltered model response too. An invented stop dropped by the
// production parser must still be visible as an upstream failure in T8.
export class ObservedAdapter extends CpaAdapter {
  invalidPayload = false;
  rawImport?: { rows: number; unsupported: number };

  override async complete(request: Parameters<CpaAdapter['complete']>[0]) {
    const result = await super.complete(request);
    try {
      const payload = JSON.parse(result.text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, ''));
      if (request.task === 'import' && Array.isArray(payload?.stops)) {
        const { text } = JSON.parse(request.input);
        this.rawImport = {
          rows: payload.stops.length,
          unsupported: payload.stops.filter((row: Citation) => !grounded(text, row)).length,
        };
      } else if (!Array.isArray(payload?.ops) && !(request.task === 'adjustment' && payload?.action)) {
        this.invalidPayload = true;
      }
    } catch { this.invalidPayload = true; }
    return result;
  }
}

export function checkDraft(paste: Paste, draft: ImportDraft, raw: ObservedAdapter['rawImport']) {
  const { rows } = draft;
  const quoted = rows.filter(row => grounded(paste.text, row)).length;
  const located = rows.filter(r => Number.isFinite(r.latitude) && Number.isFinite(r.longitude)).length;
  const exact = rows.length === paste.expected.length && rows.every((row, i) => {
    const window = row.dayIndex + ' ' + row.start + '-' + row.end;
    const quote = row.quote.normalize('NFKC');
    return row.title === paste.expected[i] && window === paste.windows[i] && !row.timeEstimated
      && quote.includes(row.start) && quote.includes(row.end);
  });
  const fabricated = Math.max(raw?.unsupported ?? 0, rows.length - quoted);
  const ok = draft.source === 'ai' && raw?.rows === rows.length && exact && located === rows.length && fabricated === 0;
  return { ok, fabricated, quoted, located, exact, rows: rows.length, source: draft.source };
}

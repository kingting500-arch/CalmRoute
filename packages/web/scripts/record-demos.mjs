// Refresh after a T4 fixture or solver change:
// pnpm build:server && node packages/web/scripts/record-demos.mjs
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { SUPPORTED_LOCALES } from '../../shared/dist/index.js';
import { AnalysisService } from '../../server/dist/analysis/analysis.service.js';
import { demoData, demoRouteFacts, demos, demoSummary } from '../../server/dist/planning/demo-fixtures.js';
import { OptimizerService } from '../../server/dist/planning/optimizer.service.js';
import { serializeTrip } from '../../server/dist/prisma/mappers.js';

// A demo preview uses fixed routes and skips remote refinement. No DB or API keys.
const analysis = new AnalysisService();
const optimizer = new OptimizerService(analysis);
const recordings = {};
for (const demo of demos) {
  const raw = demoData(demo, 'recorded-guest', 'zh-CN');
  const id = `recorded-${demo.slug}`;
  const dates = { createdAt: raw.startDate, updatedAt: raw.startDate };
  const source = {
    ...raw, ...dates, id, revision: 1, timeZone: 'Asia/Shanghai', status: 'draft', coverImage: '',
    nodes: raw.nodes.create.map((node, index) => ({
      ...node, ...dates, id: `${id}-${index}`, tripId: id, notes: '',
    })),
  };

  const { nodes, ...trip } = serializeTrip(source);
  const beforeSnapshot = analysis.toSnapshot(source);
  assert.deepEqual(nodes, beforeSnapshot.nodes);
  const at = trip.createdAt;
  const localized = {};
  let preview;
  for (const locale of SUPPORTED_LOCALES) {
    const progress = [{ stage: 'reading', at }];
    const { proof, ops, candidate, reasons } = await optimizer.preview(source, { locale }, async (stage, skipped) => {
      progress.push({ stage, at, ...(skipped ? { skipped } : {}) });
    });
    progress.push({ stage: 'done', at });
    assert.equal(proof.engineSource, 'solver');
    assert.equal(proof.blockedCountAfter, 0);
    const result = { proof, appliedOps: ops, afterSnapshot: candidate, progress };
    // Only text should vary between languages.
    if (preview) assert.deepEqual(result, preview);
    preview = result;
    localized[locale] = { summary: demoSummary(demo, locale), reasons };
  }
  recordings[demo.slug] = { localized, trip, beforeSnapshot, ...preview, facts: demoRouteFacts(beforeSnapshot) };
}

const out = new URL('../src/lib/demo-recordings.json', import.meta.url);
await writeFile(out, JSON.stringify(recordings, null, 2) + '\n');

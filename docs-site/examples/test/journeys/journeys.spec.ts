// Runs every journey against the application at baseURL, for example http://127.0.0.1:3000 from bun run dev.
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runJourney } from '@archimancy/testing';
import { expect, test } from '@playwright/test';
import { browserJourneyAdapter } from './browser-adapter.js';
import { applicationJourneys } from './journeys.js';

const source = readFileSync(new URL('./journeys.ts', import.meta.url));
const sourceDigest = `sha256:${createHash('sha256').update(source).digest('hex')}`;

for (const definition of applicationJourneys) {
  test(definition.id, async ({ page }) => {
    const runId = randomUUID();
    const result = await runJourney(definition, browserJourneyAdapter(page), {
      application: 'support-inbox',
      mode: 'browser',
      runId,
      fixtureSeed: runId.slice(0, 8),
      sourceRevision: process.env.GIT_COMMIT ?? 'working-tree',
      sourceDigest,
      profile: 'local',
    });
    // The result names every step, assertion and diagnostic; print it when the run did not pass.
    expect(result.status, JSON.stringify(result.diagnostics, null, 2)).toBe('passed');
  });
}

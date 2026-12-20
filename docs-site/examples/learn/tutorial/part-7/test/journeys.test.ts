import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineJourneyAdapter, runJourney } from '@archimancy/testing';
import { describe, expect, it } from 'vitest';
import { httpJourneyAdapter } from './http-adapter';
import { applicationJourneys, ReplyJourney } from './journeys';

const source = readFileSync(new URL('./journeys.ts', import.meta.url));
const options = () => {
  const runId = randomUUID();
  return {
    application: 'my-app',
    mode: 'local' as const,
    runId,
    fixtureSeed: runId.slice(0, 8),
    sourceRevision: process.env.GIT_COMMIT ?? 'working-tree',
    sourceDigest: `sha256:${createHash('sha256').update(source).digest('hex')}`,
    profile: 'local',
  };
};

// runJourney ends a run at timeoutMs and reports why. Vitest waits a little longer, so the journey's own result
// decides the test, not Vitest's five-second default.
const journeyTimeoutMs = 30_000;

// Against the running application: start it with `bun run dev`, then run with APP_URL set.
describe.runIf(process.env.APP_URL)('journeys against the running application', () => {
  for (const definition of applicationJourneys) {
    it(definition.id, async () => {
      const adapter = httpJourneyAdapter(process.env.APP_URL ?? '', { subject: 'ana', roles: ['support-agent'] });
      const result = await runJourney(definition, adapter, { ...options(), timeoutMs: journeyTimeoutMs });
      // The result names every step, assertion and diagnostic; print them when the run did not pass.
      expect(result.status, JSON.stringify(result.diagnostics, null, 2)).toBe('passed');
    }, journeyTimeoutMs + 5_000);
  }
});

it('is blocked, not failed, when the adapter cannot reach the application over HTTP', async () => {
  const browserOnly = defineJourneyAdapter({
    ...httpJourneyAdapter('http://127.0.0.1:1', { subject: 'ana', roles: ['support-agent'] }),
    supports: (requirement) => requirement === 'identity-fixtures',
  });
  const result = await runJourney(ReplyJourney, browserOnly, options());
  expect(result.status).toBe('blocked');
  expect(result.steps).toEqual([]);
  expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(['JOURNEY_PROVIDER_INCOMPATIBLE']);
});

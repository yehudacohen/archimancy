import { afterEach, expect, it, vi } from 'vitest';
import { assertLocalHatchetReady } from '../src/local-hatchet-readiness.js';
import { createApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { localProviderProbeObservation } from '../src/local-provider-readiness-observation.js';
import { completeSyntheticLocalHatchetBootstrap, withLocalHatchetArtifactFixture } from './fixtures/local-hatchet-private-artifacts.js';

afterEach(() => vi.unstubAllGlobals());
it.each([[503, 'not-ready'], [401, 'access-denied'], [403, 'access-denied']] as const)('records authenticated engine health status %s with closed facts', async (status, outcome) => {
  await withLocalHatchetArtifactFixture(async input => {
    await createApplicationLocalHatchetArtifacts(input, async () => {});
    await completeSyntheticLocalHatchetBootstrap(input);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('private response', { status })));
    const cause = await assertLocalHatchetReady({ ...input, containerId: 'a'.repeat(64), databaseReady: 'b'.repeat(64), configurationDigest: 'sha256:' + 'c'.repeat(64) }, async () => {}).catch(cause => cause);
    expect(cause).toMatchObject({ message: 'LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY' });
    expect(localProviderProbeObservation(cause)).toMatchObject({ check: 'authenticated-engine', outcome, httpStatus: status, deadlineMs: 8000 });
    expect(JSON.stringify(localProviderProbeObservation(cause))).not.toContain('private');
    expect(cause).not.toHaveProperty('cause');
  });
});
it('keeps an engine accepting the invalid bearer as a hard authentication-integrity refusal', async () => {
  await withLocalHatchetArtifactFixture(async input => {
    await createApplicationLocalHatchetArtifacts(input, async () => {});
    await completeSyntheticLocalHatchetBootstrap(input);
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"rows":[]}', { status: 200 })));
    const cause = await assertLocalHatchetReady({ ...input, containerId: 'a'.repeat(64), databaseReady: 'b'.repeat(64), configurationDigest: 'sha256:' + 'c'.repeat(64) }, async () => {}).catch(cause => cause);
    expect(cause).toMatchObject({ message: 'LOCAL_HATCHET_AUTHENTICATED_READINESS_INVALID' });
    expect(localProviderProbeObservation(cause)).toBeUndefined();
  });
});

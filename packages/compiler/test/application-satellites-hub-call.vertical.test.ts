import { ApplicationQueryBudgetExceededError } from '@archimancy/core';
import { createSatelliteHttpChannel, createSatelliteRequestSigner, SatelliteHubRefused, SatelliteHubUnreachable } from '@archimancy/runtime-satellite';
import type { SatelliteHubQueryRunner } from '@archimancy/runtime-satellite/hub-server';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { type SatelliteHubUnderTest, startSatelliteHubUnderTest } from './satellite-hub-harness.js';

let under: SatelliteHubUnderTest;
let serving: SatelliteHubUnderTest;
/** The hub's query runner, as the generated hub worker passes its in-process query gateway: it records each caller. */
const snapshots: { readonly member: string; readonly roles: readonly string[]; readonly principal: string; readonly trustedContext: unknown; readonly input: unknown }[] = [];
let refuse: Error | undefined;
const queries: SatelliteHubQueryRunner = {
  async snapshot(member, caller, input) {
    snapshots.push({ member, roles: caller.principal.roles ?? [], principal: caller.principal.id, trustedContext: caller.trustedContext, input });
    if (refuse) throw refuse;
    return [{ id: 'site-1', name: 'North' }];
  },
};



/** A signed channel for one enrolled install, straight to the hub server's fetch. */
async function channelFor(install: Awaited<ReturnType<SatelliteHubUnderTest['enroll']>>, hub = under) {
  const under = hub;
  return createSatelliteHttpChannel({
    url: 'http://hub.test', satellite: 'field',
    signer: await createSatelliteRequestSigner({ credentials: install.credentials, now: under.now }),
    fetch: async (url, init) => (await under.server.fetch(new Request(url, init))) ?? new Response('not found', { status: 404 }),
  });
}

describe('hub calls from a satellite install', () => {
  beforeAll(async () => {
    under = await startSatelliteHubUnderTest();
  }, 120_000);
  afterAll(async () => {
    await under?.close();
  });

  test('answer only granted members, refuse what the grant leaves out, and refuse a revoked install', async () => {
    const installed = await under.enroll();
    const channel = await channelFor(installed);
    // The release's grant names SiteSummary (a query); queries need the hub's query runtime, so the route refuses it as permanent (a 5xx would be retried as unreachable).
    await expect(channel.call({ member: 'SiteSummary', input: { siteId: 'site-1' } })).rejects.toMatchObject({ status: 422, code: 'satellite_hub_query_unsupported' });
    // RenameSite is in the operator role, but this release never calls it: not in the grant.
    await expect(channel.call({ member: 'RenameSite', input: { id: 'rename-1', request: { siteId: 'site-1', name: 'North' } } }))
      .rejects.toMatchObject({ status: 403, code: 'satellite_call_not_granted' });
    await expect(channel.call({ member: 'SiteSummary', input: 'not-an-object' })).rejects.toBeInstanceOf(SatelliteHubRefused);

    await under.server.revoke(installed.install, { id: 'admin-1' });
    await expect(channel.call({ member: 'SiteSummary', input: { siteId: 'site-1' } })).rejects.toMatchObject({ status: 403, code: 'satellite_install_revoked' });
  });
});

// One satellite server binds a hub application at a time, so this hub starts after the first one closes.
describe('hub queries from a satellite install', () => {
  beforeAll(async () => {
    serving = await startSatelliteHubUnderTest(undefined, { queries });
  }, 120_000);
  afterAll(async () => {
    await serving?.close();
  });

  test('run the granted query as the install, under its release role and trusted context, and answer its refusals', async () => {
    const installed = await serving.enroll();
    const channel = await channelFor(installed, serving);
    expect(await channel.call({ member: 'SiteSummary', input: { siteId: 'site-1' } })).toEqual([{ id: 'site-1', name: 'North' }]);
    expect(snapshots).toEqual([{
      member: 'SiteSummary', roles: [`satellite:field@${serving.release}`], principal: `satellite-install:${installed.install}`,
      trustedContext: expect.objectContaining({ workspaceId: 'ws-1' }), input: { siteId: 'site-1' },
    }]);
    // The grant still decides: RenameSite is not called by this release.
    await expect(channel.call({ member: 'RenameSite', input: { id: 'rename-1', request: { siteId: 'site-1', name: 'North' } } }))
      .rejects.toMatchObject({ status: 403, code: 'satellite_call_not_granted' });
    // The query's own authorization and budgets answer the call.
    refuse = Object.assign(new Error('refused'), { code: 'ARCHIMANCY_QUERY_FORBIDDEN' });
    await expect(channel.call({ member: 'SiteSummary', input: { siteId: 'site-1' } })).rejects.toMatchObject({ status: 403, code: 'satellite_call_forbidden' });
    refuse = new ApplicationQueryBudgetExceededError('SiteSummary', 'snapshot', 10, 'maxRows', 11);
    // A passed budget is the gateways' retryable 503: the satellite retries it as it would an unreachable hub.
    await expect(channel.call({ member: 'SiteSummary', input: { siteId: 'site-1' } })).rejects.toBeInstanceOf(SatelliteHubUnreachable);
    refuse = undefined;
    // A revoked install reaches no query.
    await serving.server.revoke(installed.install, { id: 'admin-1' });
    const before = snapshots.length;
    await expect(channel.call({ member: 'SiteSummary', input: { siteId: 'site-1' } })).rejects.toMatchObject({ status: 403, code: 'satellite_install_revoked' });
    expect(snapshots).toHaveLength(before);
  });
});

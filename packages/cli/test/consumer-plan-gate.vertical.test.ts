import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { replayApplicationConsumerPlanFixture } from '../src/consumer-plan-fixture.js';
import { resolveApplicationConsumerPlanFixture } from '../src/consumer-plan-fixture-store.js';

// `bun run check:consumer-plans` sets these. The products' recorded fixtures are configured outside this repository
// (so no product is named here): directories or s3://<bucket>/<key> locations, separated by commas or whitespace,
// fetched into a shared cache with the account and region given. Fresher cluster facts are optional.
const fixtures = (process.env.ARCHIMANCY_CONSUMER_PLAN_FIXTURES ?? '').split(/[\s,]+/u).filter(Boolean);
const factsPath = process.env.ARCHIMANCY_CONSUMER_PLAN_FACTS;
const store = {
  accountId: process.env.ARCHIMANCY_CONSUMER_PLAN_FIXTURE_ACCOUNT ?? '',
  region: process.env.ARCHIMANCY_CONSUMER_PLAN_FIXTURE_REGION ?? process.env.AWS_REGION ?? '',
  cacheRoot: process.env.ARCHIMANCY_CONSUMER_PLAN_FIXTURE_CACHE ?? join(homedir(), '.cache', 'archimancy', 'consumer-plan-fixtures'),
};

describe.runIf(fixtures.length > 0)('consumer plan fixtures replayed with this framework', () => {
  it.each(fixtures)('%s plans cleanly against the cluster facts', async reference => {
    if (reference.startsWith('s3://') && (!store.accountId || !store.region)) {
      throw new Error('CONSUMER_PLAN_FIXTURE_STORE_UNCONFIGURED: set ARCHIMANCY_CONSUMER_PLAN_FIXTURE_ACCOUNT and _REGION (or AWS_REGION) to fetch s3:// fixtures.');
    }
    const fixture = await resolveApplicationConsumerPlanFixture(reference, store);
    const facts = factsPath ? readApplicationAwsPlatformOutputs(await readFile(factsPath, 'utf8')) : undefined;
    const replay = await replayApplicationConsumerPlanFixture(fixture, facts ? { facts } : {});
    const report = replay.findings.map(finding => `${finding.check} ${finding.code}${finding.object ? ` ${finding.object}` : ''}: ${finding.message}`);
    expect(report, `${replay.fixture.product}/${replay.fixture.environment} (${replay.objects} objects, ${replay.elapsedMs} ms)`).toEqual([]);
  }, 900_000);
});

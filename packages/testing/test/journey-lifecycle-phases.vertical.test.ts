// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { describe, expect, it } from 'vitest';
import {
  defineJourneyAdapter, journey, runJourney, joinJourney,
  type JourneyExecutionAdapter,
  type JourneyLifecycleDeliveryAttestation,
  type JourneyLifecycleDeliveryRequest,
  type JourneyLifecycleTeardownAttestation,
} from '../src/journey.js';

const runScope = (runId: string) => `neutral-run/${runId}`;
const liveRequest = (runId: string): JourneyLifecycleDeliveryRequest => ({
  provider: 'owned-provider', processor: 'projection-processor',
  resource: { id: `processor-${runId}`, kind: 'processor', scope: runScope(runId) },
  event: { contract: 'record.created.v1', subjectId: `record-${runId}`, commandId: `command-${runId}`, idempotencyKey: `idem-${runId}`, revision: 1 },
  delivery: { stream: 'record-events', consumer: `consumer-${runId}` },
});
const absence = (runId: string) => [
  { id: `store-${runId}`, kind: 'postgres', scope: runScope(runId) },
  { id: `events-${runId}`, kind: 'jetstream', scope: runScope(runId) },
];
const deliveryReceipt = (runId: string): JourneyLifecycleDeliveryAttestation => ({
  ...liveRequest(runId), apiVersion: 'archimancy.lifecyclePhase/v1alpha1', phase: 'delivery', runId,
  isolationLeaseId: `lease-${runId}`,
  delivery: { ...liveRequest(runId).delivery, sequence: 7, cursor: `cursor-after-${runId}`, acknowledged: true },
  restart: { stopped: true, restarted: true, beforeCursor: `cursor-before-${runId}`, afterCursor: `cursor-after-${runId}`, replayed: false, duplicateCount: 0 },
  providerReceipts: [{ kind: 'provider-test', reference: `provider/live/${runId}` }],
  physicalResourceReceipts: [{ kind: 'physical-test', reference: `physical/live/${runId}` }],
});
const teardownReceipt = (delivery: JourneyLifecycleDeliveryAttestation, query = 'RecordList'): JourneyLifecycleTeardownAttestation => ({
  apiVersion: 'archimancy.lifecyclePhase/v1alpha1', phase: 'teardown', runId: delivery.runId,
  isolationLeaseId: delivery.isolationLeaseId, provider: delivery.provider, processor: delivery.processor,
  resource: delivery.resource, event: delivery.event, delivery: delivery.delivery, readbackQuery: query,
  absence: absence(delivery.runId).map(resource => ({ ...resource, absent: true })),
  providerReceipts: [{ kind: 'provider-test', reference: `provider/teardown/${delivery.runId}` }],
  physicalResourceReceipts: [{ kind: 'physical-test', reference: `physical/teardown/${delivery.runId}` }],
});

function adapter(runId: string, overrides: Partial<JourneyExecutionAdapter> = {}): JourneyExecutionAdapter {
  return defineJourneyAdapter({
    mode: 'local', boundary: 'public-admission',
    supports: requirement => ['provider-lifecycle-phased', 'application-commands'].includes(requirement),
    begin: async () => ({
      isolation: { id: `lease-${runId}`, scope: runScope(runId), expiresAt: new Date(Date.now() + 60_000).toISOString(), orphanPolicy: 'fail' },
      providerReceipts: [], physicalResourceReceipts: [], evidence: [],
    }),
    attestLifecycleDelivery: async () => deliveryReceipt(runId),
    attestLifecycleTeardown: async request => teardownReceipt(request.delivery),
    readApplicationState: async <TInput, TValue>(query: string, _input: TInput): Promise<TValue> => {
      if (query !== 'RecordList') throw new Error(`Unexpected neutral fixture query: ${query}`);
      // This fixture serves only RecordList; the caller selects the public adapter's generic result.
      return { records: [{ id: `record-${runId}` }] } as TValue;
    },
    // The regression exercises the typed public adapter seam, not an application command implementation.
    submitCommand: async () => { throw new Error('Not used by this neutral lifecycle fixture.'); },
    runAs: async (_identity, closure) => closure(),
    describeOwnedResource: () => ({ id: 'not-used', kind: 'test', scope: runScope(runId), summary: 'unused' }),
    verifyCleanupAuthority: async () => true,
    ...overrides,
  });
}
const definition = (handler: Parameters<typeof journey>[1]) => journey('neutral.phased-provider.v1', handler, {
  modes: ['local'], requirements: ['provider-lifecycle-phased', 'application-commands'],
});
const options = (runId: string) => ({
  application: 'neutral-application', mode: 'local' as const, runId, fixtureSeed: 'seed',
  sourceRevision: 'neutral-test', sourceDigest: `sha256:${'b'.repeat(64)}`,
});

describe('two-phase provider lifecycle', () => {
  it('preserves immutable ordered live/readback/teardown receipts and exact causation', async () => {
    const runId = 'positive';
    const result = await runJourney(definition(async context => {
      const live = await context.attestLifecycleDelivery(liveRequest(runId));
      expect(live).not.toHaveProperty('absence');
      const state = await context.readApplicationState<{ key: string }, { records: { id: string }[] }>('RecordList', { key: runId });
      await context.expect(state.records[0]?.id).toEqual(`record-${runId}`);
      await context.attestLifecycleTeardown({ delivery: live, absence: absence(runId) });
    }), adapter(runId), options(runId));
    expect(result.status).toBe('passed');
    expect(result.lifecyclePhases.map(phase => phase.phase)).toEqual(['delivery', 'teardown']);
    expect(result.lifecyclePhases[1]).toMatchObject({ readbackQuery: 'RecordList', runId, isolationLeaseId: `lease-${runId}` });
    expect(Object.isFrozen(result.lifecyclePhases)).toBe(true);
    expect(Object.isFrozen(result.lifecyclePhases[0]?.providerReceipts)).toBe(true);
    expect(Object.isFrozen(result.lifecyclePhases[1]?.physicalResourceReceipts)).toBe(true);
    expect(result.lifecycleAttestations).toEqual([]);
  });

  it('blocks absent phase adapters before setup', async () => {
    const runId = 'missing-adapter';
    let began = false;
    const { attestLifecycleTeardown: _teardown, ...missingTeardown } = adapter(runId, {
      begin: async () => { began = true; throw new Error('must not begin'); },
    });
    const result = await runJourney(definition(async () => {}), missingTeardown, options(runId));
    expect(result.status).toBe('blocked');
    expect(began).toBe(false);
    const { readApplicationState: _readback, ...missingReadback } = adapter(runId, {
      begin: async () => { began = true; throw new Error('must not begin'); },
    });
    const noReadback = await runJourney(definition(async () => {}), missingReadback, options(runId));
    expect(noReadback.status).toBe('blocked');
    expect(began).toBe(false);
  });

  it('does not call teardown provider before ordinary query readback or with foreign proof', async () => {
    const runId = 'out-of-order';
    let teardownCalls = 0;
    const guarded = adapter(runId, { attestLifecycleTeardown: async request => { teardownCalls++; return teardownReceipt(request.delivery); } });
    const early = await runJourney(definition(async context => {
      const live = await context.attestLifecycleDelivery(liveRequest(runId));
      await context.attestLifecycleTeardown({ delivery: live, absence: absence(runId) });
    }), guarded, options(runId));
    expect(early.status).toBe('failed');
    expect(early.lifecyclePhases.map(phase => phase.phase)).toEqual(['delivery']);
    expect(teardownCalls).toBe(0);

    const foreign = await runJourney(definition(async context => {
      await context.attestLifecycleDelivery(liveRequest(runId));
      await context.readApplicationState('RecordList', {});
      await context.attestLifecycleTeardown({ delivery: deliveryReceipt(runId), absence: absence(runId) });
    }), guarded, options(runId));
    expect(foreign.status).toBe('failed');
    expect(teardownCalls).toBe(0);

    const foreignResource = await runJourney(definition(async context => {
      const live = await context.attestLifecycleDelivery(liveRequest(runId));
      await context.readApplicationState('RecordList', {});
      await context.attestLifecycleTeardown({ delivery: live, absence: [{ id: 'foreign', kind: 'postgres', scope: runScope('someone-else') }] });
    }), guarded, options(runId));
    expect(foreignResource.status).toBe('failed');
    expect(teardownCalls).toBe(0);

    const failedReadback = await runJourney(definition(async context => {
      const live = await context.attestLifecycleDelivery(liveRequest(runId));
      await context.readApplicationState('RecordList', {});
      await context.attestLifecycleTeardown({ delivery: live, absence: absence(runId) });
    }), adapter(runId, { readApplicationState: async () => { throw new Error('readback failed'); },
      attestLifecycleTeardown: async request => { teardownCalls++; return teardownReceipt(request.delivery); } }), options(runId));
    expect(failedReadback.status).toBe('failed');
    expect(teardownCalls).toBe(0);
  });

  it.each([
    ['delivery lease', { attestLifecycleDelivery: async () => ({ ...deliveryReceipt('invalid'), isolationLeaseId: 'foreign-lease' }) }],
    ['delivery replay', { attestLifecycleDelivery: async () => ({ ...deliveryReceipt('invalid'), restart: { ...deliveryReceipt('invalid').restart, duplicateCount: 1 } }) }],
    ['delivery absence', { attestLifecycleDelivery: async () => ({ ...deliveryReceipt('invalid'), absence: absence('invalid') }) }],
    ['foreign teardown resource', { attestLifecycleTeardown: async (request: { delivery: JourneyLifecycleDeliveryAttestation }) => ({ ...teardownReceipt(request.delivery), resource: { ...request.delivery.resource, id: 'foreign' } }) }],
    ['unproven teardown absence', { attestLifecycleTeardown: async (request: { delivery: JourneyLifecycleDeliveryAttestation }) => ({ ...teardownReceipt(request.delivery), absence: [{ ...absence('invalid')[0], absent: true }] }) }],
    ['wrong readback operation', { attestLifecycleTeardown: async (request: { delivery: JourneyLifecycleDeliveryAttestation }) => teardownReceipt(request.delivery, 'OtherQuery') }],
    ['unsafe receipt', { attestLifecycleTeardown: async (request: { delivery: JourneyLifecycleDeliveryAttestation }) => ({ ...teardownReceipt(request.delivery), providerReceipts: [{ kind: 'provider-test', reference: 'password=private' }] }) }],
  ])('rejects %s without accepting the invalid phase', async (_label, override) => {
    const runId = 'invalid';
    const result = await runJourney(definition(async context => {
      const live = await context.attestLifecycleDelivery(liveRequest(runId));
      await context.readApplicationState('RecordList', {});
      await context.attestLifecycleTeardown({ delivery: live, absence: absence(runId) });
    }), adapter(runId, override as Partial<JourneyExecutionAdapter>), options(runId));
    expect(result.status).toBe('failed');
    expect(result.lifecyclePhases.map(phase => phase.phase)).not.toEqual(['delivery', 'teardown']);
    if (_label === 'unsafe receipt') {
      expect(result.lifecyclePhases).toEqual([]);
      expect(result.diagnostics.some(diagnostic => diagnostic.code === 'JOURNEY_EVIDENCE_REDACTION_FAILED')).toBe(true);
    }
  });
});


it('joins late delivery validation before reporting missing lifecycle teardown', async () => {
  const runId = 'late-delivery';
  let resolve: (receipt: JourneyLifecycleDeliveryAttestation) => void = () => { throw new Error('Deferred missing.'); };
  const pending = new Promise<JourneyLifecycleDeliveryAttestation>(accept => { resolve = accept; });
  let finishes = 0;
  const result = await runJourney(definition(async context => {
    await context.attestLifecycleDelivery(liveRequest(runId));
  }), adapter(runId, { attestLifecycleDelivery: () => pending, finish: async () => { finishes += 1; return []; } }),
  { ...options(runId), timeoutMs: 10 });
  expect(result.execution?.state).toBe('pending'); expect(finishes).toBe(0); expect(result.lifecyclePhases).toEqual([]);
  resolve(deliveryReceipt(runId));
  const final = await joinJourney(result);
  expect(final.status).toBe('failed'); expect(final.execution?.state).toBe('joined'); expect(finishes).toBe(1);
  expect(final.lifecyclePhases.map(phase => phase.phase)).toEqual(['delivery']);
  expect(final.diagnostics).toContainEqual(expect.objectContaining({ code: 'JOURNEY_CLEANUP_INCOMPLETE' }));
  expect(result.lifecyclePhases).toEqual([]);
});

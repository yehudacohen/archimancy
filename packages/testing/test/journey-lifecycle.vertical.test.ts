// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { describe, expect, it } from 'vitest';
import {
  defineJourneyAdapter,
  journey,
  runJourney,
  type JourneyExecutionAdapter,
  type JourneyLifecycleAttestation,
  type JourneyLifecycleRequest,
} from '../src/journey.js';

const request = (runId: string): JourneyLifecycleRequest => ({
  provider: 'EventLog',
  processor: 'WorkspaceMembershipBootstrap',
  resource: { id: `processor:${runId}`, kind: 'processor', scope: `journey-test/${runId}` },
  event: {
    contract: 'models.Workspace.created.v1', subjectId: `workspace:${runId}`,
    commandId: `command:${runId}`, idempotencyKey: `idempotency:${runId}`, revision: 1,
  },
  delivery: { stream: 'application-events', consumer: `consumer:${runId}` },
  absence: [
    { id: `postgres:${runId}`, kind: 'postgres', scope: `journey-test/${runId}` },
    { id: `jetstream:${runId}`, kind: 'jetstream', scope: `journey-test/${runId}` },
  ],
});

const attestation = (runId: string): JourneyLifecycleAttestation => {
  const expected = request(runId);
  return {
    apiVersion: 'archimancy.lifecycleAttestation/v1alpha1',
    runId,
    isolationLeaseId: `lease-${runId}`,
    provider: expected.provider,
    processor: expected.processor,
    resource: expected.resource,
    event: expected.event,
    delivery: { ...expected.delivery, sequence: 1, cursor: `cursor-after-${runId}`, acknowledged: true },
    restart: {
      stopped: true, restarted: true, beforeCursor: `cursor-before-${runId}`,
      afterCursor: `cursor-after-${runId}`, replayed: false, duplicateCount: 0,
    },
    absence: expected.absence.map(resource => ({ ...resource, absent: true })),
    providerReceipts: [{ kind: 'provider-lifecycle', reference: `provider/${runId}` }],
    physicalResourceReceipts: [{ kind: 'physical-lifecycle', reference: `physical/${runId}` }],
  };
};

function adapter(runId: string, overrides: Partial<JourneyExecutionAdapter> = {}): JourneyExecutionAdapter {
  return defineJourneyAdapter({
    mode: 'local',
    boundary: 'public-admission',
    supports: requirement => requirement === 'provider-lifecycle',
    begin: async () => ({
      isolation: {
        id: `lease-${runId}`, scope: `journey-test/${runId}`,
        expiresAt: new Date(Date.now() + 60_000).toISOString(), orphanPolicy: 'fail',
      },
      providerReceipts: [], physicalResourceReceipts: [], evidence: [],
    }),
    attestLifecycle: async () => attestation(runId),
    runAs: async (_identity, closure) => closure(),
    describeOwnedResource: resource => ({
      id: (resource as { id: string }).id, kind: 'test-resource',
      scope: (resource as { scope: string }).scope, summary: 'test resource',
    }),
    verifyCleanupAuthority: async () => true,
    ...overrides,
  });
}

function lifecycleJourney(handler: (context: Parameters<Parameters<typeof journey>[1]>[0]) => Promise<void>) {
  return journey('testing.provider-lifecycle.v1', handler, { modes: ['local'], requirements: ['provider-lifecycle'] });
}

function options(runId: string) {
  return {
    application: 'journey-test', mode: 'local' as const, runId, fixtureSeed: 'fixture',
    sourceRevision: 'test', sourceDigest: `sha256:${'a'.repeat(64)}`,
  };
}

describe('provider-owned lifecycle attestation seam', () => {
  it('returns a frozen, run-bound attestation in the public JourneyResult', async () => {
    const runId = 'lifecycle-positive';
    const result = await runJourney(lifecycleJourney(async context => {
      const proof = await context.attestLifecycle(request(runId));
      expect(proof.restart.duplicateCount).toBe(0);
    }), adapter(runId), options(runId));
    expect(result.status).toBe('passed');
    expect(result.lifecycleAttestations).toHaveLength(1);
    expect(result.lifecycleAttestations[0]?.runId).toBe(runId);
    expect(Object.isFrozen(result.lifecycleAttestations[0])).toBe(true);
    expect(result.lifecycleAttestations[0]?.physicalResourceReceipts).toEqual([{ kind: 'physical-lifecycle', reference: `physical/${runId}` }]);
  });

  it('blocks before begin when the provider lifecycle method is missing', async () => {
    let began = false;
    const { attestLifecycle: _attest, ...missing } = adapter('lifecycle-missing', { begin: async () => { began = true; throw new Error('must not begin'); } });
    const result = await runJourney(lifecycleJourney(async () => {}), missing, options('lifecycle-missing'));
    expect(result.status).toBe('blocked');
    expect(result.steps).toHaveLength(0);
    expect(began).toBe(false);
  });

  it.each([
    ['run mismatch', (runId: string) => ({ ...attestation(runId), runId: 'other-run' })],
    ['resource scope mismatch', (runId: string) => ({ ...attestation(runId), resource: { ...attestation(runId).resource, scope: 'journey-test/other-run' } })],
    ['cursor replay', (runId: string) => {
      const proof = attestation(runId);
      Reflect.set(proof.restart, 'replayed', true);
      return proof;
    }],
    ['duplicate delivery', (runId: string) => {
      const proof = attestation(runId);
      Reflect.set(proof.restart, 'duplicateCount', 1);
      return proof;
    }],
    ['absence identity mismatch', (runId: string) => ({ ...attestation(runId), absence: attestation(runId).absence.map((resource, index) => index === 0 ? { ...resource, id: 'foreign' } : resource) })],
  ])('rejects %s without accepting synthetic event or plan evidence', async (_name, makeAttestation) => {
    const runId = `lifecycle-negative-${_name.replaceAll(' ', '-')}`;
    const result = await runJourney(lifecycleJourney(async context => {
      await context.attestLifecycle(request(runId));
    }), adapter(runId, { attestLifecycle: async () => makeAttestation(runId) }), options(runId));
    expect(result.status).toBe('failed');
    expect(result.lifecycleAttestations).toHaveLength(0);
  });
});

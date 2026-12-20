import { describe, expect, it } from 'vitest';
import { createApplicationDestinationScopeAdmissionRuntime } from '../src/application-destination-scope-runtime.js';

const serviceIdentity = {
  id: 'identity:scope-fixture:service:dispatcher',
  // typecast: preserve the service discriminant for the immutable identity fixture.
  kind: 'service' as const,
  issuer: 'archimancy://scope-fixture',
  subject: 'dispatcher',
};

function execution(overrides: Partial<Parameters<ReturnType<typeof createApplicationDestinationScopeAdmissionRuntime>['admit']>[0]> = {}) {
  const controller = new AbortController();
  return {
    principal: { id: 'processor:event-one', serviceIdentity },
    event: {
      id: 'event-one',
      stream: { name: 'catalog.changed', version: 'v1' },
      sequence: 17,
      contextDigest: 'public-context',
    },
    idempotencyKey: 'processor:event-one',
    signal: controller.signal,
    assertCurrent: () => true,
    ...overrides,
  };
}

function request(workspaceId: string, revision = 'route-v1') {
  return {
    trustedContext: { workspaceId },
    relationship: {
      id: `route:${workspaceId}`,
      revision,
      destination: workspaceId,
    },
    policy: { id: 'matching-policy', revision: 'policy-v1' },
  };
}

describe('managed service-to-destination scope admission', () => {
  it('mints distinct private scopes for two retained destinations without carrying the third-party publisher as owner authority', async () => {
    const runtime = createApplicationDestinationScopeAdmissionRuntime({
      contextSecret: 'destination-context-secret-at-least-32-bytes',
    });
    const seen: unknown[] = [];
    const alpha = await runtime.admit(execution(), request('workspace-alpha'), evidence => {
      seen.push(evidence);
      return evidence.relationship.destination === evidence.trustedContext.workspaceId;
    });
    const beta = await runtime.admit(execution(), request('workspace-beta'), evidence => {
      seen.push(evidence);
      return evidence.relationship.destination === evidence.trustedContext.workspaceId;
    });

    expect(runtime.resolve(alpha)?.trustedContext.values).toEqual({ workspaceId: 'workspace-alpha' });
    expect(runtime.resolve(beta)?.trustedContext.values).toEqual({ workspaceId: 'workspace-beta' });
    expect(runtime.resolve(alpha)?.trustedContext.digest).not.toBe(runtime.resolve(beta)?.trustedContext.digest);
    expect(seen).toEqual([
      expect.objectContaining({ serviceIdentity, cause: expect.objectContaining({ id: 'event-one' }), replay: { idempotencyKey: 'processor:event-one' } }),
      expect.objectContaining({ serviceIdentity, cause: expect.objectContaining({ id: 'event-one' }), replay: { idempotencyKey: 'processor:event-one' } }),
    ]);
    expect(JSON.stringify(seen)).not.toContain('publisher-workspace');
  });

  it('denies stale relationships, missing service grants, expired execution and reserved context', async () => {
    const runtime = createApplicationDestinationScopeAdmissionRuntime({
      contextSecret: 'destination-context-secret-at-least-32-bytes',
    });
    await expect(runtime.admit(execution(), request('workspace-alpha', 'stale'), () => false))
      .rejects.toMatchObject({ code: 'ARCHIMANCY_DESTINATION_RELATIONSHIP_DENIED' });
    await expect(runtime.admit(execution({ principal: { id: 'processor:event-one' } }), request('workspace-alpha'), () => true))
      .rejects.toMatchObject({ code: 'ARCHIMANCY_DESTINATION_SERVICE_GRANT_REQUIRED' });
    await expect(runtime.admit(execution({ assertCurrent: () => false }), request('workspace-alpha'), () => true))
      .rejects.toMatchObject({ code: 'ARCHIMANCY_DESTINATION_ADMISSION_EXPIRED' });
    await expect(runtime.admit(execution(), {
      ...request('workspace-alpha'),
      trustedContext: { workspaceId: 'workspace-alpha', 'archimancy.com/principal': 'forged' },
    }, () => true)).rejects.toMatchObject({ code: 'ARCHIMANCY_DESTINATION_REQUEST_INVALID' });
  });

  it('captures immutable relationship evidence and rejects a token in another dispatcher runtime', async () => {
    const runtime = createApplicationDestinationScopeAdmissionRuntime({
      contextSecret: 'destination-context-secret-at-least-32-bytes',
    });
    const foreign = createApplicationDestinationScopeAdmissionRuntime({
      contextSecret: 'destination-context-secret-at-least-32-bytes',
    });
    const mutable = request('workspace-alpha');
    const token = await runtime.admit(execution(), mutable, async evidence => {
      expect(Object.isFrozen(evidence)).toBe(true);
      expect(Object.isFrozen(evidence.relationship)).toBe(true);
      mutable.trustedContext.workspaceId = 'workspace-beta';
      mutable.relationship.destination = 'workspace-beta';
      return evidence.relationship.destination === 'workspace-alpha';
    });

    expect(runtime.resolve(token)?.trustedContext.values).toEqual({ workspaceId: 'workspace-alpha' });
    expect(foreign.resolve(token)).toBeUndefined();
  });
});

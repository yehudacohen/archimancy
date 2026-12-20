// typecast-file-boundary: the test passes live-shaped ExternalSecret objects to the registered evaluator.
import { describe, expect, test } from 'vitest';
import { externalSecretSyncedReadinessEvaluator } from '../src/readiness.js';

const evaluate = (resource: unknown) =>
  (externalSecretSyncedReadinessEvaluator() as unknown as (live: unknown) => { ready: boolean; reason?: string })(resource);

// Status as the External Secrets controller writes it: no observedGeneration,
// the synced spec recorded as "<generation>-<metadata hash>".
const externalSecret = (generation: number, status: Record<string, unknown> | undefined) => ({
  apiVersion: 'external-secrets.io/v1',
  kind: 'ExternalSecret',
  metadata: { name: 'example', namespace: 'example-namespace', generation },
  ...(status ? { status } : {}),
});
const ready = { type: 'Ready', status: 'True', reason: 'SecretSynced', message: 'secret synced' };

describe('ExternalSecret synced readiness', () => {
  test('an unchanged, already-synced ExternalSecret is ready without observedGeneration', () => {
    expect(evaluate(externalSecret(1, { conditions: [ready], syncedResourceVersion: '1-f47fe3c0b255' })).ready).toBe(true);
  });

  test('a spec change not yet synced is not ready even while the old sync reports Ready', () => {
    const result = evaluate(externalSecret(2, { conditions: [ready], syncedResourceVersion: '1-f47fe3c0b255' }));
    expect(result).toMatchObject({ ready: false });
  });

  test('a failed sync and a missing status are not ready', () => {
    expect(evaluate(externalSecret(1, {
      conditions: [{ type: 'Ready', status: 'False', reason: 'SecretSyncedError' }],
      syncedResourceVersion: '1-f47fe3c0b255',
    }))).toMatchObject({ ready: false, reason: 'SecretSyncedError' });
    expect(evaluate(externalSecret(1, undefined)).ready).toBe(false);
  });

  test('a malformed synced resource version never counts as current', () => {
    expect(evaluate(externalSecret(1, { conditions: [ready], syncedResourceVersion: 'not-a-version' })).ready).toBe(false);
  });
});

import { access, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import * as issuers from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
it('refuses invalid native startup policy before any state or private-root writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-startup-policy-'));
  const options = { operationId: 'development', application: 'neutral', entrypoint: join(root, 'absent.ts'),
    compositionName: 'application', profile: 'local', stateRoot: join(root, 'state'), privateArtifactRoot: join(root, 'private'),
    releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {}, genericSupervisorRecordPaths: [join(root, 'legacy.json')],
    // typecast: Preserve the fixture freshness discriminator only.
    environment: 'fresh' as const, apiOwner: 'neutral-owner' };
  try {
    await expect(openApiLocalNativeOperationController({ ...options, startupHostPolicy: {
      maximumConcurrentStarts: 0, maximumStartupTimeoutMs: 120_000, maximumQueueWaitMs: 300_000 } })).rejects.toThrow('HOST_POLICY_INVALID');
    await expect(access(options.stateRoot)).rejects.toThrow(); await expect(access(options.privateArtifactRoot)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('captures frozen host policy before asynchronous opening and ignores later operator mutation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-startup-capture-'));
  const policy = { maximumConcurrentStarts: 2, maximumStartupTimeoutMs: 60_000, maximumQueueWaitMs: 180_000 };
  const original = issuers.createApiLocalNativeOperationAuthority;
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority').mockImplementation((store, input) => original(store, input));
  try {
    const opening = openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral',
      entrypoint: join(root, 'unused.ts'), compositionName: 'application', profile: 'local', stateRoot: join(root, 'state'),
      privateArtifactRoot: join(root, 'private'), releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {},
      environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy.json')], apiOwner: 'neutral-host', startupHostPolicy: policy });
    policy.maximumConcurrentStarts = 100;
    const controller = await opening;
    try {
      const captured = spy.mock.calls.at(-1)?.[1];
      expect(Reflect.get(captured ?? {}, 'startupHostPolicy')).toEqual({ maximumConcurrentStarts: 2, maximumStartupTimeoutMs: 60_000, maximumQueueWaitMs: 180_000, recoveryReadinessTimeoutMs: 10_000 });
      expect(Object.isFrozen(Reflect.get(captured ?? {}, 'startupHostPolicy'))).toBe(true);
    } finally { await controller.close(); }
  } finally { spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

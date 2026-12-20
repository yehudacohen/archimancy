import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as issuers from '../src/local-native-compiler-issuer.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

it('refuses invalid listener host policy at both constructors before private writes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-listener-host-policy-'));
  const options = { operationId: 'development', application: 'neutral-policy', entrypoint: join(root, 'unused.ts'),
    compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'), privateArtifactRoot: join(root, 'artifacts'),
    releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, genericSupervisorRecordPaths: [],
    environment: 'fresh', apiOwner: 'neutral-host' } satisfies Parameters<typeof openApiLocalNativeOperationController>[0];
  try {
    for (const policy of [{ excludedPorts: [0] }, { excludedPorts: [8080, 8080] }, { excludedPorts: [], grant: true }]) {
      const input = { ...options, localRuntimeListenerHostPolicy: policy };
      await expect(Reflect.apply(openApiLocalNativeOperationController, undefined, [input])).rejects.toThrow('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
      expect(() => Reflect.apply(createApiLocalNativeCompilerIssuer, undefined, [input])).toThrow('LOCAL_RUNTIME_LISTENER_HOST_POLICY_INVALID');
      await expect(access(options.privateArtifactRoot)).rejects.toThrow();
      await expect(access(options.stateRoot)).rejects.toThrow();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('forwards a captured policy to the original authority before caller aliases can change it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-listener-capture-'));
  const actual = issuers.createApiLocalNativeOperationAuthority;
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority');
  spy.mockImplementation((store, input) => actual(store, input));
  const policy = { excludedPorts: [27036] };
  try {
    const opening = openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral-policy',
      entrypoint: join(root, 'unused.ts'), compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'),
      privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {},
      genericSupervisorRecordPaths: [join(root, 'legacy.json')], environment: 'fresh', apiOwner: 'neutral-host', localRuntimeListenerHostPolicy: policy });
    policy.excludedPorts[0] = 8080;
    const controller = await opening;
    try {
      const captured = spy.mock.calls.at(-1)?.[1].localRuntimeListenerHostPolicy;
      expect(captured).toEqual({ excludedPorts: [27036] });
      expect(Object.isFrozen(captured)).toBe(true);
      expect(Object.isFrozen(captured?.excludedPorts)).toBe(true);
    } finally { await controller.close(); }
  } finally { spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as issuers from '../src/local-native-compiler-issuer.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

it('refuses invalid compiler host policy at both native constructors before any root write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-compiler-host-policy-'));
  const options = { operationId: 'development', application: 'neutral-policy', entrypoint: join(root, 'unused.ts'),
    compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'), privateArtifactRoot: join(root, 'artifacts'),
    releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, genericSupervisorRecordPaths: [],
    environment: 'fresh', apiOwner: 'neutral-host' } satisfies Parameters<typeof openApiLocalNativeOperationController>[0];
  let reads = 0;
  const accessor = { timeoutMs: 3000, get heapMiB() { reads++; throw new Error('PRIVATE_GETTER'); } };
  const rssAccessor = { heapMiB: 512, timeoutMs: 3000, get maximumGroupRssMiB() { reads++; throw new Error('PRIVATE_RSS_GETTER'); } };
  const proofAccessor = { heapMiB: 512, timeoutMs: 3000, get proofDeadlineMs() { reads++; throw new Error('PRIVATE_PROOF_GETTER'); } };
  const extraAccessor = { heapMiB: 512, timeoutMs: 3000, get extra() { reads++; throw new Error('PRIVATE_EXTRA_GETTER'); } };
  try {
    for (const policy of [accessor, rssAccessor, proofAccessor, extraAccessor, { heapMiB: 0, timeoutMs: 1000 }, { heapMiB: 512, timeoutMs: Infinity },
      ...[0, -1, 131073, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1].map(maximumGroupRssMiB => ({ heapMiB: 512, timeoutMs: 1000, maximumGroupRssMiB })),
      { heapMiB: 512, timeoutMs: 1000, extra: true }]) {
      const input = { ...options, localRuntimeCompilerHostPolicy: policy };
      await expect(Reflect.apply(openApiLocalNativeOperationController, undefined, [input])).rejects.toThrow('LOCAL_RUNTIME_COMPILER_POLICY_INVALID');
      expect(() => Reflect.apply(createApiLocalNativeCompilerIssuer, undefined, [input])).toThrow('LOCAL_RUNTIME_COMPILER_POLICY_INVALID');
      await expect(access(options.stateRoot)).rejects.toThrow();
      await expect(access(options.privateArtifactRoot)).rejects.toThrow();
    }
    expect(reads).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each([
  { policy: { heapMiB: 3072, timeoutMs: 120_000 }, expected: { heapMiB: 3072, timeoutMs: 120_000, maximumGroupRssMiB: 6144, proofDeadlineMs: 30_000 } },
  { policy: { heapMiB: 3072, timeoutMs: 120_000, maximumGroupRssMiB: 7777, proofDeadlineMs: 60_000 }, expected: { heapMiB: 3072, timeoutMs: 120_000, maximumGroupRssMiB: 7777, proofDeadlineMs: 60_000 } },
])('captures compiler limits before asynchronous controller opening and forwards the frozen copy: $expected.maximumGroupRssMiB MiB', async ({ policy, expected }) => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-compiler-capture-'));
  const actual = issuers.createApiLocalNativeOperationAuthority;
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority');
  spy.mockImplementation((store, input) => actual(store, input));
  try {
    const opening = openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral-policy',
      entrypoint: join(root, 'unused.ts'), compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'),
      privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {},
      genericSupervisorRecordPaths: [join(root, 'legacy.json')], environment: 'fresh', apiOwner: 'neutral-host', localRuntimeCompilerHostPolicy: policy });
    policy.heapMiB = 8; policy.timeoutMs = 1;
    if (policy.maximumGroupRssMiB !== undefined) policy.maximumGroupRssMiB = 1;
    if (policy.proofDeadlineMs !== undefined) policy.proofDeadlineMs = 1;
    const controller = await opening;
    try {
      const captured = spy.mock.calls.at(-1)?.[1].localRuntimeCompilerHostPolicy;
      expect(captured).toEqual(expected);
      expect(Object.isFrozen(captured)).toBe(true);
    } finally { await controller.close(); }
  } finally { spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import * as issuers from '../src/local-native-compiler-issuer.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

it('refuses invalid parser host policy at both public native constructors before any root write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-parser-host-policy-'));
  const options = { operationId: 'development', application: 'neutral-policy', entrypoint: join(root, 'unused.ts'),
    compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'), privateArtifactRoot: join(root, 'artifacts'),
    releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {}, genericSupervisorRecordPaths: [],
    environment: 'fresh', apiOwner: 'neutral-host' } satisfies Parameters<typeof openApiLocalNativeOperationController>[0];
  let reads = 0;
  const accessor = { timeoutMs: 3000, get heapMiB() { reads++; throw new Error('PRIVATE_GETTER'); } };
  try {
    for (const policy of [accessor, { heapMiB: 0, timeoutMs: 1000 }, { heapMiB: 512, timeoutMs: Infinity },
      { heapMiB: 512, timeoutMs: 1000, extra: true }]) {
      const input = { ...options, localRuntimePreflightHostPolicy: policy };
      await expect(Reflect.apply(openApiLocalNativeOperationController, undefined, [input])).rejects.toThrow('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
      expect(() => Reflect.apply(createApiLocalNativeCompilerIssuer, undefined, [input])).toThrow('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
      await expect(access(options.stateRoot)).rejects.toThrow(); await expect(access(options.privateArtifactRoot)).rejects.toThrow();
    }
    expect(reads).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('captures parser limits before asynchronous controller opening and passes the frozen copy to the issuer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-parser-capture-'));
  const policy = { heapMiB: 3072, timeoutMs: 120_000 };
  const actual = issuers.createApiLocalNativeOperationAuthority;
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority'); spy.mockImplementation((store, input) => actual(store, input));
  const previous = process.env.ARCHIMANCY_MAX_PARALLELISM;
  delete process.env.ARCHIMANCY_MAX_PARALLELISM;
  try {
    const opening = openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral-policy',
      entrypoint: join(root, 'unused.ts'), compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'),
      privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {},
      genericSupervisorRecordPaths: [join(root, 'legacy.json')], environment: 'fresh', apiOwner: 'neutral-host', localRuntimePreflightHostPolicy: policy });
    policy.heapMiB = 8; policy.timeoutMs = 1;
    const controller = await opening;
    try {
      const captured = spy.mock.calls.at(-1)?.[1].localRuntimePreflightHostPolicy;
      expect(captured).toEqual({ heapMiB: 3072, timeoutMs: 120_000 }); expect(Object.isFrozen(captured)).toBe(true);
    } finally { await controller.close(); }
  } finally {
    if (previous === undefined) delete process.env.ARCHIMANCY_MAX_PARALLELISM; else process.env.ARCHIMANCY_MAX_PARALLELISM = previous;
    spy.mockRestore(); await rm(root, { recursive: true, force: true });
  }
});

it('defaults an unset core budget from ARCHIMANCY_MAX_PARALLELISM and refuses a bad setting before any root write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-parser-core-budget-'));
  const actual = issuers.createApiLocalNativeOperationAuthority;
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority'); spy.mockImplementation((store, input) => actual(store, input));
  const previous = process.env.ARCHIMANCY_MAX_PARALLELISM;
  const open = (name: string, localRuntimePreflightHostPolicy?: { heapMiB: number; timeoutMs: number; maxParallelism?: number }) =>
    openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral-policy',
      entrypoint: join(root, 'unused.ts'), compositionName: 'composition', profile: 'local', stateRoot: join(root, name, 'state'),
      privateArtifactRoot: join(root, name, 'artifacts'), releasedSnapshotRoot: join(root, name, 'released'), configurationEnvironment: {},
      genericSupervisorRecordPaths: [join(root, 'legacy.json')], environment: 'fresh', apiOwner: 'neutral-host',
      ...(localRuntimePreflightHostPolicy ? { localRuntimePreflightHostPolicy } : {}) });
  const captured = async (name: string, policy?: { heapMiB: number; timeoutMs: number; maxParallelism?: number }) => {
    const controller = await open(name, policy);
    try { return spy.mock.calls.at(-1)?.[1].localRuntimePreflightHostPolicy; } finally { await controller.close(); }
  };
  try {
    delete process.env.ARCHIMANCY_MAX_PARALLELISM;
    // Unset everywhere: no budget, which the lanes read as available cores minus two.
    expect(await captured('unset')).toEqual({ heapMiB: 2048, timeoutMs: 60_000 });
    process.env.ARCHIMANCY_MAX_PARALLELISM = '6';
    expect(await captured('default')).toEqual({ heapMiB: 2048, timeoutMs: 60_000, maxParallelism: 6 });
    expect(await captured('limits', { heapMiB: 3072, timeoutMs: 120_000 })).toEqual({ heapMiB: 3072, timeoutMs: 120_000, maxParallelism: 6 });
    // A budget the host passes is never replaced.
    expect(await captured('explicit', { heapMiB: 3072, timeoutMs: 120_000, maxParallelism: 3 })).toEqual({ heapMiB: 3072, timeoutMs: 120_000, maxParallelism: 3 });
    for (const value of ['0', '1025', '-1', '1.5', '4cores', '', ' 4']) {
      process.env.ARCHIMANCY_MAX_PARALLELISM = value;
      await expect(open('refused')).rejects.toThrow('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
      await expect(access(join(root, 'refused'))).rejects.toThrow();
    }
  } finally {
    if (previous === undefined) delete process.env.ARCHIMANCY_MAX_PARALLELISM; else process.env.ARCHIMANCY_MAX_PARALLELISM = previous;
    spy.mockRestore(); await rm(root, { recursive: true, force: true });
  }
});

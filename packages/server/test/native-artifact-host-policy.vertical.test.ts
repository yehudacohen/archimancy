import { access, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { openApiLocalNativeOperationController, DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY } from '../src/local-native-operation-api.js';
import { createApiLocalNativeCompilerIssuer, resolveApiLocalNativeRetainedOutputBudgetBytes,
  resolveApiLocalNativeRetainedOutputHostPolicy } from '../src/local-native-compiler-issuer.js';
import * as issuers from '../src/local-native-compiler-issuer.js';
const GiB = 1024 * 1024 * 1024;
it('keeps the compatibility host policy while allowing explicit independent host ceilings', () => {
  expect(DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY.maximumBytes).toBe(2 * GiB);
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes()).toBe(700 * 1024 * 1024);
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes(2 * GiB)).toBe(2 * GiB);
  expect(() => resolveApiLocalNativeRetainedOutputBudgetBytes(2 * GiB + 1)).toThrow('host policy');
  const smallerHost = { maximumBytes: 512 * 1024 * 1024 };
  expect(() => resolveApiLocalNativeRetainedOutputBudgetBytes(undefined, smallerHost)).toThrow('host policy');
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes(smallerHost.maximumBytes, smallerHost)).toBe(smallerHost.maximumBytes);
  expect(() => resolveApiLocalNativeRetainedOutputBudgetBytes(3 * GiB)).toThrow('host policy');
  for (const maximumBytes of [3 * GiB, 7 * GiB]) {
    expect(resolveApiLocalNativeRetainedOutputBudgetBytes(maximumBytes, { maximumBytes })).toBe(maximumBytes);
    expect(() => resolveApiLocalNativeRetainedOutputBudgetBytes(maximumBytes + 1, { maximumBytes })).toThrow('host policy');
  }
  expect(resolveApiLocalNativeRetainedOutputBudgetBytes(0, { maximumBytes: 0 })).toBe(0);
});
it('captures a data-only host grant without reading accessors or retaining mutable policy', () => {
  const policy = { maximumBytes: 3 * GiB }, captured = resolveApiLocalNativeRetainedOutputHostPolicy(policy);
  policy.maximumBytes = 0; expect(captured.maximumBytes).toBe(3 * GiB); expect(Object.isFrozen(captured)).toBe(true);
  let reads = 0;
  const accessor = Object.defineProperty({}, 'maximumBytes', { enumerable: true, get() { reads += 1; return 3 * GiB; } });
  // typecast: Invalid host descriptors intentionally enter the boundary for refusal.
  expect(() => resolveApiLocalNativeRetainedOutputHostPolicy(accessor as { maximumBytes: number })).toThrow('host policy');
  expect(reads).toBe(0);
});
it('rejects invalid host grants before state or private-root writes at both native entry points', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-host-budget-'));
  const options = { operationId: 'development', application: 'neutral', entrypoint: join(root, 'not-created.ts'),
    compositionName: 'application', profile: 'local', stateRoot: join(root, 'state'), privateArtifactRoot: join(root, 'artifacts'),
    releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {}, genericSupervisorRecordPaths: [join(root, 'legacy.json')],
    environment: 'fresh', apiOwner: 'host' };
  try {
    for (const maximumBytes of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      // typecast: The static fixture uses the supported freshness discriminant.
      const input = { ...options, environment: 'fresh' as const, retainedOutputBudgetHostPolicy: { maximumBytes } };
      await expect(openApiLocalNativeOperationController(input)).rejects.toThrow('host policy');
      expect(() => createApiLocalNativeCompilerIssuer(input)).toThrow('host policy');
      await expect(access(options.stateRoot)).rejects.toThrow(); await expect(access(options.privateArtifactRoot)).rejects.toThrow();
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('passes a frozen host policy to the issuer even if the original operator object changes during opening', async () => {
  const root = await mkdtemp(join(tmpdir(), 'native-host-budget-capture-'));
  const policy = { maximumBytes: 3 * GiB };
  const actual = issuers.createApiLocalNativeOperationAuthority;
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority');
  spy.mockImplementation((store, input) => actual(store, input));
  try {
    const opening = openApiLocalNativeOperationController({ operationId: 'development', application: 'neutral',
      entrypoint: join(root, 'unused.ts'), compositionName: 'application', profile: 'local', stateRoot: join(root, 'state'),
      privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {},
      environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy.json')], apiOwner: 'host',
      retainedOutputBudgetBytes: 3 * GiB, retainedOutputBudgetHostPolicy: policy });
    policy.maximumBytes = 0;
    const controller = await opening;
    try {
      const configured = spy.mock.calls.at(-1)?.[1];
      expect(configured?.retainedOutputBudgetBytes).toBe(3 * GiB);
      expect(configured?.retainedOutputBudgetHostPolicy).toEqual({ maximumBytes: 3 * GiB });
      expect(Object.isFrozen(configured?.retainedOutputBudgetHostPolicy)).toBe(true);
    } finally { await controller.close(); }
  } finally { spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

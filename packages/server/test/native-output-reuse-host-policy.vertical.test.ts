import { access, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import * as issuers from '../src/local-native-compiler-issuer.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';
import { openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';

it('rejects an unsupported reuse policy synchronously before state/private-root writes at both entry points', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-output-policy-'));
  const input = { operationId: 'development', application: 'neutral', entrypoint: join(root, 'absent.ts'),
    compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'), privateArtifactRoot: join(root, 'artifacts'),
    releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {}, genericSupervisorRecordPaths: [join(root, 'legacy.json')],
    environment: 'fresh' as const, apiOwner: 'neutral-host' };
  try {
    // typecast: Unsupported privileged enum values intentionally exercise refusal.
    const options = { ...input, localRuntimeOutputReuse: 'workflow' as 'eligible-http' };
    expect(() => createApiLocalNativeCompilerIssuer(options)).toThrow('POLICY_INVALID');
    await expect(openApiLocalNativeOperationController(options)).rejects.toThrow('POLICY_INVALID');
    await expect(access(input.stateRoot)).rejects.toThrow(); await expect(access(input.privateArtifactRoot)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('captures host opt-in and joins compiler retirement before a clean controller close returns', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-output-policy-close-'));
  const input: Parameters<typeof openApiLocalNativeOperationController>[0] = { operationId: 'development', application: 'neutral',
    entrypoint: join(root, 'unused.ts'), compositionName: 'composition', profile: 'local', stateRoot: join(root, 'state'),
    privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'snapshot'), configurationEnvironment: {},
    genericSupervisorRecordPaths: [join(root, 'legacy.json')], environment: 'fresh', apiOwner: 'neutral-host', localRuntimeOutputReuse: 'eligible-http' };
  const actual = issuers.createApiLocalNativeOperationAuthority;
  let release = () => {}; const blocked = new Promise<void>(resolve => { release = resolve; });
  const retired = vi.fn(async () => { await blocked; });
  const spy = vi.spyOn(issuers, 'createApiLocalNativeOperationAuthority').mockImplementation((store, options) => {
    const authority = actual(store, options);
    return { ...authority, async closeCompiler() { await retired(); await authority.closeCompiler(); } };
  });
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  try {
    const mutable = { ...input };
    const opening = openApiLocalNativeOperationController(mutable); delete mutable.localRuntimeOutputReuse;
    controller = await opening;
    expect(spy.mock.calls.at(-1)?.[1].localRuntimeOutputReuse).toBe('eligible-http');
    let done = false; const closing = controller.close().then(() => { done = true; });
    await Promise.resolve(); await Promise.resolve();
    expect(retired).toHaveBeenCalledOnce(); expect(done).toBe(false);
    release(); await closing; expect(done).toBe(true);
  } finally { release(); await controller?.close(); spy.mockRestore(); await rm(root, { recursive: true, force: true }); }
});

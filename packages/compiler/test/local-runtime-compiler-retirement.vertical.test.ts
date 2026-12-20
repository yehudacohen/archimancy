import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { afterEach, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ launches: 0, deferClose: false, child: undefined as EventEmitter | undefined })); // typecast: Test-only event facade retains its neutral child for a deterministic close latch.
vi.mock('node:child_process', () => ({ spawn: () => {
  fixture.launches++;
  const child = Object.assign(new EventEmitter(), { pid: 43210,
    send(request: { apiVersion: string; nonce: string; binding: string; input: { outDir: string } }, callback: (cause: Error | null) => void) {
      callback(null);
      queueMicrotask(() => { child.emit('message', { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, kind: 'result', ok: true,
        result: { manifestJsonPath: request.input.outDir + '/typekro/typekro-composition.json', manifestDigest: 'sha256:' + 'a'.repeat(64), consumedWeb: false,
          privateConfigurationFiles: [], privateCredentialRegistrations: [], capturedHostMembers: [] } }); if (!fixture.deferClose) child.emit('close', 0, null); });
      return true;
    },
  });
  fixture.child = child; queueMicrotask(() => child.emit('spawn'));
  // typecast: Inert ChildProcess facade exercises the real host's retirement
  // typecast: Only the tested facade is narrowed; all actual signals are intercepted.
  return child as unknown as ChildProcess;
} }));
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); fixture.launches = 0; fixture.deferClose = false; fixture.child = undefined; });

it('does not issue a successful reply until actual close even when group absence is already proven', async () => {
  vi.useFakeTimers(); fixture.deferClose = true;
  vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    expect(pid).toBe(-43210);
    if (signal === 0) throw Object.assign(new Error('ABSENT_NEUTRAL_GROUP'), { code: 'ESRCH' });
    return true;
  });
  // static-import-exception: Fresh host-module state after vi.resetModules is required to isolate sticky retirement poison.
  const host = await import('../src/pipeline/local-runtime-compiler-process.js'), hash = 'a'.repeat(64);
  let settled = false;
  const work = host.runIsolatedLocalRuntimeCompiler({ entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/output',
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash,
    retainedOutputBudgetBytes: 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] }, { heapMiB: 64, timeoutMs: 3000 })
    .then(result => { settled = true; return result; });
  await vi.advanceTimersByTimeAsync(300); expect(settled).toBe(false); expect(fixture.launches).toBe(1);
  fixture.child?.emit('close', 0, null); await vi.advanceTimersByTimeAsync(10);
  expect(host.isIssuedLocalRuntimeCompilerEmissionResult(await work)).toBe(true);
});

it('treats persistent EPERM as uncertainty, bounds retirement and refuses future launches from the same host', async () => {
  vi.useFakeTimers();
  const signal = vi.spyOn(process, 'kill').mockImplementation((pid) => {
    expect(pid).toBe(-43210); throw Object.assign(new Error('PRIVATE_ERRNO_TEXT'), { code: 'EPERM' });
  });
  // static-import-exception: Fresh host-module state after vi.resetModules is required to isolate sticky retirement poison.
  const host = await import('../src/pipeline/local-runtime-compiler-process.js');
  const hash = 'a'.repeat(64), input = { entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/output',
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash,
    retainedOutputBudgetBytes: 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const result = host.runIsolatedLocalRuntimeCompiler(input, { heapMiB: 64, timeoutMs: 3000 }).then(() => undefined, cause => cause);
  await vi.advanceTimersByTimeAsync(5001);
  const caught = await result; expect(caught).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED', errno: 'EPERM' });
  expect(String(caught)).not.toContain('PRIVATE_ERRNO_TEXT'); expect(fixture.launches).toBe(1); expect(signal).toHaveBeenCalled();
  await expect(host.runIsolatedLocalRuntimeCompiler(input, { heapMiB: 64, timeoutMs: 3000 })).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED' });
  expect(fixture.launches).toBe(1);
});

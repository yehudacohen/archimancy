// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { afterEach, expect, it, vi } from 'vitest';

const { probes, postMessage, onMessage, writeDiagnostic } = vi.hoisted(() => ({
  probes: [] as Array<(cause: Error | null, stdout: string) => void>,
  postMessage: vi.fn(),
  onMessage: vi.fn<(event: string, receive: (message: unknown) => void) => void>(),
  writeDiagnostic: vi.fn(async () => true),
}));
vi.mock('node:child_process', () => ({
  execFile(_tool: string, _args: readonly string[], _options: unknown,
    callback: (cause: Error | null, stdout: string) => void) { probes.push(callback); },
}));
vi.mock('node:worker_threads', () => ({
  isMainThread: false,
  parentPort: { on: onMessage, postMessage },
  workerData: {
    processId: process.pid, timeBudgetMs: 60_000, proofDeadlineMs: 60_000, maximumGroupRssBytes: 1024 * 1024,
    root: '/neutral/watchdog-root', nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64),
  },
}));
vi.mock('../src/pipeline/local-runtime-compiler-memory-diagnostic.js', () => ({
  LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION: 'archimancy.localRuntimeCompilerMemoryDiagnostic/v1alpha1',
  writeLocalRuntimeCompilerMemoryDiagnostic: writeDiagnostic,
}));

// static-import-exception: imported after the vi.mock above has registered.
const { compilerMemoryObservationGapPolicy: policy } = await import('../src/pipeline/local-runtime-compiler-memory-observation.js');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
  vi.clearAllMocks();
  probes.length = 0;
});

const valid = (rssKiB = 42) => `${process.pid} ${process.pid} ${rssKiB} node\n`;

function completeProbe(index: number, cause: Error | null, stdout: string) {
  const complete = probes[index];
  if (!complete) throw new Error('NEUTRAL_PROBE_NOT_STARTED');
  complete(cause, stdout);
}

async function timeoutAfterMissedTicks() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance'] });
  vi.spyOn(process, 'kill').mockImplementation(() => true);
  // static-import-exception: loaded after this test's mocks and module state are in place.
  await import('../src/pipeline/local-runtime-compiler-watchdog.js');
  expect(probes).toHaveLength(1);
  completeProbe(0, null, valid());
  await vi.advanceTimersByTimeAsync(760);
  expect(postMessage).toHaveBeenCalledWith({ kind: 'ready' });
  expect(probes).toHaveLength(2); // Started at 250 ms; missed ticks at 500 and 750 ms.
  const timeout = Object.assign(new Error('neutral timeout'), { killed: true, signal: 'SIGKILL' });
  completeProbe(1, timeout, '');
  await vi.advanceTimersByTimeAsync(0);
  expect(postMessage).toHaveBeenCalledWith({
    kind: 'sample-unavailable', check: 'probe-timeout', consecutiveUnavailableSamples: 1,
  });
  expect(probes).toHaveLength(3); // The next periodic tick is too late to recover.
}

it('recovers before the original observation gap expires after a delayed probe timeout', async () => {
  await timeoutAfterMissedTicks();
  const receive = onMessage.mock.calls.find(([label]) => label === 'message')?.[1];
  if (!receive) throw new Error('NEUTRAL_WATCHDOG_RECEIVER_MISSING');
  receive({ kind: 'final-observation' });
  expect(postMessage).not.toHaveBeenCalledWith(expect.objectContaining({ kind: 'final-observation' }));
  await vi.advanceTimersByTimeAsync(239);
  completeProbe(2, null, valid());
  await vi.advanceTimersByTimeAsync(1);
  expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({ kind: 'final-observation', groupRssBytes: 42 * 1024 }));
  expect(process.kill).not.toHaveBeenCalled();
  expect(writeDiagnostic).not.toHaveBeenCalled();
});

it('retains the original gap and first cause if the immediate recovery has no result', async () => {
  await timeoutAfterMissedTicks();
  // A delayed probe is not a refusal until the whole unavailable window has passed.
  await vi.advanceTimersByTimeAsync(240);
  expect(process.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(policy.maximumUnavailableMs - 750);
  expect(writeDiagnostic).toHaveBeenCalledWith('/neutral/watchdog-root', expect.objectContaining({
    code: 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', observedBytes: 0,
    observationFailure: {
      check: 'probe-timeout', firstCheck: 'probe-timeout', consecutiveUnavailableSamples: 1,
      unavailableForMs: policy.maximumUnavailableMs, completedSamples: 1, activeBuildCount: 0,
    },
  }));
  expect(process.kill).toHaveBeenCalledExactlyOnceWith(-process.pid, 'SIGKILL');
  completeProbe(2, null, valid());
  await vi.advanceTimersByTimeAsync(0);
  expect(postMessage).toHaveBeenCalledTimes(4); // Sample, Ready, unavailable and retirement.
});

it('fails a recovered over-limit sample as a measured overage', async () => {
  await timeoutAfterMissedTicks();
  completeProbe(2, null, valid(1025));
  await vi.advanceTimersByTimeAsync(0);
  expect(writeDiagnostic).toHaveBeenCalledWith('/neutral/watchdog-root', expect.objectContaining({
    code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', observedBytes: 1025 * 1024,
  }));
  expect(process.kill).toHaveBeenCalledExactlyOnceWith(-process.pid, 'SIGKILL');
});

import { describe, expect, it, vi } from 'vitest';
import { captureLocalNativeHostRestartRequest, assertLocalNativeHostRestartReady } from '../src/local-native-controlled-host-restart.js';
import type { LocalNativeOperationState } from '../src/local-native-operation-authority.js';

// These are DATA admission checks only; no child, signals, provider or claim.
const request = { nodeId: 'neutral.host', expectedReadyRevision: 17 };
function ready(revision = 17, state: 'ready' | 'updating' = 'ready', nodeId = 'neutral.host'): Pick<LocalNativeOperationState, 'revision' | 'applicationExecution' | 'migration'> {
  return { revision, migration: { state: 'fresh-activated', observationDigest: 'neutral-observation', observedAt: '2026-10-22T00:00:00Z' }, applicationExecution: { state, epoch: 1, workloadDigest: 'sha256:' + 'a'.repeat(64),
    processes: [{ nodeId, pid: 100, healthUrl: 'http://127.0.0.1:3000/health', configurationDigest: 'sha256:' + 'b'.repeat(64) }] } };
}
describe('controlled host restart admission', () => {
  it('captures the two scalar fields before source mutation or queue suspension', () => {
    const value = { ...request }, captured = captureLocalNativeHostRestartRequest(value);
    value.nodeId = 'foreign.host'; value.expectedReadyRevision = 18;
    expect(captured).toEqual(request); expect(Object.isFrozen(captured)).toBe(true);
    expect(() => assertLocalNativeHostRestartReady(captured, ready())).not.toThrow();
  });
  it('does not invoke accessors while capturing a privileged request', () => {
    const read = vi.fn(() => 'neutral.host');
    const value = Object.defineProperty({ ...request }, 'nodeId', { enumerable: true, get: read });
    expect(() => captureLocalNativeHostRestartRequest(value)).toThrow('REQUEST_INVALID');
    expect(read).not.toHaveBeenCalled();
  });
  it.each([0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid revision %s', revision => {
    expect(() => captureLocalNativeHostRestartRequest({ ...request, expectedReadyRevision: revision })).toThrow('REQUEST_INVALID');
  });
  it('refuses inherited, extra, symbol and caller process authority fields', () => {
    for (const value of [Object.create(request), { ...request, pid: 100 }, { ...request, signal: 'SIGTERM' },
      { ...request, path: '/neutral' }, { ...request, [Symbol('extra')]: true }])
      expect(() => captureLocalNativeHostRestartRequest(value)).toThrow('REQUEST_INVALID');
  });
  it('refuses empty and oversized host identities', () => {
    for (const nodeId of ['', 'x'.repeat(1025)])
      expect(() => captureLocalNativeHostRestartRequest({ ...request, nodeId })).toThrow('REQUEST_INVALID');
  });
  it('rejects missing, newer, stale, updating and unassigned Ready before any process selection', () => {
    for (const state of [undefined, ready(16), ready(18), ready(17, 'updating'), ready(17, 'ready', 'other.host')])
      expect(() => assertLocalNativeHostRestartReady(request, state)).toThrow('READY_CHANGED');
  });
  it('refuses an ambiguous duplicate host membership', () => {
    const state = ready();
    const execution = state.applicationExecution; if (!execution) throw new Error('Fixture requires Ready');
    const duplicated = { ...state, applicationExecution: { ...execution, processes: [...execution.processes, ...execution.processes] } };
    expect(() => assertLocalNativeHostRestartReady(request, duplicated)).toThrow('READY_CHANGED');
  });
});

import { describe, expect, test, vi } from 'vitest';
import type { RivetHostLease, RivetWorkflowExecutor } from '../src/host.js';
import { startRivetWorkflowWorker } from '../src/workflow-runtime.js';

const lease = vi.hoisted((): { attached: unknown; attachedWhileDraining: boolean | undefined } => ({
  attached: undefined,
  attachedWhileDraining: undefined,
}));

vi.mock('../src/host.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/host.js')>();
  return {
    ...original,
    acquireRivetHost: async (): Promise<RivetHostLease> => ({
      // typecast: the worker only reaches the client through calls this test does not make.
      client: {} as RivetHostLease['client'],
      inspector: original.resolveRivetInspectorConfig({ endpoint: 'http://127.0.0.1:6420' }),
      clientForPool: () => {
        throw new Error('not used');
      },
      handleAlarms: () => () => undefined,
      handleSchedules: () => () => undefined,
      handleWorkflows(executor: RivetWorkflowExecutor) {
        lease.attached = executor;
        return () => {
          if (lease.attached === executor) lease.attached = undefined;
        };
      },
      async release() {
        // Draining the registry stops the workflow actors still on this node;
        // each of them needs the executor until the drain completes.
        lease.attachedWhileDraining = lease.attached !== undefined;
      },
    }),
  };
});

describe('Rivet workflow worker stop', () => {
  test('keeps the workflow executor attached until the host has drained', async () => {
    const worker = await startRivetWorkflowWorker({
      endpoint: 'http://127.0.0.1:6420',
      workflows: { 'neutral.flow': async () => ({ ok: true }) },
    });
    expect(lease.attached).toBeTypeOf('function');
    await worker.stop();
    expect(lease.attachedWhileDraining).toBe(true);
    expect(lease.attached).toBeUndefined();
  });
});

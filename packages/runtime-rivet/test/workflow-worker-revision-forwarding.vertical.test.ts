import { describe, expect, it, vi } from 'vitest';

const capturedHostOptions: Record<string, unknown>[] = [];

vi.mock('../src/host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host.js')>();
  return {
    ...actual,
    async acquireRivetHost(_connection: unknown, _role: unknown, options: Record<string, unknown> = {}) {
      capturedHostOptions.push(options);
      return {
        client: {},
        inspector: {
          enabled: false,
          mode: 'disabled',
          endpoint: 'http://engine.example.test:6420',
          loopbackOnly: false,
        },
        handleWorkflows: () => () => {},
        async release() {},
      };
    },
    acquireRivetClient: () => ({
      client: {},
      async release() {},
    }),
  };
});

// static-import-exception: must import after vi.mock('../src/host.js') registers the mock host.
const { startRivetWorkflowWorker } = await import('../src/workflow-runtime.js');

describe('startRivetWorkflowWorker revision forwarding', () => {
  it('forwards workflowRevision into acquireRivetHost for replay divergence diagnostics', async () => {
    capturedHostOptions.length = 0;
    const worker = await startRivetWorkflowWorker({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      workflowRevision: 'rev-2026-04',
      workflows: {
        'sample.workflow.v1': async () => ({ ok: true }),
      },
    });
    expect(capturedHostOptions).toHaveLength(1);
    expect(capturedHostOptions[0]?.workflowRevision).toBe('rev-2026-04');
    await worker.stop();
  });

  it('forwards completedRunRetentionMs and destroyExpiredIdempotencyActors into acquireRivetHost', async () => {
    capturedHostOptions.length = 0;
    const worker = await startRivetWorkflowWorker({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      completedRunRetentionMs: false,
      destroyExpiredIdempotencyActors: false,
      workflows: {
        'sample.workflow.v1': async () => ({ ok: true }),
      },
    });
    expect(capturedHostOptions).toHaveLength(1);
    expect(capturedHostOptions[0]?.completedRunRetentionMs).toBe(false);
    expect(capturedHostOptions[0]?.destroyExpiredIdempotencyActors).toBe(false);
    await worker.stop();
  });
});

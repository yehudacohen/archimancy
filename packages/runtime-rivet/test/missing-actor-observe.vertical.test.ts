import { ApplicationWorkflowObservationError } from '@archimancy/archimancy/workflow-runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const resolveMock = vi.fn<() => Promise<string>>();
const observeMock = vi.fn<() => Promise<unknown>>();
const cancelMock = vi.fn<() => Promise<void>>();

vi.mock('../src/host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host.js')>();
  return {
    ...actual,
    acquireRivetClient: () => ({
      client: {
        applicationWorkflowRun: {
          get: () => ({
            resolve: () => resolveMock(),
            observe: () => observeMock(),
            cancel: () => cancelMock(),
          }),
        },
      },
      release: async () => undefined,
    }),
  };
});

import { isRivetActorNotFoundError } from '../src/rivet-errors.js';
import { createRivetWorkflowRuntime } from '../src/workflow-runtime.js';

describe('Rivet workflow missing-actor observation handling', () => {
  beforeEach(() => {
    resolveMock.mockReset();
    resolveMock.mockResolvedValue('actor-id-1');
    observeMock.mockReset();
    cancelMock.mockReset();
  });

  it('classifies Rivet actor-not-found errors without swallowing infrastructure failures', () => {
    expect(isRivetActorNotFoundError(Object.assign(new Error('Actor not found'), { group: 'actor', code: 'not_found' }))).toBe(true);
    expect(isRivetActorNotFoundError(Object.assign(new Error('The actor does not exist or was destroyed.'), { group: 'actor', code: 'not_found', statusCode: 404 }))).toBe(true);
    expect(isRivetActorNotFoundError(Object.assign(new Error('destroyed'), { group: 'actor', code: 'destroyed_while_waiting_for_ready' }))).toBe(true);
    expect(isRivetActorNotFoundError(new Error('wrapped', { cause: Object.assign(new Error('missing'), { group: 'actor', code: 'not_found' }) }))).toBe(true);
    expect(isRivetActorNotFoundError(Object.assign(new Error('Actor not found: key'), { statusCode: 404 }))).toBe(true);

    expect(isRivetActorNotFoundError(Object.assign(new Error('Pool not found'), { group: 'pool', code: 'not_found', statusCode: 404 }))).toBe(false);
    expect(isRivetActorNotFoundError(Object.assign(new Error('Namespace not found'), { group: 'namespace', code: 'not_found', statusCode: 404 }))).toBe(false);
    expect(isRivetActorNotFoundError(Object.assign(new Error('Internal Server Error'), { statusCode: 500, group: 'actor', code: 'internal_error' }))).toBe(false);
    expect(isRivetActorNotFoundError(new Error('fetch failed: ECONNREFUSED'))).toBe(false);
    expect(isRivetActorNotFoundError(Object.assign(new Error('Unauthorized'), { statusCode: 401 }))).toBe(false);
  });

  it('returns Admitted observation on attach().observe() when a workflow actor is missing or evicted', async () => {
    const admittedAt = '2026-12-01T10:00:00.000Z';
    resolveMock.mockRejectedValueOnce(
      Object.assign(new Error('Actor not found: applicationWorkflowRun:["neutral.reclaim.v1","evicted-run-1"]'), {
        group: 'actor',
        code: 'not_found',
      }),
    );

    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://127.0.0.1:6420',
      namespace: 'default',
      pool: 'workflows',
    });
    try {
      const handle = await runtime.attach('neutral.reclaim.v1', 'evicted-run-1', admittedAt);
      const observed = await handle.observe?.();
      expect(observed).toEqual({ phase: 'Admitted', admittedAt });
      // resolve() fast-failed on actor.not_found without invoking observe().
      expect(observeMock).not.toHaveBeenCalled();

      // Missing actor discovered during observe() also resolves cleanly to Admitted.
      observeMock.mockRejectedValueOnce(
        Object.assign(new Error('The actor does not exist or was destroyed.'), {
          group: 'actor',
          code: 'not_found',
          statusCode: 404,
        }),
      );
      expect(await handle.observe?.()).toEqual({ phase: 'Admitted', admittedAt });

      // Missing continuation hop also resolves cleanly to Admitted.
      observeMock
        .mockResolvedValueOnce({
          runId: 'evicted-run-1',
          contract: 'neutral.reclaim.v1',
          phase: 'Running',
          admittedAt,
          continuedToRunId: 'evicted-run-2',
        })
        .mockRejectedValueOnce(Object.assign(new Error('Actor not found'), { group: 'actor', code: 'not_found' }));
      expect(await handle.observe?.()).toEqual({ phase: 'Admitted', admittedAt });

      // Cancelling an already-evicted actor is an idempotent no-op.
      resolveMock.mockRejectedValueOnce(Object.assign(new Error('Actor not found'), { group: 'actor', code: 'not_found' }));
      resolveMock.mockRejectedValueOnce(Object.assign(new Error('Actor not found'), { group: 'actor', code: 'not_found' }));
      await expect(handle.cancel()).resolves.toBeUndefined();
      expect(cancelMock).not.toHaveBeenCalled();
    } finally {
      await runtime.close();
    }
  });

  it('still propagates 5xx, network, and pool/namespace errors from attach().observe() and cancel()', async () => {
    const admittedAt = '2026-12-01T10:00:00.000Z';
    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://127.0.0.1:6420',
      namespace: 'default',
      pool: 'workflows',
    });
    try {
      const handle = await runtime.attach('neutral.reclaim.v1', 'run-transient-1', admittedAt);

      observeMock.mockRejectedValueOnce(Object.assign(new Error('Rivet gateway 503'), { statusCode: 503 }));
      await expect(handle.observe?.()).rejects.toThrow('Rivet gateway 503');

      observeMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:6420'));
      await expect(handle.observe?.()).rejects.toThrow('ECONNREFUSED');

      observeMock.mockRejectedValueOnce(Object.assign(new Error('Pool not found'), { group: 'pool', code: 'not_found', statusCode: 404 }));
      await expect(handle.observe?.()).rejects.toThrow('Pool not found');

      observeMock.mockResolvedValueOnce({ runId: 'run-transient-1', contract: 'neutral.reclaim.v1', phase: 'Running', admittedAt });
      cancelMock.mockRejectedValueOnce(Object.assign(new Error('Rivet gateway 500'), { statusCode: 500 }));
      await expect(handle.cancel()).rejects.toThrow('Rivet gateway 500');
    } finally {
      await runtime.close();
    }
  });

  it('preserves underlying not_found cause on observeRun() for dead-Lease compaction', async () => {
    const notFound = Object.assign(new Error('The actor does not exist or was destroyed.'), {
      group: 'actor',
      code: 'not_found',
      statusCode: 404,
    });
    observeMock.mockRejectedValueOnce(notFound);

    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://127.0.0.1:6420',
      namespace: 'default',
      pool: 'workflows',
    });
    try {
      let caught: unknown;
      try {
        await runtime.observeRun('neutral.reclaim.v1', 'missing-lease-run', '2026-12-01T10:00:00.000Z');
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(ApplicationWorkflowObservationError);
      if (caught instanceof ApplicationWorkflowObservationError) {
        expect(caught.failure).toBe('providerUnavailable');
        expect(caught.cause).toBe(notFound);
      }
    } finally {
      await runtime.close();
    }
  });
});

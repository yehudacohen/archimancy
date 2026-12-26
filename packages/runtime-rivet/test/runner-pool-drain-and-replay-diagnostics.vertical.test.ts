import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureRivetRunnerPool } from '../src/host.js';
import {
  formatRivetWorkflowHistoryDivergedMessage,
  logRivetWorkflowHistoryDiverged,
  logRivetWorkflowRevisionChanged,
  toProviderObservation,
} from '../src/workflow-run-actor.js';

describe('Rivet runner pool drain reconciliation and replay diagnostics', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reconciles drain_on_version_upgrade using the exact @rivetkit/engine-api-full PoolResponse/upsert schema and warns on failed PUT', async () => {
    const requests: { method: string; url: string; body?: unknown }[] = [];
    const mockFetch = (responder: (method: string) => Response) =>
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const method = init?.method ?? 'GET';
        const url = String(input);
        const rawBody = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
        requests.push({ method, url, ...(rawBody !== undefined ? { body: rawBody } : {}) });
        return responder(method);
      });

    // 1. Existing PoolResponse with drain_on_version_upgrade: false PUTs only the 5 allowed upsert fields (never `name`).
    mockFetch((method) =>
      method === 'GET'
        ? new Response(
            JSON.stringify({
              pool: {
                name: 'workflows',
                drain_on_version_upgrade: false,
                actor_eviction_delay: 60_000,
                actor_eviction_period: 15_000,
                actor_eviction_rate: 100,
                metadata: { tier: 'primary' },
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : new Response('{}', { status: 200 }),
    );
    await ensureRivetRunnerPool({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      token: 'test-token',
    });
    expect(requests.map((r) => r.method)).toEqual(['GET', 'PUT']);
    expect(requests[1]?.body).toEqual({
      drain_on_version_upgrade: true,
      actor_eviction_delay: 60_000,
      actor_eviction_period: 15_000,
      actor_eviction_rate: 100,
      metadata: { tier: 'primary' },
    });
    expect(requests[1]?.body).not.toHaveProperty('name');

    // 2. Existing PoolResponse already configured with drain_on_version_upgrade: true issues zero PUTs.
    vi.restoreAllMocks();
    requests.length = 0;
    mockFetch(() =>
      new Response(
        JSON.stringify({
          pool: {
            name: 'workflows',
            drain_on_version_upgrade: true,
            actor_eviction_delay: 60_000,
            actor_eviction_period: 15_000,
            actor_eviction_rate: 100,
            metadata: null,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    await ensureRivetRunnerPool({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      token: 'test-token',
    });
    expect(requests.map((r) => r.method)).toEqual(['GET']);

    // 3. Missing pool (404) is created with { drain_on_version_upgrade: true }.
    vi.restoreAllMocks();
    requests.length = 0;
    mockFetch((method) =>
      method === 'GET' ? new Response('', { status: 404 }) : new Response('{}', { status: 200 }),
    );
    await ensureRivetRunnerPool({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      token: 'test-token',
    });
    expect(requests.map((r) => r.method)).toEqual(['GET', 'PUT']);
    expect(requests[1]?.body).toEqual({ drain_on_version_upgrade: true });

    // 4. Non-OK PUT (400 on update, 500 on create) logs a structured warning instead of silently swallowing.
    vi.restoreAllMocks();
    requests.length = 0;
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockFetch((method) =>
      method === 'GET'
        ? new Response(
            JSON.stringify({
              pool: {
                name: 'workflows',
                drain_on_version_upgrade: false,
                actor_eviction_delay: 60_000,
                actor_eviction_period: 15_000,
                actor_eviction_rate: 100,
                metadata: null,
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          )
        : new Response('bad request', { status: 400 }),
    );
    await ensureRivetRunnerPool({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      token: 'test-token',
    });
    expect(JSON.parse(String(warnSpy.mock.calls[0]?.[0]))).toEqual({
      event: 'archimancy-rivet-runner-pool-upsert-failed',
      pool: 'workflows',
      namespace: 'sample',
      status: 400,
    });

    vi.restoreAllMocks();
    requests.length = 0;
    const createWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockFetch((method) =>
      method === 'GET' ? new Response('', { status: 404 }) : new Response('error', { status: 500 }),
    );
    await ensureRivetRunnerPool({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      token: 'test-token',
    });
    expect(JSON.parse(String(createWarnSpy.mock.calls[0]?.[0]))).toEqual({
      event: 'archimancy-rivet-runner-pool-upsert-failed',
      pool: 'workflows',
      namespace: 'sample',
      status: 500,
    });

    // 5. Non-200 / non-404 GET status (e.g. 403) does not issue a blind PUT.
    vi.restoreAllMocks();
    requests.length = 0;
    mockFetch(() => new Response('forbidden', { status: 403 }));
    await ensureRivetRunnerPool({
      endpoint: 'http://engine.example.test:6420',
      namespace: 'sample',
      pool: 'workflows',
      token: 'test-token',
    });
    expect(requests.map((r) => r.method)).toEqual(['GET']);
  });

  it('preserves workflowRevision and continuedToRunId in toProviderObservation', () => {
    const terminal = toProviderObservation({
      contract: 'sample.workflow.v1',
      runId: 'run-1',
      workflowRevision: 'rev-2026-01',
      phase: 'Failed',
      error: { code: 'WORKFLOW_HISTORY_DIVERGED', message: 'diverged', retryable: false },
      admittedAt: '2026-01-01T00:00:00.000Z',
      startedAt: '2026-01-01T00:00:01.000Z',
      finishedAt: '2026-01-01T00:00:02.000Z',
      continuedToRunId: 'run-2',
    });
    expect(terminal).toEqual({
      phase: 'Failed',
      error: { code: 'WORKFLOW_HISTORY_DIVERGED', message: 'diverged', retryable: false },
      admittedAt: '2026-01-01T00:00:00.000Z',
      startedAt: '2026-01-01T00:00:01.000Z',
      finishedAt: '2026-01-01T00:00:02.000Z',
      workflowRevision: 'rev-2026-01',
      continuedToRunId: 'run-2',
    });

    const withoutContinuation = toProviderObservation({
      contract: 'sample.workflow.v1',
      runId: 'run-3',
      workflowRevision: 'v1',
      phase: 'Running',
      admittedAt: '2026-01-01T00:00:00.000Z',
    });
    expect(withoutContinuation.workflowRevision).toBe('v1');
    expect(withoutContinuation).not.toHaveProperty('continuedToRunId');
  });

  it('surfaces persistedWorkflowRevision and activeWorkflowRevision on replay diagnostics and divergence messages', () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const cause = Object.assign(new Error('Step name mismatch at entry 2'), { name: 'HistoryDivergedError' });

    logRivetWorkflowHistoryDiverged({
      contract: 'sample.workflow.v1',
      runId: 'run-diverged',
      attempt: 3,
      persistedWorkflowRevision: 'rev-old',
      activeWorkflowRevision: 'rev-new',
      cause,
    });
    expect(JSON.parse(String(errSpy.mock.calls[0]?.[0]))).toEqual({
      event: 'archimancy-rivet-workflow-history-diverged',
      contract: 'sample.workflow.v1',
      runId: 'run-diverged',
      attempt: 3,
      persistedWorkflowRevision: 'rev-old',
      activeWorkflowRevision: 'rev-new',
      errorName: 'HistoryDivergedError',
      errorMessage: 'Step name mismatch at entry 2',
    });

    expect(formatRivetWorkflowHistoryDivergedMessage(cause, 'rev-old', 'rev-new')).toBe(
      'Step name mismatch at entry 2 [persistedWorkflowRevision=rev-old, activeWorkflowRevision=rev-new]',
    );
    expect(formatRivetWorkflowHistoryDivergedMessage(cause, 'rev-old')).toBe(
      'Step name mismatch at entry 2 [persistedWorkflowRevision=rev-old]',
    );

    logRivetWorkflowRevisionChanged({
      contract: 'sample.workflow.v1',
      runId: 'run-inflight',
      persistedWorkflowRevision: 'rev-old',
      activeWorkflowRevision: 'rev-new',
    });
    expect(JSON.parse(String(warnSpy.mock.calls[0]?.[0]))).toEqual({
      event: 'archimancy-rivet-workflow-revision-changed',
      contract: 'sample.workflow.v1',
      runId: 'run-inflight',
      persistedWorkflowRevision: 'rev-old',
      activeWorkflowRevision: 'rev-new',
    });
  });
});

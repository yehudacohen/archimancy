// typecast-file-boundary: Hatchet adapter tests construct SDK-shaped fakes and decoded task payloads to verify the provider boundary.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ApplicationDurableError, ApplicationWorkflowObservationError, isApplicationDurableError } from '@archimancy/archimancy';
import {
  applicationWorkflowCausalPrincipalMetadata,
  applicationWorkflowProviderAdmissionMetadata,
  applicationWorkflowTelemetryMetadata,
} from '@archimancy/archimancy/workflow-runtime';
import { createApplicationTelemetryEnvelopeV1 } from '@archimancy/core';
import { createHatchetWorkflowRuntime, createHatchetWorkflowRuntimeFromClient, createHatchetWorkflowRuntimeFromClientFactory, decodeHatchetWorkflowTransportInput, durableErrorFromMessage, encodeHatchetWorkflowTransportInput, observeHatchetWorkflowRun, reconcileHatchetWorkflowSchedule, waitForHatchetResult } from '@archimancy/runtime-hatchet';
import { HatchetClient } from '@hatchet-dev/typescript-sdk';
import { describe, expect, it, vi } from 'vitest';
import { applicationMetadata } from '../src/workflow-runtime-hatchet-metadata.js';

describe('Hatchet workflow result observation', () => {
  it('carries provider metadata inside the durable input and removes it before application validation', () => {
    const encoded = encodeHatchetWorkflowTransportInput(
      { tenantId: 'tenant-1' },
      {
        correlationId: 'correlation-1',
        causationId: 'cause-1',
        [applicationWorkflowProviderAdmissionMetadata]: 'admission-1',
      },
    );
    expect(decodeHatchetWorkflowTransportInput(encoded)).toEqual({
      input: { tenantId: 'tenant-1' },
      metadata: {
        'archimancy.correlation-id': 'correlation-1',
        'archimancy.causation-id': 'cause-1',
        'archimancy.admission-id': 'admission-1',
      },
    });
    expect(decodeHatchetWorkflowTransportInput({ tenantId: 'legacy' })).toEqual({
      input: { tenantId: 'legacy' },
      metadata: {},
    });
    expect(() => decodeHatchetWorkflowTransportInput({
      __archimancyWorkflow: { protocol: 'wrong', metadata: {} },
      input: {},
    })).toThrow(/input-invalid/);
  });

  it('serializes the canonical producer carrier into bounded durable metadata', () => {
    const telemetry = workflowTelemetry();
    expect(applicationMetadata({
      idempotencyKey: 'workflow-telemetry-1',
      [applicationWorkflowTelemetryMetadata]: telemetry,
    })).toMatchObject({
      'archimancy.idempotency-key': 'workflow-telemetry-1',
      'archimancy.telemetry': JSON.stringify(telemetry),
    });
  });

  it('durably serializes framework-owned causal attribution without adding an application option', () => {
    expect(applicationMetadata({
      idempotencyKey: 'workflow-1',
      [applicationWorkflowCausalPrincipalMetadata]: {
        id: 'principal:human:user-1',
        identity: {
          id: 'identity:human:user-1',
          kind: 'human',
          issuer: 'https://identity.example.test',
          subject: 'user-1',
        },
        grantIds: ['grant:workflow-1'],
      },
    })).toMatchObject({
      'archimancy.idempotency-key': 'workflow-1',
      'archimancy.causal-principal': JSON.stringify({
        id: 'principal:human:user-1',
        identity: {
          id: 'identity:human:user-1',
          kind: 'human',
          issuer: 'https://identity.example.test',
          subject: 'user-1',
        },
        grantIds: ['grant:workflow-1'],
      }),
    });
  });

  it('decodes declared durable errors into structured application errors', () => {
    const error = durableErrorFromMessage('worker failed: archimancy-durable-error:{"name":"providerUnavailable","payload":{"retryAfterSeconds":10}}');
    expect(error).toBeInstanceOf(ApplicationDurableError);
    expect(error?.durable).toEqual({ name: 'providerUnavailable', payload: { retryAfterSeconds: 10 } });

    const singleWrapped = JSON.stringify({
      message: 'archimancy-durable-error:{"name":"expired","payload":{"code":"cursor.expired"}}',
      stack: 'NonRetryableError: archimancy-durable-error:{"name":"expired","payload":{"code":"cursor.expired"}}\n    at handler',
    });
    const doubleWrapped = JSON.stringify({ message: singleWrapped });
    for (const candidate of [singleWrapped, doubleWrapped, `HatchetError: ${doubleWrapped}`]) {
      const decoded = durableErrorFromMessage(candidate);
      expect(isApplicationDurableError(decoded)).toBe(true);
      expect(decoded?.durable).toEqual({ name: 'expired', payload: { code: 'cursor.expired' } });
    }
    expect(durableErrorFromMessage(JSON.stringify({ message: JSON.stringify({ message: 'ordinary failure' }) }))).toBeUndefined();
  });

  it('reconstructs double-wrapped Hatchet durable errors in waitForHatchetResult and observeHatchetWorkflowRun', async () => {
    const wrappedMessage = JSON.stringify({
      message: JSON.stringify({
        message: 'archimancy-durable-error:{"name":"expired","payload":{"code":"cursor.expired"}}',
        stack: 'NonRetryableError: archimancy-durable-error:{"name":"expired","payload":{"code":"cursor.expired"}}',
      }),
    });
    const client = {
      runs: {
        get: vi.fn(async () => ({
          run: { status: 'FAILED', errorMessage: wrappedMessage },
        })),
      },
    };
    const caught = await waitForHatchetResult(client as never, 'run-durable-wrapped', { timeoutMs: 1_000, pollIntervalMs: 1 }).catch((error: unknown) => error);
    expect(isApplicationDurableError(caught)).toBe(true);
    expect(caught).toMatchObject({ durable: { name: 'expired', payload: { code: 'cursor.expired' } } });

    const observed = await observeHatchetWorkflowRun(client as never, 'run-durable-wrapped', '2026-09-06T00:00:00Z');
    expect(observed).toMatchObject({
      phase: 'Failed',
      error: {
        code: 'expired',
        retryable: false,
        durable: { name: 'expired', payload: { code: 'cursor.expired' } },
      },
    });

    // Also recover durable errors reported on a failed child task when the parent run omits errorMessage.
    const taskFallbackClient = {
      runs: {
        get: vi.fn(async () => ({
          run: { status: 'FAILED' },
          tasks: [{ status: 'FAILED', errorMessage: wrappedMessage }],
        })),
      },
    };
    const taskCaught = await waitForHatchetResult(taskFallbackClient as never, 'run-task-durable', { timeoutMs: 1_000, pollIntervalMs: 1 }).catch((error: unknown) => error);
    expect(isApplicationDurableError(taskCaught)).toBe(true);
    expect(taskCaught).toMatchObject({ durable: { name: 'expired', payload: { code: 'cursor.expired' } } });
  });

  it('honors abort signals instead of polling forever', async () => {
    const controller = new AbortController();
    const client = { runs: { get: vi.fn(async () => ({ run: { status: 'RUNNING' } })) } };
    // typecast: the minimal fake supplies only the Hatchet runs.get surface exercised by result observation.
    const pending = waitForHatchetResult(client as never, 'run-abort', { signal: controller.signal, timeoutMs: 5_000, pollIntervalMs: 5 });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ failure: 'aborted', runId: 'run-abort' });
    await pending.catch((error: unknown) => expect(error).toBeInstanceOf(ApplicationWorkflowObservationError));
  });

  it('bounds repeated provider read failures', async () => {
    const client = { runs: { get: vi.fn(async () => { throw new Error('unavailable'); }) } };
    // typecast: the minimal fake supplies only the Hatchet runs.get surface exercised by result observation.
    await expect(waitForHatchetResult(client as never, 'run-unavailable', { timeoutMs: 2_000, pollIntervalMs: 1 })).rejects.toMatchObject({ failure: 'providerUnavailable', runId: 'run-unavailable' });
    expect(client.runs.get).toHaveBeenCalledTimes(5);
  });

  it('treats a newly-created run that is not yet visible as pending until it appears', async () => {
    const client = { runs: { get: vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { response: { status: 404 } }))
      .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
      .mockResolvedValue({ run: { status: 'COMPLETED', output: { endpoint: 'https://example.test' } } }) } };

    await expect(waitForHatchetResult<{ endpoint: string }>(client as never, 'run-eventually-visible', {
      timeoutMs: 1_000,
      pollIntervalMs: 1,
    })).resolves.toEqual({ endpoint: 'https://example.test' });
    expect(client.runs.get).toHaveBeenCalledTimes(3);
  });

  it('does not infer an execution phase from a missing provider record', async () => {
    const client = { runs: { get: vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error('private provider response'), { response: { status: 404 } }))
      .mockResolvedValueOnce({ run: { status: 'RUNNING', startedAt: '2026-09-06T00:01:00Z' } }) } };
    await expect(observeHatchetWorkflowRun(client as never, 'retained-run', '2026-09-06T00:00:00Z'))
      .rejects.toMatchObject({ failure: 'providerUnavailable', runId: 'retained-run', cause: { status: 404 } });
    await expect(observeHatchetWorkflowRun(client as never, 'retained-run', '2026-09-06T00:00:00Z'))
      .resolves.toMatchObject({ phase: 'Running' });
    expect(client.runs.get).toHaveBeenNthCalledWith(1, 'retained-run');
    expect(client.runs.get).toHaveBeenNthCalledWith(2, 'retained-run');
  });

  it('reattaches after Hatchet exposes a transient durable-listener failure', async () => {
    const client = { runs: { get: vi.fn()
      .mockResolvedValueOnce({
        run: {
          status: 'FAILED',
          startedAt: '2026-09-04T06:56:39.000Z',
          finishedAt: '2026-09-04T06:56:40.000Z',
          errorMessage: JSON.stringify({
            message: 'DurableListener stopped',
            stack: 'Error: DurableListener stopped',
          }),
        },
      })
      .mockResolvedValue({
        run: {
          status: 'COMPLETED',
          output: { phase: 'Ready' },
        },
      }) } };

    await expect(waitForHatchetResult<{ phase: string }>(client as never, 'run-replaced', {
      timeoutMs: 1_000,
      pollIntervalMs: 1,
    })).resolves.toEqual({ phase: 'Ready' });
    expect(client.runs.get).toHaveBeenCalledTimes(2);
  });

  it('reports transient durable-listener failures as running without a stale finish time', async () => {
    const client = { runs: { get: vi.fn(async () => ({
      run: {
        status: 'FAILED',
        createdAt: '2026-09-04T06:56:38.000Z',
        startedAt: '2026-09-04T06:56:39.000Z',
        finishedAt: '2026-09-04T06:56:40.000Z',
        errorMessage: '{"message":"DurableListener stopped"}',
      },
    })) } };

    await expect(observeHatchetWorkflowRun(
      client as never,
      'run-replaced',
      '2026-09-04T06:56:37.000Z',
    )).resolves.toEqual({
      phase: 'Running',
      admittedAt: '2026-09-04T06:56:38.000Z',
      startedAt: '2026-09-04T06:56:39.000Z',
    });
  });

  it('never exposes provider authorization headers through its durable error boundary', async () => {
    const secret = 'should-never-escape';
    const client = { runs: { get: vi.fn(async () => {
      throw Object.assign(new Error('request failed'), {
        response: { status: 503 },
        config: { headers: { Authorization: `Bearer ${secret}` } },
      });
    }) } };

    const error = await waitForHatchetResult(client as never, 'run-redacted', {
      timeoutMs: 2_000,
      pollIntervalMs: 1,
    }).catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(ApplicationWorkflowObservationError);
    expect(error).toMatchObject({ failure: 'providerUnavailable', runId: 'run-redacted' });
    const serialized = JSON.stringify(error, Object.getOwnPropertyNames(error as object));
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('Authorization');
    expect((error as Error).cause).toMatchObject({ name: 'HatchetProviderError', status: 503 });
  });

  it('returns completed output and reports terminal cancellation distinctly', async () => {
    const completed = { runs: { get: vi.fn(async () => ({ run: { status: 'COMPLETED', output: { endpoint: 'https://example.test' } } })) } };
    // typecast: terminal-state fakes intentionally omit unrelated Hatchet client methods.
    await expect(waitForHatchetResult<{ endpoint: string }>(completed as never, 'run-complete', { timeoutMs: 100 })).resolves.toEqual({ endpoint: 'https://example.test' });
    const cancelled = { runs: { get: vi.fn(async () => ({ run: { status: 'CANCELLED' } })) } };
    // typecast: terminal-state fakes intentionally omit unrelated Hatchet client methods.
    await expect(waitForHatchetResult(cancelled as never, 'run-cancelled', { timeoutMs: 100 })).rejects.toMatchObject({ failure: 'cancelled' });
  });

  it('maps one provider observation into the provider-neutral tracking contract', async () => {
    const client = {
      runs: {
        get: vi.fn(async () => ({
          run: {
            status: 'COMPLETED',
            output: { endpoint: 'https://example.test' },
            createdAt: '2026-07-31T12:00:00Z',
            startedAt: '2026-07-31T12:00:01Z',
            finishedAt: '2026-07-31T12:00:02Z',
          },
        })),
      },
    };

    await expect(
      observeHatchetWorkflowRun<{ endpoint: string }>(
        client as never,
        'run-complete',
        '2026-07-31T11:59:59.000Z',
      ),
    ).resolves.toEqual({
      phase: 'Succeeded',
      result: { endpoint: 'https://example.test' },
      admittedAt: '2026-07-31T12:00:00.000Z',
      startedAt: '2026-07-31T12:00:01.000Z',
      finishedAt: '2026-07-31T12:00:02.000Z',
    });
  });
});

function workflowTelemetry() {
  return createApplicationTelemetryEnvelopeV1({
    traceparent: '00-0123456789abcdef0123456789abcdef-0123456789abcdef-01',
    identity: {
      application: 'workflow-test',
      environment: 'test',
      target: 'local',
      operation: 'http:workflow-start',
      execution: 'http:request-1',
      attempt: 1,
    },
  });
}

describe('Hatchet recurring schedule convergence', () => {
  function fakeCron() {
    const rows: Array<{ metadata: { id: string }; name: string; cron: string; enabled: boolean; additionalMetadata?: Record<string, unknown> }> = [];
    const cron = {
      list: vi.fn(async () => ({ rows: [...rows] })),
      create: vi.fn(async (_workflow: string, input: { name: string; expression: string; additionalMetadata?: Record<string, string> }) => {
        const row = {
          metadata: { id: `provider-${rows.length + 1}` },
          name: input.name,
          cron: input.expression,
          enabled: true,
          ...(input.additionalMetadata ? { additionalMetadata: input.additionalMetadata } : {}),
        };
        rows.push(row);
        return row;
      }),
      delete: vi.fn(async (row: string | { metadata: { id: string } }) => {
        const id = typeof row === 'string' ? row : row.metadata.id;
        const index = rows.findIndex((candidate) => candidate.metadata.id === id);
        if (index >= 0) rows.splice(index, 1);
      }),
    };
    return { rows, client: { cron } };
  }

  it('creates once, remains unchanged for the same revision, and replaces drifted desired state', async () => {
    const fixture = fakeCron();
    const desired = { id: 'automation-a', expression: '0 */6 * * *', revision: '7', enabled: true, input: { accountId: 'bot-a', nested: { b: 2, a: 1 } } } as const;
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', desired)).resolves.toMatchObject({ state: 'created', revision: '7' });
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', { ...desired, input: { nested: { a: 1, b: 2 }, accountId: 'bot-a' } })).resolves.toMatchObject({ state: 'unchanged' });
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(1);
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', { ...desired, expression: '0 */4 * * *', revision: '8' })).resolves.toMatchObject({ state: 'created', revision: '8' });
    expect(fixture.client.cron.delete).toHaveBeenCalledTimes(1);
    expect(fixture.rows).toHaveLength(1);
    expect(fixture.rows[0]).toMatchObject({ name: 'automation-a', cron: '0 */4 * * *' });
  });

  it('replaces an existing cron on the same revision when trustedContext authority metadata changes and stays unchanged when authority matches', async () => {
    const fixture = fakeCron();
    const desired = { id: 'scoped-job', expression: '*/15 * * * *', revision: 'rev-1', enabled: true, input: { targetId: 'target-1' } } as const;
    // Initial cron created without trustedContext (e.g. legacy un-scoped cron).
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'records.run.v1', desired)).resolves.toMatchObject({ state: 'created', revision: 'rev-1' });
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(1);

    // Re-reconciling the exact same revision with admitted trustedContext MUST replace the stale cron.
    const scopedMetadata = {
      idempotencyKey: 'evt-1:records.run.v1',
      correlationId: 'corr-1',
      trustedContext: { values: { principalScope: 'scope-alpha' }, digest: 'a'.repeat(64) },
    } as const;
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'records.run.v1', desired, scopedMetadata)).resolves.toMatchObject({ state: 'created', revision: 'rev-1' });
    expect(fixture.client.cron.delete).toHaveBeenCalledTimes(1);
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(2);
    expect(fixture.rows[0]?.additionalMetadata?.['archimancy.trusted-context']).toBe(JSON.stringify(scopedMetadata.trustedContext));

    // Repeat reconcile with identical trustedContext but fresh correlationId/idempotencyKey stays unchanged.
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'records.run.v1', desired, {
      ...scopedMetadata,
      idempotencyKey: 'evt-2:records.run.v1',
      correlationId: 'corr-2',
    })).resolves.toMatchObject({ state: 'unchanged', revision: 'rev-1' });
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(2);

    // Re-reconciling with a different principalScope replaces the cron cleanly.
    const updatedScopeMetadata = {
      idempotencyKey: 'evt-3:records.run.v1',
      trustedContext: { values: { principalScope: 'scope-beta' }, digest: 'b'.repeat(64) },
    } as const;
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'records.run.v1', desired, updatedScopeMetadata)).resolves.toMatchObject({ state: 'created', revision: 'rev-1' });
    expect(fixture.client.cron.delete).toHaveBeenCalledTimes(2);
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(3);
    expect(fixture.rows[0]?.additionalMetadata?.['archimancy.trusted-context']).toBe(JSON.stringify(updatedScopeMetadata.trustedContext));
  });

  it('removes suspended schedules and fails closed on invalid or unbounded desired state', async () => {
    const fixture = fakeCron();
    const desired = { id: 'automation-a', expression: '0 */6 * * *', revision: '1', enabled: true, input: { accountId: 'bot-a' } } as const;
    await reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', desired);
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', { ...desired, enabled: false, revision: '2' })).resolves.toMatchObject({ state: 'removed' });
    expect(fixture.rows).toHaveLength(0);
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', { ...desired, expression: '* * *' })).rejects.toThrow(/expression-invalid/);
    await expect(reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', { ...desired, input: { body: 'x'.repeat(70_000) } })).rejects.toThrow(/input-too-large/);
  });

  it('ignores out-of-order reconciles with lower fencingRevision without mutating provider crons', async () => {
    const fixture = fakeCron();
    const rev2 = {
      id: 'automation-fenced',
      expression: '0 */6 * * *',
      revision: 'sha256:rev2',
      fencingRevision: 2,
      enabled: true,
      input: { accountId: 'bot-a' },
    } as const;
    await expect(
      reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', rev2),
    ).resolves.toMatchObject({ state: 'created', revision: 'sha256:rev2', fencingRevision: 2 });
    expect(fixture.rows).toHaveLength(1);
    expect(fixture.rows[0]?.additionalMetadata).toMatchObject({
      'archimancy.schedule.fencingRevision': '2',
    });

    // Late rev 1 update must be ignored cleanly without deleting or creating any cron.
    await expect(
      reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', {
        ...rev2,
        expression: '0 */12 * * *',
        revision: 'sha256:rev1',
        fencingRevision: 1,
      }),
    ).resolves.toMatchObject({ state: 'stale', revision: 'sha256:rev2', fencingRevision: 2 });
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(1);
    expect(fixture.client.cron.delete).toHaveBeenCalledTimes(0);
    expect(fixture.rows).toHaveLength(1);
    expect(fixture.rows[0]?.cron).toBe('0 */6 * * *');

    // Late rev 1 suspension must not remove active rev 2 cron.
    await expect(
      reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', {
        ...rev2,
        enabled: false,
        revision: 'sha256:rev1-disable',
        fencingRevision: 1,
      }),
    ).resolves.toMatchObject({ state: 'stale', revision: 'sha256:rev2', fencingRevision: 2 });
    expect(fixture.client.cron.delete).toHaveBeenCalledTimes(0);
    expect(fixture.rows).toHaveLength(1);

    // Higher rev 3 advances cleanly.
    await expect(
      reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', {
        ...rev2,
        expression: '0 */3 * * *',
        revision: 'sha256:rev3',
        fencingRevision: 3,
      }),
    ).resolves.toMatchObject({ state: 'created', revision: 'sha256:rev3', fencingRevision: 3 });
    expect(fixture.client.cron.delete).toHaveBeenCalledTimes(1);
    expect(fixture.client.cron.create).toHaveBeenCalledTimes(2);
    expect(fixture.rows).toHaveLength(1);
    expect(fixture.rows[0]?.cron).toBe('0 */3 * * *');

    // Invalid fencingRevision fails closed before touching provider APIs.
    await expect(
      reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', {
        ...rev2,
        fencingRevision: -1,
      }),
    ).rejects.toThrow(/fencing-revision-invalid/u);
    await expect(
      reconcileHatchetWorkflowSchedule(fixture.client, 'automation.execute.v1', {
        ...rev2,
        fencingRevision: 1.5,
      }),
    ).rejects.toThrow(/fencing-revision-invalid/u);
  });
});

describe('Hatchet provider credential boundary', () => {
  it('does not misrepresent a root idempotency key as Hatchet child identity', async () => {
    let runs = 0;
    const client = {
      runNoWait: vi.fn(async (
        _contract: string,
        _input: object,
        options?: {
          readonly childKey?: string;
          readonly additionalMetadata?: Readonly<Record<string, string>>;
        },
      ) => {
        if (options?.childKey) throw new Error('root start used child-only identity');
        runs += 1;
        return { runId: `run-${runs}` };
      }),
      runs: { get: vi.fn(), cancel: vi.fn(async () => undefined) },
    };
    // typecast: the fake deliberately models only the Hatchet start surface.
    const runtime = createHatchetWorkflowRuntimeFromClient(client as never);
    const metadata = {
      idempotencyKey: 'http-request:tenant.provision.v1:tenant-1',
      [applicationWorkflowTelemetryMetadata]: workflowTelemetry(),
    };

    const admitted = await runtime.start(
      'tenant.provision.v1',
      { tenantId: 'tenant-1' },
      metadata,
    );
    expect(admitted).toMatchObject({ id: 'run-1' });
    await admitted.cancel();
    await admitted.cancel();

    expect(runs).toBe(1);
    expect(client.runNoWait).toHaveBeenCalledTimes(1);
    expect(client.runNoWait.mock.calls[0]?.[2]?.childKey).toBeUndefined();
    expect(client.runNoWait.mock.calls.map((call) => call[2]?.additionalMetadata?.['archimancy.telemetry']))
      .toEqual([
        JSON.stringify(metadata[applicationWorkflowTelemetryMetadata]),
      ]);
    expect(client.runNoWait.mock.calls.map((call) =>
      decodeHatchetWorkflowTransportInput(call[1]).metadata['archimancy.telemetry']))
      .toEqual([
        JSON.stringify(metadata[applicationWorkflowTelemetryMetadata]),
      ]);
    expect(client.runs.cancel).toHaveBeenCalledTimes(2);
    expect(client.runs.cancel).toHaveBeenNthCalledWith(1, { ids: ['run-1'] });
    expect(client.runs.cancel).toHaveBeenNthCalledWith(2, { ids: ['run-1'] });
  });

  it('resolves a fresh provider client for each newly-started operation', async () => {
    const clients = [
      {
        runNoWait: vi.fn(async () => ({ runId: 'first-run' })),
        runs: { get: vi.fn(), cancel: vi.fn() },
      },
      {
        runNoWait: vi.fn(async () => ({ runId: 'second-run' })),
        runs: { get: vi.fn(), cancel: vi.fn() },
      },
    ];
    const factory = vi.fn(() => clients.shift() as never);
    const runtime = createHatchetWorkflowRuntimeFromClientFactory(factory);

    await expect(runtime.start('example.start.v1', {})).resolves.toMatchObject({ id: 'first-run' });
    await expect(runtime.start('example.start.v1', {})).resolves.toMatchObject({ id: 'second-run' });
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('bounds and redacts start, schedule, and signal failures', async () => {
    const secret = 'hatchet-secret-that-must-not-escape';
    const providerFailure = () => Object.assign(new Error(`Bearer ${secret}`), {
      response: { status: 503 },
      config: { headers: { Authorization: `Bearer ${secret}` } },
    });
    const client = {
      runNoWait: vi.fn(async () => { throw providerFailure(); }),
      workflow: vi.fn(() => ({ schedule: vi.fn(async () => { throw providerFailure(); }) })),
      events: { push: vi.fn(async () => { throw providerFailure(); }) },
      runs: { get: vi.fn(), cancel: vi.fn() },
      cron: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
    };
    // typecast: the fake deliberately implements only the provider methods
    // reached by these workflow-runtime operations.
    const runtime = createHatchetWorkflowRuntimeFromClient(client as never);
    const errors = await Promise.all([
      runtime.start('example.start.v1', {}).catch((error: unknown) => error),
      runtime.schedule('example.schedule.v1', {}, new Date('2026-07-21T12:00:00.000Z')).catch((error: unknown) => error),
      runtime.signal('example.signal.v1', 'run-1', 'continue', {}).catch((error: unknown) => error),
    ]);

    for (const error of errors) {
      expect(error).toMatchObject({ name: 'HatchetProviderError', status: 503 });
      const serialized = JSON.stringify(error, Object.getOwnPropertyNames(error as object));
      expect(serialized).not.toContain(secret);
      expect(serialized).not.toContain('Authorization');
    }
  });

  it('redacts synchronous provider throws before a Promise exists', async () => {
    const secret = 'sync-secret-that-must-not-escape';
    const client = {
      runNoWait: vi.fn(() => { throw Object.assign(new Error(secret), { status: 401 }); }),
      workflow: vi.fn(), events: { push: vi.fn() },
      runs: { get: vi.fn(), cancel: vi.fn() },
      cron: { list: vi.fn(), create: vi.fn(), delete: vi.fn() },
    };
    const runtime = createHatchetWorkflowRuntimeFromClient(client as never);
    const error = await runtime.start('example.start.v1', {}).catch((cause: unknown) => cause);
    expect(error).toMatchObject({ name: 'HatchetProviderError', status: 401 });
    expect(JSON.stringify(error, Object.getOwnPropertyNames(error as object))).not.toContain(secret);
  });

  it('loads Hatchet workflow tokens from mounted token files without requiring plaintext HATCHET_CLIENT_TOKEN', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'archimancy-hatchet-token-file-'));
    const tokenFile = join(dir, 'token');
    writeFileSync(tokenFile, 'mounted-token-value\n', 'utf8');
    const saved = {
      HATCHET_CLIENT_TOKEN: process.env.HATCHET_CLIENT_TOKEN,
      ARCHIMANCY_WORKFLOW_TOKEN_FILE: process.env.ARCHIMANCY_WORKFLOW_TOKEN_FILE,
      HATCHET_CLIENT_HOST_PORT: process.env.HATCHET_CLIENT_HOST_PORT,
      HATCHET_CLIENT_API_URL: process.env.HATCHET_CLIENT_API_URL,
      HATCHET_CLIENT_TLS_STRATEGY: process.env.HATCHET_CLIENT_TLS_STRATEGY,
    };
    const initSpy = vi.spyOn(HatchetClient, 'init').mockReturnValue({
      runNoWait: vi.fn(async () => ({ runId: 'run-from-file' })),
      runs: { get: vi.fn(), cancel: vi.fn() },
    } as never);
    try {
      delete process.env.HATCHET_CLIENT_TOKEN;
      process.env.ARCHIMANCY_WORKFLOW_TOKEN_FILE = tokenFile;
      process.env.HATCHET_CLIENT_HOST_PORT = 'hatchet-engine.test.svc:7070';
      process.env.HATCHET_CLIENT_API_URL = 'http://hatchet-api.test.svc:8080';
      process.env.HATCHET_CLIENT_TLS_STRATEGY = 'none';

      const workflowRuntime = createHatchetWorkflowRuntime({ kind: 'hatchet' });
      await expect(workflowRuntime.start('example.workflow.v1', {})).resolves.toMatchObject({ id: 'run-from-file' });
      expect(initSpy).toHaveBeenLastCalledWith({
        token: 'mounted-token-value',
        host_port: 'hatchet-engine.test.svc:7070',
        api_url: 'http://hatchet-api.test.svc:8080',
        tls_config: { tls_strategy: 'none' },
      });

      process.env.HATCHET_CLIENT_TLS_STRATEGY = 'tls';

      await expect(workflowRuntime.start('example.workflow.v1', {})).resolves.toMatchObject({ id: 'run-from-file' });
      expect(initSpy).toHaveBeenLastCalledWith({
        token: 'mounted-token-value',
        host_port: 'hatchet-engine.test.svc:7070',
        api_url: 'http://hatchet-api.test.svc:8080',
      });
    } finally {
      initSpy.mockRestore();
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

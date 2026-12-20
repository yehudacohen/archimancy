// typecast-file-boundary: Provider-adapter controls supply only the real runs.get surface.

import { applicationExecutionContractErrorMessage, createApplicationExecutionContractError,
  isApplicationExecutionContractError } from '@archimancy/archimancy/workflow-runtime';
import { expect, it, vi } from 'vitest';
import { observeHatchetWorkflowRun, waitForHatchetResult } from '../src/workflow-runtime-hatchet-observation.js';

const message = applicationExecutionContractErrorMessage(createApplicationExecutionContractError('COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID'));
const taskMessage = JSON.stringify({ message, stack: 'private-source-path' });

it('fails promptly with the closed code once the parent is authoritatively failed', async () => {
  const get = vi.fn(async () => ({ run: { status: 'FAILED' }, tasks: [{ status: 'FAILED', errorMessage: taskMessage }] }));
  const client = { runs: { get } };
  let failure: unknown;
  try { await waitForHatchetResult(client as never, 'neutral-run', { timeoutMs: 1000, pollIntervalMs: 1 }); }
  catch (cause) { failure = cause; }
  expect(isApplicationExecutionContractError(failure)).toBe(true);
  expect(failure).toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', retryable: false });
  expect(get).toHaveBeenCalledOnce();
  expect(await observeHatchetWorkflowRun(client as never, 'neutral-run', '2026-10-01T00:00:00.000Z'))
    .toMatchObject({ phase: 'Failed', error: { code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID',
      message: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', retryable: false } });
});

it.each(['RUNNING', 'QUEUED'])('allows a %s parent to catch a failed child and then succeed', async status => {
  const pending = { run: { status, errorMessage: taskMessage }, tasks: [{ status: 'FAILED', errorMessage: taskMessage,
    children: [{ status: 'FAILED', errorMessage: taskMessage }] }] };
  const get = vi.fn().mockResolvedValueOnce(pending)
    .mockResolvedValue({ run: { status: 'COMPLETED', output: { caughtChild: true } } });
  await expect(waitForHatchetResult({ runs: { get } } as never, 'neutral-run', { timeoutMs: 1000, pollIntervalMs: 1 }))
    .resolves.toEqual({ caughtChild: true });
  expect(get).toHaveBeenCalledTimes(2);
  const client = { runs: { get: vi.fn(async () => pending) } };
  expect(await observeHatchetWorkflowRun(client as never, 'neutral-run', '2026-10-01T00:00:00.000Z'))
    .not.toHaveProperty('error');
});

it('keeps an uncaught root contract failure named only after its failed acknowledgement', async () => {
  const get = vi.fn().mockResolvedValueOnce({ run: { status: 'RUNNING' }, tasks: [{ status: 'FAILED', errorMessage: taskMessage }] })
    .mockResolvedValue({ run: { status: 'FAILED', errorMessage: taskMessage } });
  await expect(waitForHatchetResult({ runs: { get } } as never, 'neutral-run', { timeoutMs: 1000, pollIntervalMs: 1 }))
    .rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', retryable: false });
  expect(get).toHaveBeenCalledTimes(2);
});

it('keeps transient durable-listener recovery unchanged even with an earlier failed-task code', async () => {
  const get = vi.fn().mockResolvedValueOnce({ run: { status: 'FAILED', errorMessage: 'DurableListener stopped' },
    tasks: [{ status: 'FAILED', errorMessage: taskMessage }] })
    .mockResolvedValue({ run: { status: 'COMPLETED', output: { recovered: true } } });
  await expect(waitForHatchetResult({ runs: { get } } as never, 'neutral-run', { timeoutMs: 1000, pollIntervalMs: 1 }))
    .resolves.toEqual({ recovered: true });
  expect(get).toHaveBeenCalledTimes(2);
});

it('ignores old event logs and ordinary/unknown message errors while a run can still finish', async () => {
  const get = vi.fn().mockResolvedValueOnce({ run: { status: 'RUNNING', errorMessage: 'DurableListener stopped' },
    taskEvents: [{ errorMessage: taskMessage }], tasks: [{ status: 'FAILED', errorMessage: 'archimancy-command-participant-query-limit-invalid: private' }] })
    .mockResolvedValue({ run: { status: 'COMPLETED', output: { complete: true } } });
  await expect(waitForHatchetResult({ runs: { get } } as never, 'neutral-run', { timeoutMs: 1000, pollIntervalMs: 1 }))
    .resolves.toEqual({ complete: true });
  expect(get).toHaveBeenCalledTimes(2);
});

it('never overrides completed/cancelled runs or completed task summaries using stale refusal text', async () => {
  const completed = { runs: { get: vi.fn(async () => ({ run: { status: 'COMPLETED', output: { complete: true }, errorMessage: taskMessage },
    tasks: [{ status: 'FAILED', errorMessage: taskMessage }] })) } };
  await expect(waitForHatchetResult(completed as never, 'neutral-run')).resolves.toEqual({ complete: true });
  const cancelled = { runs: { get: vi.fn(async () => ({ run: { status: 'CANCELLED' }, tasks: [{ status: 'FAILED', errorMessage: taskMessage }] })) } };
  await expect(waitForHatchetResult(cancelled as never, 'neutral-run')).rejects.toMatchObject({ failure: 'cancelled' });
  const stale = { runs: { get: vi.fn(async () => ({ run: { status: 'RUNNING' }, tasks: [{ status: 'COMPLETED', errorMessage: taskMessage }] })) } };
  expect(await observeHatchetWorkflowRun(stale as never, 'neutral-run', '2026-10-01T00:00:00.000Z'))
    .not.toHaveProperty('error');
});

it('refuses getter and oversized lookalikes without reading their private values', async () => {
  const read = vi.fn(() => taskMessage);
  const task = Object.defineProperty({ status: 'FAILED' }, 'errorMessage', { get: read });
  const client = { runs: { get: vi.fn(async () => ({ run: { status: 'RUNNING' }, tasks: [task] })) } };
  expect(await observeHatchetWorkflowRun(client as never, 'neutral-run', '2026-10-01T00:00:00.000Z')).not.toHaveProperty('error');
  expect(read).not.toHaveBeenCalled();
});

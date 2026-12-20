// typecast-file-boundary: SDK-shaped controlled clients expose only runs.get so strict retained observation tests fail if other provider operations are invoked.
import { expect, it, vi } from 'vitest';
import { observeHatchetWorkflowRun } from '../src/workflow-runtime-hatchet-observation.js';

it('requires actual retained object output for strict successful observation', async () => {
  for (const output of [undefined, null, 'lost', [], 42]) {
    const get = vi.fn(async () => ({ run: { status: 'COMPLETED', output } }));
    await expect(observeHatchetWorkflowRun({ runs: { get } } as never, 'original',
      '2026-09-06T00:00:00Z', { requireCompletedResult: true }))
      .rejects.toMatchObject({ failure: 'providerUnavailable' });
    expect(get).toHaveBeenCalledExactlyOnceWith('original');
  }
  for (const output of [{}, { prepared: 'original-private-value' }]) {
    const get = vi.fn(async () => ({ run: { status: 'COMPLETED', output } }));
    await expect(observeHatchetWorkflowRun({ runs: { get } } as never, 'original',
      '2026-09-06T00:00:00Z', { requireCompletedResult: true }))
      .resolves.toMatchObject({ phase: 'Succeeded', result: output });
    expect(get).toHaveBeenCalledExactlyOnceWith('original');
  }
});

it('does not expose outputs from failed or unfinished runs or wait for them to finish', async () => {
  for (const status of ['PENDING', 'RUNNING', 'FAILED', 'CANCELLED', 'TIMED_OUT']) {
    const get = vi.fn(async () => ({ run: { status, output: { secret: 'partial-result' } } }));
    const observed = await observeHatchetWorkflowRun({ runs: { get } } as never, 'original',
      '2026-09-06T00:00:00Z', { requireCompletedResult: true });
    expect(observed.phase).not.toBe('Succeeded');
    expect(observed).not.toHaveProperty('result');
    expect(get).toHaveBeenCalledExactlyOnceWith('original');
  }
});

it('keeps missing provider records unavailable without another dispatch or polling', async () => {
  const get = vi.fn(async () => { throw Object.assign(new Error('private'), { status: 404 }); });
  await expect(observeHatchetWorkflowRun({ runs: { get } } as never, 'original',
    '2026-09-06T00:00:00Z', { requireCompletedResult: true }))
    .rejects.toMatchObject({ failure: 'providerUnavailable' });
  expect(get).toHaveBeenCalledExactlyOnceWith('original');
});

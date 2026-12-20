import { createDeterministicApplicationSagaRuntime, installApplicationSagaRuntimeResolver } from '@archimancy/archimancy';
import { afterEach, expect, it, vi } from 'vitest';
import { issueCredit } from './application.js';

afterEach(() => vi.unstubAllGlobals());

it('voids the hold when the capture is refused', async () => {
  // An in-memory Saga runtime: it records each step and runs compensation, with no engine.
  const runtime = createDeterministicApplicationSagaRuntime();
  const restore = installApplicationSagaRuntimeResolver(() => runtime);
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path === '/holds') return Response.json({ id: 'hold-1' });
    if (path === '/holds/hold-1/capture') return new Response('card closed', { status: 409 });
    return Response.json({ id: 'void-1' });
  });
  try {
    await expect(issueCredit({ ticketId: 't-1', customerId: 'c-1', amountCents: 2_500 }))
      .rejects.toMatchObject({ code: 'SAGA_COMPENSATED' });
    expect(calls).toEqual(['/holds', '/holds/hold-1/capture', '/holds/hold-1/void']);
    expect(runtime.inspect('tickets.issue-credit.v1:t-1')?.outcome).toBe('compensated');
  } finally {
    restore();
  }
});

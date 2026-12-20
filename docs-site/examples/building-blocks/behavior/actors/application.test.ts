import { createDeterministicApplicationActorRuntime, installApplicationActorRuntimeResolver } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { TicketThread } from './application.js';

it('lets exactly one agent claim a ticket, even when two claim at once', async () => {
  // An in-memory actor runtime with the same turn rules as the real providers.
  const runtime = createDeterministicApplicationActorRuntime();
  const restore = installApplicationActorRuntimeResolver(() => runtime);
  try {
    const [first, second] = await Promise.all([
      TicketThread.claim('t-1', { agentId: 'ana' }, { idempotencyKey: 'claim-ana' }),
      TicketThread.claim('t-1', { agentId: 'ben' }, { idempotencyKey: 'claim-ben' }),
    ]);
    expect(first).toEqual({ claimedBy: 'ana' });
    expect(second).toEqual({ claimedBy: 'ana' });
    expect(runtime.inspect('ticket-thread.v1', 't-1')?.state).toEqual({ claimedBy: 'ana', waitingMessages: 0 });
  } finally {
    restore();
  }
});

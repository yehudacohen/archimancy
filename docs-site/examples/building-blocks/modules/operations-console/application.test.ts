import { expect, it } from 'vitest';
import { operatorSurface } from './application.js';

it('lets an observer read and keeps commands for operators', async () => {
  const forwarded: string[] = [];
  const bridge = operatorSurface.bindConsoleBridge({
    // In production the receiver is the internal gateway; here it records what the bridge forwards.
    receiver: { handle: request => { forwarded.push(new URL(request.url).pathname); return Response.json({ ok: true }); } },
    resolveSession: () => ({ id: 'ana', roles: ['application-observer'] }),
  });
  const [read] = operatorSurface.readOperationIds;
  const [command] = operatorSurface.commandOperationIds;
  const origin = 'https://support.example.com/operator/console';

  const allowed = await bridge.handle(new Request(`${origin}/reads/${encodeURIComponent(read ?? '')}`));
  expect(allowed.status).toBe(200);

  const refused = await bridge.handle(new Request(`${origin}/commands/${encodeURIComponent(command ?? '')}`, {
    method: 'POST', headers: { 'x-archimancy-csrf': '1' }, body: '{}',
  }));
  expect(refused.status).toBe(403);
  expect(forwarded).toHaveLength(1);
});

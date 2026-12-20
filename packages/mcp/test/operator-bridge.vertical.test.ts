import { describe, expect, it } from 'vitest';
import {
  bindOperatorConsoleBridge,
  type OperatorConsoleSessionPrincipal,
  type OperatorMcpSurfaceDescriptor,
} from '../src/index.js';

const surface: OperatorMcpSurfaceDescriptor = {
  gatewayName: 'admin-operations',
  gatewayId: 'gateway.admin-operations',
  consoleBasePath: '/__archimancy/admin/v1',
  operatorRole: 'application-operator',
  observerRole: 'application-observer',
  readOperationIds: ['archimancy://queries/operationsSnapshot'],
  commandOperationIds: ['archimancy://models/Incident/operations/resolve'],
  readOnlyMcpPath: '/__archimancy/mcp/admin-read',
  approvalGatedMcpPath: '/__archimancy/mcp/admin-mutate',
};

describe('@archimancy/mcp bindOperatorConsoleBridge', () => {
  it('enforces session, role, CSRF, and allowlist boundaries while forwarding to the single owning gateway', async () => {
    const forwarded: Array<{ readonly path: string; readonly bridge: string | null; readonly principal: string | null }> = [];
    let activePrincipal: OperatorConsoleSessionPrincipal | null = null;

    const bridge = bindOperatorConsoleBridge(surface, {
      receiver: {
        async handle(request) {
          forwarded.push({
            path: new URL(request.url).pathname,
            bridge: request.headers.get('x-archimancy-operator-bridge'),
            principal: request.headers.get('x-archimancy-operator-principal'),
          });
          return Response.json({ ok: true, forwardedTo: 'gateway.admin-operations' });
        },
      },
      resolveSession: () => activePrincipal,
    });

    const readUrl = `http://127.0.0.1:3000/__archimancy/admin/v1/reads/${encodeURIComponent('archimancy://queries/operationsSnapshot')}`;
    const cmdUrl = `http://127.0.0.1:3000/__archimancy/admin/v1/commands/${encodeURIComponent('archimancy://models/Incident/operations/resolve')}`;
    const unknownUrl = `http://127.0.0.1:3000/__archimancy/admin/v1/reads/${encodeURIComponent('archimancy://queries/secretInternal')}`;

    expect(bridge.matches(new Request(readUrl))).toBe(true);
    expect(bridge.matches(new Request('http://127.0.0.1:3000/public/home'))).toBe(false);

    // 1. Unexposed operation -> 404 (never an open proxy).
    expect((await bridge.handle(new Request(unknownUrl))).status).toBe(404);

    // 2. Unauthenticated -> 401.
    expect((await bridge.handle(new Request(readUrl))).status).toBe(401);

    // 3. Regular user without observer/operator role -> 403.
    activePrincipal = { id: 'user-regular', roles: ['member'] };
    expect((await bridge.handle(new Request(readUrl))).status).toBe(403);

    // 4. Observer can read -> 200, but cannot run command -> 403.
    activePrincipal = { id: 'obs-1', roles: ['application-observer'] };
    const obsRead = await bridge.handle(new Request(readUrl));
    expect(obsRead.status).toBe(200);
    expect(await obsRead.json()).toEqual({ ok: true, forwardedTo: 'gateway.admin-operations' });

    const obsCmd = await bridge.handle(new Request(cmdUrl, {
      method: 'POST',
      headers: { 'x-archimancy-csrf': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'inc-1' }),
    }));
    expect(obsCmd.status).toBe(403);

    // 5. Operator command missing CSRF -> 403; with CSRF -> 200 routed to gateway.admin-operations.
    activePrincipal = { id: 'ops-1', roles: ['application-operator'] };
    const noCsrf = await bridge.handle(new Request(cmdUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'inc-1' }),
    }));
    expect(noCsrf.status).toBe(403);

    const okCmd = await bridge.handle(new Request(cmdUrl, {
      method: 'POST',
      headers: { 'x-archimancy-csrf': '1', 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'inc-1' }),
    }));
    expect(okCmd.status).toBe(200);
    expect(forwarded).toHaveLength(2);
    expect(forwarded[0]).toMatchObject({ bridge: 'gateway.admin-operations', principal: 'obs-1' });
    expect(forwarded[1]).toMatchObject({ bridge: 'gateway.admin-operations', principal: 'ops-1' });
  });
});

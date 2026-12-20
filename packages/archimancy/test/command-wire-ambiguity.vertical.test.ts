import { createApplicationCommandGateway, createApplicationQueryGateway,
  createApplicationQueryGatewayHttpHandler, createApplicationStreamSubscriptionGateway } from '@archimancy/archimancy';
import { expect, it, vi } from 'vitest';
import { testApplicationAdmission } from '../../../test-support/application-principal.js';

function gatewayFixture() {
  const admission = testApplicationAdmission('wire-fixture');
  const authenticate = vi.fn(async () => admission), authorize = vi.fn(async () => true);
  const key = vi.fn((input: object) => {
    // Positive controls deliberately stop at the business-key boundary, before
    // SQL/client creation or publishing. This is not a successful command.
    void input; throw new Error('INERT_STOP_BEFORE_DATABASE');
  });
  const publish = vi.fn(async () => { throw new Error('No publication authority'); });
  const gateway = createApplicationCommandGateway({
    commands: [{ id: 'fixture-command', bindingId: 'fixture-binding', model: 'Fixture',
      inputSchema: { type: 'object' }, databaseUrl: 'postgres://unused', key }],
    authenticate, authorize, cursorSecret: 'wire-fixture-secret-at-least-thirty-two-characters',
    eventLogPublisher: { publish, async drain() {} },
  });
  return { gateway, authenticate, authorize, key, publish };
}

it.each([
  '{"input":{"value":"first","value":"second"},"commandId":"fixture-id","idempotencyKey":"fixture-key"}',
  String.raw`{"input":{"value":"first","val\u0075e":"second"},"commandId":"fixture-id","idempotencyKey":"fixture-key"}`,
  '{"input":{"nested":[{"value":"first","value":"second"}]},"commandId":"fixture-id","idempotencyKey":"fixture-key"}',
  String.raw`{"input":{},"commandId":"first","command\u0049d":"second","idempotencyKey":"fixture-key"}`,
])('public command gateway rejects ambiguous wire input before callbacks: %s', async body => {
  const { gateway, authenticate, authorize, key, publish } = gatewayFixture();
  try {
    const response = await gateway.handle(new Request('https://gateway.test/commands/fixture-command/submit', { method: 'POST', body }));
    expect(response?.status).toBe(400);
    expect(await response?.json()).toEqual({ error: 'invalid_json' });
    expect(authenticate).not.toHaveBeenCalled(); expect(authorize).not.toHaveBeenCalled();
    expect(key).not.toHaveBeenCalled(); expect(publish).not.toHaveBeenCalled();
  } finally { await gateway.close(); }
});

it('unique-name input retains the original public path to its typed business key', async () => {
  const { gateway, authenticate, key, publish } = gatewayFixture();
  try {
    const input = { left: { value: 'first' }, right: { value: 'second' }, text: '"value":1,"value":2' };
    const response = await gateway.handle(new Request('https://gateway.test/commands/fixture-command/submit', {
      method: 'POST', body: JSON.stringify({ input, commandId: 'fixture-id', idempotencyKey: 'fixture-key' }),
    }));
    expect(response?.status).toBe(500); // deliberate key sentinel, not provider failure
    expect(authenticate).toHaveBeenCalledOnce(); expect(key).toHaveBeenCalledOnce();
    expect(key.mock.calls[0]?.[0]).toEqual(input); expect(publish).not.toHaveBeenCalled();
  } finally { await gateway.close(); }
});

it.each(['snapshot', 'subscribe', 'multiplex', 'get'])('query %s rejects duplicate wire names before gateway dispatch', async operation => {
  const authenticate = vi.fn(async () => undefined), context = vi.fn(() => { throw new Error('No database authority'); });
  const gateway = createApplicationQueryGateway<Request>({ queries: [], authenticate, context,
    cursorSecret: 'wire-query-fixture-secret-at-least-thirty-two-characters' });
  const snapshot = vi.spyOn(gateway, 'snapshot'), subscribe = vi.spyOn(gateway, 'subscribe');
  const handle = createApplicationQueryGatewayHttpHandler(gateway, { getRoutes: [{ path: '/fixture', query: 'fixture' }] });
  const body = '{"input":{"value":1,"value":2}}';
  const request = operation === 'get'
    ? new Request(`https://gateway.test/fixture?${new URLSearchParams({ input: '{"value":1,"value":2}' })}`)
    : new Request(`https://gateway.test/queries/${operation === 'multiplex' ? 'multiplex' : `fixture/${operation}`}`, { method: 'POST', body });
  const response = await handle(request);
  expect(response.status).toBe(400); expect(await response.json()).toEqual({ error: 'invalid_json' });
  expect(snapshot).not.toHaveBeenCalled(); expect(subscribe).not.toHaveBeenCalled();
  expect(authenticate).not.toHaveBeenCalled(); expect(context).not.toHaveBeenCalled();
});

it.each(['replay', 'subscribe'])('stream %s rejects duplicate wire names before authentication', async operation => {
  const authenticate = vi.fn(async () => { throw new Error('Must not authenticate ambiguous input'); });
  const gateway = createApplicationStreamSubscriptionGateway({ subscriptions: [], authenticate,
    cursorSecret: 'wire-stream-fixture-secret-at-least-thirty-two-characters' });
  const response = await gateway.handle(new Request(`https://gateway.test/streams/fixture/${operation}`, {
    method: 'POST', body: '{"input":{"value":1,"value":2}}',
  }));
  expect(response?.status).toBe(400); expect(await response?.json()).toEqual({ error: 'invalid_json' });
  expect(authenticate).not.toHaveBeenCalled();
});

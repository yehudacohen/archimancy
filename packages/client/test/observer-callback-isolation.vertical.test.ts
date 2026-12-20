// typecast-file-boundary: The tests intentionally exercise JavaScript callback
// return values outside the TypeScript void callback contract.
import { describe, expect, it } from 'vitest';
import { createApplicationActorClient, type ApplicationActorClientWebSocket } from '../src/actors.js';
import { ApplicationCommandClient } from '../src/command-store.js';
import { createHttpApplicationQueryTransport } from '../src/http-transport.js';
import type { ApplicationQueryEvent, ApplicationQuerySnapshot, ApplicationQueryTransport } from '../src/protocol.js';
import { ApplicationQueryClient, queryInputKey } from '../src/store.js';

type CallbackFailure = { readonly label: string; readonly value: unknown };

function callbackFailures(): CallbackFailure[] {
  const hostile = new Proxy({}, { getPrototypeOf() { throw new Error('hostile callback trap'); } });
  const revoked = Proxy.revocable({}, {});
  revoked.revoke();
  return [
    { label: 'native Error', value: new Error('observer') },
    { label: 'arbitrary primitive', value: Symbol('observer') },
    { label: 'arbitrary object', value: { observer: true } },
    { label: 'hostile proxy', value: hostile },
    { label: 'revoked proxy', value: revoked.proxy },
  ];
}

function callbackFailure(mode: 'throw' | 'reject', value: unknown): never | Promise<never> {
  if (mode === 'throw') throw value;
  return Promise.reject(value);
}

async function captureUnhandled(task: () => Promise<void>): Promise<readonly unknown[]> {
  const unhandled: unknown[] = [];
  const listener = (reason: unknown) => unhandled.push(reason);
  process.on('unhandledRejection', listener);
  try {
    await task();
    await settle();
    return unhandled;
  } finally {
    process.off('unhandledRejection', listener);
  }
}

function queryEvent(subscriptionId: string): string {
  return `data: ${JSON.stringify({
    protocol: 'archimancy.query-multiplex/v1alpha1',
    kind: 'event',
    subscriptionId,
    event: {
      kind: 'invalidate',
      protocol: 'archimancy.query/v1alpha1',
      id: 'cards.v1:1',
      sequence: 1,
      query: 'cards.v1',
      cursor: 'cursor-2',
      models: ['Card'],
    },
  })}\n\n`;
}

describe('public observer callback isolation', () => {
  for (const mode of ['throw', 'reject'] as const) {
    for (const failure of callbackFailures()) {
      it(`contains ${mode} from HTTP onEvent (${failure.label})`, async () => {
        let calls = 0;
        let errors = 0;
        const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
          const body = JSON.parse(String(init?.body)) as { readonly subscriptions: readonly { readonly id: string }[] };
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(new TextEncoder().encode(queryEvent(body.subscriptions[0]?.id ?? 'missing')));
            },
          }), { status: 200 });
        };
        const transport = createHttpApplicationQueryTransport({ fetch: fetch as unknown as typeof globalThis.fetch });
        const controller = new AbortController();
        const unhandled = await captureUnhandled(async () => {
          transport.subscribe('cards.v1', {}, 'cursor-1', {
            signal: controller.signal,
            onEvent: () => { calls += 1; return callbackFailure(mode, failure.value); },
            onError: () => { errors += 1; },
          });
          await waitFor(() => calls === 1);
          controller.abort();
        });
        expect(calls).toBe(1);
        expect(errors).toBe(0);
        expect(unhandled).toEqual([]);
      });

      it(`contains ${mode} from HTTP onError (${failure.label})`, async () => {
        let calls = 0;
        const fetch = async () => new Response(new ReadableStream({
          start(controller) { controller.error(new Error('reader')); },
        }), { status: 200 });
        const transport = createHttpApplicationQueryTransport({ fetch: fetch as unknown as typeof globalThis.fetch });
        const controller = new AbortController();
        const unhandled = await captureUnhandled(async () => {
          transport.subscribe('cards.v1', {}, 'cursor-1', {
            signal: controller.signal,
            onEvent: () => undefined,
            onError: () => { calls += 1; return callbackFailure(mode, failure.value); },
          });
          await waitFor(() => calls === 1);
          controller.abort();
        });
        expect(calls).toBe(1);
        expect(unhandled).toEqual([]);
      });

      it(`contains ${mode} from query-store listener (${failure.label})`, async () => {
        const transport: ApplicationQueryTransport = {
          async snapshot<TInput, TValue>(query: string, input: TInput): Promise<ApplicationQuerySnapshot<TValue>> {
            return { kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query, inputKey: queryInputKey(input), value: [] as TValue, cursor: 'cursor-1', capability: 'resumableInvalidation', generatedAt: '2026-07-15T00:00:00.000Z' };
          },
          subscribe<TInput>(_query: string, _input: TInput, _cursor: string, _options: { signal: AbortSignal; onEvent: (event: ApplicationQueryEvent) => void; onError: (error: Error) => void }): void {},
        };
        const client = new ApplicationQueryClient(transport);
        const store = client.query('cards.v1', {});
        let calls = 0;
        const unhandled = await captureUnhandled(async () => {
          const unsubscribe = store.subscribe(() => { calls += 1; return callbackFailure(mode, failure.value); });
          await waitFor(() => store.getSnapshot().phase === 'ready');
          unsubscribe();
        });
        expect(calls).toBeGreaterThan(0);
        expect(store.getSnapshot().phase).toBe('ready');
        expect(unhandled).toEqual([]);
      });
    }
  }
});

class TestSocket implements ApplicationActorClientWebSocket {
  readyState = 0;
  readonly listeners = new Map<string, Set<(event: unknown) => void>>();
  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: unknown) => void): void {
    const listeners = this.listeners.get(type) ?? new Set();
    listeners.add(listener);
    this.listeners.set(type, listeners);
  }
  removeEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }
  send(_value: string): void {}
  close(): void { this.emit('close', {}); }
  emit(type: string, event: unknown): void { for (const listener of this.listeners.get(type) ?? []) listener(event); }
}

describe('actor broadcast observer isolation', () => {
  const contract = {
    id: 'workspace.v1',
    members: [
      { name: 'connect', kind: 'connection' },
      { name: 'disconnect', kind: 'disconnection' },
      { name: 'updated', kind: 'broadcast' },
    ],
  } as const;

  for (const mode of ['throw', 'reject'] as const) {
    for (const failure of callbackFailures()) {
      it(`contains ${mode} from broadcast listener (${failure.label})`, async () => {
        const socket = new TestSocket();
        const client = createApplicationActorClient(contract, {
          baseUrl: 'https://app.example.test',
          fetch: (async () => Response.json({ connectionId: 'connection-1', url: 'wss://app.example.test/connection' }, { status: 201 })) as unknown as typeof fetch,
          createWebSocket() { queueMicrotask(() => { socket.readyState = 1; socket.emit('open', {}); }); return socket; },
        }) as { connect(key: string, input: object, options: object): Promise<Record<string, unknown>> };
        const unhandled = await captureUnhandled(async () => {
          const connection = await client.connect('one', {}, { disconnect: { member: 'disconnect', input: {} } }) as {
            readonly on: { readonly updated: (listener: (value: unknown, receipt: unknown) => void) => () => void };
            close(): Promise<void>;
          };
          let calls = 0;
          connection.on.updated(() => { calls += 1; return callbackFailure(mode, failure.value); });
          socket.emit('message', { data: JSON.stringify({ type: 'broadcast', member: 'updated', value: {}, receipt: {} }) });
          await settle();
          expect(calls).toBe(1);
          const closing = connection.close();
          socket.emit('close', {});
          await closing;
        });
        expect(unhandled).toEqual([]);
      });
    }
  }
});

describe('command external-store observer isolation', () => {
  for (const mode of ['throw', 'reject'] as const) {
    for (const failure of callbackFailures()) {
      it(`contains ${mode} from command listener (${failure.label})`, async () => {
        const client = new ApplicationCommandClient({
          async submit(command, _input, options) {
            return { protocol: 'archimancy.command/v1alpha1', command, commandId: options.commandId, correlationId: options.commandId, transport: 'acknowledged', durableResult: 'pending', progressCursor: 'cursor-1', workflow: 'notStarted', reconciliation: 'notObserved' };
          },
          async progress(command) {
            return { protocol: 'archimancy.command/v1alpha1', command, commandId: 'command-1', correlationId: 'command-1', transport: 'acknowledged', durableResult: 'succeeded', output: {}, workflow: 'notStarted', reconciliation: 'notObserved' };
          },
        }, { id: () => 'command-1', poll: { initialMs: 10, maxMs: 10 } });
        const handle = await client.submit('cards.rename.v1', {});
        let calls = 0;
        const unhandled = await captureUnhandled(async () => {
          const unsubscribe = handle.subscribe(() => { calls += 1; return callbackFailure(mode, failure.value); });
          await handle.refresh();
          unsubscribe();
        });
        expect(calls).toBe(1);
        expect(handle.getSnapshot().phase).toBe('succeeded');
        expect(unhandled).toEqual([]);
        handle.dispose();
      });
    }
  }
});

async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error('Timed out waiting for observer lifecycle.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

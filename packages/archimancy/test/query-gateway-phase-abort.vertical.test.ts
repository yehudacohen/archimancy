// typecast-file-boundary: minimal in-memory query gateway fixture stubs for abort phase diagnostic verification.
import { describe, expect, it, vi } from 'vitest';
import { createApplicationQueryGateway } from '../src/query-gateway.js';

function createFixtureGateway(handlers: {
  readonly authenticate: () => Promise<{
    readonly principal: {
      readonly id: string;
      readonly identity: { readonly id: string; readonly kind: 'human'; readonly issuer: string; readonly subject: string };
      readonly kind: 'human';
      readonly authenticationMethod: string;
      readonly audience: readonly string[];
      readonly trustedContextDigest: string;
      readonly catalogRevision: string;
      readonly authorityRevision: string;
      readonly admittedAt: string;
      readonly expiresAt: string;
    };
    readonly admittedContext: { readonly values: Readonly<Record<string, never>>; readonly digestSecret: string };
  }>;
  readonly authorizeOperation: () => Promise<never>;
}) {
  return createApplicationQueryGateway({
    cursorSecret: 'neutral-cursor-secret-32-bytes!!',
    subscriptionLimiter: { acquire: () => true, release: () => undefined },
    authenticate: handlers.authenticate,
    authorizeOperation: handlers.authorizeOperation,
    context: () => ({
      snapshot: async () => ({ value: { ok: true }, sequence: 1 }),
    }) as never,
    queries: [
      {
        id: 'neutral.phaseAbort.v1',
        input: { validate: (v: unknown) => ({ ok: true as const, value: v }) },
        output: { validate: (v: unknown) => ({ ok: true as const, value: v }) },
        trustedContext: [],
        reads: [],
        budgets: { timeoutMs: 5_000, maxRows: 10, maxResultBytes: 10_000 },
        subscriptionBehavior: 'unsupported',
        database: { name: 'primary' },
        authorize: async () => true,
        run: async () => ({ ok: true }),
      } as never,
    ],
  });
}

const sampleIdentity = {
  principal: {
    id: 'principal:user-1',
    identity: { id: 'identity:user-1', kind: 'human' as const, issuer: 'https://issuer.test', subject: 'user-1' },
    kind: 'human' as const,
    authenticationMethod: 'bearer',
    audience: ['neutral-gw'],
    trustedContextDigest: 'sha256:ctx',
    catalogRevision: 'r1',
    authorityRevision: '1',
    admittedAt: '2026-01-01T00:00:00.000Z',
    expiresAt: '2099-01-01T00:00:00.000Z',
  },
  admittedContext: { values: {}, digestSecret: 'neutral-context-secret-32-bytes!' },
};

describe('query gateway abort phase diagnostics', () => {
  it('emits structured phase diagnostic naming admitPrincipal when client aborts during admission', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const controller = new AbortController();
      const gateway = createFixtureGateway({
        authenticate: () => new Promise<never>(() => {
          setTimeout(() => controller.abort(new DOMException('client timeout', 'AbortError')), 20);
        }),
        authorizeOperation: async () => { throw new Error('must not reach authorize'); },
      });
      const request = new Request('http://localhost/query', { method: 'POST', signal: controller.signal });
      const pending = gateway.snapshot(request, 'neutral.phaseAbort.v1', {});
      await new Promise((resolve) => setTimeout(resolve, 60));

      const payloads = warnSpy.mock.calls.map(([arg]) => JSON.parse(String(arg)) as Record<string, unknown>);
      expect(payloads).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-aborted',
        query: 'neutral.phaseAbort.v1',
        phase: 'admitPrincipal',
        elapsedMs: expect.any(Number),
      }));
      // Prevent dangling rejection if the mock promise ever settled.
      void pending.catch(() => undefined);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('emits structured phase diagnostic naming authorize when client aborts during authorization', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const controller = new AbortController();
      const gateway = createFixtureGateway({
        authenticate: async () => sampleIdentity,
        authorizeOperation: () => new Promise(() => {
          setTimeout(() => controller.abort(new DOMException('client timeout', 'AbortError')), 20);
        }),
      });
      const request = new Request('http://localhost/query', { method: 'POST', signal: controller.signal });
      const pending = gateway.snapshot(request, 'neutral.phaseAbort.v1', {});
      await new Promise((resolve) => setTimeout(resolve, 60));

      const payloads = warnSpy.mock.calls.map(([arg]) => JSON.parse(String(arg)) as Record<string, unknown>);
      expect(payloads).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-aborted',
        query: 'neutral.phaseAbort.v1',
        phase: 'authorize',
        elapsedMs: expect.any(Number),
      }));
      void pending.catch(() => undefined);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('rejects immediately without calling authenticate when Request signal is already aborted', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const authenticate = vi.fn(async () => sampleIdentity);
    try {
      const controller = new AbortController();
      controller.abort(new DOMException('already aborted', 'AbortError'));
      const gateway = createFixtureGateway({
        authenticate,
        authorizeOperation: async () => { throw new Error('must not reach authorize'); },
      });
      const request = new Request('http://localhost/query', { method: 'POST', signal: controller.signal });
      await expect(gateway.snapshot(request, 'neutral.phaseAbort.v1', {})).rejects.toMatchObject({ name: 'AbortError' });
      expect(authenticate).not.toHaveBeenCalled();
      const payloads = warnSpy.mock.calls.map(([arg]) => JSON.parse(String(arg)) as Record<string, unknown>);
      expect(payloads).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-aborted',
        query: 'neutral.phaseAbort.v1',
        operation: 'snapshot',
        phase: 'admitPrincipal',
        elapsedMs: expect.any(Number),
      }));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('emits archimancy-query-phase-slow when a phase completes at or above 1000ms without abort', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let fakeNow = 100;
    const nowSpy = vi.spyOn(performance, 'now').mockImplementation(() => fakeNow);
    try {
      const gateway = createFixtureGateway({
        authenticate: async () => {
          fakeNow += 1_250;
          return sampleIdentity;
        },
        authorizeOperation: async () => {
          throw new Error('stop after admit');
        },
      });
      const request = new Request('http://localhost/query', { method: 'POST' });
      await expect(gateway.snapshot(request, 'neutral.phaseAbort.v1', {})).rejects.toThrow('stop after admit');
      const payloads = warnSpy.mock.calls.map(([arg]) => JSON.parse(String(arg)) as Record<string, unknown>);
      expect(payloads).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-slow',
        query: 'neutral.phaseAbort.v1',
        operation: 'snapshot',
        phase: 'admitPrincipal',
        elapsedMs: 1_250,
      }));
    } finally {
      nowSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('emits structured phase diagnostic with operation subscribe when client aborts during subscription admission', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const controller = new AbortController();
      const gateway = createApplicationQueryGateway({
        cursorSecret: 'neutral-cursor-secret-32-bytes!!',
        subscriptionLimiter: { acquire: () => true, release: () => undefined },
        authenticate: () => new Promise<never>(() => {
          setTimeout(() => controller.abort(new DOMException('client timeout', 'AbortError')), 20);
        }),
        authorizeOperation: async () => { throw new Error('must not reach authorize'); },
        context: () => ({
          snapshot: async () => ({ value: { ok: true }, sequence: 1 }),
        }) as never,
        queries: [
          {
            id: 'neutral.phaseAbortSub.v1',
            input: { validate: (v: unknown) => ({ ok: true as const, value: v }) },
            output: { validate: (v: unknown) => ({ ok: true as const, value: v }) },
            trustedContext: [],
            reads: [],
            budgets: { timeoutMs: 5_000, maxRows: 10, maxResultBytes: 10_000 },
            subscriptionBehavior: 'resumable',
            database: { name: 'primary' },
            authorize: async () => true,
            run: async () => ({ ok: true }),
          } as never,
        ],
      });
      const request = new Request('http://localhost/query', { method: 'POST' });
      const iter = gateway.subscribe(request, 'neutral.phaseAbortSub.v1', {}, 'dummy-cursor', { signal: controller.signal })[Symbol.asyncIterator]();
      const pending = iter.next();
      await new Promise((resolve) => setTimeout(resolve, 60));

      const payloads = warnSpy.mock.calls.map(([arg]) => JSON.parse(String(arg)) as Record<string, unknown>);
      expect(payloads).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-aborted',
        query: 'neutral.phaseAbortSub.v1',
        operation: 'subscribe',
        phase: 'admitPrincipal',
        elapsedMs: expect.any(Number),
      }));
      void pending.catch(() => undefined);
    } finally {
      warnSpy.mockRestore();
    }
  });
});

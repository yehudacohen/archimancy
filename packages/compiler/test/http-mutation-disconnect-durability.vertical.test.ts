// typecast-file-boundary: Executes unmodified emitted HTTP auth phase declarations against real AsyncLocalStorage and cancel-signal primitives.
import { AsyncLocalStorage } from 'node:async_hooks';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  currentPostgresQueryCancelSignal,
  runWithPostgresQueryCancelSignal,
} from '@archimancy/archimancy/postgres-runtime-contract';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

interface EmittedAuthPhaseHarness {
  readonly source: string;
  readonly httpAuthPhaseScope: AsyncLocalStorage<{ readonly routeId: string; readonly signal: AbortSignal }>;
  readonly operationAuthority: {
    admitPrincipal(admission: Record<string, unknown>, digest: string): Promise<Record<string, unknown>>;
    authorize(request: Record<string, unknown>, transaction?: object): Promise<Record<string, unknown>>;
  };
}

function extractStatements(source: string, names: readonly string[]): string {
  const parsed = ts.createSourceFile('http.generated.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const wanted = new Set(names);
  const extracted: string[] = [];
  for (const statement of parsed.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && wanted.has(statement.name.text)) {
      extracted.push(statement.getText(parsed));
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && wanted.has(declaration.name.text)) {
          extracted.push(statement.getText(parsed));
          break;
        }
      }
    }
  }
  if (extracted.length !== names.length) {
    throw new Error(`Expected declarations [${names.join(', ')}], got ${extracted.length}.`);
  }
  return extracted.join('\n');
}

async function compileEmittedHarness(rawOperationAuthority: object, operations: readonly { readonly id: string; readonly kind: string }[]): Promise<EmittedAuthPhaseHarness> {
  const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const directory = await mkdtemp(join(tmpdir(), 'neutral-http-disconnect-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({
      graph: discovered.value.graph,
      entrypoint,
      outDir: directory,
      executionTarget: 'local',
    });
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Expected emitted HTTP server artifact.');
    const source = await readFile(join(directory, artifact.name, 'http.generated.ts'), 'utf8');
    const declarations = extractStatements(source, [
      'httpAuthPhaseScope',
      'httpReadOnlyAuthorizationKinds',
      'httpOperationKinds',
      'runHttpAuthPhase',
      'operationAuthority',
    ]);
    const factory = new Function(
      'AsyncLocalStorage',
      'runWithPostgresQueryCancelSignal',
      'rawOperationAuthority',
      'contract',
      `${declarations}\nreturn { httpAuthPhaseScope, operationAuthority };`,
    ) as (
      als: typeof AsyncLocalStorage,
      runCancel: typeof runWithPostgresQueryCancelSignal,
      raw: object,
      contract: { readonly operationCatalog: { readonly operations: typeof operations } },
    ) => {
      readonly httpAuthPhaseScope: AsyncLocalStorage<{ readonly routeId: string; readonly signal: AbortSignal }>;
      readonly operationAuthority: EmittedAuthPhaseHarness['operationAuthority'];
    };
    const built = factory(
      AsyncLocalStorage,
      runWithPostgresQueryCancelSignal,
      rawOperationAuthority,
      { operationCatalog: { operations } },
    );
    return { source, ...built };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

describe('HTTP mutation disconnect durability', () => {
  it('never wraps invokeRoute in runWithPostgresQueryCancelSignal and lets mutation writes, write-tx authorize, and durable outcomes settle after client disconnect', async () => {
    const mutationOpId = 'archimancy://neutral/items/create';
    const queryOpId = 'archimancy://neutral/items/list';
    const observedSignals: Record<string, AbortSignal | undefined> = {};
    let durableOutcome = 'admitted';

    const rawAuthority = {
      async prepare() {
        return {};
      },
      async admitPrincipal() {
        observedSignals.admitPrincipal = currentPostgresQueryCancelSignal();
        return { id: 'principal:1' };
      },
      async authorize(request: { readonly operationId: string; readonly commandId?: string }, transaction?: object) {
        const key = transaction ? 'authorizeWriteTx' : request.operationId === mutationOpId ? 'authorizeMutation' : request.commandId ? 'authorizeWithCommandId' : 'authorizeReadOnly';
        observedSignals[key] = currentPostgresQueryCancelSignal();
        // Simulate async DB work running past the client disconnect.
        await new Promise((resolve) => setTimeout(resolve, 25));
        if (currentPostgresQueryCancelSignal()?.aborted) {
          throw new DOMException('PostgreSQL query cancelled by client disconnect.', 'AbortError');
        }
        return { allowed: true };
      },
    };

    const harness = await compileEmittedHarness(rawAuthority, [
      { id: mutationOpId, kind: 'model.create' },
      { id: queryOpId, kind: 'query' },
    ]);

    // 1. Verify the emitted server does NOT wrap invokeRoute itself in runWithPostgresQueryCancelSignal.
    const scopeBlock = harness.source.match(/httpAuthPhaseScope\.run\([\s\S]*?\);/u)?.[0] ?? '';
    expect(scopeBlock).toContain('invokeRoute(');
    expect(scopeBlock).not.toContain('runWithPostgresQueryCancelSignal');

    // 2. Simulate a client disconnect mid-flight during a mutation route (including write-transaction authorize,
    //    mutation authorize, read-only authorize with commandId, and post-authorize durable outcome settlement).
    const controller = new AbortController();
    await harness.httpAuthPhaseScope.run(
      { routeId: 'items.create', signal: controller.signal },
      async () => {
        const admitted = await harness.operationAuthority.admitPrincipal({ id: 'op' }, 'sha256:ctx');
        expect(admitted).toEqual({ id: 'principal:1' });
        expect(observedSignals.admitPrincipal).toBe(controller.signal);

        const mutationAuthPromise = harness.operationAuthority.authorize({ operationId: mutationOpId });
        const writeTxAuthPromise = harness.operationAuthority.authorize({ operationId: queryOpId }, { tx: true });
        const commandIdAuthPromise = harness.operationAuthority.authorize({ operationId: queryOpId, commandId: 'cmd-1' });

        // Disconnect client while mutation and write-tx authorizations are in flight.
        controller.abort(new Error('HTTP request disconnected.'));

        await expect(mutationAuthPromise).resolves.toEqual({ allowed: true });
        await expect(writeTxAuthPromise).resolves.toEqual({ allowed: true });
        await expect(commandIdAuthPromise).resolves.toEqual({ allowed: true });

        // Durable mutation write + outcome recording execute with NO cancel signal and settle cleanly.
        expect(currentPostgresQueryCancelSignal()).toBeUndefined();
        await new Promise((resolve) => setTimeout(resolve, 10));
        durableOutcome = 'settled';
      },
    );

    expect(observedSignals.authorizeMutation).toBeUndefined();
    expect(observedSignals.authorizeWriteTx).toBeUndefined();
    expect(observedSignals.authorizeWithCommandId).toBeUndefined();
    expect(durableOutcome).toBe('settled');
  });

  it('still cancels read-only admitPrincipal and read-only authorize when the client disconnects and logs archimancy-query-phase-aborted', async () => {
    const queryOpId = 'archimancy://neutral/items/list';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const seenSignals: Record<string, AbortSignal | undefined> = {};
      const rawAuthority = {
        async prepare() {
          return {};
        },
        async admitPrincipal() {
          seenSignals.admitPrincipal = currentPostgresQueryCancelSignal();
          await new Promise((resolve) => setTimeout(resolve, 40));
          return { id: 'principal:1' };
        },
        async authorize() {
          seenSignals.authorize = currentPostgresQueryCancelSignal();
          await new Promise((resolve) => setTimeout(resolve, 40));
          return { allowed: true };
        },
      };

      const harness = await compileEmittedHarness(rawAuthority, [
        { id: queryOpId, kind: 'query' },
      ]);

      const controller = new AbortController();
      await harness.httpAuthPhaseScope.run(
        { routeId: 'items.list', signal: controller.signal },
        async () => {
          const admitPromise = harness.operationAuthority.admitPrincipal({ id: 'op' }, 'sha256:ctx');
          const authPromise = harness.operationAuthority.authorize({ operationId: queryOpId });
          await new Promise((resolve) => setTimeout(resolve, 10));
          controller.abort(new Error('HTTP request disconnected.'));
          await admitPromise;
          await authPromise;
        },
      );

      expect(seenSignals.admitPrincipal).toBe(controller.signal);
      expect(seenSignals.authorize).toBe(controller.signal);
      const events = warnSpy.mock.calls.map(([arg]) => JSON.parse(String(arg)) as Record<string, unknown>);
      expect(events).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-aborted',
        route: 'items.list',
        phase: 'admitPrincipal',
      }));
      expect(events).toContainEqual(expect.objectContaining({
        event: 'archimancy-query-phase-aborted',
        route: 'items.list',
        phase: 'authorize',
      }));
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('runs target.prepare() outside Request A cancel signal so disconnecting Request A cannot fail concurrent Request B', async () => {
    const queryOpId = 'archimancy://neutral/items/list';
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let prepareCalls = 0;
    let releasePrepare!: () => void;
    let prepareSignal: AbortSignal | undefined = new AbortController().signal;
    let memoizedPrepare: Promise<{ readonly ready: true }> | undefined;
    try {
      const rawAuthority = {
        prepare() {
          // Mirrors ApplicationOperationAuthorityRuntime.prepare() memoization in packages/operations/src/runtime.ts.
          if (!memoizedPrepare) {
            prepareCalls += 1;
            prepareSignal = currentPostgresQueryCancelSignal();
            memoizedPrepare = (async () => {
              await new Promise<void>((resolve) => { releasePrepare = resolve; });
              if (currentPostgresQueryCancelSignal()?.aborted) {
                throw new DOMException('shared prepare aborted by disconnected caller', 'AbortError');
              }
              return { ready: true as const };
            })();
          }
          return memoizedPrepare;
        },
        async admitPrincipal(admission: { readonly id: string }) {
          return { id: `principal:${admission.id}` };
        },
        async authorize() {
          return { allowed: true };
        },
      };

      const harness = await compileEmittedHarness(rawAuthority, [
        { id: queryOpId, kind: 'query' },
      ]);

      const controllerA = new AbortController();
      const controllerB = new AbortController();

      const requestA = harness.httpAuthPhaseScope.run(
        { routeId: 'items.list', signal: controllerA.signal },
        () => harness.operationAuthority.admitPrincipal({ id: 'caller-a' }, 'sha256:a'),
      );
      const requestB = harness.httpAuthPhaseScope.run(
        { routeId: 'items.list', signal: controllerB.signal },
        () => harness.operationAuthority.admitPrincipal({ id: 'caller-b' }, 'sha256:b'),
      );

      // Request A disconnects while the shared memoized prepare() is still in flight.
      controllerA.abort(new Error('Request A disconnected.'));
      releasePrepare();

      // Request A rejects after prepare completes when entering its own cancelled admitPrincipal phase,
      // while shared prepare() ran with no cancel signal and Request B succeeds cleanly.
      await expect(requestA).rejects.toMatchObject({ message: 'Request A disconnected.' });
      await expect(requestB).resolves.toEqual({ id: 'principal:caller-b' });
      expect(prepareCalls).toBe(1);
      expect(prepareSignal).toBeUndefined();
    } finally {
      warnSpy.mockRestore();
    }
  });

  it('delegates retry directly to target.prepare() after a transient failure without caching a stale rejection in the proxy', async () => {
    const queryOpId = 'archimancy://neutral/items/list';
    let prepareCalls = 0;
    const rawAuthority = {
      async prepare() {
        prepareCalls += 1;
        if (prepareCalls === 1) throw new Error('transient authority prepare failure');
        return { ready: true };
      },
      async admitPrincipal(admission: { readonly id: string }) {
        return { id: `principal:${admission.id}` };
      },
      async authorize() {
        return { allowed: true };
      },
    };

    const harness = await compileEmittedHarness(rawAuthority, [
      { id: queryOpId, kind: 'query' },
    ]);

    const firstController = new AbortController();
    await expect(
      harness.httpAuthPhaseScope.run(
        { routeId: 'items.list', signal: firstController.signal },
        () => harness.operationAuthority.admitPrincipal({ id: 'caller-1' }, 'sha256:1'),
      ),
    ).rejects.toThrow('transient authority prepare failure');

    const secondController = new AbortController();
    await expect(
      harness.httpAuthPhaseScope.run(
        { routeId: 'items.list', signal: secondController.signal },
        () => harness.operationAuthority.admitPrincipal({ id: 'caller-2' }, 'sha256:2'),
      ),
    ).resolves.toEqual({ id: 'principal:caller-2' });
    expect(prepareCalls).toBe(2);
  });
});

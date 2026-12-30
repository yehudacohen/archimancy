import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, EventLog } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';

function deferred() {
  let resolve = () => {};
  let reject = (_error: Error) => {};
  const promise = new Promise<void>((accept, deny) => { resolve = accept; reject = deny; });
  return { promise, resolve, reject };
}

const generated = new Map<string, string>();
beforeAll(async () => {
  const application = app('processor-drain', { namespace: 'tests' });
  application.provide(EventLog, EventLog.jetStream());
  const records = pgTable('drain_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'DrainRecord', database });
  Record.create.beforeCommit({ history: true }, async function beforeCommit() {});
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected processor graph.');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-processor-drain-'));
  try {
    for (const executionTarget of ['kubernetes', 'aws'] as const) {
      const artifacts = await emitGeneratedApplicationProcessors({ graph, outDir: join(root, executionTarget), entrypoint: import.meta.filename, executionTarget });
      const artifact = artifacts[0];
      if (!artifact) throw new Error('Expected emitted processor.');
      const source = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      expect(source).toContain('withinAuthorityTransaction: (transaction, work) => operationAuthority.withinTransaction(transaction, work)');
      expect(source).toContain('context.trustedContextDigest, context.transaction)');
      const start = source.indexOf('let draining');
      const end = source.indexOf('await processor.closed;', start);
      if (start < 0 || end < 0) throw new Error('Expected generated shutdown boundary.');
      // Execute the actual emitted shutdown statements with controlled runtime
      // clients, without starting a database, transport or application service.
      generated.set(executionTarget, source.slice(start, end));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

function shutdown(source: string) {
  const processor = deferred();
  const relay = deferred();
  const transport = deferred();
  const authority = deferred();
  const signals = new Map<string, () => void>();
  const files = new Set(['ready', 'heartbeat']);
  const exits: number[] = [];
  const drain = vi.fn(() => processor.promise);
  const eventDrain = vi.fn(() => transport.promise);
  const closeAuthority = vi.fn(() => authority.promise);
  const observation = vi.fn(async () => {});
  runInNewContext(source, {
    console: { log() {}, error() {} }, readyPath: 'ready', heartbeatPath: 'heartbeat',
    relayStopping: false, relayClosed: relay.promise, archiveInFlight: undefined, maintenanceInFlight: undefined, modelChangesCompactionInFlight: undefined,
    rm: async (path: string) => { files.delete(path); },
    processor: { drain }, eventLog: { drain: eventDrain },
    operationAuthoritySql: { end: closeAuthority }, observeCommandProcessor: observation,
    process: { once: (signal: string, callback: () => void) => { signals.set(signal, callback); }, exit: (code: number) => { exits.push(code); } },
  });
  return { processor, relay, transport, authority, signals, files, exits, drain, eventDrain, closeAuthority, observation };
}

describe.each(['kubernetes', 'aws'])('generated %s processor shutdown', executionTarget => {
  it('joins one drain when both termination signals arrive before admitted work completes', async () => {
    const runtime = shutdown(generated.get(executionTarget) ?? '');
    runtime.signals.get('SIGTERM')?.();
    await vi.waitFor(() => expect(runtime.drain).toHaveBeenCalledTimes(1));
    runtime.signals.get('SIGINT')?.();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(runtime.exits).toEqual([]);
    expect(runtime.eventDrain).not.toHaveBeenCalled();
    runtime.processor.resolve();
    // An already-admitted relay iteration may finish its final heartbeat after
    // shutdown removes the control files. It must be removed again after join.
    runtime.files.add('heartbeat');
    runtime.relay.resolve();
    await vi.waitFor(() => expect(runtime.eventDrain).toHaveBeenCalledTimes(1));
    expect(runtime.files.size).toBe(0);
    expect(runtime.exits).toEqual([]);
    runtime.transport.resolve();
    await vi.waitFor(() => expect(runtime.closeAuthority).toHaveBeenCalledTimes(1));
    expect(runtime.observation).toHaveBeenCalledOnce();
    expect(runtime.exits).toEqual([]);
    runtime.authority.resolve();
    await vi.waitFor(() => expect(runtime.exits.length).toBeGreaterThan(0));
    expect(runtime.exits.every(code => code === 0)).toBe(true);
    expect(runtime.drain).toHaveBeenCalledOnce();
  });

  it('never reports successful exit when the shared drain fails after a second signal', async () => {
    const runtime = shutdown(generated.get(executionTarget) ?? '');
    runtime.signals.get('SIGINT')?.();
    await vi.waitFor(() => expect(runtime.drain).toHaveBeenCalledOnce());
    runtime.signals.get('SIGTERM')?.();
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(runtime.exits).toEqual([]);
    runtime.processor.reject(new Error('Admitted work did not drain.'));
    await vi.waitFor(() => expect(runtime.exits.length).toBeGreaterThan(0));
    expect(runtime.exits.every(code => code === 1)).toBe(true);
    expect(runtime.eventDrain).not.toHaveBeenCalled();
    expect(runtime.observation).not.toHaveBeenCalled();
  });
});

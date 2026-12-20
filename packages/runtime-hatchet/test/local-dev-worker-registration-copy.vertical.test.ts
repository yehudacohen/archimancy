// typecast-file-boundary: The real SDK registers declarations against an inert admin method only. Prototype-only client avoids client construction/config/credentials/channels. SDK worker constructors install in-process SIG handlers, removed exactly below; no OS signals or start/listener calls.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { InternalWorker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker-internal.js';
import { Worker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker.js';
import { LegacyDualWorker } from '@hatchet-dev/typescript-sdk/v1/client/worker/deprecated/legacy-worker.js';
import { expect, it, vi } from 'vitest';
import { inspectLocalDevHatchetCallbackDeclarations, prepareLocalDevHatchetCallbackDeclarations } from '../src/local-dev-worker-declarations.js';

it.each([false, true])('retains all callback witnesses through actual SDK registration (legacy=%s)', async legacy => {
  let resolve!: (value: object) => void; const held = new Promise<object>(yes => { resolve = yes; });
  const putWorkflow = vi.fn(async () => ({})), logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: { namespace: 'neutral_', logger: () => logger, healthcheck: { enabled: false } }, _admin: { putWorkflow } }) as HatchetClient;
  const builder = prepareLocalDevHatchetCallbackDeclarations(client, { ordinary: ['Effect', 'Saga'], durable: ['Signal', 'Orchestration'] });
  builder.task({ name: 'Effect', fn: async () => held }); builder.task({ name: 'Saga', fn: async () => held });
  builder.durableTask({ name: 'Signal', fn: async () => held }); builder.durableTask({ name: 'Orchestration', fn: async () => held });
  const candidate = builder.complete(), declarations = [...inspectLocalDevHatchetCallbackDeclarations(candidate)];
  const signals = ['SIGTERM', 'SIGINT'] as const; // typecast: exact SDK constructor listener vocabulary, never sent.
  const before = signals.map(signal => ({ signal, listeners: new Set(process.listeners(signal)) }));
  let bodies: unknown[] = [];
  try {
    const options = { workflows: declarations, handleKill: false };
    const worker = legacy ? await LegacyDualWorker.create(client, 'neutral-worker', options) : await Worker.create(client, 'neutral-worker', options);
    const groups = worker instanceof LegacyDualWorker
      ? ['nonDurable', 'durable'].map(key => Object.getOwnPropertyDescriptor(worker, key)?.value).filter((value): value is InternalWorker => value instanceof InternalWorker)
      : [worker._internal];
    expect(groups).toHaveLength(legacy ? 2 : 1);
    const actions = groups.flatMap(group => group ? Object.entries(group.action_registry) : []);
    expect(actions.map(([name]) => name).sort()).toEqual(['neutral_effect:effect', 'neutral_orchestration:orchestration', 'neutral_saga:saga', 'neutral_signal:signal']);
    expect(putWorkflow).toHaveBeenCalledTimes(4);
    bodies = actions.map(([, callback]) => callback({ input: {} }));
    expect(candidate.observation()).toMatchObject({ active: 4, started: 4, settled: 0, unobserved: 0 });
    let joined = false; const join = candidate.join().then(value => { joined = true; return value; });
    await Promise.resolve(); expect(joined).toBe(false);
    resolve({ ok: true }); await Promise.all(bodies);
    expect(await join).toMatchObject({ parents: { active: 0, settled: 4, unobserved: 0 } });
    expect(inspectLocalDevHatchetCallbackDeclarations(candidate)).toBe(candidate.declarations);
  } finally {
    resolve({ ok: true }); await Promise.all(bodies);
    for (const { signal, listeners } of before) for (const listener of process.listeners(signal)) {
      if (!listeners.has(listener)) process.removeListener(signal, listener);
    }
  }
  for (const { signal, listeners } of before) expect(new Set(process.listeners(signal))).toEqual(listeners);
});

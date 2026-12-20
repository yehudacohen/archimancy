import { Cli } from 'alchemy/Cli/Cli';
import type { ApplyEvent } from 'alchemy/Cli/Event';
import type * as Plan from 'alchemy/Plan';
import * as Console from 'effect/Console';
import * as Effect from 'effect/Effect';
import * as Logger from 'effect/Logger';
import { afterEach, describe, expect, it } from 'vitest';
import { applicationLoggerLayer, selectApplicationOutputDetail } from '../src/application-output.js';
import { applicationAlchemyCli } from '../src/runtime.js';

const resource = (LogicalId: string, action: 'create' | 'update') => ({ action, resource: { LogicalId }, bindings: [] });

// typecast: the renderer reads only resources, deletions and each item's action, LogicalId and bindings.
const plan = {
  resources: { data: resource('data', 'create'), container: resource('container', 'update') },
  deletions: {},
} as unknown as Plan.Plan;

const status = (id: string, value: Extract<ApplyEvent, { kind: 'status-change' }>['status'], message?: string): ApplyEvent =>
  ({ kind: 'status-change', id, type: 'Neutral.Resource', status: value, ...(message ? { message } : {}) });

/** One apply as Alchemy emits it: every transition, then its final states again after convergence. */
const applyWithReplay: readonly ApplyEvent[] = [
  status('data', 'pending'), status('data', 'creating'), status('container', 'pending'), status('container', 'updating'),
  status('data', 'created'), status('container', 'updated'),
  status('data', 'created'), status('container', 'updated'),
];

function captureConsole(): { readonly lines: string[]; readonly console: Console.Console } {
  const lines: string[] = [];
  const write = (...args: readonly unknown[]) => { lines.push(args.map(String).join(' ')); };
  // typecast: the progress layer writes only through log, info, warn and error.
  return { lines, console: { ...globalThis.console, log: write, info: write, warn: write, error: write } as unknown as Console.Console };
}

async function renderApply(events: readonly ApplyEvent[]): Promise<string[]> {
  const { lines, console } = captureConsole();
  await Effect.runPromise(Effect.gen(function* () {
    const cli = yield* Cli;
    const session = yield* cli.startApplySession(plan);
    for (const event of events) yield* session.emit(event);
    yield* session.done();
  }).pipe(Effect.provide(applicationAlchemyCli), Effect.provideService(Console.Console, console)));
  return lines;
}

let restoreDetail: (() => void) | undefined;
afterEach(() => { restoreDetail?.(); restoreDetail = undefined; });
const select = (detail: 'compact' | 'detailed') => { restoreDetail = selectApplicationOutputDetail(detail); };

describe('Alchemy apply progress', () => {
  it('prints each resource transition once when Alchemy replays final states after convergence', async () => {
    const lines = await renderApply(applyWithReplay);
    expect(lines.filter(line => line.includes('[data] created'))).toHaveLength(1);
    expect(lines.filter(line => line.includes('[container] updated'))).toHaveLength(1);
    expect(lines.at(-1)?.trim()).toBe('Done: 2 succeeded');
  });

  it('prints Alchemy plan and every transition at detailed output', async () => {
    select('detailed');
    const lines = await renderApply(applyWithReplay);
    expect(lines).toContain('[data] create');
    expect(lines).toContain('[data] pending');
    expect(lines).toContain('[container] updating');
  });

  it('prints one line per resource outcome and a summary at compact output', async () => {
    select('compact');
    expect(await renderApply(applyWithReplay)).toEqual([
      '  ✓ data created',
      '  ✓ container updated',
      'Done: 1 created, 1 updated',
    ]);
  });

  it('names a failed resource with its message at compact output', async () => {
    select('compact');
    expect(await renderApply([status('data', 'pending'), status('data', 'fail', 'port 5432 is in use'), status('data', 'fail', 'port 5432 is in use')]))
      .toEqual(['  ✗ data failed — port 5432 is in use', 'Done: 1 failed']);
  });

  it('prints nothing for an apply with no changes at compact output', async () => {
    select('compact');
    expect(await renderApply([])).toEqual([]);
  });
});

async function renderLogs(effect: Effect.Effect<void>): Promise<string[]> {
  const { lines, console } = captureConsole();
  await Effect.runPromise(effect.pipe(Effect.provide(applicationLoggerLayer), Effect.provideService(Console.Console, console)));
  return lines;
}

const applicationLine = (message: string, channel: 'stdout' | 'stderr') =>
  Effect.logInfo(message).pipe(Effect.annotateLogs({ applicationProcess: 4242, channel }));

describe('Alchemy run logs', () => {
  const logs = Effect.gen(function* () {
    yield* applicationLine('listening on 3000', 'stdout');
    yield* applicationLine('{"event":"archimancy-command-processor-observation","databaseLag":{"pendingEvents":0}}', 'stdout');
    yield* applicationLine('{"event":"archimancy-event-outbox-relay-failure","error":"connection refused"}', 'stderr');
    yield* applicationLine('{"event":"order-placed","id":"1"}', 'stdout');
    yield* Effect.logInfo('[api] Changes detected, restarting instance');
    yield* Effect.logWarning('engine health check is slow');
  });

  it('prints application output as written, runtime warnings, and no routine runtime records at compact output', async () => {
    select('compact');
    const lines = await renderLogs(logs);
    expect(lines.slice(0, 3)).toEqual([
      'listening on 3000',
      '{"event":"archimancy-event-outbox-relay-failure","error":"connection refused"}',
      '{"event":"order-placed","id":"1"}',
    ]);
    expect(lines).toHaveLength(4);
    expect(lines[3]).toMatch(/WARN .*engine health check is slow/u);
  });

  it('prints every log at detailed output', async () => {
    select('detailed');
    const lines = await renderLogs(logs);
    expect(lines).toHaveLength(6);
    expect(lines.join('\n')).toContain('archimancy-command-processor-observation');
    expect(lines.join('\n')).toContain('Changes detected, restarting instance');
  });
});

describe('Alchemy run loggers', () => {
  it('replaces only the default logger, so a caller\'s own logger still receives every log', async () => {
    select('compact');
    const received: unknown[] = [];
    const collector = Logger.make(options => { received.push(options.message); });
    const { lines, console } = captureConsole();
    await Effect.runPromise(Effect.logInfo('[api] No changes, using existing instance').pipe(
      Effect.provide(applicationLoggerLayer),
      Effect.provide(Logger.layer([Logger.defaultLogger, collector])),
      Effect.provideService(Console.Console, console),
    ));
    expect(received).toEqual([['[api] No changes, using existing instance']]);
    expect(lines).toEqual([]);
  });
});

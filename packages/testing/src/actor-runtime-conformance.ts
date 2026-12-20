import { randomUUID } from 'node:crypto';
import { actor, app, type ApplicationActorHandle, type ApplicationActorProtocol, executeApplicationActorAlarm, installApplicationActorRuntimeResolver, type } from '@archimancy/archimancy';
import { type ApplicationActorDueAlarm, type ApplicationActorRuntime, applicationActorAlarmOperationId } from '@archimancy/archimancy/actor-runtime';

/** One workload process joined to the provider's durable actor authority. */
export interface ApplicationActorRuntimeConformanceWorker {
  readonly runtime: ApplicationActorRuntime;
  /** Delivers alarms that are due, for providers whose caller drives alarm time. Timer-driven providers omit it. */
  fireDueAlarms?(at: Date): Promise<void>;
  /** Waits long enough for idle actors to sleep, for providers that sleep actors. */
  idle?(): Promise<void>;
  /** Graceful stop. Durable state, receipts and alarms must survive it. */
  stop(): Promise<void>;
}

export interface ApplicationActorRuntimeConformanceAdapter {
  readonly name: string;
  /** Starts one worker. Every worker an adapter starts shares one durable authority. */
  startWorker(options: { readonly deliverAlarm: (alarm: ApplicationActorDueAlarm) => Promise<unknown> }): Promise<ApplicationActorRuntimeConformanceWorker>;
  /**
   * Present when two workers can host the same actor keys. `lose` removes a
   * worker abruptly while one of its turns is in flight; another worker must
   * take the key over within `leaseMs` and the lost turn must never commit.
   */
  readonly multiWorker?: {
    readonly leaseMs: number;
    lose(worker: ApplicationActorRuntimeConformanceWorker): Promise<void>;
  };
  /** Upper bound for one asynchronous observation, such as an alarm firing. Defaults to 20 seconds. */
  readonly settleTimeoutMs?: number;
}

export interface ApplicationActorRuntimeConformanceCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly skipped?: boolean;
  readonly durationMs: number;
  readonly message: string;
}

export interface ApplicationActorRuntimeConformanceReport {
  readonly protocol: 'archimancy.actorRuntimeConformance/v1alpha1';
  readonly provider: string;
  readonly ok: boolean;
  readonly checks: readonly ApplicationActorRuntimeConformanceCheck[];
}

const counterProtocol = {
  add: actor.command({ input: type({ by: 'number.integer', 'pauseMs?': 'number.integer >= 0' }), output: type({ before: 'number.integer', count: 'number.integer' }) }),
  read: actor.command({ input: type({}), output: type({ count: 'number.integer', woken: 'number.integer' }) }),
  bump: actor.message(type({ by: 'number.integer' })),
  held: actor.command({ input: type({ by: 'number.integer' }), output: type({ count: 'number.integer' }) }),
  arm: actor.command({ input: type({ at: 'string', by: 'number.integer', again: 'boolean' }), output: type({ alarmId: 'string' }) }),
  disarm: actor.command({ input: type({}), output: type({ state: 'string' }) }),
  wake: actor.alarm(type({ by: 'number.integer', again: 'boolean' })),
  never: actor.alarm(type({})),
};

type CounterHandle = ApplicationActorHandle<{ count: number; woken: number }, typeof counterProtocol>;

/**
 * Provider-neutral ActorRuntime behavior: serialized turns per key with
 * independent keys, receipts and idempotent replay with conflict detection,
 * alarms that fire, cancel and reschedule, durability across a worker restart
 * and actor sleep, and, for multi-worker providers, takeover from a lost
 * worker whose in-flight turn never commits. Providers run this exact suite.
 */
export async function inspectApplicationActorRuntimeConformance(
  adapter: ApplicationActorRuntimeConformanceAdapter,
): Promise<ApplicationActorRuntimeConformanceReport> {
  const timeoutMs = adapter.settleTimeoutMs ?? 20_000;
  const run = randomUUID().slice(0, 8);
  const handles = new Map<string, CounterHandle>();
  const gates = new Map<string, { entered: () => void; release: Promise<void> }>();
  let current: ApplicationActorRuntimeConformanceWorker | undefined;
  const deliverAlarm = async (alarm: ApplicationActorDueAlarm) => {
    const handle = handles.get(alarm.actor);
    if (!handle) throw new Error(`Conformance alarm for unknown actor ${alarm.actor}.`);
    // typecast: the suite stores each provider-built actor handle under its own id; delivery only needs the erased protocol shape.
    return executeApplicationActorAlarm(handle as unknown as ApplicationActorHandle<object, ApplicationActorProtocol>, {
      member: alarm.member,
      key: alarm.key,
      input: alarm.input,
      idempotencyKey: applicationActorAlarmOperationId(alarm),
      ...(alarm.authority ? { authority: alarm.authority } : {}),
      ...(alarm.telemetry ? { telemetry: alarm.telemetry } : {}),
      attempt: alarm.attempt,
    });
  };
  const dispose = installApplicationActorRuntimeResolver(() => current?.runtime);
  const workers = new Set<ApplicationActorRuntimeConformanceWorker>();
  const start = async () => {
    const worker = await adapter.startWorker({ deliverAlarm });
    workers.add(worker);
    return worker;
  };
  const stop = async (worker: ApplicationActorRuntimeConformanceWorker) => {
    workers.delete(worker);
    await worker.stop();
  };
  let sequence = 0;
  const define = (): CounterHandle => {
    sequence += 1;
    const id = `conformance-${run}-${sequence}.counter.v1`;
    const Counter = app(`actor-conformance-${run}-${sequence}`).actor(id, {
      key: type('string'),
      state: type({ count: 'number.integer', woken: 'number.integer' }),
      protocol: counterProtocol,
    });
    Counter.on.initialize(() => ({ count: 0, woken: 0 }));
    Counter.on.add(async (turn, input) => {
      const state = await turn.state();
      if (input.pauseMs) await delay(input.pauseMs);
      await turn.setState({ ...state, count: state.count + input.by });
      return { before: state.count, count: state.count + input.by };
    });
    Counter.on.read(async (turn) => turn.state());
    Counter.on.bump(async (turn, input) => {
      const state = await turn.state();
      await turn.setState({ ...state, count: state.count + input.by });
    });
    Counter.on.held(async (turn, input) => {
      const state = await turn.state();
      const gate = gates.get(`${id}:${turn.key}`);
      gate?.entered();
      await gate?.release;
      await turn.setState({ ...state, count: state.count + input.by });
      return { count: state.count + input.by };
    });
    Counter.on.arm(async (turn, input) => {
      const receipt = await turn.alarms.wake.schedule(input.at, { by: input.by, again: input.again });
      return { alarmId: receipt.alarmId };
    });
    Counter.on.disarm(async (turn) => ({ state: (await turn.alarms.never.cancel()).state }));
    Counter.on.wake(async (turn, input) => {
      const state = await turn.state();
      await turn.setState({ count: state.count + input.by, woken: state.woken + 1 });
      if (input.again) await turn.alarms.wake.schedule(new Date(Date.now() + 1_000), { by: input.by, again: false });
    });
    Counter.on.never(async (turn) => {
      const state = await turn.state();
      await turn.setState({ ...state, count: state.count + 1_000_000 });
    });
    handles.set(id, Counter);
    return Counter;
  };
  const until = async (label: string, condition: () => Promise<boolean>) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await current?.fireDueAlarms?.(new Date());
      if (await condition()) return;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}.`);
      await delay(100);
    }
  };
  const checks: ApplicationActorRuntimeConformanceCheck[] = [];
  const check = async (id: string, execute: () => Promise<void>, skip?: string) => {
    const started = performance.now();
    if (skip) {
      checks.push({ id, passed: true, skipped: true, durationMs: 0, message: skip });
      return;
    }
    try {
      current = await start();
      await execute();
      checks.push({ id, passed: true, durationMs: performance.now() - started, message: `${id} passed.` });
    } catch (cause) {
      checks.push({ id, passed: false, durationMs: performance.now() - started, message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      await Promise.allSettled([...workers].map(stop));
      current = undefined;
    }
  };

  try {
    await check('serialized-turns', async () => {
      const Counter = define();
      const results = await Promise.all([1, 2, 3].map((by) => Counter.add('one', { by, pauseMs: 30 }, { idempotencyKey: `add-${by}` })));
      const chain = [...results].sort((left, right) => left.before - right.before);
      if (chain[0]?.before !== 0 || chain.some((result, index) => index > 0 && result.before !== chain[index - 1]?.count)) {
        throw new Error(`Concurrent turns on one key interleaved: ${JSON.stringify(results)}.`);
      }
      const final = await Counter.read('one', {});
      if (final.count !== 6) throw new Error(`Expected count 6 after three serialized turns, saw ${final.count}.`);
      const gate = holdGate(gates, `${Counter.id}:slow`);
      const slow = Counter.held('slow', { by: 1 });
      await gate.entered;
      const other = await withTimeout(Counter.add('fast', { by: 1 }), timeoutMs, 'a turn on another key while one key was busy');
      gate.open();
      await slow;
      if (other.count !== 1) throw new Error('A turn on an independent key did not commit.');
    });

    await check('receipts-and-idempotency', async () => {
      const Counter = define();
      const first = await Counter.add('one', { by: 5 }, { idempotencyKey: 'same-add' });
      const replay = await Counter.add('one', { by: 5 }, { idempotencyKey: 'same-add' });
      if (JSON.stringify(first) !== JSON.stringify(replay)) throw new Error(`Replay returned ${JSON.stringify(replay)} instead of ${JSON.stringify(first)}.`);
      const conflict = await Counter.add('one', { by: 6 }, { idempotencyKey: 'same-add' }).then(() => undefined, (cause: unknown) => cause);
      if (!(conflict instanceof Error)) throw new Error('Reusing an idempotency key with different input was accepted.');
      const hydrated = Counter.hydrate(Counter.reference('one'));
      const sent = await hydrated.bump.send({ by: 1 }, { idempotencyKey: 'bump-1' });
      const resent = await hydrated.bump.send({ by: 1 }, { idempotencyKey: 'bump-1' });
      if (sent.state !== 'committed' || sent.replayed || !resent.replayed || resent.revision !== sent.revision || resent.operationId !== sent.operationId) {
        throw new Error(`Message receipts did not replay: ${JSON.stringify([sent, resent])}.`);
      }
      const state = await Counter.read('one', {});
      if (state.count !== 6) throw new Error(`Expected count 6 after replays, saw ${state.count}.`);
    });

    await check('alarms-fire-cancel-reschedule', async () => {
      const Counter = define();
      await Counter.arm('one', { at: new Date(Date.now() + 1_000).toISOString(), by: 10, again: true });
      await Counter.alarms.never.schedule('one', new Date(Date.now() + 1_000), {});
      await Counter.disarm('one', {});
      await until('the alarm and its rescheduled occurrence', async () => (await Counter.read('one', {})).woken >= 2);
      await delay(1_500);
      await current?.fireDueAlarms?.(new Date());
      const state = await Counter.read('one', {});
      if (state.count !== 20 || state.woken !== 2) throw new Error(`Expected two alarm turns adding 20, saw ${JSON.stringify(state)}.`);
    });

    await check('durable-restart-and-sleep', async () => {
      const Counter = define();
      await Counter.add('one', { by: 2 }, { idempotencyKey: 'before-restart' });
      await Counter.alarms.wake.schedule('one', new Date(Date.now() + 1_500), { by: 3, again: false });
      if (!current) throw new Error('No worker.');
      await stop(current);
      current = await start();
      const replay = await Counter.add('one', { by: 2 }, { idempotencyKey: 'before-restart' });
      if (replay.count !== 2) throw new Error(`The receipt did not survive a restart: ${JSON.stringify(replay)}.`);
      await until('an alarm scheduled before the restart', async () => (await Counter.read('one', {})).count === 5);
      if (current.idle) {
        await Counter.alarms.wake.schedule('one', new Date(Date.now() + 500), { by: 4, again: false });
        await current.idle();
        await until('an alarm that wakes a sleeping actor', async () => (await Counter.read('one', {})).count === 9);
      }
    });

    await check('lost-worker-takeover', async () => {
      if (!adapter.multiWorker) return;
      const Counter = define();
      const lost = current;
      if (!lost) throw new Error('No worker.');
      const survivor = await start();
      const gate = holdGate(gates, `${Counter.id}:one`);
      const inFlight = Counter.held('one', { by: 100 }).then(() => 'committed', () => 'rejected');
      await gate.entered;
      await adapter.multiWorker.lose(lost);
      workers.delete(lost);
      current = survivor;
      const takeover = await withTimeout(Counter.add('one', { by: 1 }), adapter.multiWorker.leaseMs + timeoutMs, 'the surviving worker to take the key over');
      gate.open();
      const outcome = await inFlight;
      const state = await Counter.read('one', {});
      if (takeover.before !== 0 || state.count !== 1 || outcome !== 'rejected') {
        throw new Error(`The lost worker's turn leaked: outcome ${outcome}, state ${JSON.stringify(state)}.`);
      }
    }, adapter.multiWorker ? undefined : 'Single-worker provider: no second worker can take a key over.');
  } finally {
    dispose();
  }
  return {
    protocol: 'archimancy.actorRuntimeConformance/v1alpha1',
    provider: adapter.name,
    ok: checks.every((item) => item.passed),
    checks,
  };
}

function holdGate(gates: Map<string, { entered: () => void; release: Promise<void> }>, id: string) {
  let entered!: () => void;
  let open!: () => void;
  const enteredPromise = new Promise<void>((resolve) => { entered = resolve; });
  const release = new Promise<void>((resolve) => { open = resolve; });
  gates.set(id, { entered, release });
  return { entered: enteredPromise, open: () => { gates.delete(id); open(); } };
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function withTimeout<T>(promise: Promise<T>, milliseconds: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}.`)), milliseconds); })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

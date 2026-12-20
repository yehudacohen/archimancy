// Intended location: packages/runtime-postgres/test/shared-schema-callers.vertical.test.ts.
// typecast-file-boundary: Only the inert PostgreSQL wire shape is erased. Real
// Signal/Job/AI/Identity constructors and their actual bootstrap helpers run.
import { expect, it, vi } from 'vitest';
import type { Sql } from 'postgres';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { createPostgresApplicationSignalStore } from '../../archimancy/src/signal-runtime.js';
import { createPostgresApplicationJobStore } from '../src/job-store.js';
import { createPostgresApplicationAIAttemptStore } from '../../runtime-ai/src/postgres-attempt-store.js';
import { createPostgresApplicationIdentityStores } from '../../identity-postgres/src/index.js';

const driver = vi.hoisted(() => ({ create: undefined as (() => Sql) | undefined }));
vi.mock('postgres', async importOriginal => ({
  ...await importOriginal<typeof import('postgres')>(),
  default: () => { if (!driver.create) throw new Error('Missing neutral Job wire client'); return driver.create(); },
}));
function deferred<T>() { let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(accept => { resolve = accept; }); return { promise, resolve }; }
type Outcome<T> = { readonly status: 'fulfilled'; readonly value: T } | { readonly status: 'rejected'; readonly reason: unknown };
const terminal = <T>(operation: Promise<T>): Promise<Outcome<T>> => operation.then(
  value => ({ status: 'fulfilled', value }), reason => ({ status: 'rejected', reason }),
);
async function reach<T>(gate: Promise<T>, completion: Promise<Outcome<unknown>>): Promise<T> {
  const result = await Promise.race([gate.then(value => ({ kind: 'frontier' as const, value })), completion.then(value => ({ kind: 'terminal' as const, value }))]);
  if (result.kind === 'terminal') throw new Error('Actual store bootstrap terminated before the held-lock frontier',
    { cause: result.value.status === 'rejected' ? result.value.reason : undefined });
  return result.value;
}
const schemaKey = (schema: string) => JSON.stringify(['archimancy.postgres-shared-schema/v1', schema]);
interface Event { readonly actor: string; readonly owner?: number | undefined; readonly kind: string; readonly query?: string; readonly key?: string; }
function wire() {
  let owners = 0;
  const events: Event[] = [];
  const held = new Map<string, number>();
  const queues: { readonly key: string; readonly owner: number; readonly resume: () => void }[] = [];
  const frontiers = new Map<string, ReturnType<typeof deferred<Event>>>();
  const blocked = (actor: string) => {
    let gate = frontiers.get(actor); if (!gate) { gate = deferred<Event>(); frontiers.set(actor, gate); } return gate;
  };
  const bypass = new Error('SHARED_DDL_BYPASSED_HELD_SCHEMA_LOCK');
  const client = (actor: string, sessionSchema: string) => {
    const execute = async (query: string, parameters: readonly unknown[] = [], owner?: number): Promise<readonly Record<string, unknown>[]> => {
      const normalized = query.replace(/\s+/gu, ' ').trim();
      if (normalized === 'SELECT pg_catalog.current_schema() AS schema') return [{ schema: sessionSchema }];
      if (normalized.includes('pg_advisory_xact_lock')) {
        if (owner === undefined || typeof parameters[0] !== 'string') throw new Error('Unowned wire lock');
        const key = parameters[0]; const event = { actor, owner, kind: 'lock', key }; events.push(event);
        if (held.has(key) && held.get(key) !== owner) {
          const gate = deferred<void>(); queues.push({ key, owner, resume: () => gate.resolve() }); blocked(actor).resolve(event);
          await gate.promise;
        } else held.set(key, owner);
        return [];
      }
      if (/\b(?:CREATE|ALTER)\s+(?:TABLE|INDEX|SCHEMA)\b/u.test(normalized)) {
        // Infer physical namespace from actual quoted table DDL or the actual
        // wire session. This control catches an individual caller that bypasses
        // the common helper even if it still has some unrelated family lock.
        const qualified = normalized.match(/CREATE TABLE IF NOT EXISTS\s+(?:"([a-z0-9_]+)"|([a-z0-9_]+))\./u);
        const namespace = qualified?.[1] ?? qualified?.[2] ?? sessionSchema;
        if (held.has(schemaKey(namespace)) && held.get(schemaKey(namespace)) !== owner) {
          events.push({ actor, owner, kind: 'bypassed-ddl', query: normalized }); throw bypass;
        }
        events.push({ actor, owner, kind: 'ddl', query: normalized }); return [];
      }
      events.push({ actor, owner, kind: 'query', query: normalized }); return [];
    };
    const tagged = (owner?: number) => Object.assign(
      (strings: TemplateStringsArray, ...parameters: unknown[]) => execute(strings.join(' ? '), parameters, owner),
      { unsafe: (query: string, parameters: readonly unknown[] = []) => execute(query, parameters, owner), json: (value: unknown) => value },
    );
    const begin = async <T>(work: (transaction: ReturnType<typeof tagged>) => T | Promise<T>): Promise<T> => {
      const owner = ++owners; events.push({ actor, owner, kind: 'begin' }); let committed = false;
      try { const result = await work(tagged(owner)); committed = true; return result; }
      finally {
        events.push({ actor, owner, kind: committed ? 'commit' : 'rollback' });
        for (const [key, current] of held) if (current === owner) {
          held.delete(key); events.push({ actor, owner, kind: 'release', key });
          const index = queues.findIndex(item => item.key === key);
          if (index >= 0) { const next = queues.splice(index, 1)[0]!; held.set(key, next.owner); next.resume(); }
        }
      }
    };
    const native = Object.assign(tagged(), { begin, end: async () => { events.push({ actor, kind: 'end' }); } }) as unknown as Sql;
    const wrapped: ApplicationPostgresSql = {
      unsafe: (query, parameters) => execute(query, parameters),
      begin: <T>(work: (transaction: ApplicationPostgresTransactionSql) => Promise<T>) => begin(transaction => work(transaction)),
      end: async () => { events.push({ actor, kind: 'end' }); },
    };
    return { native, wrapped, begin };
  };
  const holdSchema = (schema: string) => {
    const control = client('control', schema); const acquired = deferred<void>(), release = deferred<void>();
    const completion = terminal(control.begin(async transaction => {
      await transaction.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [schemaKey(schema)]);
      acquired.resolve(); await release.promise;
    }));
    return { acquired: acquired.promise, completion, release: () => release.resolve() };
  };
  return { events, held, queues, client, holdSchema, blocked: (actor: string) => blocked(actor).promise, bypass };
}

it('actual Signal and Job stores wait on the held schema lock before either writes shared public-stream DDL', async () => {
  const f = wire(); const schema = 'neutral_shared'; const hold = f.holdSchema(schema); await hold.acquired;
  driver.create = () => f.client('job', schema).native;
  const signal = createPostgresApplicationSignalStore({ sql: f.client('signal', schema).wrapped });
  const job = createPostgresApplicationJobStore({ databaseUrl: 'postgres://neutral.invalid/fixture', applicationId: 'neutral-jobs', deploymentId: 'one' });
  const signalOutcome = terminal(signal.pendingOutbox(1)); const jobOutcome = terminal(job.read('neutral-run'));
  try {
    const signalLock = await reach(f.blocked('signal'), signalOutcome);
    const jobLock = await reach(f.blocked('job'), jobOutcome);
    expect(signalLock.key).toBe(schemaKey(schema)); expect(jobLock.key).toBe(signalLock.key);
    expect(f.events.filter(event => event.kind === 'ddl')).toHaveLength(0);
    expect(f.queues).toHaveLength(2);
    hold.release(); expect(await hold.completion).toMatchObject({ status: 'fulfilled' });
    expect(await signalOutcome).toEqual({ status: 'fulfilled', value: [] });
    expect(await jobOutcome).toEqual({ status: 'fulfilled', value: undefined });
    for (const actor of ['signal', 'job']) {
      expect(f.events.some(event => event.actor === actor && event.kind === 'ddl' && event.query?.includes('archimancy_public_stream_events'))).toBe(true);
      expect(f.events.some(event => event.actor === actor && event.kind === 'lock' && event.key === 'archimancy:stream-processor-schema:v1')).toBe(true);
    }
    expect(f.held.size).toBe(0); expect(f.queues).toHaveLength(0);
  } finally { hold.release(); await hold.completion; await signalOutcome; await jobOutcome; await signal.close(); await job.close(); driver.create = undefined; }
});

it('actual AI and Identity constructors share an explicit custom-schema lock across different feature families', async () => {
  const f = wire(); const schema = 'neutral_features'; const hold = f.holdSchema(schema); await hold.acquired;
  const ai = createPostgresApplicationAIAttemptStore({ sql: f.client('ai', 'public').native, schema });
  const identity = createPostgresApplicationIdentityStores({ sql: f.client('identity', 'public').native, schema });
  const aiOutcome = terminal(ai.prepare()); const identityOutcome = terminal(identity.prepare());
  try {
    expect((await reach(f.blocked('ai'), aiOutcome)).key).toBe(schemaKey(schema));
    expect((await reach(f.blocked('identity'), identityOutcome)).key).toBe(schemaKey(schema));
    expect(f.events.filter(event => event.kind === 'ddl')).toHaveLength(0);
    hold.release(); await hold.completion;
    expect(await aiOutcome).toEqual({ status: 'fulfilled', value: undefined });
    expect(await identityOutcome).toEqual({ status: 'fulfilled', value: undefined });
    expect(f.events.some(event => event.actor === 'ai' && event.kind === 'ddl' && event.query?.includes('neutral_features.archimancy_ai_invocations'))).toBe(true);
    expect(f.events.some(event => event.actor === 'identity' && event.kind === 'ddl' && event.query?.includes('neutral_features.archimancy_identity_flows'))).toBe(true);
    expect(f.held.size).toBe(0);
  } finally { hold.release(); await hold.completion; await aiOutcome; await identityOutcome; }
});

it('actual Identity bootstrap in a different declared schema does not block behind the held AI schema', async () => {
  const f = wire(); const hold = f.holdSchema('neutral_one'); await hold.acquired;
  const ai = createPostgresApplicationAIAttemptStore({ sql: f.client('ai', 'public').native, schema: 'neutral_one' });
  const identity = createPostgresApplicationIdentityStores({ sql: f.client('identity', 'public').native, schema: 'neutral_two' });
  const aiOutcome = terminal(ai.prepare()); const identityOutcome = terminal(identity.prepare());
  try {
    await reach(f.blocked('ai'), aiOutcome);
    const independent = await Promise.race([
      identityOutcome.then(value => ({ kind: 'terminal' as const, value })),
      f.blocked('identity').then(value => ({ kind: 'blocked' as const, value })),
    ]);
    expect(independent).toEqual({ kind: 'terminal', value: { status: 'fulfilled', value: undefined } });
    expect(f.events.some(event => event.actor === 'identity' && event.kind === 'ddl')).toBe(true);
    expect(f.events.some(event => event.actor === 'ai' && event.kind === 'ddl')).toBe(false);
    hold.release(); await hold.completion; expect(await aiOutcome).toMatchObject({ status: 'fulfilled' });
  } finally { hold.release(); await hold.completion; await aiOutcome; await identityOutcome; }
});

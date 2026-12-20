import { decodePublicInvocationCapacityState, publicInvocationCapacityKey } from '../../operations/src/public-invocation-capacity-state.js';
import { createHash } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { canonicalJsonV1String, type ApplicationOperationCatalog } from '@archimancy/core';
import { expect, it } from 'vitest';
import { ApplicationOperationCatalogManager } from '../../operations/src/catalog.js';
import { PostgresApplicationOperationCatalogRepository, prepareApplicationAuthorityPostgres } from '../../operations/src/postgres.js';
import { PostgresPublicInvocationPolicyPublisher } from '../../operations/src/public-invocation-policy-publisher.js';
import { decodePublicInvocationPolicyRecord } from '../../operations/src/public-invocation-policy-record.js';
import { PublicInvocationOwner } from '../../operations/src/public-invocation-owner.js';
import { PostgresPublicInvocationRepository } from '../../operations/src/public-invocation-postgres.js';
import type { PublicInvocationParticipantFrame } from '../../operations/src/public-invocation-participant-frame.js';
import { runCurrentFunctionNativePostgresParticipant, withFunctionNativePostgresParticipants } from '../src/function-native-postgres-participants.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';

// Controlled private component composition ONLY. No graph/discovery, genuine
// selected SQL/native owner, protected business clock/models, public browser,
// budget reservation, terminal result/read/replay or child-effect permission.
const application = 'neutral-provisional-native-join';
const operationId = 'archimancy://http/api/operations/submit';
const digest = (value: unknown) => `sha256:${createHash('sha256').update(canonicalJsonV1String(value)).digest('hex')}`;
const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1', application, state: 'proposed', revision: 'catalog-1', digest: `sha256:${'a'.repeat(64)}`,
  operations: [{ apiVersion: 'archimancy.operation/v1alpha1', id: operationId, version: 'v1', name: 'submit', kind: 'http.route',
    input: { digest: `sha256:${'b'.repeat(64)}`, schema: {} }, output: { digest: `sha256:${'b'.repeat(64)}`, schema: {} }, errors: {},
    authority: { classification: 'public', grantable: false, delegable: false, checks: ['admission', 'execution', 'pre-commit'], defaultScope: { kind: 'all' } },
    transports: [{ id: 'submit', transport: 'http', route: { name: 'submit', method: 'POST', path: '/submit' } }],
    placement: { nodeId: 'server.api', runtime: 'server' } }],
};
const policyContent = { apiVersion: 'archimancy.public-invocation-policy/v2', application, operationId, operationVersion: 'v1',
  catalogRevision: catalog.revision, catalogDigest: catalog.digest, policyRevision: 'policy-1', origin: 'https://public.example.test',
  allowLoopbackHttp: false, enabled: true, maximumLifetimeMs: 5000, transport: 'same-origin-browser-json-post',
  credentialHandling: 'validate-recognized-then-public-purpose', budgets: {
    operation: { maximumRequests: 5, windowMs: 1000, maximumConcurrent: 1 }, application: { maximumRequests: 10, windowMs: 1000, maximumConcurrent: 2 } },
  replay: { maximumOriginals: 10, retentionMs: 6000, maximumResultBytes: 512 }, resultVisibility: 'public-projection', effects: 'same-authority-transaction' };
const policy = decodePublicInvocationPolicyRecord(JSON.stringify({ ...policyContent, policyDigest: digest(policyContent) }));
const binding = { application, catalogRevision: catalog.revision, catalogDigest: catalog.digest, policyDigest: policy.policyDigest };
const request = JSON.stringify({ operationId,
  inputDigest: `sha256:${'c'.repeat(64)}`, idempotencyKey: 'original-request', origin: 'https://public.example.test', deadlineUnixMs: Number.MAX_SAFE_INTEGER });
// Caller deadline is deliberately far out; canonical SQL time plus the fixed
// policy maximum must still cap every newly issued receipt to 5000ms.
function gate() { let resolve: () => void = () => {}; const promise = new Promise<void>(done => { resolve = done; }); return { promise, resolve }; }

function untilEntered(entered: { readonly promise: Promise<void> }, owner: Promise<unknown>): Promise<void> {
  return Promise.race([entered.promise, owner.then(() => { throw new Error('NEUTRAL_OWNER_COMPLETED_BEFORE_GATED_BODY'); })]);
}

async function fixture(limits?: { readonly operation: number; readonly application: number }) {
  const selectedContent = limits ? { ...policyContent, budgets: {
    operation: { ...policyContent.budgets.operation, maximumRequests: limits.operation, windowMs: 86400000 },
    application: { ...policyContent.budgets.application, maximumRequests: limits.application, windowMs: 86400000 },
  } } : policyContent;
  const selectedPolicy = decodePublicInvocationPolicyRecord(JSON.stringify({ ...selectedContent, policyDigest: digest(selectedContent) }));
  const selectedBinding = { ...binding, policyDigest: selectedPolicy.policyDigest };
  const database = new PGlite();
  const state: { begins: number; commitFailure?: Error;
    beforeQuery: ((query: string, parameters: readonly unknown[], direct: (query: string, parameters?: readonly unknown[]) => Promise<readonly Record<string, unknown>[]>) => Promise<void>) | undefined;
  } = { begins: 0, beforeQuery: undefined };
  const sql: ApplicationPostgresSql = {
    async unsafe(query, parameters = []) { return (await database.query<Record<string, unknown>>(query, [...parameters])).rows; },
    json(value) { return value; },
    async begin(use) {
      state.begins++;
      return database.transaction(async connection => {
        const value = await use({ async unsafe(query, parameters = []) {
          const direct = async (query: string, parameters: readonly unknown[] = []) =>
            (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          await state.beforeQuery?.(query, parameters, direct);
          return direct(query, parameters);
        }, json(value) { return value; } });
        if (state.commitFailure) throw state.commitFailure;
        return value;
      });
    },
    async end() { await database.close(); },
  };
  try {
    await prepareApplicationAuthorityPostgres(sql);
    const manager = new ApplicationOperationCatalogManager(new PostgresApplicationOperationCatalogRepository(sql));
    await manager.stage(catalog); await manager.activate(application, catalog.revision);
    await new PostgresPublicInvocationPolicyPublisher(sql, selectedBinding).publish(canonicalJsonV1String(selectedPolicy));
    await sql.unsafe('CREATE TABLE neutral_business (id text PRIMARY KEY)');
    const repository = new PostgresPublicInvocationRepository(sql, selectedBinding);
    const owner = new PublicInvocationOwner(repository, application, () => { throw new Error('HOST_TIME_MUST_NOT_SUPPLY_CANONICAL_PROVISIONAL_ADMISSION'); });
    const rows = async () => ({ business: await sql.unsafe('SELECT id FROM neutral_business'),
      originals: await sql.unsafe("SELECT id FROM archimancy_authority_records WHERE application = $1 AND kind = 'public-invocation-original-v2'", [application]) });
    const capacity = async () => sql.unsafe("SELECT id, document::text AS document FROM archimancy_authority_records WHERE application = $1 AND kind = 'public-invocation-capacity-v2' ORDER BY id", [application]);
    return { sql, state, repository, owner, rows, capacity, policy: selectedPolicy, binding: selectedBinding };
  } catch (cause) { await sql.end(); throw cause; }
}

it('uses one actual controlled outer BEGIN for canonical original plus business and keeps every inner result pending-commit', async () => {
  const owned = await fixture();
  try {
    const before = owned.state.begins;
    const result = await owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
      runCurrentFunctionNativePostgresParticipant(actual => {
        expect(actual).toBe(transaction);
        return owned.repository.withinProvisionalTransaction(actual, frame => owned.owner.withProvisionalInvocation(frame, request, async () => {
          await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['same-transaction']);
          return { internal: 'not-a-public-ack' };
        }));
      })));
    expect(owned.state.begins).toBe(before + 1);
    expect(result).toMatchObject({ state: 'pending-commit', value: { state: 'pending-commit', value: { internal: 'not-a-public-ack' } } });
    expect(result).not.toHaveProperty('committed');
    const observed = await owned.rows(); expect(observed.business).toHaveLength(1); expect(observed.originals).toHaveLength(1);
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

it('rolls back original and business after an actual outer failure rather than publishing the provisional value', async () => {
  const owned = await fixture(), failure = new Error('NEUTRAL_OUTER_COMMIT_FAILED');
  try {
    owned.state.commitFailure = failure; let provisional: unknown;
    await expect(owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, async () => {
      provisional = await runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual,
        frame => owned.owner.withProvisionalInvocation(frame, request, async () => {
          await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['rollback']); return { internal: 'pending' };
        })));
      return provisional;
    }))).rejects.toBe(failure);
    expect(provisional).toMatchObject({ state: 'pending-commit' });
    expect(await owned.rows()).toEqual({ business: [], originals: [] });
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

it('taints the native outer frame when a caller catches canonical participant failure', async () => {
  const owned = await fixture(), failure = new Error('NEUTRAL_AFTER_BUSINESS_FAILURE');
  try {
    await expect(owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, async () => {
      try {
        await runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual,
          frame => owned.owner.withProvisionalInvocation(frame, request, async () => {
            await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['caught']); throw failure;
          })));
      } catch {}
      return { internal: 'must-not-commit' };
    }))).rejects.toBe(failure);
    expect(await owned.rows()).toEqual({ business: [], originals: [] });
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

it('joins detached accepted canonical bodies before returning from the native owner', async () => {
  const owned = await fixture(), entered = gate(), release = gate(); let returned = false;
  try {
    const outer = owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, async () => {
      void runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual, async frame => {
        void owned.owner.withProvisionalInvocation(frame, request, async () => {
          entered.resolve(); await release.promise; await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['detached']);
        });
      }));
      return 'not-an-ack';
    })).then(value => { returned = true; return value; });
    await untilEntered(entered, outer); expect(returned).toBe(false); release.resolve(); await outer;
    const observed = await owned.rows(); expect(observed.business).toHaveLength(1); expect(observed.originals).toHaveLength(1);
  } finally { release.resolve(); await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

it('refuses copied, foreign-owner and completed participant frames before invoking work', async () => {
  const owned = await fixture(); let captured: PublicInvocationParticipantFrame | undefined; let calls = 0;
  const foreign = new PublicInvocationOwner(new PostgresPublicInvocationRepository(owned.sql, binding), application, () => 1000);
  try {
    await owned.sql.begin(transaction => owned.repository.withinProvisionalTransaction(transaction, async frame => {
      captured = frame;
      await expect(owned.owner.withProvisionalInvocation({ ...frame }, request, async () => { calls++; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
      await expect(foreign.withProvisionalInvocation(frame, request, async () => { calls++; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
    }));
    if (!captured) throw new Error('Missing controlled frame');
    await expect(owned.owner.withProvisionalInvocation(captured, request, async () => { calls++; })).rejects.toThrow('PARTICIPANT_UNAVAILABLE');
    expect(calls).toBe(0); expect((await owned.rows()).originals).toEqual([]);
  } finally { await foreign.close(); await owned.owner.close(); await owned.sql.end(); }
}, 30_000);


it('looks up a retained original before any provisional business redispatch, including a changed-input request', async () => {
  const owned = await fixture(); let calls = 0;
  const invoke = (encoded: string) => owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
    runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual,
      frame => owned.owner.withProvisionalInvocation(frame, encoded, async () => {
        calls++; await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['original-once']); return { internal: 'pending' };
      })))));
  try {
    await invoke(request);
    for (const encoded of [request, JSON.stringify({ ...JSON.parse(request), inputDigest: `sha256:${'d'.repeat(64)}` })]) {
      await expect(invoke(encoded)).rejects.toThrow('PUBLIC_INVOCATION_ORIGINAL_OBSERVATION_REQUIRED');
    }
    expect(calls).toBe(1); const observed = await owned.rows();
    expect(observed.business).toHaveLength(1); expect(observed.originals).toHaveLength(1);
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

it('does not re-stage an original after current write policy is withdrawn; it never turns the receipt into a result', async () => {
  const owned = await fixture(); let calls = 0;
  const invoke = () => owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
    runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual,
      frame => owned.owner.withProvisionalInvocation(frame, request, async () => { calls++; return { internal: 'pending' }; })))));
  try {
    await invoke();
    // Controlled canonical fixture withdrawal, not product authority or read permission.
    await owned.sql.unsafe("DELETE FROM archimancy_authority_records WHERE application = $1 AND kind = 'public-invocation-policy-v2'", [application]);
    await expect(invoke()).rejects.toThrow('PUBLIC_INVOCATION_ORIGINAL_OBSERVATION_REQUIRED');
    expect(calls).toBe(1); expect((await owned.rows()).originals).toHaveLength(1);
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);


it('blocks actual controlled outer commit on an ignored same-SQL borrowed canonical body', async () => {
  const owned = await fixture(), entered = gate(), release = gate(); let returned = false;
  let borrowed: Promise<unknown> | undefined; let outer: Promise<unknown> | undefined;
  try {
    outer = owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () => {
      // Parent deliberately neither returns nor awaits this same-SQL body.
      borrowed = withFunctionNativePostgresParticipants(transaction, () => owned.repository.withinProvisionalTransaction(transaction,
        frame => owned.owner.withProvisionalInvocation(frame, request, async () => {
          entered.resolve(); await release.promise;
          await transaction.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['borrowed-gated']);
          return { internal: 'pending' };
        })));
      // The test alone retains cleanup observation; this does not join the parent.
      void borrowed.then(() => {}, () => {});
      return { internal: 'not-an-ack' };
    })).then(value => { returned = true; return value; });
    await untilEntered(entered, outer); expect(returned).toBe(false); release.resolve(); await outer;
    const observed = await owned.rows(); expect(observed.business).toHaveLength(1); expect(observed.originals).toHaveLength(1);
  } finally {
    release.resolve(); await Promise.allSettled([...(outer ? [outer] : []), ...(borrowed ? [borrowed] : [])]);
    await owned.owner.close(); await owned.sql.end();
  }
}, 30_000);

it.each([new Error('NEUTRAL_IGNORED_BORROWED_SQL_FAILED'), undefined, null])(
  'rolls back actual controlled business/original on a gated ignored borrowed error: %s', async cause => {
    const owned = await fixture(), entered = gate(), release = gate(); let returned = false;
    let borrowed: Promise<unknown> | undefined; let outer: Promise<unknown> | undefined;
    try {
      outer = owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () => {
        borrowed = withFunctionNativePostgresParticipants(transaction, () => owned.repository.withinProvisionalTransaction(transaction,
          frame => owned.owner.withProvisionalInvocation(frame, request, async () => {
            await transaction.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['borrowed-failure']);
            entered.resolve(); await release.promise; throw cause;
          })));
        void borrowed.then(() => {}, () => {});
      })).then(value => { returned = true; return value; });
      await untilEntered(entered, outer); expect(returned).toBe(false); release.resolve(); await expect(outer).rejects.toBe(cause);
      expect(returned).toBe(false); expect(await owned.rows()).toEqual({ business: [], originals: [] });
    } finally {
      release.resolve(); await Promise.allSettled([...(outer ? [outer] : []), ...(borrowed ? [borrowed] : [])]);
      await owned.owner.close(); await owned.sql.end();
    }
  }, 30_000);

it('issues provisional admission from actual controlled database time rather than the owner host clock', async () => {
  const owned = await fixture();
  const readTime = async () => {
    const rows = await owned.sql.unsafe("SELECT floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint::text AS milliseconds");
    const raw = rows[0]?.milliseconds;
    if (rows.length !== 1 || typeof raw !== 'string' || !/^[0-9]+$/u.test(raw)) throw new Error('NEUTRAL_DB_TIME_MISSING');
    return Number(raw);
  };
  try {
    const before = await readTime();
    const result = await owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
      runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual,
        frame => owned.owner.withProvisionalInvocation(frame, request, async issued => {
          await owned.owner.assertCurrent(issued); return issued.data;
        })))));
    const after = await readTime(), data = result.value.value;
    expect(data.issuedAtUnixMs).toBeGreaterThanOrEqual(before); expect(data.issuedAtUnixMs).toBeLessThanOrEqual(after);
    expect(data.expiresAtUnixMs - data.issuedAtUnixMs).toBe(5000);
    expect(result.state).toBe('pending-commit'); expect((await owned.rows()).originals).toHaveLength(1);
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

const budgetSides: readonly ('operation' | 'application')[] = ['operation', 'application'];
function capacityCount(rows: readonly Record<string, unknown>[], operation: string | null): number {
  const row = rows.find(value => value.id === publicInvocationCapacityKey(application, operation));
  if (!row || typeof row.document !== 'string') throw new Error('MISSING_CONTROLLED_CAPACITY_ROW');
  return decodePublicInvocationCapacityState(row.document, application, operation).buckets.reduce((total, pair) => total + pair[1], 0);
}
it.each(budgetSides)('commits BOTH request counters with business/original and refuses exhausted %s before another callback', async side => {
  const owned = await fixture(side === 'operation' ? { operation: 2, application: 10 } : { operation: 10, application: 2 });
  let calls = 0;
  const invoke = (key: string) => owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
    runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual, frame =>
      owned.owner.withProvisionalInvocation(frame, JSON.stringify({ ...JSON.parse(request), idempotencyKey: key }), async () => {
        calls++; await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', [key]); return { internal: 'pending' };
      })))));
  try {
    await invoke('capacity-original-1'); await invoke('capacity-original-2');
    const before = await owned.capacity();
    expect(capacityCount(before, null)).toBe(2); expect(capacityCount(before, operationId)).toBe(2);
    await expect(invoke('capacity-original-3')).rejects.toThrow('CAPACITY_UNAVAILABLE');
    expect(calls).toBe(2); expect(await owned.capacity()).toEqual(before);
    const result = await owned.rows(); expect(result.business).toHaveLength(2); expect(result.originals).toHaveLength(2);
    // These are separate confirmed fixture requests, never a lost-response
    // retry with a manufactured replacement key. No HTTP/native grant tested.
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);
it('rolls back BOTH counter charges with actual business/original after a real outer fixture failure', async () => {
  const owned = await fixture(), cause = new Error('NEUTRAL_CAPACITY_OUTER_COMMIT_FAILED');
  try {
    const before = await owned.capacity(); owned.state.commitFailure = cause;
    await expect(owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
      runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual, frame =>
        owned.owner.withProvisionalInvocation(frame, request, async () => {
          await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['capacity-rollback']); return { internal: 'pending' };
        })))))).rejects.toBe(cause);
    expect(await owned.capacity()).toEqual(before); expect(await owned.rows()).toEqual({ business: [], originals: [] });
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);
it('taints and rolls back a caught second-counter CAS refusal instead of committing an application-counter prefix', async () => {
  const owned = await fixture(); let calls = 0;
  try {
    const before = await owned.capacity();
    owned.state.beforeQuery = async (query, parameters, direct) => {
      if (query.startsWith('UPDATE archimancy_authority_records SET document') && parameters[1] === 'public-invocation-capacity-v2'
        && parameters[2] === publicInvocationCapacityKey(application, operationId)) {
        await direct("DELETE FROM archimancy_authority_records WHERE application = $1 AND kind = 'public-invocation-capacity-v2' AND id = $2",
          [application, parameters[2]]);
      }
    };
    await expect(owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, async () => {
      try { await runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual,
        frame => owned.owner.withProvisionalInvocation(frame, request, async () => { calls++; }))); } catch {}
      return 'MUST_NOT_COMMIT';
    }))).rejects.toThrow('CAPACITY_UNAVAILABLE');
    owned.state.beforeQuery = undefined;
    expect(calls).toBe(0); expect(await owned.capacity()).toEqual(before);
    expect(await owned.rows()).toEqual({ business: [], originals: [] });
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);
it('does not charge a retained original again or reconstruct business from it', async () => {
  const owned = await fixture(); let calls = 0;
  const invoke = () => owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
    runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual, frame =>
      owned.owner.withProvisionalInvocation(frame, request, async () => { calls++; return { internal: 'pending' }; })))));
  try {
    await invoke(); const before = await owned.capacity();
    await expect(invoke()).rejects.toThrow('PUBLIC_INVOCATION_ORIGINAL_OBSERVATION_REQUIRED');
    expect(calls).toBe(1); expect(await owned.capacity()).toEqual(before);
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);
it('refuses a second new original in the same provisional frame and rolls back the first despite a caught denial', async () => {
  const owned = await fixture(); let calls = 0;
  try {
    const before = await owned.capacity();
    await expect(owned.sql.begin(transaction => withFunctionNativePostgresParticipants(transaction, () =>
      runCurrentFunctionNativePostgresParticipant(actual => owned.repository.withinProvisionalTransaction(actual, async frame => {
        await owned.owner.withProvisionalInvocation(frame, request, async () => {
          calls++; await actual.unsafe('INSERT INTO neutral_business (id) VALUES ($1)', ['first-in-frame']);
        });
        try { await owned.owner.withProvisionalInvocation(frame, JSON.stringify({ ...JSON.parse(request), idempotencyKey: 'second-in-frame' }), async () => { calls++; }); }
        catch {}
        return 'MUST_NOT_COMMIT';
      }))))).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(calls).toBe(1); expect(await owned.capacity()).toEqual(before); expect(await owned.rows()).toEqual({ business: [], originals: [] });
  } finally { await owned.owner.close(); await owned.sql.end(); }
}, 30_000);

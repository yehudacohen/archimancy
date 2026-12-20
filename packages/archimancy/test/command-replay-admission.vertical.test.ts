import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { describe, expect, it, vi } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { ApplicationCommandAdmissionConflictError, createApplicationTaskOperationRuntime } from '../src/task-operation-runtime.js';

function fixture() {
  const admissions = new Map<string, Record<string, unknown>>();
  const outbox = new Map<string, { envelope: unknown; published_at: number | null }>();
  let lock = Promise.resolve();
  let evaluations = 0;
  const reads = vi.fn(async () => [{ output: { id: 'one', title: 'original' } }]);
  const sql: ApplicationPostgresSql = {
    async unsafe(query, parameters = []) {
      if (!query.startsWith('UPDATE archimancy_command_outbox')) return reads();
      const row = outbox.get(String(parameters[0]));
      if (row) row.published_at ??= Date.now();
      return [];
    },
    async begin(run) {
      const previous = lock;
      let release = () => {};
      lock = new Promise<void>(resolve => { release = resolve; });
      await previous;
      const transaction: ApplicationPostgresTransactionSql = {
        json: value => value,
        async unsafe(query, parameters = []) {
          if (query.includes('AS context_digest')) return [];
          if (query.includes('pg_advisory_xact_lock')) return [];
          if (query.includes('archimancy_command_outbox')) {
            const row = outbox.get(String(parameters[0]));
            if (row) return [{ ...row, inserted: false }];
            outbox.set(String(parameters[0]), { envelope: parameters[5], published_at: null });
            return [{ envelope: null, published_at: null, inserted: true }];
          }
          if (query.includes('intent_key = $1')) return [...admissions.entries()].filter(([scope, row]) => row.intent_key === parameters[0] && scope !== parameters[1]).map(() => ({ conflict: 1 }));
          const scope = String(parameters[0]);
          if (query.startsWith('INSERT')) {
            if (admissions.has(scope)) return [];
            admissions.set(scope, { command: parameters[1], binding_id: parameters[2], command_id: parameters[3], authorization_receipt: parameters[4], intent_key: parameters[5] });
            return [{ scope }];
          }
          if (query.startsWith('SELECT')) {
            const admitted = admissions.get(scope);
            return admitted === undefined ? [] : [admitted];
          }
          if (query.startsWith('UPDATE')) return [];
          throw new Error('Unexpected admission query');
        },
      };
      try { return await run(transaction); } finally { release(); }
    },
    async end() {},
  };
  const publish = vi.fn(async () => ({ stream: 'commands', sequence: 1, duplicate: false, subject: 'commands', messageId: 'owned-command' }));
  const runtime = createApplicationTaskOperationRuntime({
    commands: [{ id: 'Entry.create.v1', bindingId: 'Entry.create', model: 'Entry',
      databaseUrl: 'postgres://unused', sql, key: input => Reflect.get(input, 'id'),
      idempotencyKey: () => 'same-intent',
      inputSchema: { type: 'object', properties: { id: { type: 'string' }, title: { type: 'string' } }, required: ['id', 'title'] } }],
    cursorSecret: 'owned-test-secret-with-at-least-32-characters',
    eventLogPublisher: { publish, async drain() {} },
    async authorizeOperation(request) {
      evaluations++;
      const receipt: ApplicationAuthorizationReceipt = {
        apiVersion: 'archimancy.authorizationReceipt/v1alpha1', id: `evaluation-${evaluations}`,
        application: 'test', operationId: 'archimancy://models/Entry/operations/create', operationVersion: 'v1',
        catalogRevision: 'catalog', authorityRevision: 'authority', principal: request.principal,
        trustedContextDigest: request.trustedContextDigest, matchedPermissionIds: [], matchedGrantIds: [],
        inputDigest: request.inputDigest, target: request.target, scopeEvidence: [], audience: 'test',
        transport: 'http', admittedAt: new Date(evaluations * 1000).toISOString(),
      };
      return { allowed: true, receipt };
    },
  });
  const bind = (context: string) => runtime.bind({ create: { commandId: 'Entry.create.v1', operationId: 'archimancy://models/Entry/operations/create', boundKeys: [], project: () => ({}) } }, testApplicationPrincipal('publisher'), {
    invocationId: `http-intent:${context}`, idempotencyKey: 'same-intent', signal: new AbortController().signal,
    trustedContext: { values: {}, digest: (context === 'old' ? 'a' : 'b').repeat(64) },
  });
  const create = bind('old').create;
  const changedContextCreate = bind('new').create;
  if (!create || !changedContextCreate) throw new Error('Missing test command binding');
  return { runtime, create, changedContextCreate, publish, reads, admissions, outbox };
}

describe('native command retained intent admission', () => {
  it('reauthorizes identical replay but rejects changed input before publishing or reading a retained result', async () => {
    const f = fixture();
    try {
      await expect(f.create({ id: 'one', title: 'original' })).resolves.toEqual({ id: 'one', title: 'original' });
      await expect(f.create({ title: 'original', id: 'one' })).resolves.toEqual({ id: 'one', title: 'original' });
      await expect(f.create({ id: 'one', title: 'changed' })).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      // The replay finds its command already published from the outbox, so it only reads the result.
      expect(f.publish).toHaveBeenCalledOnce();
      expect(f.reads).toHaveBeenCalledTimes(2);
      expect(f.admissions.size).toBe(1);
      expect([...f.outbox.values()].map(row => row.published_at !== null)).toEqual([true]);
    } finally { await f.runtime.close(); }
  });

  it('rejects a changed context before publishing or reading the original result', async () => {
    const f = fixture();
    try {
      await f.create({ id: 'one', title: 'original' });
      await expect(f.changedContextCreate({ id: 'one', title: 'original' })).rejects.toBeInstanceOf(ApplicationCommandAdmissionConflictError);
      expect(f.publish).toHaveBeenCalledOnce();
      expect(f.reads).toHaveBeenCalledOnce();
      expect(f.admissions.size).toBe(1);
    } finally { await f.runtime.close(); }
  });

  it('admits one of two competing intents before either can observe an existing result', async () => {
    const f = fixture();
    try {
      const results = await Promise.allSettled([f.create({ id: 'one', title: 'original' }), f.create({ id: 'one', title: 'changed' })]);
      expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
      expect(f.publish).toHaveBeenCalledOnce();
      expect(f.reads).toHaveBeenCalledOnce();
    } finally { await f.runtime.close(); }
  });
});

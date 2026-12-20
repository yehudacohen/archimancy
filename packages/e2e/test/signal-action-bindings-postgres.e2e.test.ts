import { type } from '@archimancy/archimancy/dsl';
import postgres from 'postgres';
import { expect, it } from 'vitest';
import { defineApplicationSignal } from '../../archimancy/src/application-signals.js';
import { createPostgresApplicationSignalStore } from '../../archimancy/src/signal-runtime.js';

const databaseUrl = process.env.ARCHIMANCY_V07_SIGNAL_DATABASE_URL;

it.skipIf(!databaseUrl)('retains issuance bindings across PostgreSQL store restart, rollback and competing decisions', async () => {
  if (!databaseUrl) throw new Error('An isolated signal test database is required.');
  const sql = postgres(databaseUrl, { max: 4, prepare: false, onnotice: () => undefined });
  const payload = type({ requestId: 'string', entryId: 'string', entryRevision: 'string' });
  const definition = defineApplicationSignal('bound-review.v1', {
    input: payload, actions: { approve: payload, reject: payload },
    actionBindings: {
      approve: { requestId: 'requestId', entryId: 'entryId', entryRevision: 'entryRevision' },
      reject: { requestId: 'requestId', entryId: 'entryId', entryRevision: 'entryRevision' },
    },
  });
  const expected = { requestId: 'request-one', entryId: 'entry-one', entryRevision: 'revision-one' };
  const first = createPostgresApplicationSignalStore({ sql });
  const occurrenceKey = `bound-review-${process.pid}-${Date.now()}`;
  try {
    const { instance } = await first.issue({
      occurrenceKey, definition, input: expected,
      issuedAt: '2026-09-06T00:00:00.000Z', expiresAt: '2026-09-07T00:00:00.000Z',
      target: { entryId: expected.entryId }, access: { mode: 'authorize', selectors: [{ role: 'reviewer' }] },
      issueReceipt: { id: 'issue-receipt' },
    });
    await first.close();
    const store = createPostgresApplicationSignalStore({ sql });
    const request = {
      id: instance.id, action: 'approve', input: expected, actor: { id: 'reviewer' },
      decidedAt: '2026-09-06T01:00:00.000Z', idempotencyKey: 'decision-one',
    };
    let authorizations = 0;
    const authorize = () => { authorizations += 1; return { id: 'decision-receipt' }; };
    try {
      expect((await store.read(instance.id))?.actionBindings).toEqual(definition.actionBindings);
      for (const action of ['approve', 'reject']) {
        for (const field of Object.keys(expected)) {
          await expect(store.resolve({ ...request, action, input: { ...expected, [field]: 'wrong' } }, authorize))
            .rejects.toThrow(/retained issuance bindings/);
          expect((await store.read(instance.id))?.terminal).toBeUndefined();
        }
      }
      expect(authorizations).toBe(0);
      expect((await store.pendingOutbox(1_000)).filter(fact => fact.signalId === instance.id).map(fact => fact.kind))
        .toEqual(['issued']);
      await expect(store.resolve(request, authorize, () => { throw new Error('Controlled finalization failure'); }))
        .rejects.toThrow(/finalization failed/);
      expect((await store.read(instance.id))?.terminal).toBeUndefined();
      const resolutions = await sql.unsafe('SELECT * FROM archimancy_signal_resolutions WHERE signal_id = $1', [instance.id]);
      expect(resolutions).toHaveLength(0);
      const attempts = await Promise.allSettled([
        store.resolve({ ...request, input: { ...expected, entryRevision: 'stale' } }, authorize),
        store.resolve(request, authorize),
        store.resolve(request, authorize),
      ]);
      expect(attempts[0]?.status).toBe('rejected');
      expect(attempts.slice(1).map(result => result.status)).toEqual(['fulfilled', 'fulfilled']);
      expect(authorizations).toBe(2); // Rolled-back attempt plus exactly one committed decision.
      expect((await store.read(instance.id))?.terminal?.status).toBe('resolved');
      expect(await sql.unsafe('SELECT * FROM archimancy_signal_resolutions WHERE signal_id = $1', [instance.id])).toHaveLength(1);
      expect((await store.pendingOutbox(1_000)).filter(fact => fact.signalId === instance.id).map(fact => fact.kind).sort())
        .toEqual(['issued', 'resolved']);
      await expect(store.resolve({ ...request, input: { ...expected, requestId: 'foreign' } }, authorize))
        .rejects.toThrow(/retained issuance bindings/);
    } finally {
      await store.close();
    }
  } finally {
    await first.close();
    await sql.end({ timeout: 1 });
  }
}, 60_000);

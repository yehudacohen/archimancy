import { app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { describe, expect, it } from 'vitest';
import { defineApplicationSignal } from '../src/application-signals.js';
import { normalizeSignalActionBindings } from '../src/signal-action-bindings.js';
import { createMemoryApplicationSignalStore, hydrateApplicationSignal } from '../src/signal-runtime.js';

const input = type({ requestId: 'string', entryId: 'string', entryRevision: 'string' });
const Review = defineApplicationSignal('publication-review.v1', {
  input,
  actions: { approve: input, reject: input },
  actionBindings: {
    approve: { requestId: 'requestId', entryId: 'entryId', entryRevision: 'entryRevision' },
    reject: { requestId: 'requestId', entryId: 'entryId', entryRevision: 'entryRevision' },
  },
});
const expected = { requestId: 'request-one', entryId: 'entry-one', entryRevision: 'revision-one' };

async function issue() {
  const store = createMemoryApplicationSignalStore();
  const { instance } = await store.issue({
    occurrenceKey: 'occurrence-one', definition: Review, input: expected,
    issuedAt: '2026-09-06T00:00:00.000Z', expiresAt: '2026-09-07T00:00:00.000Z',
    target: { entryId: expected.entryId }, access: { mode: 'authorize', selectors: [{ role: 'reviewer' }] },
    issueReceipt: { id: 'issue-receipt' },
  });
  return { store, instance };
}

describe('retained signal action bindings', () => {
  it('rejects malformed runtime metadata instead of treating it as an unbound contract', () => {
    for (const value of [null, false, [], { unknown: {} }, { approve: [] }, { approve: { revision: '' } }]) {
      expect(() => normalizeSignalActionBindings(value, ['approve'])).toThrow(/Signal action binding/);
    }
    expect(normalizeSignalActionBindings(undefined, ['approve'])).toEqual({});
  });
  it('retains typed bindings in the issuance stream graph', () => {
    const application = app('signal-bindings');
    application.database.postgres('primary', { schema: {} });
    application.workflow.signal('publication-review.v1', {
      input, actions: { approve: input },
      actionBindings: { approve: { requestId: 'requestId', entryId: 'entryId', entryRevision: 'entryRevision' } },
    });
    const graph = applicationGraphFor(application.composition);
    const stream = graph?.nodes.find(node => node.kind === 'stream' && node.signal?.id === 'publication-review.v1');
    if (stream?.kind !== 'stream') throw new Error('Expected issuance stream.');
    expect(stream.signal?.actionBindings).toEqual({ approve: { requestId: 'requestId', entryId: 'entryId', entryRevision: 'entryRevision' } });
  });

  it('rejects each mismatched issuance field before resolution and preserves the pending wait', async () => {
    const { store, instance } = await issue();
    let authorizations = 0;
    const authorize = async () => { authorizations += 1; return { id: 'decision-receipt' }; };
    for (const field of Object.keys(expected)) {
      await expect(store.resolve({ id: instance.id, action: 'approve',
        input: { ...expected, [field]: 'wrong' }, actor: { id: 'reviewer' },
        decidedAt: '2026-09-06T01:00:00.000Z', idempotencyKey: 'decision-one',
      }, authorize)).rejects.toThrow(/retained issuance bindings/);
      expect((await store.read(instance.id))?.terminal).toBeUndefined();
      expect((await store.pendingOutbox(10)).map(fact => fact.kind)).toEqual(['issued']);
    }
    expect(authorizations).toBe(0);
    const result = await store.resolve({ id: instance.id, action: 'approve', input: expected,
      actor: { id: 'reviewer' }, decidedAt: '2026-09-06T01:00:00.000Z', idempotencyKey: 'decision-one',
    }, authorize);
    expect(result.replay).toBe('none');
    expect(result.instance.terminal?.status).toBe('resolved');
    expect(authorizations).toBe(1);
    await expect(store.resolve({ id: instance.id, action: 'approve', input: { ...expected, entryId: 'wrong' },
      actor: { id: 'reviewer' }, decidedAt: '2026-09-06T01:00:00.000Z', idempotencyKey: 'decision-one',
    }, authorize)).rejects.toThrow(/retained issuance bindings/);
  });

  it('enforces stored bindings even if a later hydrated definition omits them', async () => {
    const { store, instance } = await issue();
    const { actionBindings: _bindings, ...unboundDefinition } = Review;
    const signal = hydrateApplicationSignal({ store,
      definition: unboundDefinition,
      reference: { $type: 'archimancy.signal/v1', contract: instance.contract,
        issuance: { id: instance.id }, expiresAt: instance.expiresAt },
      actor: { id: 'reviewer' }, authorizeAction: async () => ({ id: 'decision-receipt' }),
      now: () => new Date('2026-09-06T01:00:00.000Z'),
    });
    await expect(signal.approve({ ...expected, entryRevision: 'stale' })).rejects.toThrow(/retained issuance bindings/);
    expect((await store.read(instance.id))?.terminal).toBeUndefined();
    await signal.approve(expected);
    expect((await store.read(instance.id))?.terminal?.status).toBe('resolved');
  });

  it('snapshots the submitted payload before asynchronous authorization', async () => {
    const { store, instance } = await issue();
    const input = { ...expected };
    const result = await store.resolve({ id: instance.id, action: 'approve', input,
      actor: { id: 'reviewer' }, decidedAt: '2026-09-06T01:00:00.000Z', idempotencyKey: 'decision-one',
    }, async () => {
      input.entryRevision = 'mutated-after-validation';
      return { id: 'decision-receipt' };
    });
    expect(result.instance.terminal).toMatchObject({ status: 'resolved', input: expected });
  });
});

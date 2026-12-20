// typecast-file-boundary: PostgreSQL driver fixtures deliberately return untyped JSONB rows at the trust boundary.
import { describe, expect, it, vi } from 'vitest';
import { canonicalApplicationMessageDigest } from '../src/event-log-runtime.js';
import { observePostgresEventOutboxCausation } from '../src/postgres-outbox-runtime.js';

const database = vi.hoisted(() => {
  const unsafe = vi.fn(async () => [] as readonly Record<string, unknown>[]);
  const end = vi.fn(async () => undefined);
  const connect = vi.fn(async () => ({ unsafe, end }));
  return { unsafe, end, connect };
});
vi.mock('../src/postgres-runtime-loader.js', () => ({ createApplicationPostgresSql: database.connect }));

const envelope = {
  id: 'event-one', contract: { name: 'record.changed', version: 'v1' },
  payload: { recordId: 'one', amount: 3 }, recordedAt: '2026-09-15T00:00:00.000Z',
  causationId: 'command-one', correlationId: 'command-one', partitionKey: 'one',
  stateRevision: { authority: 'model', model: 'Record', target: 'one', revision: 'revision-one' },
};
const request = {
  outboxId: 'event-one', commandId: 'command-one', idempotencyKey: 'one-time',
  contract: { name: 'record.changed', version: 'v1' }, modelRevision: 'revision-one',
};
const row = {
  id: 'event-one', envelope, payload: { amount: 3, recordId: 'one' },
  contract_name: 'record.changed', contract_version: 'v1', partition_key: 'one',
  published_at: '2026-09-15T00:00:01.000Z', message_id: 'command-one',
  idempotency_key: 'one-time', model_revision: 'revision-one',
};

describe('committed PostgreSQL event-outbox causation', () => {
  it('joins exact inbox command/idempotency/result with published outbox envelope and payload', async () => {
    database.unsafe.mockResolvedValueOnce([row]);
    const proof = await observePostgresEventOutboxCausation('postgres://owned-test', request);
    expect(database.unsafe).toHaveBeenCalledWith(expect.stringContaining('JOIN archimancy_command_results'),
      ['event-one', 'command-one', 'one-time']);
    expect(proof).toMatchObject({ commandId: 'command-one', outboxId: 'event-one',
      modelRevision: 'revision-one', partitionKey: 'one', published: true,
      payloadDigest: canonicalApplicationMessageDigest(envelope.payload),
      envelopeDigest: canonicalApplicationMessageDigest(envelope) });
    expect(proof).not.toHaveProperty('acknowledged');
    expect(proof).not.toHaveProperty('restart');
    expect(database.end).toHaveBeenCalled();
  });

  it('binds reordered JSONB data to parsed broker data through fixed canonical bytes', async () => {
    const payload = { é: 1, Z: 2, a: 3, '10': 'ten', '2': 'two', nested: { ø: 4, A: 5 } };
    const storedEnvelope = { ...envelope, payload };
    const brokerEnvelope = JSON.parse(JSON.stringify(storedEnvelope));
    database.unsafe.mockResolvedValueOnce([{
      ...row, envelope: storedEnvelope,
      payload: { '2': 'two', a: 3, nested: { A: 5, ø: 4 }, Z: 2, '10': 'ten', é: 1 },
    }]);
    const proof = await observePostgresEventOutboxCausation('postgres://owned-test', request);
    expect(proof.payloadDigest).toBe('sha256:d3471989b54d017afce2d73dd14460eeb992ae905ea0404a6449b825f95fa5e9');
    expect(proof.envelopeDigest).toBe(canonicalApplicationMessageDigest(brokerEnvelope));
    expect(database.end).toHaveBeenCalled();
  });

  it.each([
    ['foreign command', { message_id: 'foreign' }],
    ['foreign idempotency', { idempotency_key: 'foreign' }],
    ['unpublished', { published_at: null }],
    ['foreign outbox envelope', { envelope: { ...envelope, id: 'foreign' } }],
    ['transport ID only', { envelope: { ...envelope, causationId: 'foreign' } }],
    ['wrong revision', { model_revision: 'foreign' }],
    ['wrong envelope revision', { envelope: { ...envelope, stateRevision: { ...envelope.stateRevision, revision: 'foreign' } } }],
    ['wrong payload', { payload: { recordId: 'one', amount: 4 } }],
    ['wrong contract', { contract_name: 'foreign' }],
  ])('rejects %s without causal proof', async (_label, substituted) => {
    database.unsafe.mockResolvedValueOnce([{ ...row, ...substituted }]);
    await expect(observePostgresEventOutboxCausation('postgres://owned-test', request)).rejects.toThrow('does not prove');
  });

  it('rejects a missing joined row and a malformed request', async () => {
    database.unsafe.mockResolvedValueOnce([]);
    await expect(observePostgresEventOutboxCausation('postgres://owned-test', request)).rejects.toThrow('no unique');
    await expect(observePostgresEventOutboxCausation('postgres://owned-test',
      { ...request, commandId: '' })).rejects.toThrow('requires exact');
  });

  it('canonicalizes JSONB key order but rejects different semantic values', () => {
    expect(canonicalApplicationMessageDigest({ b: 2, a: { y: 1, x: 0 } }))
      .toBe(canonicalApplicationMessageDigest({ a: { x: 0, y: 1 }, b: 2 }));
    expect(canonicalApplicationMessageDigest({ a: 1 })).not.toBe(canonicalApplicationMessageDigest({ a: 2 }));
    expect(() => canonicalApplicationMessageDigest({ a: Number.NaN })).toThrow('non-finite');
  });
});

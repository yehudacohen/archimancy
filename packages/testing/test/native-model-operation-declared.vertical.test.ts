// typecast-file-boundary: the deterministic principal fixture carries only the fields the operation stamps.
import { app, event, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import { createDeterministicNativeModelOperationRuntime } from '../src/native-model-operation-runtime.js';

const application = app('deterministic-declared-operation-fixture');
const SlotClaimedEvent = event('test.operation.slot-claimed.v1', { payload: type({ slotId: 'string', holderId: 'string' }) });
const database = application.database.postgres('application', {
  schema: {
    slots: model('test_operation_slots', {
      id: field.text('id').primaryKey(),
      generation: field.integer('generation').notNull(),
      holder: field.text('holder').notNull(),
    }, { name: 'TestOperationSlot' }),
    holders: model('test_operation_holders', { id: field.text('id').primaryKey(), active: field.boolean('active').notNull() }, { name: 'TestOperationHolder' }),
    auditNotes: model('test_operation_audit_notes', { id: field.text('id').primaryKey(), note: field.text('note').notNull() }, { name: 'TestOperationAuditNote' }),
    claims: model('test_operation_claims', {
      id: field.text('id').primaryKey(),
      request: field.jsonb('request').notNull(),
      requestDigest: field.text('request_digest').notNull().default(''),
      generation: field.integer('generation').notNull().default(0),
      outcome: field.text('outcome').notNull().default('rejected'),
      rejectionCode: field.text('rejection_code').notNull().default(''),
      operatedByPrincipalId: field.text('operated_by_principal_id').notNull().default(''),
      operatedAt: field.text('operated_at').notNull().default(''),
    }, { name: 'TestOperationClaim' }),
  },
});
const Slot = application.model(database.schema.slots, { name: 'TestOperationSlot', database });
const Holder = application.model(database.schema.holders, { name: 'TestOperationHolder', database });
const AuditNote = application.model(database.schema.auditNotes, { name: 'TestOperationAuditNote', database });
const Claim = application.model(database.schema.claims, { name: 'TestOperationClaim', database });

const ClaimSlot = Slot.operation('claim', {
  input: type({ request: { slotId: 'string', holderId: 'string', expectedGeneration: 'number.integer >= 0' }, '+': 'reject' }),
  record: Claim,
  rejections: ['holder-inactive'],
  fence: 'request.expectedGeneration',
}, async ({ request }, context) => {
  const slot = await context.target(request.slotId);
  const holder = await Holder.get(request.holderId);
  await AuditNote.insert({ id: `note:${request.slotId}:${request.holderId}`, note: 'attempted' });
  SlotClaimedEvent.emit({ slotId: request.slotId, holderId: request.holderId });
  if (!holder?.value.active) context.reject('holder-inactive');
  slot.update({ holder: request.holderId });
  return { outcome: 'claimed' };
});

describe('deterministic declared model operation', () => {
  const principal = { id: 'neutral-operator', kind: 'human' } as never;
  const now = '2026-11-23T12:00:00.000Z';
  const fixture = () => createDeterministicNativeModelOperationRuntime({
    TestOperationSlot: [],
    TestOperationHolder: [{ id: 'active', value: { id: 'active', active: true } }, { id: 'idle', value: { id: 'idle', active: false } }],
    TestOperationAuditNote: [],
    TestOperationClaim: [],
  });

  it('runs the authored operation with the framework stamps, fence, rejections and idempotent replay', async () => {
    const runtime = fixture();
    const first = await runtime.operate(ClaimSlot, { id: 'c1', request: { slotId: 's', holderId: 'active', expectedGeneration: 0 } }, { now, principal });
    expect(first).toMatchObject({ replayed: false, record: { outcome: 'claimed', rejectionCode: '', generation: 1, operatedByPrincipalId: 'neutral-operator', operatedAt: now } });
    expect(runtime.row('TestOperationSlot', 's')?.value).toEqual({ id: 's', holder: 'active', generation: 1 });
    expect(runtime.row('TestOperationAuditNote', 'note:s:active')?.value).toEqual({ id: 'note:s:active', note: 'attempted' });
    expect(runtime.events().map(e => ({ contractId: e.contractId, payload: e.payload }))).toEqual([
      { contractId: SlotClaimedEvent.id, payload: { slotId: 's', holderId: 'active' } },
    ]);
    const inactive = await runtime.operate(ClaimSlot, { id: 'c2', request: { slotId: 's', holderId: 'idle', expectedGeneration: 1 } }, { now, principal });
    expect(inactive.record).toMatchObject({ outcome: 'rejected', rejectionCode: 'holder-inactive', generation: 1 });
    // Rejection must roll back both the second-model write and the emitted event while keeping the rejected receipt.
    expect(runtime.row('TestOperationAuditNote', 'note:s:idle')).toBeUndefined();
    expect(runtime.events()).toHaveLength(1);
    const stale = await runtime.operate(ClaimSlot, { id: 'c3', request: { slotId: 's', holderId: 'active', expectedGeneration: 0 } }, { now, principal });
    expect(stale.record).toMatchObject({ outcome: 'rejected', rejectionCode: 'stale-generation' });
    expect(runtime.row('TestOperationSlot', 's')?.value).toEqual({ id: 's', holder: 'active', generation: 1 });
    expect(await runtime.operate(ClaimSlot, { id: 'c1', request: { slotId: 's', holderId: 'active', expectedGeneration: 0 } }, { now, principal }))
      .toEqual({ replayed: true, record: first.record });
    await expect(runtime.operate(ClaimSlot, { id: 'c1', request: { slotId: 's', holderId: 'idle', expectedGeneration: 0 } }, { now, principal }))
      .rejects.toThrow('different input');
    expect(runtime.rows('TestOperationClaim').map(row => row.id)).toEqual(['c1', 'c2', 'c3']);
  });
});

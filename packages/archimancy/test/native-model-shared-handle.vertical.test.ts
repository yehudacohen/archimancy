import { expect, it, vi } from 'vitest';
import { app } from '../src/index.js';
import { field, model } from '../src/drizzle.js';
import type { ApplicationModelCommandParticipantClient } from '../src/application-models.js';
import { bindApplicationNativeModelIdentity, createApplicationNativeModelHandle,
  withApplicationNativeModelClients, withApplicationNativeModelEditContext,
  withApplicationNativeModelTransactionRuntime, withApplicationNativeModelLookupPolicy, withApplicationNativeModelReadOnlyPolicy } from '../src/native-model-execution.js';
import { encodeNativeIdentity, type NativeIdentityContract } from '../src/native-model-identity.js';

const identity: NativeIdentityContract = { property: 'tenant', column: 'tenant_id', tuple: {
  apiVersion: 'archimancy.nativeIdentityTuple/v1alpha1', fields: [
    { property: 'tenant', column: 'tenant_id', valueType: 'text' },
    { property: 'series', column: 'series_id', valueType: 'text' },
  ],
} };
const logical = { tenant: 'owner', series: 'one' }, key = encodeNativeIdentity(identity, logical);
function client() {
  const row = { id: key, spec: { ...logical, count: 1 }, revision: 'r1' };
  const get = vi.fn(async ({ id }: { id: string }) => { expect(id).toBe(key); return row; });
  const create = vi.fn(async (input: Parameters<ApplicationModelCommandParticipantClient['create']>[0]) => ({ ...row, ...input, id: input.id ?? row.id }));
  const value: ApplicationModelCommandParticipantClient = { get, create, query: async () => ({ items: [row] }),
    patch: async () => { throw new Error('unused'); }, delete: async () => { throw new Error('unused'); } };
  bindApplicationNativeModelIdentity(value, identity);
  return { value, get, create, row };
}
function publicRecord() {
  const application = app('edit-key-options');
  const records = model('edit_key_options', { id: field.text('id').primaryKey(), count: field.integer('count').notNull() }, { name: 'EditKeyOptions' });
  const database = application.database.postgres('main', { schema: { records } });
  return application.model(records, { name: 'EditKeyOptions', database });
}

it('shares declared tuple transport and logical snapshots across get, require, find and insert', async () => {
  const c = client(), handle = createApplicationNativeModelHandle('Entry');
  await withApplicationNativeModelClients({ Entry: c.value }, async () => {
    expect((await handle.get(logical))?.identity).toEqual(logical);
    expect((await handle.require(logical))?.identity).toEqual(logical);
    expect((await handle.find({ limit: 1 }))[0]?.identity).toEqual(logical);
    expect(await handle.insert({ ...logical, count: 2 })).toMatchObject({ identity: logical, value: { ...logical, count: 2 } });
  });
  expect(c.create).toHaveBeenCalledExactlyOnceWith({ id: key, spec: { ...logical, count: 2 } });
  expect(c.row.id).toBe(key);
});
it('refuses malformed tuple values and identity-mismatched snapshots before exposure', async () => {
  const c = client(), handle = createApplicationNativeModelHandle('Entry');
  await withApplicationNativeModelClients({ Entry: c.value }, async () => {
    // The refusal names the model, the operation, the rule and the keys, never the values.
    await expect(handle.get({ tenant: 'owner' })).rejects.toThrow(/^archimancy-native-identity-invalid: Entry get: key set: .*\(missing series\)$/u);
    await expect(handle.get({ tenant: 'owner' })).rejects.not.toThrow('owner');
    await expect(handle.get('[object Object]')).rejects.toThrow('archimancy-native-identity-invalid: Entry get: encoding:');
    expect(c.get).not.toHaveBeenCalled();
    c.row.spec.series = 'other';
    await expect(handle.get(logical)).rejects.toThrow('snapshot-identity-mismatch');
  });
});
it('preserves typed scalar snapshots and refuses private metadata rebinding', async () => {
  const row = { id: '7', spec: { recordId: 7, label: 'Seven' } };
  const value: ApplicationModelCommandParticipantClient = { get: async () => row, query: async () => ({ items: [row] }),
    create: async () => row, patch: async () => row, delete: async () => {} };
  bindApplicationNativeModelIdentity(value, { property: 'recordId', column: 'record_id' }, 'number');
  await withApplicationNativeModelClients({ Numbered: value }, async () => {
    expect((await createApplicationNativeModelHandle('Numbered').get(7))?.identity).toBe(7);
  });
  expect(() => bindApplicationNativeModelIdentity(value, { property: 'recordId', column: 'record_id' }, 'string')).toThrow('identity-conflict');
});
it('snapshots public edit key and recording option once while preserving omitted transport behavior', async () => {
  const Record = publicRecord();let keyReads = 0, clockReads = 0;
  const handler = vi.fn(async () => ({}));let captured: unknown;
  const options = { get idempotencyKey() { keyReads += 1;return 'business-operation'; },
    get recordingTime() { clockReads += 1;return 'database' as const; } };
  await expect(withApplicationNativeModelTransactionRuntime({ async edit(request) { captured = request;throw new Error('probe'); } },
    () => Record.edit('one', handler, options))).rejects.toThrow('probe');
  expect(captured).toMatchObject({ idempotencyKey: 'business-operation', protectedRecordingTime: true, handler });
  expect(Object.isFrozen(captured)).toBe(true);expect([keyReads, clockReads]).toEqual([1,1]);expect(handler).not.toHaveBeenCalled();
  await expect(withApplicationNativeModelTransactionRuntime({ async edit(request) { expect(request).not.toHaveProperty('idempotencyKey');throw new Error('probe'); } },
    () => Record.edit('one', handler))).rejects.toThrow('probe');
});
it.each(['', ' ', ' leading', 'trailing ', 'bad\nkey', 'bad\0key', 'x'.repeat(257), 7, null])('refuses invalid edit key %j before runtime authority', async key => {
  const Record = publicRecord(), runtime = vi.fn(async () => { throw new Error('must not enter'); });
  await expect(Promise.resolve().then(() => withApplicationNativeModelTransactionRuntime({ edit: runtime }, () => Reflect.apply(Record.edit, undefined,
    ['one', async () => ({}), { idempotencyKey: key }])))).rejects.toThrow('idempotency-key-option-invalid');
  expect(runtime).not.toHaveBeenCalled();
});
it('rejects a differing nested key before participant read and accepts the identical owning key', async () => {
  const c = client(), handle = createApplicationNativeModelHandle('Entry');
  const context = Object.freeze({ commandId: 'transport', idempotencyKey: 'business-operation', attempt: 1,
    now: '2026-10-08T00:00:00Z', protectedRecordingTime: true, recordingTime: async () => '2026-10-08T00:00:00Z', id: () => 'stable' });
  await withApplicationNativeModelClients({ Entry: c.value }, () => withApplicationNativeModelEditContext(context, async () => {
    await expect(handle.edit(logical, async () => ({}), { idempotencyKey: 'different' })).rejects.toThrow('idempotency-key-boundary-mismatch');
    expect(c.get).not.toHaveBeenCalled();
    const result = await handle.edit(logical, async (_target, inherited) => { expect(inherited.idempotencyKey).toBe('business-operation');return { accepted: true }; },
      { idempotencyKey: 'business-operation', recordingTime: 'database' });
    expect(result).toEqual({ accepted: true });
  }));
});

it('retains the complete tuple transport key for nested edit updates and deletion', async () => {
  const c = client();
  const patch = vi.fn(async () => ({ ...c.row, spec: { ...c.row.spec, count: 2 } }));
  const remove = vi.fn(async () => {});
  c.value.patch = patch; c.value.delete = remove;
  const handle = createApplicationNativeModelHandle('Entry');
  const context = Object.freeze({ commandId: 'transport', idempotencyKey: 'business-operation', attempt: 1,
    now: '2026-10-08T00:00:00Z', protectedRecordingTime: true, recordingTime: async () => '2026-10-08T00:00:00Z', id: () => 'stable' });
  await withApplicationNativeModelClients({ Entry: c.value }, () => withApplicationNativeModelEditContext(context, () =>
    handle.edit<{ tenant: string; series: string; count: number }, typeof logical, void>(logical, async target => {
      expect(target.identity).toEqual(logical);
      await target.update({ count: 2 }); await target.delete();
    }, { idempotencyKey: 'business-operation' })));
  expect(patch).toHaveBeenCalledExactlyOnceWith({ id: key }, { spec: { count: 2 } });
  expect(remove).toHaveBeenCalledExactlyOnceWith({ id: key });
});


it('keeps transaction-bound paging in the shared logical-identity facade', async () => {
  const c = client(), handle = createApplicationNativeModelHandle('Entry');
  const findPage = vi.fn(async () => ({ items: [c.row] }));
  c.value.findPage = findPage;
  await withApplicationNativeModelClients({ Entry: c.value }, async () => {
    expect(await handle.findPage({ limit: 1 })).toEqual({ items: [{ identity: logical, value: c.row.spec, revision: 'r1' }] });
    expect(findPage).toHaveBeenCalledExactlyOnceWith({ limit: 1 });
  });
  await expect(handle.findPage({ limit: 1 })).rejects.toThrow('participant-page-transaction-required');
});

it('does not expose active participant pages before native writer admission or inside a read-only policy', async () => {
  const c = client(), handle = createApplicationNativeModelHandle('Entry');
  const findPage = vi.fn(async () => ({ items: [c.row] })); c.value.findPage = findPage;
  await withApplicationNativeModelClients({ Entry: c.value }, async () => {
    await expect(withApplicationNativeModelLookupPolicy(() => false, () => handle.findPage({ limit: 1 }))).rejects.toThrow('command-lookup-only');
    await expect(withApplicationNativeModelReadOnlyPolicy(() => handle.findPage({ limit: 1 }))).rejects.toThrow('participant-page-transaction-required');
  });
  expect(findPage).not.toHaveBeenCalled();
});

it('validates and exposes the same captured spec when a source client uses a getter', async () => {
  const c = client(), handle = createApplicationNativeModelHandle('Entry'); let reads = 0;
  const original = { ...logical, count: 1 };
  Object.defineProperty(c.row, 'spec', { get() { reads += 1; return reads === 1 ? original : { ...logical, series: 'substituted', count: 2 }; } });
  await withApplicationNativeModelClients({ Entry: c.value }, async () => {
    const value = await handle.get(logical); expect(value?.value).toBe(original); expect(value?.identity).toEqual(logical);
  });
  expect(reads).toBe(1);
});

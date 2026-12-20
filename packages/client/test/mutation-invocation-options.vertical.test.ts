import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import {
  createApplicationMutationOperation,
  createApplicationQueryOperation,
  createApplicationRuntimeOperation,
  decorateApplicationMutationOperation,
  installApplicationOperationRuntime,
  snapshotApplicationMutationInvocationOptions,
} from '../src/index.js';

// typecast: Preserve the declaration's literal operation tags; dispatch still validates invocation metadata.
const contract = {
  apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation',
  id: 'Entry.update', model: 'Entry', name: 'update', operation: 'update', transport: 'command',
} as const;

// These controls exercise dispatch only; no principal, network or database is installed.
describe('mutation invocation revision metadata', () => {
  it('keeps raw native decoration identity and its single-input calling convention', async () => {
    const native = async (input: { id: string }) => input.id;
    const decorated = decorateApplicationMutationOperation(native, contract);
    expect(decorated).toBe(native);
    expectTypeOf<Parameters<typeof decorated>>().toEqualTypeOf<[input: { id: string }]>();
    await expect(decorated({ id: 'entry-1' })).resolves.toBe('entry-1');
  });

  it('delivers a frozen metadata snapshot separately from unchanged command input', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const executeWithOptions = vi.fn().mockResolvedValue(undefined);
    const restore = installApplicationOperationRuntime({ execute, executeWithOptions });
    try {
      const update = createApplicationMutationOperation<{ id: string }, undefined>(contract);
      const input = { id: 'entry-1' };
      const options = { expectedRevision: 'revision-7', idempotencyKey: 'request-2' };
      const result = update(input, options);
      options.expectedRevision = 'later-mutation';
      await result;
      expect(execute).not.toHaveBeenCalled();
      expect(executeWithOptions).toHaveBeenCalledExactlyOnceWith(contract, input, {
        expectedRevision: 'revision-7', idempotencyKey: 'request-2',
      });
      expect(executeWithOptions.mock.calls[0]?.[1]).toBe(input);
      expect(executeWithOptions.mock.calls[0]?.[2]).not.toBe(options);
      expect(Object.isFrozen(executeWithOptions.mock.calls[0]?.[2])).toBe(true);
    } finally { restore(); }
  });

  it('preserves ordinary and empty-options dispatch through legacy runtimes', async () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const restore = installApplicationOperationRuntime({ execute });
    try {
      const update = createApplicationMutationOperation<{ id: string }, undefined>(contract);
      await update({ id: 'a' });
      await update({ id: 'b' }, {});
      expect(execute.mock.calls).toEqual([[contract, { id: 'a' }], [contract, { id: 'b' }]]);
      expect(() => update({ id: 'c' }, { expectedRevision: 'r1' })).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
      expect(() => update({ id: 'd' }, { idempotencyKey: 'key-1' })).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
      expect(execute).toHaveBeenCalledTimes(2);
    } finally { restore(); }
  });

  it('refuses metadata on a custom single-input callback before invoking it', async () => {
    const callback = vi.fn().mockResolvedValue(undefined);
    const update = createApplicationMutationOperation<{ id: string }, undefined>(contract, callback);
    expect(() => update({ id: 'a' }, { expectedRevision: 'r1' })).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
    expect(callback).not.toHaveBeenCalled();
    await update({ id: 'b' });
    expect(callback).toHaveBeenCalledExactlyOnceWith({ id: 'b' });
  });

  it('refuses model revisions on runtime and query transports before execution', () => {
    const callback = vi.fn().mockResolvedValue(undefined);
    const runtime = createApplicationRuntimeOperation<{ id: string }, undefined>({ ...contract, transport: 'runtime' }, callback);
    expect(() => runtime({ id: 'a' }, { expectedRevision: 'r1' })).toThrow('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    const query = createApplicationQueryOperation({ ...contract, operation: 'query', transport: 'query' });
    expect(() => Reflect.apply(query, undefined, [{ id: 'a' }, { expectedRevision: 'r1' }])).toThrow('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    expect(callback).not.toHaveBeenCalled();
  });

  it.each([
    null, [], 'r1', { expectedRevision: '' }, { expectedRevision: undefined },
    { expectedRevision: null }, { expectedRevision: 1 }, { expectedRevision: 'r'.repeat(1025) },
    { idempotencyKey: '' }, { idempotencyKey: undefined }, { idempotencyKey: 'k'.repeat(1025) },
    { expectedRevision: 'r1', principal: 'forged' }, { [Symbol('extra')]: 'r1' },
    Object.create({ expectedRevision: 'inherited' }),
    Object.defineProperty({}, 'expectedRevision', { value: 'hidden', enumerable: false }),
  ])('rejects malformed invocation metadata %#', invalid => {
    expect(() => snapshotApplicationMutationInvocationOptions(invalid)).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_INVALID');
  });

  it('never invokes an ordinary metadata getter', () => {
    const getter = vi.fn(() => 'r1');
    const value = Object.defineProperty({}, 'expectedRevision', { get: getter, enumerable: true });
    expect(() => snapshotApplicationMutationInvocationOptions(value)).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_INVALID');
    expect(getter).not.toHaveBeenCalled();
  });

  it('accepts exact bounded own data on a null-prototype metadata record', () => {
    const value = Object.create(null, { expectedRevision: { value: 'r'.repeat(1024), enumerable: true } });
    expect(snapshotApplicationMutationInvocationOptions(value)).toEqual({ expectedRevision: 'r'.repeat(1024) });
    expect(snapshotApplicationMutationInvocationOptions(undefined)).toBeUndefined();
    expect(snapshotApplicationMutationInvocationOptions({})).toBeUndefined();
  });
});

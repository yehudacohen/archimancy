import { describe, expect, it, vi } from 'vitest';
import { withApplicationManagedEffects } from '../src/application-managed-effects.js';
import type { ApplicationManagedEffects } from '../src/application-managed-effects-api.js';
import { bindApplicationFunctionNativeOperationHandle, createApplicationFunctionNativeOperationHandle } from '../src/stream-worker-runtime.js';

// typecast: Preserve the fixture's literal operation tags; this does not issue operation authority.
const operation = {
  apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation',
  id: 'Entry.update', model: 'Entry', name: 'update', operation: 'update', transport: 'command',
} as const;
function handle() {
  return createApplicationFunctionNativeOperationHandle<{ id: string }, unknown>({
    operation, command: { id: 'models.Entry.update.v1' }, key: input => input.id,
    idempotencyKey: (_input, _context, messageId) => `owned:${messageId}`,
  });
}
function effects(invokeAtomic: NonNullable<ApplicationManagedEffects['invokeAtomic']>, supported = true): ApplicationManagedEffects {
  return {
    commandId: 'parent-command', routingContext: {},
    // typecast: Keep the fixture's explicit optional capability discriminant literal; runtime support is still checked.
    ...(supported ? { supportsRevisionPreconditions: true as const } : {}),
    emit: () => { throw new Error('unexpected event'); },
    invoke: () => { throw new Error('unexpected staged invocation'); },
    invokeAtomic,
  };
}

describe('conditional function-native operation carrier', () => {
  it('preserves revision and explicit idempotency at the original atomic route', async () => {
    const atomic = vi.fn<NonNullable<ApplicationManagedEffects['invokeAtomic']>>(async (_operation, _input, route) => route('child-id'));
    const update = handle();
    const result = await withApplicationManagedEffects(effects(atomic), () => update({ id: 'entry-1' }, { expectedRevision: 'r7', idempotencyKey: 'intent-2' }));
    expect(result).toEqual({ targetKey: 'entry-1', expectedRevision: 'r7', idempotencyKey: 'intent-2' });
    expect(atomic).toHaveBeenCalledOnce();
    expect(atomic.mock.calls[0]?.[0]).toBe(operation);
    expect(atomic.mock.calls[0]?.[1]).toEqual({ id: 'entry-1' });
  });

  it('retains the compiler-owned idempotency rule when no override is requested', async () => {
    const atomic: NonNullable<ApplicationManagedEffects['invokeAtomic']> = async (_operation, _input, route) => route('child-id');
    const result = await withApplicationManagedEffects(effects(atomic), () => handle()({ id: 'entry-1' }, { expectedRevision: 'r7' }));
    expect(result).toEqual({ targetKey: 'entry-1', expectedRevision: 'r7', idempotencyKey: 'owned:child-id' });
  });

  it('refuses a revision before calling a legacy managed executor', () => {
    const atomic = vi.fn().mockResolvedValue(undefined);
    expect(() => withApplicationManagedEffects(effects(atomic, false), () => handle()({ id: 'entry-1' }, { expectedRevision: 'r7' }))).toThrow('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    expect(atomic).not.toHaveBeenCalled();
  });

  it('requires an explicit option-aware queued fallback and snapshots its metadata', async () => {
    const atomic = handle();
    const fallback = vi.fn().mockResolvedValue(undefined);
    const withOptions = vi.fn().mockResolvedValue(undefined);
    const legacy = bindApplicationFunctionNativeOperationHandle(atomic, fallback);
    expect(() => legacy({ id: 'entry-1' }, { expectedRevision: 'r7' })).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
    expect(fallback).not.toHaveBeenCalled();
    const bound = bindApplicationFunctionNativeOperationHandle(atomic, fallback, withOptions);
    const options = { expectedRevision: 'r7' };
    await bound({ id: 'entry-1' }, options);
    expect(withOptions).toHaveBeenCalledExactlyOnceWith({ id: 'entry-1' }, { expectedRevision: 'r7' });
    expect(Object.isFrozen(withOptions.mock.calls[0]?.[1])).toBe(true);
    expect(withOptions.mock.calls[0]?.[1]).not.toBe(options);
    await bound({ id: 'entry-2' });
    expect(fallback).toHaveBeenCalledExactlyOnceWith({ id: 'entry-2' });
  });

  it('does not infer precondition support from an arbitrary atomic callback', async () => {
    const atomic = vi.fn().mockResolvedValue(undefined);
    const fallback = vi.fn().mockResolvedValue(undefined);
    const bound = bindApplicationFunctionNativeOperationHandle(atomic, fallback, fallback);
    expect(() => withApplicationManagedEffects(effects(async () => undefined), () => bound({ id: 'entry-1' }, { expectedRevision: 'r7' }))).toThrow('APPLICATION_MUTATION_INVOCATION_OPTIONS_UNSUPPORTED');
    expect(atomic).not.toHaveBeenCalled();
    await withApplicationManagedEffects(effects(async () => undefined), () => bound({ id: 'entry-2' }));
    expect(atomic).toHaveBeenCalledExactlyOnceWith({ id: 'entry-2' }, undefined);
  });

  it('uses the genuine atomic handle rather than the queued fallback inside a managed transaction', async () => {
    const fallback = vi.fn().mockResolvedValue(undefined);
    const bound = bindApplicationFunctionNativeOperationHandle(handle(), fallback, fallback);
    const result = await withApplicationManagedEffects(effects(async (_operation, _input, route) => route('child-id')), () => bound({ id: 'entry-1' }, { expectedRevision: 'r7' }));
    expect(result).toEqual({ targetKey: 'entry-1', expectedRevision: 'r7', idempotencyKey: 'owned:child-id' });
    expect(fallback).not.toHaveBeenCalled();
  });
});

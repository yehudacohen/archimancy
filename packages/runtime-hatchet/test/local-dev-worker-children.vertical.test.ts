// Pure supplier accounting over inert operations. No SDK/engine effects.
// typecast-file-boundary: Deliberately unsupported foreign thenables verify no accessor assimilation.
import { expect, it, vi } from 'vitest';
import { createLocalDevHatchetParentChildWitness } from '../src/local-dev-worker-children.js';
import { bindLocalDevHatchetDispatchBarrier } from '../src/local-dev-dispatch-barrier.js';
function deferred<T>() {
  let resolve!: (value: T) => void, reject!: (cause: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject };
}
it('preserves parent/child promises, receiver and arguments and joins detached accepted children', async () => {
  const witness = createLocalDevHatchetParentChildWitness(), context = {}, parent = deferred<number>(), child = deferred<number>();
  const operation = vi.fn(() => child.promise); let returned: Promise<number> | undefined;
  const owner = { value: 7, invoke: witness.wrap(function(this: { value: number }, input: number, ctx: object) {
    expect(this.value + input).toBe(9); expect(ctx).toBe(context);
    returned = witness.child(ctx, operation); return parent.promise;
  }) };
  expect(owner.invoke(2, context)).toBe(parent.promise); expect(returned).toBe(child.promise);
  parent.resolve(1); await parent.promise; await Promise.resolve();
  let joined = false; const joining = witness.join().then(value => { joined = true; return value; });
  await Promise.resolve(); expect(joined).toBe(false);
  expect(witness.observation()).toMatchObject({ parents: { active: 0 }, children: { active: 1 } });
  child.resolve(3); expect(await returned).toBe(3); expect(await joining).toMatchObject({ children: { settled: 1, active: 0 } });
  expect(operation).toHaveBeenCalledOnce();
});
it('allows a live parent continuation across a root fence, but refuses saved/foreign contexts before effects', async () => {
  const witness = createLocalDevHatchetParentChildWitness(), context = {}, parent = deferred<void>(), barrier = bindLocalDevHatchetDispatchBarrier({});
  const returned = witness.wrap(() => parent.promise)(undefined, context); await barrier.fence();
  const effect = vi.fn(async () => 5); expect(await witness.child(context, effect)).toBe(5);
  expect(() => witness.child({}, effect)).toThrow('CHILD_CONTEXT_UNCONFIRMED');
  const other = createLocalDevHatchetParentChildWitness(); expect(() => other.child(context, effect)).toThrow('CHILD_CONTEXT_UNCONFIRMED');
  parent.resolve(); await returned; await witness.join();
  expect(() => witness.child(context, effect)).toThrow('CHILD_CONTEXT_UNCONFIRMED');
  expect(effect).toHaveBeenCalledOnce(); await barrier.close();
});
it('keeps child rejection/synchronous throw identity and failure counters without retaining messages', async () => {
  const witness = createLocalDevHatchetParentChildWitness(), context = {}, parent = deferred<void>(), child = deferred<void>();
  const returned = witness.wrap(() => parent.promise)(undefined, context), cause = new Error('private provider error');
  const failed = witness.child(context, () => child.promise); const observed = failed.catch(value => value);
  child.reject(cause); expect(await observed).toBe(cause);
  expect(() => witness.child(context, () => { throw cause; })).toThrow(cause);
  parent.resolve(); await returned;
  expect(await witness.join()).toMatchObject({ children: { failed: 2, settled: 2, active: 0 } });
  expect(JSON.stringify(witness.observation())).not.toContain('private');
});
it('refuses ambiguous overlapping context membership and retains uncertainty after one parent settles', async () => {
  const witness = createLocalDevHatchetParentChildWitness(), context = {}, a = deferred<void>(), b = deferred<void>(), effect = vi.fn(async () => 1);
  const first = witness.wrap(() => a.promise)(undefined, context), second = witness.wrap(() => b.promise)(undefined, context);
  expect(() => witness.child(context, effect)).toThrow('CHILD_CONTEXT_UNCONFIRMED'); expect(effect).not.toHaveBeenCalled();
  a.resolve(); await first; expect(await witness.child(context, effect)).toBe(1);
  b.resolve(); await second; expect(await witness.join()).toMatchObject({ unobservedContexts: 1, refusedChildren: 1 });
});
it('does not assimilate unsupported parent/child thenables or access overridden promise properties', async () => {
  const witness = createLocalDevHatchetParentChildWitness(), context = {}, parent = deferred<void>(); let reads = 0;
  const foreign = {
    // biome-ignore lint/suspicious/noThenProperty: Intentional accessor must never be read.
    get then() { reads++; throw new Error('NEVER'); },
  };
  expect(witness.wrap(() => foreign as unknown as Promise<void>)(undefined, context)).toBe(foreign);
  expect(() => witness.child(context, async () => {})).toThrow('CHILD_CONTEXT_UNCONFIRMED');
  const returned = witness.wrap(() => parent.promise)(undefined, context);
  expect(witness.child(context, () => foreign as unknown as Promise<void>)).toBe(foreign);
  Object.defineProperty(parent.promise, 'then', { get() { reads++; throw new Error('NEVER'); } });
  parent.resolve(); const joined = await witness.join();
  expect(returned).toBe(parent.promise); expect(reads).toBe(0);
  expect(joined).toMatchObject({ parents: { unobserved: 1 }, children: { unobserved: 1 } });
});
it('removes context scope on a synchronous parent throw and retains no idle/authority claim', async () => {
  const witness = createLocalDevHatchetParentChildWitness(), context = {}, cause = new Error('sync');
  expect(() => witness.wrap(() => { throw cause; })(undefined, context)).toThrow(cause);
  expect(() => witness.child(context, async () => {})).toThrow('CHILD_CONTEXT_UNCONFIRMED');
  const observed = await witness.join(); expect(observed.parents.failed).toBe(1);
  expect(observed).not.toHaveProperty('idle'); expect(observed).not.toHaveProperty('materialized'); expect(observed).not.toHaveProperty('authority');
});

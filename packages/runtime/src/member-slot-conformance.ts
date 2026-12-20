import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type ApplicationMemberSlot, type ApplicationMemberSlotProvider, type ApplicationMemberSnapshot,
  createApplicationMemberSlot, invokeApplicationMember } from './member-slot.js';

type Context = { readonly models: object; readonly authority: object };
type Handler = (context: Context) => string | Promise<string>;
type Closure = { readonly module: string };
export type ApplicationMemberSlotConformanceFactory =
  (compatibilityId: string, initial: ApplicationMemberSnapshot<Handler>) => ApplicationMemberSlot<Handler, Closure>;

/** The test runner's `describe` and `it`. Vitest, Bun and node:test all fit. */
export interface ApplicationMemberSlotConformanceHarness {
  describe(name: string, body: () => void): unknown;
  it(name: string, body: () => Promise<void>): unknown;
}

function gate() {
  let open = () => {};
  const pending = new Promise<void>(resolve => { open = resolve; });
  return { pending, open };
}

function spy<A extends unknown[], R>(implementation: (...args: A) => R) {
  const calls: A[] = [];
  const fn = (...args: A) => { calls.push(args); return implementation(...args); };
  return Object.assign(fn, { calls });
}

/**
 * Member slot provider conformance. `process` is the default policy that
 * always restarts; `in-process` providers load and swap a candidate. The test
 * closure is already resolved; the provider supplies loading and context.
 */
export function applicationMemberSlotConformance(harness: ApplicationMemberSlotConformanceHarness,
  makeSlot: ApplicationMemberSlotConformanceFactory, mode: 'process' | 'in-process'): void {
  const { describe, it } = harness;
  describe(`member replacement provider (${mode})`, () => {
    const compatibilityId = 'neutral-compiler-envelope';
    const originalHandler: Handler = () => 'original';
    const original = { artifactId: 'original', generation: 1, handler: originalHandler };
    const context = Object.freeze({ models: Object.freeze({}), authority: Object.freeze({}) });
    const dependencyClosure = Object.freeze({ module: 'resolved-member' });
    const candidate = { artifactId: 'edited', compatibilityId, dependencyClosure };

    it('passes the exact admitted context and releases the request lease on rejection', async () => {
      const error = new Error('neutral handler failure');
      const handler = spy<[Context], Promise<string>>(async () => { throw error; });
      const slot = makeSlot(compatibilityId, { ...original, handler });
      const release = spy(() => {});
      const invocation = invokeApplicationMember({ acquire() {
        const lease = slot.acquire();
        return { snapshot: lease.snapshot, release() { release(); lease.release(); } };
      } }, run => run(context));
      await assert.rejects(invocation, value => value === error);
      assert.equal(handler.calls[0]?.[0], context);
      assert.equal(release.calls.length, 1);
    });

    it('keeps an old request and a sibling on their own snapshots', async () => {
      const started = gate(), finish = gate();
      const handler = spy<[Context], Promise<string>>(async () => {
        started.open();
        await finish.pending;
        return 'original';
      });
      const initial = { ...original, handler };
      const slot = makeSlot(compatibilityId, initial);
      const sibling = makeSlot(compatibilityId, { ...original, artifactId: 'sibling' });
      const request = invokeApplicationMember(slot, run => run(context));
      await started.pending;
      const changed = spy<[Context], string>(() => 'edited');
      const load = spy((_closure: Closure): Handler => changed);
      let drained: Promise<void> | undefined;
      try {
        const result = await slot.replace({ expected: initial, candidate, load, isCurrent: () => true });
        if (mode === 'process') {
          assert.equal(result.kind, 'restart-required');
          assert.equal(load.calls.length, 0);
          assert.equal(slot.snapshot().generation, initial.generation);
        } else {
          if (result.kind !== 'replaced') throw new Error('Expected a replacement');
          drained = result.drained;
          let settled = false;
          void drained.then(() => { settled = true; });
          assert.equal(load.calls[0]?.[0], dependencyClosure);
          assert.ok(result.current.generation > initial.generation);
          assert.equal(slot.snapshot().artifactId, candidate.artifactId);
          assert.equal(await invokeApplicationMember(slot, run => run(context)), 'edited');
          assert.equal(changed.calls[0]?.[0], context);
          await Promise.resolve();
          assert.equal(settled, false);
        }
        assert.equal(sibling.snapshot().artifactId, 'sibling');
      } finally {
        finish.open();
        await request;
        await drained;
      }
      assert.equal(await request, 'original');
      assert.equal(handler.calls[0]?.[0], context);
    });

    it('refuses an incompatible envelope before loading any bytes', async () => {
      const slot = makeSlot(compatibilityId, original);
      const load = spy(() => original.handler);
      const result = await slot.replace({ expected: original, candidate: { ...candidate, compatibilityId: 'other' }, load, isCurrent: () => true });
      assert.equal(result.kind, 'restart-required');
      assert.equal(load.calls.length, 0);
      assert.deepEqual({ ...slot.snapshot() }, original);
    });

    if (mode === 'in-process') it('checks incarnation and owner currentness on both sides of loading', async () => {
      const slot = makeSlot(compatibilityId, original);
      const load = spy(() => original.handler);
      assert.equal((await slot.replace({ expected: { artifactId: null, generation: 0 }, candidate, load, isCurrent: () => true })).kind, 'stale');
      await assert.rejects(slot.replace({ expected: original, candidate, load, isCurrent: () => false }));
      assert.equal(load.calls.length, 0);
      const started = gate(), finish = gate();
      let current = true;
      const pending = slot.replace({ expected: original, candidate, isCurrent: () => current, async load() {
        started.open();
        await finish.pending;
        return original.handler;
      } });
      await started.pending;
      current = false;
      finish.open();
      await assert.rejects(pending);
      assert.deepEqual({ ...slot.snapshot() }, original);
    });

    if (mode === 'in-process') it('refuses a slow load after another candidate wins the generation', async () => {
      const slot = makeSlot(compatibilityId, original);
      const started = gate(), finish = gate();
      const slow = slot.replace({ expected: original, candidate, isCurrent: () => true, async load() {
        started.open();
        await finish.pending;
        return original.handler;
      } });
      await started.pending;
      try {
        const winner = await slot.replace({ expected: original,
          candidate: { ...candidate, artifactId: 'winner' }, load: () => () => 'winner', isCurrent: () => true });
        assert.equal(winner.kind, 'replaced');
        assert.equal(slot.snapshot().artifactId, 'winner');
      } finally { finish.open(); }
      assert.equal((await slow).kind, 'stale');
      const load = spy(() => original.handler);
      assert.equal((await slot.replace({ expected: slot.snapshot(), candidate: { ...candidate, artifactId: 'winner' }, load,
        isCurrent: () => true })).kind, 'unchanged');
      assert.equal(load.calls.length, 0);
      assert.equal(await invokeApplicationMember(slot, run => run(context)), 'winner');
    });
  });
}

type QueryInput = { readonly id: string };
type QueryContext = { readonly locale: string };
type QueryHandler = (input: QueryInput, context: QueryContext) => Promise<string>;

/**
 * Local callback delivery conformance for providers that implement
 * `receiveLocalCallback`. The artifact has the shape the compiler emits for an
 * edited query body: an import-free module whose default export is a factory
 * over named bindings (here the database binding, then a module-level helper),
 * returning the handler. The bindings arrive in the factory's parameter order.
 */
export function applicationLocalCallbackConformance(harness: ApplicationMemberSlotConformanceHarness,
  provider: ApplicationMemberSlotProvider<object>): void {
  const { describe, it } = harness;
  describe('Local callback delivery (named-binding factory)', () => {
    const compatibilityId = 'sha256:' + 'c'.repeat(64);
    const module = 'export default (database, formatTitle) => (async function readTitle(input, context) {\n'
      + '  const row = await database.read(input.id);\n'
      + '  return formatTitle(row.title, context.locale);\n'
      + '});\n';
    const artifact = Object.freeze({ digest: 'sha256:' + createHash('sha256').update(module).digest('hex'), module });
    const originalHandler: QueryHandler = async () => 'original';
    const original = Object.freeze({ artifactId: 'sha256:' + '0'.repeat(64), generation: 1, handler: originalHandler });
    const database = Object.freeze({ read: async (id: string) => ({ title: `title-${id}` }) });
    const formatTitle = (title: string, locale: string) => `${locale}:${title.toUpperCase()}`;
    const deliver = (slot: ApplicationMemberSlot<QueryHandler, object>, envelope: string) => {
      const receive = provider.receiveLocalCallback;
      if (typeof receive !== 'function') throw new Error('The provider does not implement receiveLocalCallback.');
      return receive.call(provider, { slot, expected: { artifactId: original.artifactId, generation: original.generation },
        compatibilityId: envelope, artifact, bindings: Object.freeze([database, formatTitle]), isCurrent: () => true });
    };

    it('installs the factory with the database and helper bindings in parameter order', async () => {
      const slot = createApplicationMemberSlot<QueryHandler, object>({ compatibilityId, initial: original }, provider);
      const result = await deliver(slot, compatibilityId);
      if (result.kind !== 'replaced') throw new Error(`Expected a replacement, got ${result.kind}`);
      await result.drained;
      assert.equal(slot.snapshot().artifactId, artifact.digest);
      assert.equal(slot.snapshot().generation, original.generation + 1);
      assert.equal(await invokeApplicationMember(slot, handler => handler({ id: '7' }, { locale: 'en' })), 'en:TITLE-7');
    });

    for (const kind of ['command transaction', 'workflow task attempt']) {
      it(`holds the ${kind} lease at entry and through completion`, async () => {
        type Factory = (context: { readonly name: string }) => () => string;
        const context = Object.freeze({ name: 'sample' });
        const initial = { ...original, handler: ((binding) => () => `old:${binding.name}`) satisfies Factory };
        const slot = createApplicationMemberSlot<Factory, object>({ compatibilityId, initial }, provider);
        const entered = gate(), execute = gate(), executed = gate(), complete = gate();
        const inFlight = invokeApplicationMember(slot, async factory => {
          entered.open();
          await execute.pending;
          const result = factory(context)();
          executed.open();
          await complete.pending;
          return result;
        });
        let drained: Promise<void> | undefined;
        try {
          await entered.pending;
          const module = 'export default () => binding => () => `new:${binding.name}`;\n';
          const digest = 'sha256:' + createHash('sha256').update(module).digest('hex');
          const replaced = await provider.receiveLocalCallback?.({ slot, expected: initial, compatibilityId,
            bindings: [], artifact: { digest, module }, isCurrent: () => true });
          if (replaced?.kind !== 'replaced') throw new Error('Expected a replacement');
          drained = replaced.drained;
          let completeDrain = false;
          void drained.then(() => { completeDrain = true; });
          assert.equal(await invokeApplicationMember(slot, factory => factory(context)()), 'new:sample');
          execute.open();
          await executed.pending;
          assert.equal(completeDrain, false);
        } finally {
          execute.open();
          complete.open();
          assert.equal(await inFlight, 'old:sample');
          await drained;
        }
      });
    }

    it('declines another compiler envelope and keeps serving the original', async () => {
      const slot = createApplicationMemberSlot<QueryHandler, object>({ compatibilityId, initial: original }, provider);
      const result = await deliver(slot, 'sha256:' + 'd'.repeat(64));
      assert.equal(result.kind, 'restart-required');
      assert.equal(slot.snapshot().artifactId, original.artifactId);
      assert.equal(await invokeApplicationMember(slot, handler => handler({ id: '7' }, { locale: 'en' })), 'original');
    });
  });
}

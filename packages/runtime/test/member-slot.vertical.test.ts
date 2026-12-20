import { describe, expect, it } from 'vitest';
import { type ApplicationMemberSlot, type ApplicationMemberSlotProvider, type ApplicationMemberSnapshot,
  applicationProcessMemberSlotProvider, createApplicationMemberSlot, invokeApplicationMember } from '../src/member-slot.js';
import { applicationLocalCallbackConformance, applicationMemberSlotConformance } from '../src/member-slot-conformance.js';
import { applicationLocalMemberUpdateReason, decodeApplicationLocalMemberUpdateReply, decodeApplicationLocalMemberUpdateRequest, deliverApplicationLocalMemberUpdate } from '../src/local-member-update.js';
import { createHash } from 'node:crypto';

applicationMemberSlotConformance({ describe, it }, (compatibilityId, initial) => createApplicationMemberSlot({ compatibilityId, initial }), 'process');
it('selects the process replacement policy through the Local opt-out provider', async () => {
  const initial = { artifactId: 'first', generation: 1, handler: () => 'first' };
  const slot = createApplicationMemberSlot({ compatibilityId: 'neutral', initial }, applicationProcessMemberSlotProvider);
  let loaded = false;
  await expect(slot.replace({ expected: initial, isCurrent: () => true, load: () => { loaded = true; return () => 'second'; },
    candidate: { artifactId: 'second', compatibilityId: 'neutral', dependencyClosure: {} } }))
    .resolves.toEqual({ kind: 'restart-required', reason: 'process' });
  expect(loaded).toBe(false);
  expect(slot.snapshot()).toEqual(initial);
});

// A minimal neutral in-process provider: it evaluates the import-free factory
// with the delivered bindings and swaps the handler under the expected version.
const compatibility = new WeakMap<object, string>();
const neutralInProcessProvider: ApplicationMemberSlotProvider<object> = {
  create<Handler>(definition: { readonly compatibilityId: string; readonly initial: ApplicationMemberSnapshot<Handler> }) {
    type Generation = { readonly snapshot: ApplicationMemberSnapshot<Handler>; leases: number; onDrain?: () => void };
    let current: Generation = { snapshot: definition.initial, leases: 0 };
    const slot: ApplicationMemberSlot<Handler, object> = {
      snapshot: () => current.snapshot,
      acquire() {
        const generation = current;
        generation.leases++;
        let released = false;
        return { snapshot: generation.snapshot, release() {
          if (released) return;
          released = true;
          if (--generation.leases === 0) generation.onDrain?.();
        } };
      },
      async replace(request) {
        if (request.candidate.compatibilityId !== definition.compatibilityId) return { kind: 'restart-required', reason: 'compatibility' };
        const previous = current, snapshot = previous.snapshot;
        if (request.expected.generation !== snapshot.generation || request.expected.artifactId !== snapshot.artifactId) return { kind: 'stale', current: snapshot };
        if (request.candidate.artifactId === snapshot.artifactId) return { kind: 'unchanged', current: snapshot };
        const handler = await request.load(request.candidate.dependencyClosure);
        if (!request.isCurrent()) throw new Error('neutral owner lost');
        if (current !== previous) return { kind: 'stale', current: current.snapshot };
        current = { snapshot: { artifactId: request.candidate.artifactId, generation: snapshot.generation + 1, handler }, leases: 0 };
        const drained = previous.leases === 0 ? Promise.resolve() : new Promise<void>(resolve => { previous.onDrain = resolve; });
        return { kind: 'replaced', current: current.snapshot, drained };
      },
    };
    compatibility.set(slot, definition.compatibilityId);
    return slot;
  },
  async receiveLocalCallback(request) {
    if (compatibility.get(request.slot) !== request.compatibilityId) return { kind: 'restart-required', reason: 'compatibility' };
    // static-import-exception: evaluates the verified import-free callback module under test.
    const factory: unknown = (await import(`data:text/javascript;base64,${Buffer.from(request.artifact.module).toString('base64')}`)).default;
    if (typeof factory !== 'function') return { kind: 'restart-required', reason: 'compatibility', detail: 'no factory export' };
    const handler = Reflect.apply(factory, undefined, [...request.bindings]);
    return request.slot.replace({ expected: request.expected, isCurrent: request.isCurrent, load: () => handler,
      candidate: { artifactId: request.artifact.digest, compatibilityId: request.compatibilityId, dependencyClosure: {} } });
  },
};
applicationLocalCallbackConformance({ describe, it }, neutralInProcessProvider);

it('uses the selected slot for requests and preserves their admitted context', async () => {
  const context = Object.freeze({ models: {}, authority: {} });
  const definition = { compatibilityId: 'neutral', initial: { generation: 1, artifactId: 'first', handler: () => undefined } };
  let acquired = 0, released = 0;
  const slot = createApplicationMemberSlot(definition, {
    create(input) {
      expect(input).toBe(definition);
      const fallback = createApplicationMemberSlot(input);
      return { ...fallback, acquire() {
        acquired++;
        return { snapshot: fallback.snapshot(), release() { released++; } };
      } };
    },
  });
  await expect(invokeApplicationMember(slot, async handler => {
    expect(handler).toBe(definition.initial.handler);
    expect(released).toBe(0);
    return context;
  })).resolves.toBe(context);
  expect([acquired, released]).toEqual([1, 1]);
  // Reflect permits exercising a misconfigured JS export without erasing the public type.
  expect(() => Reflect.apply(createApplicationMemberSlot, undefined, [definition, undefined]))
    .toThrow('LOCAL_MEMBER_SLOT_PROVIDER_INVALID');
});

it('carries a bounded reason only on a declined worker reply', () => {
  const module = 'export default (database) => (async () => database);\n';
  const request = decodeApplicationLocalMemberUpdateRequest(JSON.stringify({ version: 'archimancy.local-member-update/v1', sequence: 1, pid: 42,
    memberId: 'query.neutral', expectedGeneration: 1, expectedArtifactId: null, compatibilityId: 'sha256:' + 'a'.repeat(64),
    bindingNames: ['database'], artifact: { digest: 'sha256:' + createHash('sha256').update(module).digest('hex'), module } }));
  if (!request) throw new Error('NEUTRAL_REQUEST_REQUIRED');
  const reply = (outcome: string, generation: number, reason: string) => decodeApplicationLocalMemberUpdateReply(JSON.stringify({
    version: 'archimancy.local-member-update/v1', sequence: 1, pid: 42, outcome, generation, reason }), request);
  expect(reply('restart-required', 1, 'missing binding helper')?.reason).toBe('missing binding helper');
  expect(reply('replaced', 2, '')?.outcome).toBe('replaced');
  expect(reply('replaced', 2, 'unexpected')).toBeUndefined();
  expect(reply('restart-required', 1, '')).toBeUndefined();
  expect(reply('restart-required', 1, 'x'.repeat(300))).toBeUndefined();
  expect(applicationLocalMemberUpdateReason('x'.repeat(300))).toHaveLength(256);
  expect(applicationLocalMemberUpdateReason('line\nbreak')).toBe('line?break');
});

it('installs a named-binding callback through the worker delivery and names seed and offer when compatibility differs', async () => {
  const seed = 'sha256:' + 'a'.repeat(64), offer = 'sha256:' + 'b'.repeat(64);
  const module = 'export default (database, helper) => (async (input) => helper(await database.read(input)));\n';
  const digest = 'sha256:' + createHash('sha256').update(module).digest('hex');
  type Handler = (input: string) => Promise<string>;
  const original: Handler = async () => 'original';
  const slot = createApplicationMemberSlot<Handler, object>({ compatibilityId: seed, initial: { artifactId: 'sha256:' + '0'.repeat(64), generation: 1, handler: original } }, neutralInProcessProvider);
  const members = new Map([['query.neutral', { slot, compatibilityId: seed, bindingNames: ['database', 'helper'],
    bindings: [{ read: async (input: string) => `row-${input}` }, (row: string) => row.toUpperCase()] }]]);
  const request = (compatibilityId: string) => {
    const decoded = decodeApplicationLocalMemberUpdateRequest(JSON.stringify({ version: 'archimancy.local-member-update/v1', sequence: 1, pid: 42,
      memberId: 'query.neutral', expectedGeneration: 1, expectedArtifactId: null, compatibilityId, bindingNames: ['database', 'helper'],
      artifact: { digest, module } }));
    if (!decoded) throw new Error('NEUTRAL_REQUEST_REQUIRED');
    return decoded;
  };
  const refused = await deliverApplicationLocalMemberUpdate(neutralInProcessProvider, members, request(offer), 42, () => true);
  expect(refused).toMatchObject({ outcome: 'restart-required', reason: `compatibility changed: seed ${seed} offer ${offer}` });
  expect(await invokeApplicationMember(slot, handler => handler('7'))).toBe('original');
  const installed = await deliverApplicationLocalMemberUpdate(neutralInProcessProvider, members, request(seed), 42, () => true);
  expect(installed).toMatchObject({ outcome: 'replaced', generation: 2, reason: '' });
  expect(await invokeApplicationMember(slot, handler => handler('7'))).toBe('ROW-7');
});

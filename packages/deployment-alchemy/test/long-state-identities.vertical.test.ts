import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PersistedState } from 'alchemy/State/State';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { applicationAlchemyStateService } from '../src/state.js';

function state(fqn: string): PersistedState {
  return { kind: 'resource', resourceType: 'Fixture.LongIdentity', namespace: undefined,
    fqn, logicalId: fqn, instanceId: 'inert-instance', providerVersion: 1, status: 'created',
    downstream: [], bindings: [], props: { revision: 'one' }, attr: { ready: true } };
}

it('round-trips canonical long resource and action identities without changing their logical keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-long-state-'));
  const fqn = `archimancy://applications/inert/providers/${'qualified%3Aidentity%7C'.repeat(30)}`;
  const coordinates = { stack: 'inert', stage: 'local' };
  try {
    const first = applicationAlchemyStateService({ root });
    await Effect.runPromise(first.set({ ...coordinates, fqn, value: state(fqn) }));
    await Effect.runPromise(first.set({ ...coordinates, fqn, value: { ...state(fqn), props: { revision: 'two' } } }));
    const action = fqn + '.action';
    const actionState: PersistedState = { kind: 'action', actionType: 'Fixture.LongAction', namespace: undefined,
      fqn: action, logicalId: action, status: 'ran', downstream: [], inputHash: 'inert-hash', input: {}, output: 7 };
    await Effect.runPromise(first.set({ ...coordinates, fqn: action, value: actionState }));
    const restored = applicationAlchemyStateService({ root });
    expect(await Effect.runPromise(restored.get({ ...coordinates, fqn }))).toMatchObject({ fqn, props: { revision: 'two' } });
    expect(await Effect.runPromise(restored.get({ ...coordinates, fqn: action }))).toEqual(actionState);
    expect(await Effect.runPromise(restored.list(coordinates))).toEqual([fqn, action]);
    expect((await readdir(join(root, 'alchemy-state', 'inert', 'local'))).every(name => name.length < 200)).toBe(true);
    await Effect.runPromise(restored.delete({ ...coordinates, fqn }));
    expect(await Effect.runPromise(restored.list(coordinates))).toEqual([action]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps short historical filenames and rejects mismatched state identities', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-long-state-'));
  const coordinates = { stack: 'inert', stage: 'local' };
  try {
    const service = applicationAlchemyStateService({ root });
    await Effect.runPromise(service.set({ ...coordinates, fqn: 'short', value: state('short') }));
    const directory = join(root, 'alchemy-state', 'inert', 'local');
    expect(await readdir(directory)).toContain(Buffer.from('short').toString('base64url') + '.json');
    const longestLegacy = 'x'.repeat(156); // 208 encoded bytes + 46 atomic-write suffix bytes.
    await Effect.runPromise(service.set({ ...coordinates, fqn: longestLegacy, value: state(longestLegacy) }));
    expect(await readdir(directory)).toContain(Buffer.from(longestLegacy).toString('base64url') + '.json');
    await expect(Effect.runPromise(service.set({ ...coordinates, fqn: 'short', value: state('different') })))
      .rejects.toThrow('state identity does not match its key');
    const fqn = 'long.'.repeat(100);
    await Effect.runPromise(service.set({ ...coordinates, fqn, value: state(fqn) }));
    const path = (await readdir(directory)).find(name => name.startsWith('fqn-sha256.') && name.endsWith('.json'));
    if (!path) throw new Error('Expected bounded hashed filename');
    await writeFile(join(directory, path), JSON.stringify(state(fqn + '.foreign')));
    await expect(Effect.runPromise(service.list(coordinates))).rejects.toThrow('hashed state identity does not match its key');
    await expect(Effect.runPromise(service.get({ ...coordinates, fqn }))).rejects.toThrow('persisted state identity does not match its key');
  } finally { await rm(root, { recursive: true, force: true }); }
});

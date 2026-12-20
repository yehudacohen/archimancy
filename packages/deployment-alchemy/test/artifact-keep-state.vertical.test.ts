import { mkdtemp, readdir, rm, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PersistedState } from 'alchemy/State/State';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { applicationAlchemyStateService, inspectApplicationAlchemyArtifactKeepSet, assertApplicationAlchemyArtifactKeepSetCurrent } from '../src/state.js';
const key = { stack: 'neutral', stage: 'local' };
const id = (n: number) => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
function state(n: number, fqn = 'neutral::build'): Extract<PersistedState, { status: 'created' }> {
  return { resourceType: 'Archimancy.Build', namespace: undefined, fqn, logicalId: fqn,
    instanceId: 'neutral-instance', providerVersion: 1, status: 'created', downstream: [], bindings: [],
    props: {}, attr: { baselineReference: id(n), artifactReference: id(n + 100) } };
}
it('uses the actual state writer and preserves previous successful output across a failed/transitional update', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-keep-state-'));
  try {
    const store = applicationAlchemyStateService({ root }), fqn = 'neutral::build';
    await Effect.runPromise(store.set({ ...key, fqn, value: state(1) }));
    await Effect.runPromise(store.set({ ...key, fqn, value: state(2) }));
    await Effect.runPromise(Reflect.apply(store.set, store, [{ ...key, fqn, value: { ...state(2), status: 'updated', instanceId: 'same-output-new-incarnation' } }]));
    const { attr: _newOutput, ...pending } = state(3);
    const transient = { ...pending, status: 'updating', old: { props: state(2).props, attr: state(2).attr, bindings: [] } };
    await Effect.runPromise(Reflect.apply(store.set, store, [{ ...key, fqn, value: transient }]));
    const kept = await inspectApplicationAlchemyArtifactKeepSet({ root, ...key, resourceFqns: [fqn] });
    expect(kept.manifest.resources.find(row => row.version === 'last-successful')?.state.references)
      .toContainEqual({ kind: 'build-baseline', baselineReference: id(2), artifactReference: id(102) });
    expect(kept.manifest.resources.find(row => row.version === 'previous-successful')?.state.references)
      .toContainEqual({ kind: 'build-baseline', baselineReference: id(1), artifactReference: id(101) });
    expect(kept.manifest.resources.find(row => row.version === 'current')?.state.coverage).toBe('incomplete-artifact');
    expect(kept.manifest.deletionAuthority).toBe(false); expect(kept.manifest.liveUseCovered).toBe(false);
    await assertApplicationAlchemyArtifactKeepSetCurrent(kept);
    await expect(assertApplicationAlchemyArtifactKeepSetCurrent({ manifest: kept.manifest })).rejects.toThrow('UNISSUED');
    await Effect.runPromise(store.set({ ...key, fqn, value: state(4) }));
    await expect(assertApplicationAlchemyArtifactKeepSetCurrent(kept)).rejects.toThrow('UNAVAILABLE');
  } finally { await rm(root, { recursive: true, force: true }); }
});
it('does not rotate old success for identical output or expose success sidecars as resources, including long keys', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-keep-long-'));
  try {
    const store = applicationAlchemyStateService({ root }), fqn = 'x'.repeat(156);
    await Effect.runPromise(store.set({ ...key, fqn, value: state(1, fqn) }));
    await Effect.runPromise(store.set({ ...key, fqn, value: state(1, fqn) }));
    expect(await Effect.runPromise(store.list(key))).toEqual([fqn]);
    expect((await readdir(join(root, 'alchemy-state', key.stack, key.stage))).every(name => name.length <= 255)).toBe(true);
    const kept = await inspectApplicationAlchemyArtifactKeepSet({ root, ...key, resourceFqns: [fqn, 'not-recorded'] });
    expect(kept.manifest.missingCurrentResources).toEqual(['not-recorded']);
    expect(kept.manifest.resources.some(row => row.version === 'previous-successful')).toBe(false);
    await Effect.runPromise(store.set({ ...key, fqn: 'not-recorded', value: state(2, 'not-recorded') }));
    await expect(assertApplicationAlchemyArtifactKeepSetCurrent(kept)).rejects.toThrow('UNAVAILABLE');
    const next = await inspectApplicationAlchemyArtifactKeepSet({ root, ...key, resourceFqns: [fqn] });
    await Effect.runPromise(store.delete({ ...key, fqn }));
    await expect(assertApplicationAlchemyArtifactKeepSetCurrent(next)).rejects.toThrow('UNAVAILABLE');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('seeds preservation history from a real old-format successful state before the first new write', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-keep-legacy-state-'));
  try {
    const fqn = 'neutral::build', directory = join(root, 'alchemy-state', key.stack, key.stage);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, Buffer.from(fqn).toString('base64url') + '.json'), JSON.stringify(state(1)), { mode: 0o600 });
    const store = applicationAlchemyStateService({ root });
    await Effect.runPromise(store.set({ ...key, fqn, value: state(2) }));
    const keep = await inspectApplicationAlchemyArtifactKeepSet({ root, ...key, resourceFqns: [fqn] });
    expect(keep.manifest.resources.find(row => row.version === 'previous-successful')?.state.references)
      .toContainEqual({ kind: 'build-baseline', baselineReference: id(1), artifactReference: id(101) });
    expect(keep.manifest.legacyArtifactsCovered).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

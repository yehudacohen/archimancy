import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { inspectReleasedV071NativeSource, releasedV071NativeSource } from '../src/local-native-v071-source-applicability.js';
import { createReleasedV071SourceSnapshot } from './fixtures/released-v071-source-snapshot.js';

const application = 'example';
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-v071-source-')));
  const snapshotRoot = join(root, 'released-v071-snapshot');
  const input: Parameters<typeof inspectReleasedV071NativeSource>[0] = { snapshotRoot, application, environment: 'retained' };
  return { root, snapshotRoot, input };
}

test('exact release and missing private snapshot cannot confer native source authority', async () => {
  const f = await fixture();
  try {
    expect(releasedV071NativeSource).toMatchObject({ version: '0.7.1',
      commit: '3d482707d70e868c9e20267650c9ebfda573bc98', lifecycle: 'typekro-alchemy', nativeLocalFence: false });
    expect(await inspectReleasedV071NativeSource(f.input)).toMatchObject({ state: 'no-snapshot',
      transfer: 'offline-quiescent-required', migration: { state: 'blocked', code: 'V071_SOURCE_RECEIPT_MISSING' } });
    expect(await inspectReleasedV071NativeSource({ ...f.input, environment: 'fresh' })).toMatchObject({
      migration: { state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' } });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('distinguishes an absent snapshot parent from a missing snapshot and an incomplete sealed snapshot without granting authority', async () => {
  const f = await fixture();
  try {
    const environments: readonly ('fresh' | 'retained')[] = ['fresh', 'retained'];
    for (const environment of environments) {
      expect(await inspectReleasedV071NativeSource({ ...f.input, environment,
        snapshotRoot: join(f.root, 'absent-parent', 'snapshot') })).toMatchObject({
        state: 'unqualified', reason: 'SNAPSHOT_PARENT_ABSENT',
        migration: { state: 'blocked', code: 'V071_SOURCE_IDENTITY_AMBIGUOUS' },
      });
    }
    expect(await inspectReleasedV071NativeSource({ ...f.input, environment: 'fresh' })).toMatchObject({
      state: 'no-snapshot', reason: 'NO_SNAPSHOT_IS_NOT_FRESH_PROOF',
      migration: { state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' },
    });
    await mkdir(f.snapshotRoot, { mode: 0o500 });
    expect(await inspectReleasedV071NativeSource(f.input)).toMatchObject({
      state: 'unqualified', reason: 'SNAPSHOT_RACED_OR_INCOMPLETE',
      migration: { state: 'blocked', code: 'V071_SOURCE_IDENTITY_AMBIGUOUS' },
    });
  } finally {
    await chmod(f.snapshotRoot, 0o700).catch(() => {});
    await rm(f.root, { recursive: true, force: true });
  }
});

test('sealed candidate binds exact graph bytes, alternate out-dir and nonsecret stack identity/inventory', async () => {
  const f = await fixture();
  const s = await createReleasedV071SourceSnapshot(f.root, application, 'alternate-output/typekro/application-deployment-graph.json');
  try {
    const first = await inspectReleasedV071NativeSource(f.input);
    expect(first).toMatchObject({ state: 'kubernetes-alchemy-candidate', transfer: 'offline-quiescent-required',
      migration: { state: 'blocked', code: 'V071_SOURCE_CODEC_UNAVAILABLE' } });
    expect(first.migration.assessmentDigest).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(await inspectReleasedV071NativeSource(f.input)).toEqual(first);
    await s.rewriteGraph({ ...s.graph, sourceRevision: 'changed-bytes' });
    const changed = await inspectReleasedV071NativeSource(f.input);
    expect(changed.state).toBe('kubernetes-alchemy-candidate');
    expect(changed.migration.code).toBe(first.migration.code);
    expect(changed.migration.assessmentDigest).not.toBe(first.migration.assessmentDigest);
    await s.reopen();
    const sibling = join(s.root, 'alchemy-state', s.key, 'installation', 'c2libGluZw.json');
    await writeFile(sibling, 'second-opaque-body');
    await chmod(sibling, 0o400);
    for (const directory of [...s.directories].reverse()) await chmod(directory, 0o500);
    const added = await inspectReleasedV071NativeSource(f.input);
    expect(added.state).toBe('kubernetes-alchemy-candidate');
    expect(added.migration.assessmentDigest).not.toBe(changed.migration.assessmentDigest);
  } finally { await s.reopen(); await rm(f.root, { recursive: true, force: true }); }
});

test('foreign, empty or uncertain stack/identity inventory cannot become an application candidate', async () => {
  const f = await fixture();
  const s = await createReleasedV071SourceSnapshot(f.root, application);
  try {
    await s.reopen();
    await rm(join(s.root, 'alchemy-state', s.key), { recursive: true });
    await mkdir(join(s.root, 'alchemy-state', `archimancy-foreign-${'a'.repeat(24)}`));
    for (const directory of s.directories.slice(0, 3).reverse()) await chmod(directory, 0o500);
    expect(await inspectReleasedV071NativeSource(f.input)).toMatchObject({ state: 'unqualified',
      migration: { code: 'V071_SOURCE_IDENTITY_AMBIGUOUS' } });
    await chmod(join(s.root, 'alchemy-state'), 0o700);
    await rm(join(s.root, 'alchemy-state', `archimancy-foreign-${'a'.repeat(24)}`), { recursive: true });
    await mkdir(join(s.root, 'alchemy-state', s.key, 'installation'), { recursive: true });
    for (const directory of [...s.directories].reverse()) await chmod(directory, 0o500);
    expect((await inspectReleasedV071NativeSource(f.input)).state).toBe('unqualified');
  } finally { await s.reopen(); await rm(f.root, { recursive: true, force: true }); }
});

test('live project ancestor swaps never redirect reads outside the private snapshot; snapshot symlink fails closed', async () => {
  const f = await fixture();
  const s = await createReleasedV071SourceSnapshot(f.root, application);
  try {
    const initial = await inspectReleasedV071NativeSource(f.input);
    const live = join(f.root, 'live-project');
    await mkdir(live);
    await writeFile(join(live, 'application-deployment-graph.json'), '{');
    const swapping = (async () => {
      for (let index = 0; index < 16; index += 1) {
        await symlink(index % 2 ? '/private/tmp/foreign-source' : live, join(live, '.archimancy'));
        await rm(join(live, '.archimancy'));
      }
    })();
    const observations = await Promise.all(Array.from({ length: 8 }, () => inspectReleasedV071NativeSource(f.input)));
    await swapping;
    expect(observations).toEqual(Array.from({ length: 8 }, () => initial));
    await s.reopen();
    await rm(join(s.root, 'identities', `${s.key}.json`));
    await symlink(join(live, 'application-deployment-graph.json'), join(s.root, 'identities', `${s.key}.json`));
    for (const directory of [...s.directories].reverse()) await chmod(directory, 0o500);
    expect((await inspectReleasedV071NativeSource(f.input)).state).toBe('unqualified');
  } finally { await s.reopen(); await rm(f.root, { recursive: true, force: true }); }
});

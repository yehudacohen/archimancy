// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Real neutral filesystem transitions at the original call/observation boundary.
// No SDK, loader, build, application, provider or execution authority.
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { ArtifactWitnessSession, artifactAccess, artifactExistsSync, artifactStatSync, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';

const transition = vi.hoisted(() => ({
  exists: undefined as undefined | (() => void),
  stat: undefined as undefined | (() => void),
  access: undefined as undefined | (() => void),
  failure: undefined as unknown,
  statCalls: 0,
})); // typecast: inert fault scheduling only; no builder or authority is supplied.
vi.mock('node:fs', async original => {
  const actual = await original<typeof import('node:fs')>();
  return { ...actual,
    existsSync: (...args: Parameters<typeof actual.existsSync>) => {
      const value = actual.existsSync(...args); const change = transition.exists; transition.exists = undefined; change?.(); return value;
    },
    statSync: (...args: Parameters<typeof actual.statSync>) => {
      transition.statCalls++;
      try {
        const value = Reflect.apply(actual.statSync, actual, args);
        const change = transition.stat; transition.stat = undefined; change?.(); return value;
      } catch (cause) {
        transition.failure = cause;
        const change = transition.stat; transition.stat = undefined; change?.(); throw cause;
      }
    },
  };
});
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual, access: async (...args: Parameters<typeof actual.access>) => {
    try {
      await actual.access(...args); const change = transition.access; transition.access = undefined; change?.();
    } catch (cause) {
      transition.failure = cause;
      const change = transition.access; transition.access = undefined; change?.(); throw cause;
    }
  } };
});
afterEach(() => { transition.exists = undefined; transition.stat = undefined; transition.access = undefined; transition.failure = undefined; transition.statCalls = 0; });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-consumed-probe-')), path = join(root, 'package.json');
  return { path, close: () => rm(root, { recursive: true, force: true }) };
}
it('keeps an absent existence result from being rebaselined to a newly present file', async () => {
  const f = await fixture();
  try {
    const session = new ArtifactWitnessSession(); transition.exists = () => writeFileSync(f.path, '{}');
    expect(session.run(() => artifactExistsSync(f.path))).toBe(false);
    expect(session.snapshot().ineligible).toContain('probe-changed');
    expect(await revalidateArtifactFileWitnesses(session.snapshot())).toBe('probe-changed');
  } finally { await f.close(); }
});
it('keeps a present existence result from being rebaselined to absence', async () => {
  const f = await fixture();
  try {
    await writeFile(f.path, '{}'); const session = new ArtifactWitnessSession(); transition.exists = () => rmSync(f.path);
    expect(session.run(() => artifactExistsSync(f.path))).toBe(true);
    expect(session.snapshot().ineligible).toContain('probe-changed');
  } finally { await f.close(); }
});
it.each(['file', 'directory'] as const)('records the original %s Stat result rather than a later kind', async kind => {
  const f = await fixture();
  try {
    if (kind === 'file') await writeFile(f.path, '{}'); else mkdirSync(f.path);
    const session = new ArtifactWitnessSession(); transition.stat = () => {
      rmSync(f.path, { recursive: true });
      if (kind === 'file') mkdirSync(f.path); else writeFileSync(f.path, '{}');
    };
    const observed = session.run(() => artifactStatSync(f.path));
    expect(observed.isFile()).toBe(kind === 'file');
    expect(session.snapshot().probes).toEqual([{ path: f.path, present: true, kind }]);
    expect(await revalidateArtifactFileWitnesses(session.snapshot())).toBe('probe-changed');
  } finally { await f.close(); }
});
it('records a successful Stat from its actual result without a second observation read', async () => {
  const f = await fixture();
  try {
    await writeFile(f.path, '{}'); const session = new ArtifactWitnessSession(); transition.statCalls = 0;
    expect(session.run(() => artifactStatSync(f.path)).isFile()).toBe(true);
    expect(transition.statCalls).toBe(1); expect(session.snapshot().ineligible).toEqual([]);
  } finally { await f.close(); }
});
it('preserves the exact failed Stat error and refuses a file appearing during failure recording', async () => {
  const f = await fixture();
  try {
    const session = new ArtifactWitnessSession(); transition.stat = () => writeFileSync(f.path, '{}');
    let failure: unknown;
    try { session.run(() => artifactStatSync(f.path)); } catch (cause) { failure = cause; }
    expect(failure).toBe(transition.failure);
    expect(session.snapshot().ineligible).toContain('probe-changed');
  } finally { await f.close(); }
});
it('preserves the exact failed access error and refuses a file appearing during failure recording', async () => {
  const f = await fixture();
  try {
    const session = new ArtifactWitnessSession(); transition.access = () => writeFileSync(f.path, '{}');
    let failure: unknown;
    try { await session.run(() => artifactAccess(f.path)); } catch (cause) { failure = cause; }
    expect(failure).toBe(transition.failure);
    expect(session.snapshot().ineligible).toContain('probe-changed');
  } finally { await f.close(); }
});
it('preserves successful access but refuses disappearance before observation', async () => {
  const f = await fixture();
  try {
    await writeFile(f.path, '{}'); const session = new ArtifactWitnessSession(); transition.access = () => rmSync(f.path);
    await expect(session.run(() => artifactAccess(f.path))).resolves.toBeUndefined();
    expect(session.snapshot().ineligible).toContain('probe-changed');
  } finally { await f.close(); }
});
it('keeps unchanged positive, negative and directory probes eligible for fresh verification', async () => {
  const f = await fixture();
  try {
    const session = new ArtifactWitnessSession();
    expect(session.run(() => artifactExistsSync(f.path))).toBe(false);
    session.run(() => artifactStatSync(join(f.path, '..')));
    await expect(session.run(() => artifactAccess(join(f.path, '..')))).resolves.toBeUndefined();
    expect(session.snapshot().ineligible).toEqual([]);
    expect(await revalidateArtifactFileWitnesses(session.snapshot())).toBeUndefined();
    await writeFile(f.path, '{}');
    expect(await revalidateArtifactFileWitnesses(session.snapshot())).toBe('probe-changed');
  } finally { await f.close(); }
});
it('does not change unscoped calls or record anything in a separate session', async () => {
  const f = await fixture();
  try {
    const session = new ArtifactWitnessSession();
    expect(artifactExistsSync(f.path)).toBe(false);
    await writeFile(f.path, '{}'); expect(artifactStatSync(f.path).isFile()).toBe(true); await artifactAccess(f.path);
    expect(existsSync(f.path)).toBe(true); expect(session.snapshot().probes).toEqual([]);
  } finally { await f.close(); }
});
it('does not clear an earlier mismatch after the pathname is restored', async () => {
  const f = await fixture();
  try {
    const session = new ArtifactWitnessSession(); transition.exists = () => writeFileSync(f.path, '{}');
    session.run(() => artifactExistsSync(f.path)); rmSync(f.path);
    session.run(() => artifactExistsSync(f.path));
    expect(session.snapshot().ineligible).toContain('probe-changed');
  } finally { await f.close(); }
});

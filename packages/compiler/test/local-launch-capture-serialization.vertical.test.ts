// Real filesystem bytes and maintained OCI layout; no workload/build/provider effects.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it, vi } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { captureLocalRuntimeLaunchIdentities } from '../src/local-runtime-launch-identity.js';

interface Barrier { readonly wait: Promise<void>; readonly release: () => void; }
interface SourceRead {
  metadataStarted: boolean;
  readStarted: boolean;
  readonly metadataReady: Barrier;
  readonly readReady: Barrier;
  readonly releaseRead: Barrier;
  readonly readFinished: Barrier;
}
interface Reads {
  readonly sources: Map<string, SourceRead>;
  metadataRelease: Barrier | undefined;
  active: number;
  peak: number;
  sourcePaths: string[];
}
const reads = vi.hoisted((): Reads => ({ sources: new Map(), metadataRelease: undefined, active: 0, peak: 0, sourcePaths: [] }));

vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    lstat: async (...args: Parameters<typeof original.lstat>) => {
      const control = typeof args[0] === 'string' ? reads.sources.get(args[0]) : undefined;
      const release = reads.metadataRelease;
      if (!control || !release) return original.lstat(...args);
      control.metadataStarted = true;
      const metadata = await original.lstat(...args);
      control.metadataReady.release();
      await release.wait;
      return metadata;
    },
    readFile: async (...args: Parameters<typeof original.readFile>) => {
      const control = typeof args[0] === 'string' ? reads.sources.get(args[0]) : undefined;
      if (!control) return original.readFile(...args);
      control.readStarted = true;
      reads.sourcePaths.push(String(args[0]));
      reads.active += 1;
      reads.peak = Math.max(reads.peak, reads.active);
      try {
        // Complete the actual filesystem read, then hold its actual bytes.
        // The test never substitutes fake bytes or a fake launch-proof function.
        const content = await original.readFile(...args);
        control.readReady.release();
        await control.releaseRead.wait;
        return content;
      } finally {
        reads.active -= 1;
        control.readFinished.release();
      }
    },
  };
});

function barrier(): Barrier {
  let release: () => void = () => { throw new Error('UNINITIALIZED_NEUTRAL_BARRIER'); };
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}
function track(artifacts: readonly ApplicationRuntimeArtifact[]) {
  reads.metadataRelease = barrier();
  reads.active = 0; reads.peak = 0; reads.sourcePaths = [];
  for (const artifact of artifacts) reads.sources.set(artifact.source, {
    metadataStarted: false, readStarted: false,
    metadataReady: barrier(), readReady: barrier(), releaseRead: barrier(), readFinished: barrier(),
  });
}
function control(source: string): SourceRead {
  const value = reads.sources.get(source);
  if (!value) throw new Error('MISSING_NEUTRAL_SOURCE_CONTROL');
  return value;
}
async function releaseInitialReads() {
  // capture() reaches lstat before its first await. Snapshot only captures that
  // the real helper has already started, so no timer/absence guess is required.
  const started = [...reads.sources.values()].filter(value => value.metadataStarted);
  expect(started.length).toBeGreaterThan(0);
  await Promise.all(started.map(value => value.metadataReady.wait));
  reads.metadataRelease?.release();
  await Promise.all(started.map(value => value.readReady.wait));
}
function releaseAll() {
  reads.metadataRelease?.release();
  for (const value of reads.sources.values()) value.releaseRead.release();
}
async function finishReads() {
  await Promise.all([...reads.sources.values()].filter(value => value.readStarted).map(value => value.readFinished.wait));
  reads.sources.clear(); reads.metadataRelease = undefined;
}

async function artifact(root: string, name: string): Promise<ApplicationRuntimeArtifact> {
  const directory = join(root, name); await mkdir(directory, { recursive: true });
  const source = join(directory, 'runtime.mjs');
  const bytes = `import {createServer} from 'node:http'; export const body=${JSON.stringify(name)};`;
  await writeFile(source, bytes);
  const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-serial-launch', workloadName: name,
    role: 'http', artifactDir: directory, sourcePath: source, sourceDigest: digest, entrypoint: '/app/runtime.mjs',
    baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
  if (!isShaDigest(container.sourceDigest)) throw new Error('Missing maintained OCI identity');
  return { nodeId: 'server.' + name, name, role: 'http', source, digest,
    container: { ...container, sourceDigest: container.sourceDigest }, executionNodeIds: ['server.' + name],
    databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } };
}
type Outcome = { readonly ok: true; readonly value: Awaited<ReturnType<typeof captureLocalRuntimeLaunchIdentities>> }
  | { readonly ok: false; readonly cause: unknown };
function observe(artifacts: readonly ApplicationRuntimeArtifact[]): Promise<Outcome> {
  return captureLocalRuntimeLaunchIdentities(artifacts).then<Outcome, Outcome>(
    value => ({ ok: true, value }), cause => ({ ok: false, cause }));
}

it('captures at most one real source buffer at a time and preserves ordered nominal results', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-serial-launch-'));
  let pending: Promise<Outcome> | undefined;
  try {
    const first = await artifact(root, 'alpha'), second = await artifact(root, 'beta');
    const unsupported: ApplicationRuntimeArtifact = { ...first, role: 'operator', nodeId: 'operator.neutral' };
    track([first, second]);
    pending = observe([first, unsupported, second]);
    await releaseInitialReads();
    // A Promise.all revert holds both completed real reads here and fails this
    // observation deterministically. finally still releases and joins both.
    expect(reads.peak).toBe(1);
    expect(reads.active).toBe(1);
    expect(reads.sourcePaths).toEqual([first.source]);
    control(first.source).releaseRead.release();
    await control(second.source).readReady.wait;
    expect(reads.active).toBe(1);
    expect(reads.peak).toBe(1);
    expect(reads.sourcePaths).toEqual([first.source, second.source]);
    control(second.source).releaseRead.release();
    const result = await pending;
    if (!result.ok) throw result.cause;
    expect(result.value).toHaveLength(3);
    expect(result.value[0]?.artifact.source).toBe(first.source);
    expect(result.value[1]).toBeUndefined();
    expect(result.value[2]?.artifact.source).toBe(second.source);
    expect(result.value[0]?.artifact.digest).toBe(first.digest);
    expect(result.value[2]?.artifact.digest).toBe(second.digest);
    expect(Object.isFrozen(result.value[0])).toBe(true);
    expect(Object.isFrozen(result.value[2])).toBe(true);
  } finally {
    releaseAll();
    if (pending) await pending;
    await finishReads();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

it('refuses the first bad digest before reading a later artifact', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-serial-launch-refusal-'));
  let pending: Promise<Outcome> | undefined;
  try {
    const first = await artifact(root, 'alpha'), second = await artifact(root, 'beta');
    track([first, second]);
    // Both negative-control sources have bad digests, so even a Promise.all
    // reversion cannot continue into later layout reads after the joined gates.
    const badDigest: `sha256:${string}` = `sha256:${'0'.repeat(64)}`;
    pending = observe([{ ...first, digest: badDigest }, { ...second, digest: badDigest }]);
    await releaseInitialReads();
    control(first.source).releaseRead.release();
    const result = await pending;
    expect(result.ok).toBe(false);
    if (result.ok) throw new Error('Bad source unexpectedly acquired a launch proof');
    expect(result.cause).toBeInstanceOf(Error);
    expect(result.cause).toHaveProperty('message', 'LOCAL_RUNTIME_LAUNCH_SOURCE_CHANGED');
    expect(reads.sourcePaths).toEqual([first.source]);
    expect(control(second.source).metadataStarted).toBe(false);
    expect(reads.peak).toBe(1);
  } finally {
    releaseAll();
    if (pending) await pending;
    await finishReads();
    await rm(root, { recursive: true, force: true });
  }
}, 15000);

function isShaDigest(value: string): value is `sha256:${string}` { return /^sha256:[a-f0-9]{64}$/u.test(value); }

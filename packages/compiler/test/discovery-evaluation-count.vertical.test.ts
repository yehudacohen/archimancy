// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BuildOptions, Metafile } from 'esbuild';
import { afterEach, expect, it, vi } from 'vitest';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { assertOwnedCompilerDiscoverySourceCurrent, assertPreparedCompilerDiscoveryCurrent, currentOwnedDiscoveryInputDirectories, discoverEntrypointExports, withOwnedCompilerDiscoverySnapshot } from '../src/pipeline/entrypoint-discovery.js';
import { withDiscoveryTemporaryRoot } from '../src/pipeline/entrypoint-discovery-cleanup.js';

const key = Symbol.for('neutral.compiler.evaluation-counter');
const source = `const key = Symbol.for('neutral.compiler.evaluation-counter'); globalThis[key] = (globalThis[key] ?? 0) + 1; export const neutralValue = 1;`;
const digest = 'sha256:' + createHash('sha256').update(source).digest('hex');
const builds = vi.hoisted(() => ({ calls: 0, source: undefined as string | undefined, metafile: undefined as Metafile | undefined }));
// The bundler is an inert file producer. The maintained discovery importer,
// export inspection, owning snapshot and final byte reproof actually execute.
// No esbuild service, discovery Worker or application/provider process starts.
vi.mock('../src/bundling/observed-esbuild.js', async original => ({
  ...await original<typeof import('../src/bundling/observed-esbuild.js')>(),
  async build(options: BuildOptions) {
    if (!options.outfile) throw new Error('MISSING_NEUTRAL_OUTPUT');
    builds.calls++; await writeFile(options.outfile, builds.source ?? source);
    return { errors: [], warnings: [], ...(builds.metafile ? { metafile: builds.metafile } : {}) };
  },
}));
const roots: string[] = [];
afterEach(async () => { builds.calls = 0; builds.source = undefined; builds.metafile = undefined; Reflect.deleteProperty(globalThis, key); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

it('shares one actual module evaluation across concurrent reproof/emission discovery calls, then re-proves bytes without evaluation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-discovery-evaluation-')); roots.push(root);
  const observation = createCompilationObservation();
  await withDiscoveryTemporaryRoot(root, () => observation.run(() => withOwnedCompilerDiscoverySnapshot('/neutral/application.ts', digest, async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => discoverEntrypointExports('/neutral/application.ts')));
    expect(results.every(result => result.ok)).toBe(true);
    expect(results.every(result => result === results[0])).toBe(true);
    expect(Reflect.get(globalThis, key)).toBe(1); expect(builds.calls).toBe(1);
    await assertOwnedCompilerDiscoverySourceCurrent('/neutral/application.ts', digest);
    expect(builds.calls).toBe(2); expect(Reflect.get(globalThis, key)).toBe(1);
  })));
  expect(observation.snapshot().phases).toMatchObject([{ phase: 'discovery-evaluation', calls: 1, active: 0, failures: 0 }]);
  // Another compile owns a fresh module evaluation; no graph/callable or grant
  // is shared across owning scopes merely because source bytes match.
  await withDiscoveryTemporaryRoot(root, () => withOwnedCompilerDiscoverySnapshot('/neutral/application.ts', digest,
    () => discoverEntrypointExports('/neutral/application.ts')));
  expect(Reflect.get(globalThis, key)).toBe(2); expect(builds.calls).toBe(3);
});

it('refuses another entrypoint before the fake build or any module evaluation', async () => {
  await expect(withOwnedCompilerDiscoverySnapshot('/neutral/first.ts', digest,
    () => discoverEntrypointExports('/neutral/second.ts'))).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_ENTRYPOINT_MISMATCH' });
  expect(builds.calls).toBe(0); expect(Reflect.get(globalThis, key)).toBeUndefined();
});

it('refuses mismatched parent-bound bundle bytes before module evaluation and retains that refusal for the owning compile', async () => {
  const root = await mkdtemp(join(tmpdir(),'neutral-discovery-before-evaluation-')); roots.push(root);
  builds.source = source.replace('neutralValue = 1','neutralValue = 2');
  const observation = createCompilationObservation();
  await withDiscoveryTemporaryRoot(root, () => observation.run(() => withOwnedCompilerDiscoverySnapshot('/neutral/application.ts',digest,async () => {
    await expect(discoverEntrypointExports('/neutral/application.ts')).rejects.toMatchObject({ code:'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH' });
    expect(Reflect.get(globalThis,key)).toBeUndefined(); expect(builds.calls).toBe(1);
    builds.source = source;
    await expect(discoverEntrypointExports('/neutral/application.ts')).rejects.toMatchObject({ code:'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH' });
    expect(Reflect.get(globalThis,key)).toBeUndefined(); expect(builds.calls).toBe(1);
  })));
  expect(observation.snapshot().phases.some(row => row.phase === 'discovery-evaluation')).toBe(false);
});
it('shares a concurrent pre-evaluation refusal without importing or rebuilding the mismatched graph', async () => {
  const root = await mkdtemp(join(tmpdir(),'neutral-discovery-concurrent-refusal-')); roots.push(root);
  builds.source = source.replace('neutralValue = 1','neutralValue = 9');
  await withDiscoveryTemporaryRoot(root, () => withOwnedCompilerDiscoverySnapshot('/neutral/application.ts',digest,async () => {
    const results = await Promise.allSettled(Array.from({ length:12 },() => discoverEntrypointExports('/neutral/application.ts')));
    for (const result of results) {
      expect(result.status).toBe('rejected');
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ message:'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH',code:'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH' });
    }
    expect(builds.calls).toBe(1); expect(Reflect.get(globalThis,key)).toBeUndefined();
  }));
});
it('preserves ordinary discovery without a parent-bound snapshot and evaluates again in a new matching scope', async () => {
  const root = await mkdtemp(join(tmpdir(),'neutral-discovery-unbound-')); roots.push(root);
  builds.source = source.replace('neutralValue = 1','neutralValue = 3');
  await withDiscoveryTemporaryRoot(root,async () => {
    const unbound = await discoverEntrypointExports('/neutral/application.ts');
    expect(unbound.ok).toBe(true); expect(Reflect.get(globalThis,key)).toBe(1);
    const expected = 'sha256:' + createHash('sha256').update(builds.source ?? '').digest('hex');
    const bound = await withOwnedCompilerDiscoverySnapshot('/neutral/application.ts',expected,() => discoverEntrypointExports('/neutral/application.ts'));
    expect(bound.ok).toBe(true); expect(Reflect.get(globalThis,key)).toBe(2); expect(builds.calls).toBe(2);
  });
});

it('offers actual discovery directory candidates only within the matching owned evaluation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-discovery-directories-'));
  roots.push(root);
  const application = '/neutral/application.ts';
  builds.metafile = {
    inputs: { '/neutral/application.ts': { bytes: 5, imports: [] } },
    outputs: {
      'entrypoint.mjs': { bytes: 5, inputs: {}, exports: [],
        imports: [{ kind: 'import-statement', path: 'file:///neutral/vendor/index.js', external: true }],
      },
    },
  };
  await withDiscoveryTemporaryRoot(root, () => withOwnedCompilerDiscoverySnapshot(application, digest, async () => {
    expect(currentOwnedDiscoveryInputDirectories(application)).toBeUndefined();
    expect((await discoverEntrypointExports(application)).ok).toBe(true);
    expect(currentOwnedDiscoveryInputDirectories(application)).toEqual(['/neutral', '/neutral/vendor']);
    expect(currentOwnedDiscoveryInputDirectories('/neutral/other.ts')).toBeUndefined();
    expect(builds.calls).toBe(1);
  }));
  expect(currentOwnedDiscoveryInputDirectories(application)).toBeUndefined();
});

it('reuses the first prepared evaluation until its source proof misses, then evaluates the new bytes in a fresh scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-prepared-discovery-'));
  roots.push(root);
  const application = '/neutral/application.ts';
  await withDiscoveryTemporaryRoot(root, async () => {
    await withOwnedCompilerDiscoverySnapshot(application, undefined, async () => {
      const first = await discoverEntrypointExports(application);
      expect(first).toMatchObject({ ok: true, value: { sourceBundleDigest: digest } });
      await expect(assertPreparedCompilerDiscoveryCurrent(application, digest)).resolves.toBeUndefined();
      expect(await discoverEntrypointExports(application)).toBe(first);
      expect(Reflect.get(globalThis, key)).toBe(1);
      builds.source = source.replace('neutralValue = 1', 'neutralValue = 2');
      await expect(assertPreparedCompilerDiscoveryCurrent(application, digest)).rejects.toMatchObject({
        code: 'LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH',
      });
      expect(Reflect.get(globalThis, key)).toBe(1);
    });
    await expect(assertPreparedCompilerDiscoveryCurrent(application, digest)).rejects.toMatchObject({
      code: 'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH',
    });
    await withOwnedCompilerDiscoverySnapshot(application, undefined, async () => {
      const current = await discoverEntrypointExports(application);
      expect(current.ok).toBe(true);
      if (current.ok) expect(current.value.sourceBundleDigest).not.toBe(digest);
      expect(Reflect.get(globalThis, key)).toBe(2);
    });
  });
});

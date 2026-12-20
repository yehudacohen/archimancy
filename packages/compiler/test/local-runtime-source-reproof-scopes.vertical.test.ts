import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { withBundlingObservation, type BundlingObservation } from '../src/bundling/observed-esbuild.js';
import {
  assertOwnedCompilerDiscoverySourceCurrent,
  currentOwnedDiscoveryMaterialization,
  discoverEntrypointExports,
  rememberOwnedDiscoveryMaterialization,
  withOwnedCompilerDiscoverySnapshot,
} from '../src/pipeline/entrypoint-discovery.js';
import {
  LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, localRuntimeCompilerBinding, readLocalRuntimeCompilerDiscoveryContinuation,
  readLocalRuntimeCompilerProcessRequest, type LocalRuntimeCompilerEmissionDescriptor,
} from '../src/pipeline/local-runtime-compiler-process.js';
import { digestLocalRuntimeValue } from '../src/pipeline/local-runtime-value-digest.js';
import { compilationLocalApplicationWebArtifact, withCapturedLocalApplicationWebArtifact } from '../src/application-host/local-web-artifact.js';

it('names a different entrypoint requested inside the real owning discovery scope before bundling', async () => {
  await expect(withOwnedCompilerDiscoverySnapshot('/neutral/first.ts', 'sha256:' + 'a'.repeat(64),
    () => discoverEntrypointExports('/neutral/second.ts'))).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_ENTRYPOINT_MISMATCH' });
});

it('names a different web entrypoint inside the real capture scope', async () => {
  await expect(withCapturedLocalApplicationWebArtifact('/neutral/first.ts', undefined,
    () => compilationLocalApplicationWebArtifact('/neutral/second.ts'))).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH' });
});

it('names a missing web capture at the actual capture reader', async () => {
  await expect(withCapturedLocalApplicationWebArtifact('/neutral/first.ts', undefined,
    () => compilationLocalApplicationWebArtifact('/neutral/first.ts'))).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_MISSING' });
});

it('binds the warm compiler continuation to the nonce, original generation, source coordinates and budgets', () => {
  const digest = 'sha256:' + 'a'.repeat(64);
  const configurationEnvironment = { NEUTRAL_LABEL: 'warm' };
  const input: LocalRuntimeCompilerEmissionDescriptor = {
    entrypoint: '/neutral/application.ts', compositionName: 'application', profile: 'local', outDir: '/neutral/generation',
    sourceBundleDigest: digest, graphDigest: digest, sourcePlanDigest: digest, requirementsDigest: digest,
    expectedRuntimeSourceIdentity: digest, retainedOutputBudgetBytes: 1024, configurationEnvironment,
    privateConfiguration: [], privateCredentialMetadata: [], captureRuntimeFootprint: true, requireRootQueryBaseline: true,
    declaredWebArtifactRoot: { root: '/neutral/web', workspace: '/neutral', identity: digest },
  };
  const frame = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'b'.repeat(64),
    timeBudgetMs: 5000, maximumGroupRssBytes: 1024 * 1024, proofDeadlineMs: 1000 };
  const binding = digestLocalRuntimeValue(['prepare-discovery', localRuntimeCompilerBinding(input)]);
  const first = { ...frame, binding, input, prepareDiscovery: true };
  const original = readLocalRuntimeCompilerProcessRequest(first);
  if (!original) throw new Error('NEUTRAL_PREPARED_REQUEST_NOT_ACCEPTED');
  expect(readLocalRuntimeCompilerProcessRequest({ ...first, prepareDiscovery: false })).toBeUndefined();
  const descriptor = { ...input, sourceBundleDigest: 'sha256:' + 'c'.repeat(64),
    artifactTargets: ['reactive:gateway.alpha'] };
  const next = { ...frame, binding: localRuntimeCompilerBinding(descriptor), input: descriptor };
  expect(readLocalRuntimeCompilerDiscoveryContinuation(next, original)).toEqual(descriptor);
  for (const changed of [
    { ...next, nonce: 'c'.repeat(64) },
    { ...next, timeBudgetMs: 5001 },
    { ...next, maximumGroupRssBytes: next.maximumGroupRssBytes * 2 },
    { ...next, proofDeadlineMs: 1200 },
    first,
  ]) {
    expect(readLocalRuntimeCompilerDiscoveryContinuation(changed, original)).toBeUndefined();
  }
  for (const change of [
    { entrypoint: '/neutral/other.ts' }, { outDir: '/neutral/other-generation' }, { profile: 'alternate' },
    { compositionName: 'alternate' }, { retainedOutputBudgetBytes: 2048 },
    { configurationEnvironment: { NEUTRAL_LABEL: 'changed' } }, { sourcePlanDigest: 'sha256:' + 'd'.repeat(64) },
    { declaredWebArtifactRoot: { root: '/neutral/other-web', workspace: '/neutral', identity: digest } },
  ]) {
    const altered = { ...descriptor, ...change };
    expect(readLocalRuntimeCompilerDiscoveryContinuation({
      ...next, input: altered, binding: localRuntimeCompilerBinding(altered),
    }, original)).toBeUndefined();
  }
  const workflow = { ...input, workflowQualificationWorkerId: 'workflowWorker.alpha' };
  expect(readLocalRuntimeCompilerDiscoveryContinuation({
    ...next, input: workflow, binding: localRuntimeCompilerBinding(workflow),
  }, original)).toBeUndefined();
});

it('skips redundant source-reproof esbuild when the owned discovery witness is unchanged and falls back fail-closed on source or directory edits', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-discovery-witness-')));
  const helper = join(root, 'helper.ts');
  const entrypoint = join(root, 'application.ts');
  try {
    await writeFile(helper, 'export const neutralValue = 1;\n');
    await writeFile(entrypoint, 'import { neutralValue } from "./helper.js";\nexport const exported = neutralValue;\n');
    // Ensure file and directory mtime/ctime strictly precede bundle start.
    await new Promise(resolve => setTimeout(resolve, 25));

    const observations: BundlingObservation[] = [];
    await withBundlingObservation(row => observations.push(row), () =>
      withOwnedCompilerDiscoverySnapshot(entrypoint, undefined, async () => {
        const discovered = await discoverEntrypointExports(entrypoint);
        expect(discovered.ok).toBe(true);
        const digest = discovered.ok ? discovered.value.sourceBundleDigest : undefined;
        if (!digest) throw new Error('NEUTRAL_DIGEST_REQUIRED');
        expect(observations.filter(row => row.purpose === 'discovery')).toHaveLength(1);
        expect(observations.filter(row => row.purpose === 'source-reproof')).toHaveLength(0);

        // Unchanged inputs + directory: witness satisfies reproof with zero esbuild calls.
        await assertOwnedCompilerDiscoverySourceCurrent(entrypoint, digest);
        expect(observations.filter(row => row.purpose === 'source-reproof')).toHaveLength(0);

        // Creating an unrelated sibling in the input directory invalidates the directory
        // stat witness and falls back to full esbuild reproof (which still passes because
        // the bundle bytes are unchanged).
        await writeFile(join(root, 'sibling.ts'), 'export const unused = 0;\n');
        await assertOwnedCompilerDiscoverySourceCurrent(entrypoint, digest);
        expect(observations.filter(row => row.purpose === 'source-reproof')).toHaveLength(1);

        // Mutating an imported source file falls back to full esbuild reproof and refuses.
        await writeFile(helper, 'export const neutralValue = 2;\n');
        await expect(assertOwnedCompilerDiscoverySourceCurrent(entrypoint, digest))
          .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH' });
        expect(observations.filter(row => row.purpose === 'source-reproof')).toHaveLength(2);
      }));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('scopes owned discovery materialization strictly to the active snapshot and entrypoint', async () => {
  const entrypoint = '/tmp/neutral-materialized-entry.ts';
  const key = JSON.stringify(['application', 'local', []]);
  const payload = Object.freeze({ kind: 'owned-materialized-profile' });
  expect(currentOwnedDiscoveryMaterialization(entrypoint, key)).toBeUndefined();
  await withOwnedCompilerDiscoverySnapshot(entrypoint, undefined, async () => {
    rememberOwnedDiscoveryMaterialization(entrypoint, key, payload);
    expect(currentOwnedDiscoveryMaterialization(entrypoint, key)).toBe(payload);
    expect(currentOwnedDiscoveryMaterialization('/tmp/other-entry.ts', key)).toBeUndefined();
    expect(currentOwnedDiscoveryMaterialization(entrypoint, 'other-key')).toBeUndefined();
  });
  expect(currentOwnedDiscoveryMaterialization(entrypoint, key)).toBeUndefined();
});

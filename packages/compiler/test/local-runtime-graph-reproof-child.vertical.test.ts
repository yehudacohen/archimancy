import { mkdir, mkdtemp, readFile, rm, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';
import { runIsolatedLocalRuntimeCompiler } from '../src/pipeline/local-runtime-compiler-process.js';
import { localRuntimeGraphFingerprint } from '../src/pipeline/local-runtime-graph-reproof.js';

it('carries closed graph-member labels from the real supplier child through bound IPC before artifact emission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-graph-reproof-child-'));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.graph-reproof-child-'));
  try {
    const entrypoint = join(sourceRoot, 'app.ts');
    await writeFile(entrypoint, await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8'));
    const found = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker' });
    if (!found.ok || !found.value.sourceBundleDigest || !found.value.selectedImplementationPlan) throw new Error('Expected real neutral parent discovery.');
    // Only the expected metadata is deliberately wrong. Actual source, plan,
    // discovery, child entry, codecs and process retirement remain real.
    const expectedGraph = { ...found.value.graph, metadata: { ...found.value.graph.metadata, annotations: { private: 'PRIVATE_GRAPH_VALUE' } } };
    const graphFingerprint = localRuntimeGraphFingerprint(expectedGraph);
    if (!graphFingerprint) throw new Error('Expected graph fingerprint.');
    const outDir = join(root, 'output'); await mkdir(outDir);
    const input = { entrypoint, compositionName: 'composition', profile: 'local', outDir,
      sourceBundleDigest: found.value.sourceBundleDigest, graphDigest: graphFingerprint.graphDigest, graphFingerprint,
      sourcePlanDigest: digestApplicationDeploymentValue(found.value.selectedImplementationPlan), requirementsDigest: 'sha256:' + 'a'.repeat(64),
      expectedRuntimeSourceIdentity: await localApplicationRuntimeSourceIdentity(found.value.graph, entrypoint), retainedOutputBudgetBytes: 700 * 1024 * 1024,
      configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
    let failure: unknown;
    try { await runIsolatedLocalRuntimeCompiler(input, { heapMiB: 1024, maximumGroupRssMiB: 4096, timeoutMs: 60000 }); } catch (cause) { failure = cause; }
    expect(failure).toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH',
      message: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH: memberKind=graph pathClass=metadata',
      graphMismatch: { memberKind: 'graph', pathClass: 'metadata' } });
    expect(JSON.stringify(failure)).not.toContain('PRIVATE_GRAPH_VALUE');
    expect(JSON.stringify(failure)).not.toContain('graphFingerprint');
    await expect(access(join(outDir, 'typekro'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 120000);

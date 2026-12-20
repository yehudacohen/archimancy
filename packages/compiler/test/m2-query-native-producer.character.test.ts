// Roadmap gate: actual isolated compiler + Worker + parent-issued writer origin.
// No mocks, provider effects, application requests or serving PID qualification.
// Explicit host claim is mandatory; default test collection launches no child.
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { tmpdir } from 'node:os';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { localRuntimeLaunchRestartIdentity } from '../src/local-runtime-launch-identity.js';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { compileApiLocalApplicationRuntime, localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';
import { localRuntimeGraphFingerprint } from '../src/pipeline/local-runtime-graph-reproof.js';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';
import { neutralQueryProducerRequirements } from './fixtures/m2-query-producer-lowering.js';

async function assertClaim() {
  const file = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_FILE, id = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_ID,
    owner = process.env.ARCHIMANCY_M2_HEAVY_CLAIM_OWNER;
  if (!file || !id || !owner) throw new Error('NEUTRAL_M2_HEAVY_CLAIM_REQUIRED');
  const snapshot = JSON.parse(await readFile(file, 'utf8'));
  if (snapshot.active?.claimId !== id || snapshot.active?.owner !== owner) throw new Error('NEUTRAL_M2_HEAVY_CLAIM_NOT_CURRENT');
}

it.runIf(process.env.ARCHIMANCY_M2_NATIVE_PRODUCER_GATE === '1')('reuses unchanged query execution bytes after a real isolated compiler handoff', async () => {
  const started = performance.now();
  await assertClaim();
  const sourceParent = resolve('.archimancy-tmp'); await mkdir(sourceParent, { recursive: true });
  const sourceRoot = await mkdtemp(join(sourceParent, 'neutral-native-query-producer-'));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-native-query-producer-')));
  const entrypoint = join(sourceRoot, 'application.ts');
  const authored = await readFile(resolve('packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'), 'utf8');
  await writeFile(entrypoint, authored, { mode: 0o600 });
  await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'), join(sourceRoot, 'query-reader-migrations'), { recursive: true });
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query', {
    maximumGenerations: 4, maximumStoredBytes: 1024 * 1024 * 1024, maximumPins: 4,
    inventory: { maximumEntries: 4096, maximumBytes: 256 * 1024 * 1024, maximumDepth: 16 },
  });
  const stages: string[] = [];
  let terminalRecorded = false;
  const record = async (fields: Readonly<Record<string, unknown>>) => {
    const receipt = process.env.ARCHIMANCY_M2_PRODUCER_RECEIPT;
    if (receipt) await writeFile(receipt, JSON.stringify({ ...fields, elapsedMs: performance.now() - started, stages,
      scope: 'Real compiler/Worker and joined writer; no API update, provider readiness, HTTP result or serving PID proof' }, null, 2) + '\n', { mode: 0o600 });
    terminalRecorded = true;
  };
  const compile = async (stage: string) => {
    await assertClaim(); stages.push(stage + ':discovery');
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker' });
    if (!discovered.ok) throw new Error('NEUTRAL_M2_PARENT_DISCOVERY_REFUSED');
    const { graph, selectedImplementationPlan: plan, sourceBundleDigest } = discovered.value;
    if (!plan || !sourceBundleDigest) throw new Error('NEUTRAL_M2_SOURCE_AUTHORITY_MISSING');
    const requirements = neutralQueryProducerRequirements(plan, root);
    const runtimeSourceIdentity = await localApplicationRuntimeSourceIdentity(graph, entrypoint);
    const fingerprint = localRuntimeGraphFingerprint(graph);
    await assertClaim(); stages.push(stage + ':isolated-compiler');
    const workloads = await compileApiLocalApplicationRuntime({ entrypoint, compositionName: 'composition', profile: 'local',
      privateArtifactRoot: root, outputReuseLifetime: owner, graph, plan, sourceBundleDigest,
      sourceGraphDigest: digestApplicationDeploymentValue(graph), sourcePlanDigest: digestApplicationDeploymentValue(plan),
      ...(fingerprint ? { sourceGraphFingerprint: fingerprint } : {}),
      requirements: requirements.artifact, requirementsDigest: requirements.digest, configurationEnvironment: {},
      expectedRuntimeSourceIdentity: runtimeSourceIdentity,
      localRuntimeCompilerHostPolicy: { heapMiB: 2048, maximumGroupRssMiB: 4096, timeoutMs: 180000 },
      localRuntimePreflightHostPolicy: { heapMiB: 2048, timeoutMs: 60000 },
    });
    await assertLocalRuntimeOutputReuseCurrent(workloads); stages.push(stage + ':currentness');
    const query = (suffix: string) => {
      const matches = workloads.processes.filter(value => value.artifact.role === 'reactive' && value.artifact.name.endsWith(suffix));
      if (matches.length !== 1 || !matches[0]) throw new Error('NEUTRAL_M2_QUERY_PAIR_MISSING');
      return matches[0];
    };
    return { workloads, alpha: query('-alpha'), beta: query('-beta') };
  };
  try {
    const first = await compile('before');
    const firstProof = await localRuntimeLaunchRestartIdentity(first.workloads, first.beta.props);
    if (!firstProof) {
      const observed = observeLocalRuntimeModuleLocation(await readFile(first.beta.artifact.source, 'utf8'));
      const reason = observed.independent ? 'layout-or-private-input-unqualified' : observed.reason;
      await record({ status: 'refused', phase: 'native-query-launch', failureClass: reason });
      throw new Error('NEUTRAL_REAL_QUERY_NATIVE_REUSE_UNSUPPORTED: class=' + reason);
    }
    await writeFile(entrypoint, authored.replace('alpha-initial', 'alpha-updated'), { mode: 0o600 });
    const next = await compile('after');
    const beforeFiles = first.beta.artifact.container?.executionFiles?.files ?? [];
    const afterFiles = next.beta.artifact.container?.executionFiles?.files ?? [];
    const changedExecutionFileKinds = [...new Set([...beforeFiles, ...afterFiles].filter(file => {
      const other = (beforeFiles.includes(file) ? afterFiles : beforeFiles).find(candidate => candidate.path === file.path);
      return !other || other.digest !== file.digest || other.bytes !== file.bytes || other.mode !== file.mode;
    }).map(file => file.kind))].sort();
    if (next.beta.artifact.digest !== first.beta.artifact.digest) {
      await record({ status: 'refused', phase: 'after-compile', failureClass: 'unchanged-query-entry-bytes-differ', changedExecutionFileKinds });
    } else if (next.beta.artifact.source !== first.beta.artifact.source) {
      await record({ status: 'refused', phase: 'after-compile', failureClass: 'unchanged-query-original-path-not-retained', changedExecutionFileKinds });
    } else if (!isDeepStrictEqual(next.beta.props, first.beta.props)) {
      await record({ status: 'refused', phase: 'after-lowering', failureClass: 'unchanged-query-lowering-props-differ', changedExecutionFileKinds });
    }
    expect(next.alpha.artifact.digest).not.toBe(first.alpha.artifact.digest);
    expect(next.alpha.artifact.source).not.toBe(first.alpha.artifact.source);
    expect(next.beta.artifact.digest).toBe(first.beta.artifact.digest);
    expect(next.beta.artifact.source).toBe(first.beta.artifact.source);
    expect(dirname(next.beta.artifact.source)).toBe(dirname(first.beta.artifact.source));
    expect(next.beta.props).toEqual(first.beta.props);
    expect(await localRuntimeLaunchRestartIdentity(next.workloads, next.beta.props)).toBe(firstProof);
    expect(await localRuntimeLaunchRestartIdentity(next.workloads, next.alpha.props))
      .not.toBe(await localRuntimeLaunchRestartIdentity(first.workloads, first.alpha.props));
    expect(owner.retentionObservation()).toMatchObject({ completedGenerations: 2 });
    await assertLocalRuntimeOutputReuseCurrent(first.workloads); await assertLocalRuntimeOutputReuseCurrent(next.workloads);
    await record({ status: 'producer-qualified', changedEntryReplaced: true, unchangedOriginalPathRetained: true,
      unchangedProcessConfiguration: true });
  } catch (cause) {
    if (!terminalRecorded) await record({ status: 'failed', phase: stages.at(-1) ?? 'preparation',
      failureClass: 'producer-gate-error-unclassified' });
    throw cause;
  } finally { await owner.close(); await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 420000);

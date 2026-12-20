// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Roadmap promise: real native query placement is unqualified and currently refuses conservatively.
import { cp, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { isBuiltin } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { neutralQueryProducerLowering } from './fixtures/m2-query-producer-lowering.js';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import ts from 'typescript';
import { emitGeneratedApplicationReactive, type GeneratedApplicationReactiveArtifact } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';
import { typeKroRuntimeReadinessReference } from '../src/pipeline/runtime-readiness.js';
import { bindLocalRuntimeLaunchIdentities, localRuntimeLaunchRestartIdentity } from '../src/local-runtime-launch-identity.js';
import { createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';

// Real discovery/emitter/publisher; native query artifacts are reactive.
// Genuine nominal native lowering; no provider deployment or serving PID proof.
// Requires canonical worker build and the owning heavy-host gate before launch.
it('freshly emits a body edit and preserves the unchanged query gateway byte placement', async () => {
  const sourceParent = resolve('.archimancy-tmp'); await mkdir(sourceParent, { recursive: true });
  const sourceRoot = await mkdtemp(join(sourceParent, 'm2-query-gateway-'));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-output-producer-')));
  const entrypoint = join(sourceRoot, 'application.ts');
  const authored = await readFile(resolve('packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'), 'utf8');
  await writeFile(entrypoint, authored, { mode: 0o600 });
  await cp(resolve('packages/compiler/test/fixtures/query-reader-migrations'), join(sourceRoot, 'query-reader-migrations'), { recursive: true });
  const publisher = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query');
  const compile = async (name: string) => {
    const found = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker' });
    if (!found.ok) throw new Error(found.error.message);
    const plan = found.value.selectedImplementationPlan;
    if (!plan) throw new Error('NEUTRAL_REAL_QUERY_SELECTED_PLAN_MISSING');
    const artifacts = await emitGeneratedApplicationReactive({ graph: found.value.graph, outDir: join(root, name), entrypoint, executionTarget: 'local' });
    return { artifacts, graph: found.value.graph, lower: neutralQueryProducerLowering(found.value.graph, plan, root) };
  };
  const runtimeArtifact = (artifact: GeneratedApplicationReactiveArtifact, generation: Awaited<ReturnType<typeof compile>>): ApplicationRuntimeArtifact => {
    if (artifact.kind !== 'queryGateway' || !/^sha256:[a-f0-9]{64}$/u.test(artifact.digest)
      || !/^sha256:[a-f0-9]{64}$/u.test(artifact.container.sourceDigest)) throw Error('NEUTRAL_REAL_QUERY_ARTIFACT_INVALID');
    const gateway = generation.graph.nodes.find(node => node.id === artifact.nodeId);
    if (gateway?.kind !== 'gateway' || gateway.visibility !== 'internal') throw new Error('NEUTRAL_REAL_QUERY_INTERNAL_GATEWAY_MISSING');
    const readiness = typeKroRuntimeReadinessReference(artifact.resources).readiness;
    if (!readiness) throw new Error('NEUTRAL_REAL_QUERY_READINESS_MISSING');
    // typecast: Checked real emitter digest strings preserve the artifact contract.
    const runtime: ApplicationRuntimeArtifact = { name: artifact.name, nodeId: artifact.nodeId, role: 'reactive' as const, source: artifact.sourcePath,
      executionNodeIds: [gateway.id, ...gateway.queries.map(query => query.nodeId), ...gateway.subscriptions.map(subscription => subscription.nodeId)].sort(),
      readiness, ...(artifact.databaseConsumerNodeIds ? { databaseConsumerNodeIds: artifact.databaseConsumerNodeIds } : {}),
      frameworkCredentials: artifact.frameworkCredentials, ...(artifact.requiredNativeEnvironment ? { requiredNativeEnvironment: artifact.requiredNativeEnvironment } : {}),
      ...(artifact.runtimeEndpoints ? { runtimeEndpoints: artifact.runtimeEndpoints } : {}),
      digest: artifact.digest as `sha256:${string}`, container: { ...artifact.container, sourceDigest: artifact.container.sourceDigest as `sha256:${string}` } };
    return runtime;
  };
  const publish = async (artifacts: readonly GeneratedApplicationReactiveArtifact[], generation: Awaited<ReturnType<typeof compile>>) => {
    // Mirror native admission: one complete freshly lowered set, then one
    // publication, a fresh lowering and nominal launch-identity binding.
    const runtimes = artifacts.map(artifact => runtimeArtifact(artifact, generation));
    const prepared = await publisher.prepare(runtimes, generation.lower(runtimes), generation.graph);
    const workloads = generation.lower(prepared.artifacts, prepared.workingDirectories);
    publisher.bind(workloads, prepared);
    bindLocalRuntimeLaunchIdentities(workloads, prepared.artifacts.flatMap((artifact, index) => {
      const identity = prepared.launchIdentities[index];
      return identity ? [{ artifactId: applicationRuntimeArtifactId(artifact), identity }] : [];
    }));
    const placements = [];
    for (const [index, runtime] of runtimes.entries()) {
      const artifact = artifacts[index], placed = prepared.artifacts[index];
      const directory = prepared.workingDirectories.find(value => value.artifactId === applicationRuntimeArtifactId(runtime));
      if (!artifact) throw Error('NEUTRAL_REAL_QUERY_ARTIFACT_MISSING');
      if (!placed || !directory) {
        const bytes = await readFile(artifact.sourcePath, 'utf8');
        const observation = observeLocalRuntimeModuleLocation(bytes);
        const failureClass = observation.independent ? 'layout-or-private-input-unqualified' : observation.reason;
        const receipt = process.env.ARCHIMANCY_M2_PRODUCER_RECEIPT;
        if (receipt) {
          // Only this fixed neutral graph's emitted data. Preserve the exact
          // refusal input before fixture cleanup; never import/run these bytes.
          // This diagnostic cannot relax the production location policy.
          const source = ts.createSourceFile('runtime.mjs', bytes, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
          const names = new Set(['require', '__dirname', '__filename', 'eval', 'Function', 'global']);
          const uses = new Map<string, number>();
          const visit = (node: ts.Node): void => {
            if (ts.isIdentifier(node) && names.has(node.text)) {
              const parent = node.parent;
              const role = ts.isPropertyAccessExpression(parent) && parent.name === node ? 'property-name'
                : ts.isPropertyAssignment(parent) && parent.name === node || ts.isMethodDeclaration(parent) && parent.name === node ? 'property-key'
                  : ts.isVariableDeclaration(parent) && parent.name === node || ts.isParameter(parent) && parent.name === node ? 'binding'
                    : ts.isCallExpression(parent) && parent.expression === node ? 'call' : 'reference';
              const key = `${node.text}:${role}`; uses.set(key, (uses.get(key) ?? 0) + 1);
            }
            ts.forEachChild(node, visit);
          };
          visit(source);
          await writeFile(join(dirname(receipt), 'neutral-refused-runtime.mjs'), bytes, { mode: 0o600 });
          await writeFile(join(dirname(receipt), 'neutral-refused-metafile.json'), await readFile(artifact.metafilePath), { mode: 0o600 });
          await writeFile(receipt, JSON.stringify({ status: 'refused', phase: 'launch-placement', failureClass,
            artifact: { kind: artifact.kind, digest: artifact.digest, sizeBytes: artifact.sizeBytes },
            closedIdentifierUses: Object.fromEntries([...uses].sort(([left], [right]) => left.localeCompare(right))),
            scope: 'Read-only neutral emitted-data retention and syntax observation; not a nominal launch proof or provider readiness' }, null, 2), { mode: 0o600 });
        }
        throw Error(`NEUTRAL_REAL_QUERY_NATIVE_REUSE_UNSUPPORTED: class=${failureClass}`);
      }
      const workload = workloads.processes.find(value => applicationRuntimeArtifactId(value.artifact) === applicationRuntimeArtifactId(runtime));
      const proof = prepared.launchIdentities[index];
      if (!workload || !proof) throw Error('NEUTRAL_REAL_QUERY_NATIVE_REUSE_UNISSUED');
      const restartIdentity = await localRuntimeLaunchRestartIdentity(workloads, workload.props);
      expect(restartIdentity).toBe(proof.digest);
      placements.push({ nodeId: artifact.nodeId, directory: directory.cwd, entrypoint: placed.source, proof, props: workload.props, restartIdentity });
    }
    return placements;
  };
  try {
    const before = await compile('before');
    await writeFile(entrypoint, authored.replace('alpha-initial', 'alpha-updated'), { mode: 0o600 });
    const after = await compile('after');
    const firstAlpha = before.artifacts.find(x => x.kind === 'queryGateway' && x.name.endsWith('-alpha'));
    const firstBeta = before.artifacts.find(x => x.kind === 'queryGateway' && x.name.endsWith('-beta'));
    const nextAlpha = after.artifacts.find(x => x.nodeId === firstAlpha?.nodeId), nextBeta = after.artifacts.find(x => x.nodeId === firstBeta?.nodeId);
    if (!firstAlpha || !firstBeta || !nextAlpha || !nextBeta) throw Error('NEUTRAL_REAL_QUERY_PAIR_MISSING');
    expect(nextAlpha.digest).not.toBe(firstAlpha.digest);
    expect(nextBeta.digest).toBe(firstBeta.digest);
    expect(await readFile(nextBeta.sourcePath)).toEqual(await readFile(firstBeta.sourcePath));
    const firstPlacements = await publish([firstAlpha, firstBeta], before);
    const nextPlacements = await publish([nextAlpha, nextBeta], after);
    const [alphaPlacement, betaPlacement] = firstPlacements, [nextAlphaPlacement, nextBetaPlacement] = nextPlacements;
    if (!alphaPlacement || !betaPlacement || !nextAlphaPlacement || !nextBetaPlacement) throw Error('NEUTRAL_REAL_QUERY_PLACEMENTS_MISSING');
    expect(nextAlphaPlacement.directory).not.toBe(alphaPlacement.directory);
    expect(nextBetaPlacement.directory).toBe(betaPlacement.directory);
    expect(nextBetaPlacement.props).toEqual(betaPlacement.props);
    expect(nextBetaPlacement.restartIdentity).toBe(betaPlacement.restartIdentity);
    expect(nextAlphaPlacement.props.configurationDigest).not.toBe(alphaPlacement.props.configurationDigest);
    expect(nextAlphaPlacement.restartIdentity).not.toBe(alphaPlacement.restartIdentity);
    expect(alphaPlacement.props.healthUrl).not.toBe(betaPlacement.props.healthUrl);
    for (const placement of [...firstPlacements, ...nextPlacements]) await placement.proof.assertCurrent();
    // Account for actual imports alongside the native conservative closure proof.
    // This producer receipt still grants no running-process/effect authority.
    const rows = [];
    for (const artifact of [firstAlpha, firstBeta, nextAlpha, nextBeta]) {
      const meta = JSON.parse(await readFile(artifact.metafilePath, 'utf8'));
      const external = new Set<string>();
      for (const output of Object.values(meta.outputs)) {
        if (!output || typeof output !== 'object') throw Error('NEUTRAL_EMITTED_METADATA_INVALID');
        const imports = Reflect.get(output, 'imports'); if (!Array.isArray(imports)) throw Error('NEUTRAL_EMITTED_METADATA_INVALID');
        for (const value of imports) if (value.external === true && typeof value.path === 'string' && !isBuiltin(value.path)) external.add(value.path);
      }
      rows.push({ name: artifact.name, digest: artifact.digest, sizeBytes: artifact.sizeBytes, nonBuiltinExternalImports: [...external].sort(),
        copySet: [basename(artifact.sourcePath), 'Dockerfile', '.dockerignore'], context: dirname(artifact.sourcePath) === artifact.container.contextPath });
    }
    const receipt = process.env.ARCHIMANCY_M2_PRODUCER_RECEIPT;
    if (receipt) await writeFile(receipt, JSON.stringify({ sourceKind: 'real selected Local graph/emitter', rows, stableUnchangedPlacement: true, stableUnchangedProcessConfiguration: true, nominalRestartComparisonBound: true,
      scope: 'Real emitted query placement over genuine selected graph and native lowering only; explicit deny-all authentication and fictional physical allocations; no provider readiness, request result, serving PID or original service' }, null, 2) + '\n', { mode: 0o600 });
  } finally { await publisher.close(); await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 120000);

// typecast-file-boundary: deployment commands validate generated JSON, dynamic application modules, and migration receipts before crossing typed backend contracts.

import { access, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { applicationEksProductTenantNamespace } from '@archimancy/deployment-compiler';
import { createCompilerOutputRun } from '@archimancy/compiler';
import {
  type ApplicationPlan,
  type ApplicationProfileTransitionPlan,
  diffApplicationPlans,
  planApplicationProfileTransitions,
  validateApplicationPlan,
} from '@archimancy/core';
import type { DeploymentJsonObject } from '@archimancy/deployment-contract';
import {
  readApplicationDeploymentGraph,
  withGeneratedApplicationAlchemyDeploymentLease,
} from './application-alchemy-deployment.js';
import {
  resolveApplicationBuildPackage,
  resolveApplicationProjectRoot,
} from './application-build-package.js';
import {
  type ApplicationDeleteCommandOptions,
  type ApplicationDeployCommandOptions,
  type ApplicationDeploymentCommandIo,
  type ApplicationDeploymentCommandRuntime,
  type ApplicationDeploymentPhase,
  applicationDeploymentPhaseRemediation as remediation,
} from './application-deployment-command-contract.js';
import {
  recordApplicationDeployEvidence,
  recordApplicationPlanEvidence,
} from './application-deployment-evidence.js';
import {
  loadTypeKroCompositionEntrypoint,
  resolveGeneratedApplicationDeleteTarget,
  stageExplicitApplicationInstance,
} from './application-deployment-files.js';
import {
  captureReleasedV071ApplicationDeployment,
  planReleasedV071ApplicationDeploymentMigration,
  prepareReleasedV071ApplicationDeploymentMigration,
  retireReleasedV071ApplicationDeploymentSource,
  writeApplicationDeploymentMigrationProposal,
} from './application-deployment-migration.js';
import { createFileApplicationDeploymentMigrationRunStore } from './application-deployment-migration-store.js';
import {
  applicationOwnedDeletionNamespaces,
  readApplicationInstanceSpec,
  verifyApplicationRegistryPullSecret,
  waitForApplicationEndpoint,
  waitForApplicationInstanceReadiness,
  waitForApplicationOwnedNamespaceDeletion,
  waitForResourceGraphDefinitionReadiness,
} from './application-deployment-observer.js';
import { assertRequestedDeploymentProfile } from './application-deployment-profile.js';
import {
  readGeneratedApplicationGraph,
  resolveDeploymentContainerRegistry,
} from './application-deployment-registry.js';
import { observeKubernetesRuntimeAccessNetworkPolicyProvider } from './application-deployment-runtime-access.js';
import { prepareTypeKroCompositionRuntimeEntrypoint } from './application-deployment-runtime-entrypoint.js';
import { resolveApplicationInstallationValues } from './application-installation-values.js';
import {
  readPriorApplicationPlan,
  renderApplicationPlanDiff,
  renderCanonicalApplicationPlan,
} from './application-plan-rendering.js';

export async function runApplicationDeploy(
  entrypoint: string,
  options: ApplicationDeployCommandOptions,
  io: ApplicationDeploymentCommandIo,
  runtime: ApplicationDeploymentCommandRuntime,
): Promise<number> {
  if (!options.context.trim()) {
    io.stderr('archimancy deploy requires a non-empty --context and never uses the ambient current context implicitly.');
    return 1;
  }
  if (options.strategy !== undefined && options.strategy !== 'direct' && options.strategy !== 'kro') {
    io.stderr(`archimancy deploy --strategy must be "direct" or "kro", received ${JSON.stringify(options.strategy)}.`);
    return 1;
  }
  const applicationEntrypoint = resolve(io.cwd, entrypoint);
  const projectRoot = await resolveApplicationProjectRoot(applicationEntrypoint);
  const product = runtime.eksProduct;
  if (!product && !options.skipAppBuild) {
    const applicationPackage = await resolveApplicationBuildPackage(applicationEntrypoint);
    const buildCode = await runPhase('application-build', io, () =>
      runtime.runChild({ command: 'bun', args: ['run', 'build'], cwd: applicationPackage.directory }));
    if (buildCode !== 0) throw processError('application-build', buildCode);
  }
  if (options.state && options.migrateFrom) {
    io.stderr('archimancy deploy --migrate-from migrates local state and cannot be combined with shared S3 state; migrate locally first, then import the state.');
    return 1;
  }
  const priorOutDir = options.priorOutDir ?? options.outDir ?? '.archimancy/deploy';
  const previousDeployment = product || options.state ? undefined : await runPhase('deployment-migration', io, () =>
    captureReleasedV071ApplicationDeployment({
      graphPath: resolve(io.cwd, priorOutDir, 'typekro', 'application-deployment-graph.json'),
      stateRoot: resolve(projectRoot, '.archimancy', 'state', 'alchemy'),
      migrationRoot: resolve(projectRoot, '.archimancy', 'state', 'migration'),
      ...(options.migrateFrom ? { migrateFrom: options.migrateFrom } : {}),
    }));
  // Each default plan has its own retained compiler output. Older plan runs
  // remain intact, while migration still reads the deployed source above.
  const outDir = options.planOnly && options.outDir === undefined
    ? (await createCompilerOutputRun({ root: resolve(projectRoot, '.archimancy/plan-runs'), retention: 'retained' })).path
    : options.outDir ?? priorOutDir;
  const installationSpecPath = options.instance
    ? resolve(io.cwd, options.instance)
    : undefined;
  const buildCode = product ? 0 : await runPhase('composition-compile', io, () => runtime.runBuild(entrypoint, {
    outDir,
    outputRetention: 'retained',
    typekro: true,
    // Deploy is a production boundary: externally reachable operations must
    // never reach a cluster with the development-only unclassified default.
    production: true,
    ...(options.profile ? { profile: options.profile } : {}),
    ...(installationSpecPath ? { installationSpecPath } : {}),
    executionTarget: 'kubernetes',
    compositionName: options.compositionName ?? 'app',
    ...(options.connectionBindings ? { connectionBindings: options.connectionBindings } : {}),
  }, io));
  if (buildCode !== 0) throw processError('composition-compile', buildCode);
  const bundlePath = product?.manifest ?? resolve(io.cwd, outDir, 'typekro', 'typekro-composition.json');
  const instance = product?.instance ?? await runPhase('instance-selection', io, () => stageExplicitApplicationInstance(
    applicationEntrypoint,
    bundlePath,
    options.instance ? resolve(io.cwd, options.instance) : undefined,
  ));
  io.stdout(`Application instance: ${instance.apiVersion}/${instance.kind}/${instance.name} in ${instance.namespace}`);
  const previousInstallationSpec = product ? undefined : await runPhase(
    'profile-transition',
    io,
    () => readApplicationInstanceSpec(options.context, instance),
  );
  const emitted = await runPhase('deployment-plan', io, () => emitDeploymentGraph(
    bundlePath,
    options.context,
    instance,
    projectRoot,
    options.strategy ?? 'kro',
    previousInstallationSpec,
    options.acknowledge ?? [],
    options.profile,
    product?.plan,
  ));
  io.stdout(`Application deployment graph: ${emitted.nodeCount} nodes, ${emitted.artifactCount} artifacts, ${emitted.digest}`);
  io.stdout(`Canonical application plan: ${emitted.applicationPlanPath}`);
  io.stdout(`Profile transition plan: ${emitted.profileTransition.mode}, ${emitted.profileTransition.entries.length} provider transition(s)`);
  for (const entry of emitted.profileTransition.entries) {
    io.stdout(
      `  ${entry.qualification}: ${entry.from} -> ${entry.to} (${entry.transition.kind}${entry.transition.destructive ? ', destructive' : ''})`,
    );
  }
  const registry = await runPhase('registry-resolution', io, () =>
    resolveDeploymentContainerRegistry(bundlePath, options.context, instance.spec, io, product?.repositoryUri));
  const runtimeEntrypoint = await runPhase('alchemy-plan', io, () =>
    prepareTypeKroCompositionRuntimeEntrypoint(
      resolve(io.cwd, options.runtimeEntrypoint ?? entrypoint),
      bundlePath,
      projectRoot,
    ));
  const source = await runPhase('alchemy-plan', io, () => loadTypeKroCompositionEntrypoint(
    runtimeEntrypoint,
    options.compositionName ?? 'app',
  ));
  // static-import-exception: keep Alchemy and provider implementations out of the thin CLI/router.
  const { createGeneratedApplicationAlchemyDeployment } = await import('./application-alchemy-deployment.js');
  const deployment = await createGeneratedApplicationAlchemyDeployment({
    graphPath: emitted.path,
    source: source as never,
    spec: instance.spec as never,
    context: options.context,
    registry,
    projectRoot,
    ...(product ? { eksProduct: { plan: product.plan, awsProfile: product.awsProfile, postgres: product.postgres } } : {}),
    ...(options.state ? { state: options.state, report: (line: string) => io.stdout(line) } : {}),
    ...(options.development ? { development: true } : {}),
    ...(options.forceRebuild ? { forceRebuild: true } : {}),
    ...(options.allowBreakingChanges
      ? { allowBreakingChanges: true }
      : {}),
  });
  const plan = await runPhase('alchemy-plan', io, () => deployment.plan());
  const effectful = plan.changes.filter((change) => change.action !== 'noop');
  io.stdout(`Alchemy plan: ${plan.changes.length} resources, ${effectful.length} changes, ${plan.declarationCount} TypeKro declarations`);
  for (const change of effectful) io.stdout(`  ${change.action} ${change.type} ${change.id}`);
  const applicationPlan = JSON.parse(
    await readFile(emitted.applicationPlanPath, 'utf8'),
  ) as ApplicationPlan;
  assertDeployableApplicationPlan(applicationPlan, io);
  const targetGraph = await readApplicationDeploymentGraph(emitted.path);
  const migrationPlan = previousDeployment
    ? planReleasedV071ApplicationDeploymentMigration({
        source: previousDeployment,
        targetGraph,
        targetPlan: applicationPlan,
        targetStack: deployment.stack,
      })
    : undefined;
  if (migrationPlan) {
    const migrationArtifact = await writeApplicationDeploymentMigrationProposal(
      resolve(io.cwd, outDir, 'typekro', 'migration'),
      migrationPlan,
    );
    io.stdout(`Released v0.7.1 migration proposal: ${migrationArtifact}`);
  }
  if (options.planOnly) {
    io.stdout(renderCanonicalApplicationPlan(applicationPlan, options.planFormat ?? 'text'));
    if (options.planDiff) {
      const previous = await readPriorApplicationPlan(resolve(io.cwd, options.planDiff));
      io.stdout(renderApplicationPlanDiff(diffApplicationPlans(previous, applicationPlan)));
    }
    await runPhase('alchemy-plan', io, async () => {
      const graph = await readApplicationDeploymentGraph(emitted.path);
      await recordApplicationPlanEvidence({
        graph,
        resourceCount: plan.changes.length,
        pendingChangeCount: effectful.length,
        declarationCount: plan.declarationCount,
        outDir,
        cwd: io.cwd,
        stdout: io.stdout,
        deployment: {
          context: options.context,
          installationSpec: instance.spec,
        },
      });
    });
    io.stdout('Plan-only deployment completed without applying effects.');
    return 0;
  }
  if (options.skipImageBuild) {
    throw new Error('--skip-image-build is incompatible with graph deployment because every compiler-declared artifact must resolve through its Alchemy resource before Kubernetes apply.');
  }
  if (product) {
    const applied = await runPhase('alchemy-apply', io, () => deployment.apply());
    io.stdout(`Shared EKS product ${product.plan.application} applied with ${applied.artifacts.length} immutable images.`);
    return 0;
  }
  io.stdout(`Deploying the TypeKro application graph through Alchemy to context ${options.context}`);
  const observeReady = async () => {
    await runPhase('pull-secret-verification', io, () =>
      verifyApplicationRegistryPullSecret(registry, options.context));
    await runPhase('authoritative-readiness', io, () =>
      waitForResourceGraphDefinitionReadiness(options.context, instance.resourceGraphDefinitionName, io));
    const ready = await runPhase('authoritative-readiness', io, () =>
      waitForApplicationInstanceReadiness(options.context, instance, io));
    if (ready.url) {
      await runPhase('exposure-verification', io, () =>
        waitForApplicationEndpoint(ready.url as string, io));
    }
    return ready;
  };
  const deployed = previousDeployment
    ? await runPhase('deployment-migration', io, async () => {
        const stateRoot = resolve(projectRoot, '.archimancy', 'state', 'alchemy');
        const owner = `archimancy-migration:${process.pid}`;
        return withGeneratedApplicationAlchemyDeploymentLease(
          { stateRoot, owner, leaseTtlMs: 30 * 60_000 },
          deployment.stack,
          async (lease) => {
            const leasedDeployment = await createGeneratedApplicationAlchemyDeployment({
              graphPath: emitted.path,
              source: source as never,
              spec: instance.spec as never,
              context: options.context,
              registry,
              projectRoot,
              owner,
              lease,
              ...(options.development ? { development: true } : {}),
              ...(options.forceRebuild ? { forceRebuild: true } : {}),
              ...(options.allowBreakingChanges ? { allowBreakingChanges: true } : {}),
            });
            const fencedPlan = await leasedDeployment.plan();
            if (fencedPlan.planIdentityDigest !== plan.planIdentityDigest) {
              throw new Error('Target Alchemy plan changed between preview and migration fencing.');
            }
            let appliedResult: Awaited<ReturnType<typeof leasedDeployment.apply>> | undefined;
            let readinessResult: Awaited<ReturnType<typeof observeReady>> | undefined;
            const trackedDeployment = {
              ...leasedDeployment,
              async apply() {
                appliedResult = await leasedDeployment.apply();
                return appliedResult;
              },
            };
            const prepared = await prepareReleasedV071ApplicationDeploymentMigration({
              source: previousDeployment,
              targetGraph,
              targetPlan: applicationPlan,
              targetDeployment: trackedDeployment,
              lease,
              stateRoot,
              migrationRoot: resolve(io.cwd, outDir, 'typekro', 'migration'),
              store: createFileApplicationDeploymentMigrationRunStore({
                root: resolve(projectRoot, '.archimancy', 'state', 'migration'),
              }),
              owner,
              observeTargetReady: async () => {
                readinessResult = await observeReady();
              },
            });
            const completed = await prepared.advance();
            if (completed.phase !== 'completed') {
              throw new Error(`Migration ${completed.id} stopped in phase ${completed.phase}.`);
            }
            // A resumed completed run may not execute the provider callbacks in
            // this process. Reconcile once under the same lease and re-observe.
            appliedResult ??= await leasedDeployment.apply();
            readinessResult ??= await observeReady();
            io.stdout(`Migration ${completed.id} completed at revision ${completed.revision}.`);
            await retireReleasedV071ApplicationDeploymentSource(previousDeployment);
            return { applied: appliedResult, readiness: readinessResult };
          },
        );
      })
    : {
        applied: await runPhase('alchemy-apply', io, () => deployment.apply()),
        readiness: await observeReady(),
      };
  const { applied, readiness } = deployed;
  io.stdout(`Alchemy transaction applied: ${applied.declarationCount} TypeKro declarations, ${applied.artifacts.length} immutable artifacts`);
  await runPhase('authoritative-readiness', io, async () => {
    const graph = await readApplicationDeploymentGraph(emitted.path);
    await recordApplicationDeployEvidence({
      graph,
      resourceCount: plan.changes.length,
      appliedArtifactCount: applied.artifacts.length,
      declarationCount: applied.declarationCount,
      instanceState: readiness.state,
      endpointObserved: Boolean(readiness.url),
      outDir,
      cwd: io.cwd,
      stdout: io.stdout,
      deployment: {
        context: options.context,
        installationSpec: instance.spec,
      },
    });
  });
  io.stdout(`Application ready: ${instance.apiVersion}/${instance.kind}/${instance.name}${readiness.url ? ` at ${readiness.url}` : ''}`);
  return 0;
}

export function assertDeployableApplicationPlan(
  applicationPlan: Parameters<typeof validateApplicationPlan>[0],
  io: Pick<ApplicationDeploymentCommandIo, 'stderr'>,
): void {
  const validation = validateApplicationPlan(applicationPlan);
  if (validation.valid) return;
  for (const diagnostic of validation.diagnostics) {
    io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
  }
  throw new Error(
    'Canonical ApplicationPlan is not deployable; resolve its structured diagnostics before applying effects.',
  );
}

export async function runApplicationDelete(
  entrypoint: string,
  options: ApplicationDeleteCommandOptions,
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  const applicationEntrypoint = resolve(io.cwd, entrypoint);
  const projectRoot = await resolveApplicationProjectRoot(applicationEntrypoint);
  const outDir = options.outDir ?? '.archimancy/deploy';
  const bundlePath = resolve(io.cwd, outDir, 'typekro', 'typekro-composition.json');
  const graphPath = join(dirname(bundlePath), 'application-deployment-graph.json');
  if (!await access(graphPath).then(() => true).catch(() => false)) {
    throw new Error(
      `No deployment graph exists at ${graphPath}. Archimancy refuses to guess at ownership or run an obsolete lifecycle engine; rebuild or redeploy the application before deleting it.`,
    );
  }
  const target = await resolveGeneratedApplicationDeleteTarget(bundlePath, options);
  const {
    applicationDeploymentInstallationSpec,
    assertUnsafeTeardownAcknowledged,
    createGeneratedApplicationAlchemyDeployment,
    nukeApplicationNamespaces,
    parseApplicationTeardownMode,
    readApplicationDeploymentGraph,
    // static-import-exception: keep Alchemy and provider implementations out of the thin CLI/router.
  } = await import('./application-alchemy-deployment.js');
  const graph = await readApplicationDeploymentGraph(graphPath);
  assertRequestedDeploymentProfile(graph.metadata.identity.profile, options.profile, 'Destroy');
  if (
    graph.metadata.identity.instance !== target.instanceName ||
    graph.metadata.identity.controlPlaneNamespace !== target.controlPlaneNamespace
  ) {
    throw new Error(
      `Delete target ${target.controlPlaneNamespace}/${target.instanceName} does not match persisted Alchemy stack identity ${graph.metadata.identity.controlPlaneNamespace}/${graph.metadata.identity.instance}.`,
    );
  }
  const spec = applicationDeploymentInstallationSpec(graph);
  const runtimeEntrypoint = await prepareTypeKroCompositionRuntimeEntrypoint(
    applicationEntrypoint,
    bundlePath,
    projectRoot,
  );
  const source = await loadTypeKroCompositionEntrypoint(
    runtimeEntrypoint,
    options.compositionName ?? 'app',
  );
  const registry = await resolveDeploymentContainerRegistry(
    bundlePath,
    options.context,
    spec,
    io,
  );
  const deployment = await createGeneratedApplicationAlchemyDeployment({
    graphPath,
    source: source as never,
    spec: spec as never,
    context: options.context,
    registry,
    projectRoot,
    ...(options.state ? { state: options.state, report: (line: string) => io.stdout(line) } : {}),
  });
  const mode = parseApplicationTeardownMode(options.mode);
  assertUnsafeTeardownAcknowledged(mode, options.acknowledgeUnsafeTeardown === true);
  io.stdout(`Destroying ${target.apiVersion}/${target.kind}/${target.instanceName} (mode: ${mode}) through Alchemy and TypeKro in context ${options.context}`);
  if (mode === 'safe') {
    const result = await runPhase('alchemy-destroy', io, () => deployment.destroy({ mode }));
    if (result.preserved.length > 0) {
      io.stdout(`Preserved ${result.preserved.length} stateful/retained resource(s) in --mode safe: ${result.preserved.join(', ')}`);
      io.stdout('Re-run with --mode unsafe to delete application-owned stateful resources and namespaces.');
    }
    io.stdout(`Application instance ${target.instanceName} stateless workloads removed (--mode safe); stateful data preserved.`);
    return 0;
  }
  if (mode === 'unsafe') {
    assertUnsafeTeardownAcknowledged(mode, options.acknowledgeUnsafeTeardown === true);
    const namespaces = applicationOwnedDeletionNamespaces(graph);
    // static-import-exception: load Kubernetes cleanup client only when --mode unsafe runs.
    const { createKubernetesNukeClient } = await import('./kubernetes-nuke-client.js');
    await runPhase('alchemy-destroy', io, () =>
      createKubernetesNukeClient(options.context).prepareUnsafeStorageCleanup(namespaces));
    await runPhase('alchemy-destroy', io, () => deployment.destroy({ mode }));
    await runPhase('alchemy-destroy', io, () =>
      waitForApplicationOwnedNamespaceDeletion(options.context, graph, io));
    io.stdout(`Application instance ${target.instanceName} deleted (--mode unsafe); Alchemy and TypeKro finalization completed.`);
    return 0;
  }
  const namespaces = applicationOwnedDeletionNamespaces(graph);
  // static-import-exception: load Kubernetes nuke client only when --mode nuke runs.
  const { createKubernetesNukeClient } = await import('./kubernetes-nuke-client.js');
  const nukeClient = createKubernetesNukeClient(options.context);
  let frameworkFailure: unknown;
  try {
    await runPhase('alchemy-destroy', io, () =>
      nukeClient.prepareUnsafeStorageCleanup(namespaces));
    await runPhase('alchemy-destroy', io, () => deployment.destroy({ mode }));
    await runPhase('alchemy-destroy', io, () =>
      waitForApplicationOwnedNamespaceDeletion(options.context, graph, io, 60_000));
  } catch (error) {
    frameworkFailure = error;
    io.stderr(`Framework teardown did not finish cleanly before nuke phase: ${error instanceof Error ? error.message : String(error)}`);
  }
  const nukeResult = await runPhase('alchemy-destroy', io, () =>
    nukeApplicationNamespaces({
      namespaces,
      client: nukeClient,
      report: (line) => io.stdout(line),
    }));
  if (nukeResult.skippedProtectedObjects.length > 0) {
    io.stdout(`Skipped ${nukeResult.skippedProtectedObjects.length} protected shared/external object(s): ${nukeResult.skippedProtectedObjects.join(', ')}`);
  }
  if (nukeResult.deletedOrphanedVolumes.length > 0) {
    io.stdout(`Deleted ${nukeResult.deletedOrphanedVolumes.length} orphaned volume(s): ${nukeResult.deletedOrphanedVolumes.join(', ')}`);
  }
  if (nukeResult.strippedFinalizers.length > 0) {
    io.stdout(`Stripped finalizers from ${nukeResult.strippedFinalizers.length} object(s): ${nukeResult.strippedFinalizers.join(', ')}`);
  }
  io.stdout(`Application instance ${target.instanceName} nuked (--mode nuke); managed namespaces confirmed absent${frameworkFailure ? ' (recovered after incomplete framework teardown)' : ''}.`);
  return 0;
}

/**
 * State-file-free namespace teardown for `archimancy destroy --mode nuke --namespace <ns>`.
 * Removes orphaned or renamed environments without requiring an Alchemy state file,
 * while still refusing every protected system, shared, or external namespace/object.
 */
export async function runApplicationNamespaceNuke(
  options: {
    readonly context: string;
    readonly namespaces: readonly string[];
    readonly acknowledgeUnsafeTeardown?: boolean;
  },
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  if (options.namespaces.length === 0) {
    throw new Error('NUKE_NAMESPACE_REQUIRED: pass at least one --namespace <name> with --mode nuke.');
  }
  // static-import-exception: keep Alchemy and Kubernetes nuke helpers out of the thin CLI router.
  const { assertUnsafeTeardownAcknowledged, nukeApplicationNamespaces } = await import('./application-alchemy-deployment.js');
  assertUnsafeTeardownAcknowledged('nuke', options.acknowledgeUnsafeTeardown === true);
  // static-import-exception: load Kubernetes nuke client only when --mode nuke runs.
  const { createKubernetesNukeClient } = await import('./kubernetes-nuke-client.js');
  const result = await nukeApplicationNamespaces({
    namespaces: options.namespaces,
    client: createKubernetesNukeClient(options.context),
    report: (line) => io.stdout(line),
  });
  if (result.skippedProtectedObjects.length > 0) {
    io.stdout(`Skipped ${result.skippedProtectedObjects.length} protected shared/external object(s): ${result.skippedProtectedObjects.join(', ')}`);
  }
  if (result.deletedOrphanedVolumes.length > 0) {
    io.stdout(`Deleted ${result.deletedOrphanedVolumes.length} orphaned volume(s): ${result.deletedOrphanedVolumes.join(', ')}`);
  }
  if (result.strippedFinalizers.length > 0) {
    io.stdout(`Stripped finalizers from ${result.strippedFinalizers.length} object(s): ${result.strippedFinalizers.join(', ')}`);
  }
  io.stdout(`Nuked orphaned namespace(s) (--mode nuke): ${result.deletedNamespaces.join(', ')}.`);
  return 0;
}

export { runApplicationStatus } from './application-status-command.js';

async function emitDeploymentGraph(
  bundlePath: string,
  context: string,
  instance: {
    readonly name: string;
    readonly namespace: string;
    readonly spec: Readonly<Record<string, unknown>>;
  },
  projectRoot: string,
  strategy: 'direct' | 'kro',
  previousInstallationSpec: DeploymentJsonObject | undefined,
  acknowledgements: readonly string[],
  assemblyProfile?: string,
  productPlan?: NonNullable<ApplicationDeploymentCommandRuntime['eksProduct']>['plan'],
): Promise<{
  readonly path: string;
  readonly digest: string;
  readonly nodeCount: number;
  readonly artifactCount: number;
  readonly applicationPlanPath: string;
  readonly profileTransition: ApplicationProfileTransitionPlan;
}> {
  const bundle = JSON.parse(await readFile(bundlePath, 'utf8')) as {
    readonly spec?: { readonly applicationGraph?: { readonly digest?: string } };
  };
  const sourceGraphDigest = bundle.spec?.applicationGraph?.digest;
  if (!sourceGraphDigest || !/^sha256:[a-f0-9]{64}$/.test(sourceGraphDigest)) {
    throw new Error('Generated TypeKro bundle must reference an ApplicationGraph with a full sha256 digest.');
  }
  const source = await readGeneratedApplicationGraph(bundlePath, projectRoot);
  const graph = resolveApplicationInstallationValues(source, instance.spec, {
    preserveUnknownReferences: true,
  });
  const profileTransition = planApplicationProfileTransitions({
    graph,
    installation: {
      namespace: instance.namespace,
      name: instance.name,
    },
    ...(previousInstallationSpec ? { previousInstallationSpec } : {}),
    // typecast-boundary: staged Application YAML was parsed to JSON and its
    // spec root was validated before this deployment boundary.
    desiredInstallationSpec: instance.spec as unknown as DeploymentJsonObject,
    acknowledgements,
  });
  // static-import-exception: compiler workers are loaded only for an active Node deployment command.
  const { applicationDeploymentCompilerVersion, emitApplicationDeploymentGraph } = await import('@archimancy/compiler');
  const externallyOwnedNamespaces = productPlan
    ? [applicationEksProductTenantNamespace(productPlan)]
    : undefined;
  const runtimeAccessKubernetesNetworkPolicyProvider = await observeKubernetesRuntimeAccessNetworkPolicyProvider(context);
  const emitted = await emitApplicationDeploymentGraph({
    bundlePath,
    // The deploy command's own staged output: its later phases read the graph from here.
    outputDirectory: dirname(bundlePath),
    projectRoot,
    graph,
    sourceGraphDigest,
    compilerVersion: applicationDeploymentCompilerVersion,
    context,
    controlPlaneNamespace: instance.namespace,
    instance: instance.name,
    profile: assemblyProfile?.trim() || (typeof instance.spec.profile === 'string' && instance.spec.profile.trim()
      ? instance.spec.profile
      : 'default'),
    strategy,
    installationSpec: instance.spec,
    profileTransition: profileTransition.identityInput,
    runtimeAccessKubernetesNetworkPolicyProvider,
    // The product plan's tenant owns the shared-platform namespace.
    ...(externallyOwnedNamespaces ? { externallyOwnedNamespaces } : {}),
  });
  return {
    path: emitted.path,
    digest: emitted.digest,
    nodeCount: emitted.graph.nodes.length,
    artifactCount: emitted.artifactCount,
    applicationPlanPath: emitted.applicationPlanPath,
    profileTransition,
  };
}

async function runPhase<T>(
  phase: ApplicationDeploymentPhase,
  io: ApplicationDeploymentCommandIo,
  operation: () => Promise<T>,
): Promise<T> {
  io.stdout(`Deployment phase: ${phase}`);
  try {
    return await operation();
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(`Deployment phase ${phase} failed: ${detail} Remediation: ${remediation[phase]}`, { cause });
  }
}

function processError(phase: ApplicationDeploymentPhase, code: number): Error {
  return new Error(`Deployment phase ${phase} failed with exit code ${code}. Remediation: ${remediation[phase]}`);
}

export type {
  ApplicationDeleteCommandOptions,
  ApplicationDeployCommandOptions,
  ApplicationDeploymentCommandIo,
  ApplicationDeploymentCommandRuntime,
  ApplicationStatusCommandOptions,
} from './application-deployment-command-contract.js';

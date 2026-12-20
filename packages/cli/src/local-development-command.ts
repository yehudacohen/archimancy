// typecast-file-boundary: Generated graph JSON and optional instance YAML are validated before local planning.

import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { access, lstat, mkdir, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationGeneratedSecretRequirements, DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY, readLocalRuntimeArtifacts, resolveLocalRuntimeListenerHostPolicy, resolveLocalRuntimePreflightHostPolicy,
  readLocalApplicationHostFrameworkCredentials } from '@archimancy/compiler';
export { readLocalRuntimeArtifacts, readLocalApplicationHostCommand,
  readLocalApplicationHostFrameworkCredentials } from '@archimancy/compiler';
import { type ApplicationGraph, type ApplicationPlan, serializeApplicationPlan } from '@archimancy/core';
import { type ApplicationAwsDeployment, createApplicationAwsDeployment, selectApplicationOutputDetail } from '@archimancy/deployment-alchemy';
import { discardApplicationLocalFailedStart } from '@archimancy/deployment-alchemy/local-postgres';
import { awsLocalOutputBindingId, awsLocalRuntimeBindingId, compileApplicationAwsDeploymentPlan, compileLocalApplicationPlan, compileLocalSupervisorPlan } from '@archimancy/deployment-compiler';
import { type ApplicationAwsDeploymentPlan, type DeploymentJsonObject, type LocalSupervisorPlan, serializeApplicationAwsDeploymentPlan, serializeLocalSupervisorPlan, validateApplicationAwsDeploymentPlan, validateLocalSupervisorPlan } from '@archimancy/deployment-contract';
import { applicationPlanSelectionResolver } from '@archimancy/dev';
import { OpenCodeAgentProvider } from '@archimancy/dev/agent/opencode';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { createDevelopmentDaemon, type DevelopmentApplicationEvidence, type DevelopmentDaemonState,
  type DevelopmentLocalOperationController } from '@archimancy/dev/server';
import { captureApiLocalNativeProtectedCredentialFile, DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY,
  openApiLocalNativeOperationController } from '@archimancy/server/local-native-operation-api';
import { resolveApplicationProjectRoot } from './application-build-package.js';
import { resolveApplicationInstallationValues } from './application-installation-values.js';
import { configuredInstallationSpec, readApplicationProjectConfiguration } from './application-project-config.js';
import { createLocalDevStudioMount, formatDevStudioBanner } from './application-studio-command.js';
import { installGracefulStopSignals } from './graceful-stop-signals.js';
import { captureLocalDevelopmentProtectedCredentialSources } from './local-development-protected-credentials.js';
import { formatLocalProcessList } from './local-process-list.js';
import { formatLocalRouteMap, localApplicationReadyLine, localApplicationRouteMap, localDevelopmentUnrunNotice } from './local-route-map.js';
import { type LocalDevelopmentWatcherOptions, localDevelopmentWatchInterval, startLocalDevelopmentWatcher } from './local-development-watcher.js';
export { startLocalDevelopmentWatcher } from './local-development-watcher.js';
import {
  assertLocalSupervisorResetCustody,
  type LocalSupervisorIo,
  type LocalSupervisorOptions,
  readLocalSupervisorStatus,
  resetLocalSupervisor,
  startLocalSupervisor,
} from './local-supervisor.js';

export interface LocalDevelopmentCommandOptions {
  /** Explicit experimental Local iteration tier; default is qualification. */
  readonly devTier?:'qualification'|'query-body';
  /** Explicit API-host exclusions; captured before any asynchronous setup. */
  readonly excludeNativePort?: readonly number[];
  /** Host core budget for parallel Local compile work (preflight lanes). */
  readonly maxParallelism?: number;
  /** Explicit private nonsecret manifest of exact host Secret-reference/file inputs. */
  readonly protectedCredentialSources?: string;
  readonly protectedCredentialFile?: string;
  readonly target?: 'local' | 'aws-local';
  readonly profile?: string;
  readonly outDir?: string;
  readonly retainedOutputBudgetBytes?: number;
  readonly compositionName?: string;
  readonly status?: boolean;
  readonly reset?: boolean;
  /** Remove a Local start that never reached Ready, by its own claim labels. */
  readonly discardFailedStart?: boolean;
  /** With discardFailedStart: also remove retained or unclaimed data of this application. */
  readonly confirmDiscardRetained?: boolean;
  readonly retainOnlyTransition?: string;
  readonly json?: boolean;
  readonly portalPort?: number;
  readonly portal?: boolean;
  readonly studio?: boolean;
  readonly agent?: boolean;
  readonly agentExecutable?: string;
  readonly allowDockerSocket?: boolean;
  /** Print every Alchemy transition, build artifact path and runtime log instead of the compact view. */
  readonly verbose?: boolean;
}

export interface LocalDevelopmentCommandRuntime {
  runBuild(entrypoint: string, options: {
    readonly outDir: string;
    readonly typekro: true;
    readonly compositionName: string;
    readonly localDevelopment: true;
    readonly outputRetention: 'retained';
    readonly retainedOutputBudgetBytes?: number;
    readonly executionTarget: 'local' | 'aws-local';
    readonly profile: string;
    readonly verbose?: boolean;
  }, io: LocalSupervisorIo): Promise<number>;
  readonly supervisor?: LocalSupervisorOptions;
  /** Deterministic source-change delivery for the command's lifecycle tests. */
  readonly startWatcher?: (options: LocalDevelopmentWatcherOptions) => { close(): Promise<void> };
  /** Preserve the real daemon in tests while observing its private API capability. */
  readonly createDaemon?: typeof createDevelopmentDaemon;
  /** Test seam for resuming the retained MiniStack container during offline reset. */
  readonly resumeAwsLocalTarget?: (runtimeId: string, endpoint: string) => Promise<void>;
  /** Test seam for the private in-process native operation controller. */
  readonly openNativeOperationController?: typeof openApiLocalNativeOperationController;
}

/** The supervisor validates its owned resources; the canonical plan also
 * validates semantic requirements that may not lower to any resource. */
export function localApplicationPlanErrors(plan: ApplicationPlan): ApplicationPlan['diagnostics'] {
  return plan.diagnostics.filter(diagnostic => diagnostic.severity === 'error');
}

/** Only selected, required provider dependencies may demand an operation-host
 * environment Secret. Inactive profile branches are not execution inputs. */
export function localSelectedProviderSecretErrors(
  graph: ApplicationGraph,
  environment: Readonly<Record<string, string | undefined>>,
): readonly { readonly code: 'LOCAL_SECRET_SOURCE_UNRESOLVED'; readonly message: string; readonly subjectId: string }[] {
  const selectedIds = new Set(graph.providerRequirements.filter(requirement => requirement.required).map(requirement =>
    graph.providerBindings.find(binding => binding.requirement === requirement.id)?.provider.nodeId
      ?? requirement.provider?.nodeId,
  ));
  const errors: Array<{ code: 'LOCAL_SECRET_SOURCE_UNRESOLVED'; message: string; subjectId: string }> = [];
  for (const provider of graph.nodes) {
    if (provider.kind !== 'provider' || !selectedIds.has(provider.id)) continue;
    const inspect = (value: unknown): void => {
      if (!value || typeof value !== 'object') return;
      if (Array.isArray(value)) { for (const entry of value) inspect(entry); return; }
      const record = value as Record<string, unknown>;
      if (record.apiVersion === 'archimancy.configurationBinding/v1alpha1'
        && record.kind === 'secret' && record.source === 'environment' && record.required === true) {
        const reference = record.reference;
        if (typeof reference !== 'string' || !Object.hasOwn(environment, reference)
          || typeof environment[reference] !== 'string' || environment[reference].length === 0) {
          errors.push({ code: 'LOCAL_SECRET_SOURCE_UNRESOLVED', subjectId: provider.id,
            message: `Selected provider ${provider.id} requires an unavailable environment Secret source${typeof reference === 'string' ? ` ${reference}` : ''}.` });
        }
        return;
      }
      for (const [key, nested] of Object.entries(record)) {
        if (value === provider.config && key === 'profile') continue;
        inspect(nested);
      }
    };
    inspect(provider.config);
  }
  return errors;
}


export async function runLocalDevelopmentCommand(
  entrypoint: string,
  options: LocalDevelopmentCommandOptions,
  io: LocalSupervisorIo,
  runtime: LocalDevelopmentCommandRuntime,
): Promise<number> {
  // The compact view prints one line per resource outcome and the application's own output; --verbose prints everything.
  const restoreOutputDetail = selectApplicationOutputDetail(options.verbose ? 'detailed' : 'compact');
  try { return await runSelectedLocalDevelopmentCommand(entrypoint, options, io, runtime); }
  finally { restoreOutputDetail(); }
}

async function runSelectedLocalDevelopmentCommand(
  entrypoint: string,
  options: LocalDevelopmentCommandOptions,
  io: LocalSupervisorIo,
  runtime: LocalDevelopmentCommandRuntime,
): Promise<number> {
  const target = options.target ?? 'local';
  const { retainedOutputBudgetBytes } = options;
  if (retainedOutputBudgetBytes !== undefined) {
    if (target !== 'local' || options.status || options.reset || options.retainOnlyTransition || options.discardFailedStart) {
      throw new Error('LOCAL_DEVELOPMENT_RETAINED_OUTPUT_BUDGET_OPTIONS_UNSUPPORTED');
    }
    const { maximumBytes } = DEFAULT_API_LOCAL_NATIVE_RETAINED_OUTPUT_HOST_POLICY;
    // The initial compile runs before the native controller opens.
    if (!Number.isSafeInteger(retainedOutputBudgetBytes) || retainedOutputBudgetBytes < 0 || retainedOutputBudgetBytes > maximumBytes) {
      throw new Error(`Invalid retained artifact budget: expected an integer from 0 through ${maximumBytes} bytes.`);
    }
  }
  const artifactOptions = retainedOutputBudgetBytes === undefined ? {} : { retainedOutputBudgetBytes };
  if (options.excludeNativePort !== undefined && (target !== 'local'
    || options.status || options.reset || options.retainOnlyTransition)) {
    throw new Error('LOCAL_DEVELOPMENT_LISTENER_POLICY_OPTIONS_UNSUPPORTED');
  }
  const localRuntimeListenerHostPolicy = options.excludeNativePort === undefined ? undefined
    : resolveLocalRuntimeListenerHostPolicy({ excludedPorts: options.excludeNativePort });
  // A budget only sizes host work; the default policy's limits are kept.
  const localRuntimePreflightHostPolicy = options.maxParallelism === undefined ? undefined
    : resolveLocalRuntimePreflightHostPolicy({ ...DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY, maxParallelism: options.maxParallelism });
  const applicationEntrypoint = resolve(io.cwd, entrypoint);
  const projectRoot = await resolveApplicationProjectRoot(applicationEntrypoint);
  const projectDigest = `sha256:${createHash('sha256').update(projectRoot).digest('hex')}`;
  const localOutputPath = resolve(io.cwd, options.outDir ?? '.archimancy/local-build');
  const outputExistedBeforeRun = await localDevelopmentPathExists(localOutputPath);
  for (const value of [options.protectedCredentialSources, options.protectedCredentialFile]) {
    if (value !== undefined && (typeof value !== 'string' || !value.trim() || /[\0\r\n]/u.test(value)
      || target !== 'local' || options.status || options.reset || options.retainOnlyTransition)) {
      throw new Error('LOCAL_DEVELOPMENT_PROTECTED_CREDENTIAL_OPTIONS_UNSUPPORTED');
    }
  }
  if(options.devTier!==undefined&&(options.devTier!=='qualification'&&options.devTier!=='query-body'||target!=='local'||options.status||options.reset||options.retainOnlyTransition))throw new Error('LOCAL_DEVELOPMENT_DEV_TIER_UNSUPPORTED: Use --dev-tier qualification or query-body for a running Local API session.');
  const stateDirectory = resolve(io.cwd, '.archimancy', 'local', target, safeProjectDigest(projectDigest));
  const retainedSourceExistsBeforeRun = (await Promise.all([
    localDevelopmentPathExists(join(stateDirectory, 'state.json')),
    localDevelopmentPathExists(join(stateDirectory, 'released-v071-snapshot')),
  ])).some(Boolean);
  if (options.retainOnlyTransition && (target !== 'local' || options.status || options.reset)) {
    throw new Error('LOCAL_DEVELOPMENT_API_TRANSITION_UNSUPPORTED: Legacy retain-only transitions are unavailable through dev; preserve the retained root for its migration operation.');
  }
  if (options.status) {
    const state = await readLocalSupervisorStatus(stateDirectory);
    if (options.json) io.stdout(JSON.stringify(state ?? { state: 'stopped' }, null, 2));
    else io.stdout(state ? `${state.application} ${state.target}/${state.profile} started ${state.startedAt} (${state.resources.length} resources)` : 'Local application is stopped.');
    return 0;
  }
  if (options.confirmDiscardRetained && !options.discardFailedStart) {
    throw new Error('LOCAL_DEVELOPMENT_DISCARD_OPTIONS_UNSUPPORTED: --confirm-discard-retained applies only with --discard-failed-start.');
  }
  if (options.discardFailedStart) {
    if (target !== 'local' || options.status || options.reset || options.retainOnlyTransition) {
      throw new Error('LOCAL_DEVELOPMENT_DISCARD_OPTIONS_UNSUPPORTED: --discard-failed-start applies to the native Local target alone.');
    }
    await discardLocalDevelopmentStartCommand(stateDirectory, io, options.confirmDiscardRetained === true);
    return 0;
  }
  if (options.reset) {
    await assertLocalSupervisorResetCustody(stateDirectory);
    if (target === 'aws-local') await resetAwsLocalDeployment(stateDirectory, io, runtime);
    await resetLocalSupervisor(stateDirectory, io);
    io.stdout(`Reset local application state at ${stateDirectory}.`);
    return 0;
  }

  if (options.retainOnlyTransition) {
    throw new Error('LOCAL_DEVELOPMENT_API_TRANSITION_UNSUPPORTED: The API-owned Local session cannot consume a legacy supervisor retain-only transition. Preserve the retained root for its migration operation.');
  }

  // Reject an incompatible detector before compiler/admission work, then
  // recheck immediately before opening the actual watcher.
  localDevelopmentWatchInterval();

  const configuration = await readApplicationProjectConfiguration(io.cwd);
  const developmentState: {
    application: DevelopmentDaemonState['application'];
    runtime: DevelopmentDaemonState['runtime'];
    evidence?: DevelopmentApplicationEvidence;
  } = {
    application: { state: 'building', message: 'Compiling the semantic application graph.' },
    runtime: { state: 'stopped', message: 'The application runtime has not started.' },
  };
  const applicationOrigins = new Set<string>();
  let currentApplicationPlan: ApplicationPlan | undefined;
  // Not isolated: the Builder's OpenCode server is a plain local process.
  const agentHost = options.agent
    ? createLocalProcessActorRuntime({ root: join(stateDirectory, 'agent-host') })
    : undefined;
  const agentProvider = agentHost
    ? new OpenCodeAgentProvider({
        host: agentHost,
        actor: { id: 'archimancy-builder/opencode', key: safeProjectDigest(projectDigest) },
        executable: options.agentExecutable ?? 'opencode',
        protocolVersion: 'latest-v2',
      })
    : undefined;
  let nativeOperation: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  const localOperation: DevelopmentLocalOperationController = {
    async admit() {
      if (!nativeOperation) throw new Error('LOCAL_NATIVE_OPERATION_NOT_CONFIGURED');
      return nativeOperation.admit();
    },
    async status() {
      return nativeOperation?.status();
    },
  };
  const projectName = applicationEntrypoint.split('/').at(-2) ?? 'archimancy-application';
  let daemonRef: Awaited<ReturnType<typeof createDevelopmentDaemon>> | undefined;
  const studioBinding = options.portal !== false && options.studio !== false
    ? await createLocalDevStudioMount({
        projectName,
        workspaceRoot: projectRoot,
        observationsDir: join(resolve(io.cwd, options.outDir ?? '.archimancy/local-build'), 'owner-diagnostics', 'admission-observations'),
        publishEvent: (kind, payload) => daemonRef?.publishEvent?.(kind, payload),
      })
    : undefined;
  const daemon = await (runtime.createDaemon ?? createDevelopmentDaemon)({
    projectName,
    workspaceRoot: projectRoot,
    revision: () => currentApplicationPlan?.sourceDigest ?? projectDigest,
    target,
    port: options.portal === false ? 0 : options.portalPort ?? 4388,
    servePortal: options.portal !== false,
    state: async () => developmentState,
    allowedOrigins: () => [...applicationOrigins],
    selectionResolver: applicationPlanSelectionResolver({ currentPlan: () => currentApplicationPlan }),
    localOperation,
    ...(agentProvider ? { agentProvider } : {}),
    ...(studioBinding ? { studio: studioBinding.mount } : {}),
  });
  daemonRef = daemon;
  await daemon.start();
  const developmentEnvironment = options.portal !== false ? {
    ARCHIMANCY_DEV_PORTAL_ORIGIN: daemon.origin,
    ARCHIMANCY_DEV_BRIDGE_TOKEN: daemon.bridgeToken,
    ARCHIMANCY_DEV_REVISION: projectDigest,
  } : undefined;
  applicationOrigins.add(daemon.origin);
  applicationOrigins.add(daemon.origin.replace('127.0.0.1', 'localhost'));
  if (options.portal !== false) {
    // Studio is served from the portal's origin; the compact view names Studio alone.
    if (!studioBinding || options.verbose) io.stdout(`Independent Archimancy Builder portal: ${daemon.origin}`);
    if (studioBinding) {
      io.stdout(formatDevStudioBanner({
        daemonOrigin: daemon.origin,
        sessionToken: daemon.sessionToken,
      }));
    }
  }
  const abort = new AbortController();
  // Installed until shutdown finishes, so a repeated Ctrl-C cannot end the process before the application stops.
  const stopSignals = installGracefulStopSignals({
    stop: () => abort.abort(),
    forceExit: (signal) => {
      io.stderr('Stopping now without the graceful shutdown; the application\'s processes may keep running.');
      process.exit(signal === 'SIGINT' ? 130 : 143);
    },
  });
  const outDir = options.outDir ?? '.archimancy/local-build';
  const installationSpec = await configuredInstallationSpec(
    configuration.instance ? resolve(io.cwd, configuration.instance) : undefined,
  );
  const profile = options.profile
    ?? (typeof installationSpec?.profile === 'string' && installationSpec.profile.trim()
      ? installationSpec.profile
      : undefined)
    ?? 'starter';
  const previousDevelopmentEnvironment = developmentEnvironment
    ? Object.fromEntries(Object.keys(developmentEnvironment).map((name) => [name, process.env[name]]))
    : undefined;
  if (developmentEnvironment) Object.assign(process.env, developmentEnvironment);
  let executionFailure: { readonly cause: unknown } | undefined;
  // A start that fails before Ready removes what it created once its claim is released.
  let startPending = false;
  try {
    // Fail before compiling when an earlier start cannot be recovered (a live session, or unclaimed objects).
    if (target === 'local') await recoverAbandonedLocalDevelopmentStart(stateDirectory, io);
    const protectedCredentialSources = options.protectedCredentialSources === undefined ? undefined
      : await captureLocalDevelopmentProtectedCredentialSources({ path: resolve(io.cwd, options.protectedCredentialSources), profile, signal: abort.signal });
    if (protectedCredentialSources && abort.signal.aborted) throw new Error('LOCAL_DEVELOPMENT_PROTECTED_CREDENTIAL_CANCELLED');
    // Metadata only; values are read by the Local root and the constructing workload.
    const protectedCredentialFile = options.protectedCredentialFile === undefined ? undefined
      : await captureApiLocalNativeProtectedCredentialFile({ path: resolve(io.cwd, options.protectedCredentialFile) });
    const buildCode = await runtime.runBuild(entrypoint, {
      outDir,
      typekro: true,
      compositionName: options.compositionName ?? configuration.compositionName ?? 'app',
      localDevelopment: true,
      // The local planner consumes the graph and bundle after compilation.
      // Keep this owned run available until supervision has materialized its
      // plan; the normal build/check commands retain their own default policy.
      outputRetention: 'retained',
      ...artifactOptions,
      executionTarget: target,
      profile,
      ...(options.verbose ? { verbose: true } : {}),
      // The compact view omits the build's artifact paths; failures still reach stderr.
    }, options.verbose ? io : { cwd: io.cwd, stdout: () => {}, stderr: message => io.stderr(message) });
    if (buildCode !== 0) {
      developmentState.application = { state: 'failed', message: `Application compilation failed with exit code ${buildCode}. Fix source while the Builder portal remains available.` };
      if (options.portal === false) return buildCode;
      io.stderr(`Application compilation failed; Builder remains available at ${daemon.origin}. Press Ctrl-C to stop.`);
      await waitForAbort(abort.signal);
      return buildCode;
    }
    const graphPath = resolve(io.cwd, outDir, 'typekro', 'application-graph.json');
    let graph = await readLocalApplicationGraph(graphPath, profile, installationSpec);
    // Every Local graph enters the same API-owned Alchemy lifecycle. Provider
    // selection and application admission belong to that authority; absence of
    // native PostgreSQL or an authored server never selects a second supervisor.
    if (target === 'local') {
      io.stdout(`Starting ${graph.metadata.name} on Local…`);
      nativeOperation = await (runtime.openNativeOperationController ?? openApiLocalNativeOperationController)({
        operationId: 'development',
        application: graph.metadata.name,
        ...artifactOptions,
        ...(localRuntimeListenerHostPolicy ? { localRuntimeListenerHostPolicy } : {}),
        ...(localRuntimePreflightHostPolicy ? { localRuntimePreflightHostPolicy } : {}),
        // The warm tier reconciles selected artifacts through Archimancy.Build.
        ...(options.devTier==='query-body'?{localRuntimeOutputReuse:'eligible-http-and-query',localDevQueryRefresh:'root-query-body'}:{}),
        entrypoint: applicationEntrypoint,
        compositionName: options.compositionName ?? configuration.compositionName ?? 'app',
        profile,
        stateRoot: join(stateDirectory, 'native-operation-authority'),
        privateArtifactRoot: join(stateDirectory, 'native-operation-artifacts'),
        releasedSnapshotRoot: join(stateDirectory, 'released-v071-snapshot'),
        configurationEnvironment: runtime.supervisor?.hostEnvironment ?? { ...process.env },
        ...(protectedCredentialSources ? { protectedCredentialSources } : {}),
        ...(protectedCredentialFile ? { protectedCredentialFile } : {}),
        environment: retainedSourceExistsBeforeRun ? 'retained' : 'fresh',
        genericSupervisorRecordPaths: [join(stateDirectory, 'state.json'), join(stateDirectory, 'lease.json')],
        apiOwner: `development-api:${randomUUID()}`,
      });
      startPending = true;
      const admissionResponse = await fetch(`${daemon.origin}/v1/internal/local-operation/admit`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${daemon.sessionToken}`,
          origin: daemon.origin,
          'x-archimancy-csrf': '1',
          'content-type': 'application/json',
        },
        body: '{}',
      });
      if (!admissionResponse.ok) {
        const message = await admissionResponse.text();
        throw new Error(`LOCAL_NATIVE_OPERATION_API_REJECTED: HTTP ${admissionResponse.status}: ${message}`);
      }
      // Admission readback is not application Ready. The same API authority
      // owns complete startup for both blocked and provider-ready admissions.
      await admissionResponse.json();
      {
        if (options.devTier === 'query-body') io.stdout('The experimental query-body tier rebuilds workers affected by source edits. Structural changes use full qualification.');
        // Ctrl-C or SIGTERM during the start stops it at its next step; its teardown then removes what it created.
        // A second signal ends the process at once (the default action), and the next start removes what remains.
        const operation = nativeOperation;
        const stopStart = () => {
          io.stderr('Stopping the Local start after its current step; it removes what it created. Press Ctrl-C again to exit now.');
          void operation.stopApplication().catch(() => {});
        };
        if (abort.signal.aborted) throw new Error('LOCAL_DEVELOPMENT_START_CANCELLED');
        abort.signal.addEventListener('abort', stopStart, { once: true });
        let application: Awaited<ReturnType<typeof operation.startApplication>>;
        try { application = await operation.startApplication(); }
        catch (cause) {
          if (abort.signal.aborted) throw new Error('LOCAL_DEVELOPMENT_START_CANCELLED', { cause });
          throw cause;
        } finally { abort.signal.removeEventListener('abort', stopStart); }
        if (application.phase !== 'ready' || application.applicationState !== 'ready') {
          throw new Error('LOCAL_APPLICATION_READINESS_UNCONFIRMED');
        }
        startPending = false;
        for (const endpoint of application.endpoints ?? []) applicationOrigins.add(endpoint.origin);
        developmentState.runtime = { state: 'ready', message: 'The API-owned Alchemy application and its declared native dependencies are healthy.' };
        developmentState.application = { state: 'ready', message: 'The generated application is active under the API operation claim.' };
        // The route map: each route's origin, method, path, required parameters and admission.
        const writeRouteMap = async (endpoints: readonly { readonly nodeId: string; readonly origin: string }[] | undefined) => {
          const map = localApplicationRouteMap({ graph, profile, endpoints: endpoints ?? [] });
          const path = resolve(io.cwd, '.archimancy', 'local', graph.metadata.name, 'routes.json');
          await mkdir(dirname(path), { recursive: true });
          await writeFile(path, `${JSON.stringify(map, null, 2)}\n`);
          return { map, path };
        };
        // Written before Ready is printed, so a caller that waits for Ready reads the current map.
        const routeMap = await writeRouteMap(application.endpoints);
        io.stdout(localApplicationReadyLine(routeMap.map));
        if (routeMap.map.routes.length) io.stdout([`Routes (${relative(io.cwd, routeMap.path)}):`, ...formatLocalRouteMap(routeMap.map)].join('\n'));
        const processList = formatLocalProcessList(nativeOperation.processManifest() ?? { processes: [] });
        if (processList.length) io.stdout(processList.join('\n'));
        const unrun = localDevelopmentUnrunNotice(graph);
        if (unrun) io.stdout(unrun);
        const watcher = (runtime.startWatcher ?? startLocalDevelopmentWatcher)({
          projectRoot, applicationEntrypoint, outDir: resolve(io.cwd, outDir), signal: abort.signal,
          async rebuild() {
            developmentState.application = { state: 'building', message: options.devTier === 'query-body'
              ? 'The API is comparing the source graph and selecting the affected workers.' : 'The API is compiling the next complete application root.' };
            const updated = await nativeOperation?.updateApplication();
            if (updated?.phase !== 'ready' || updated.applicationState !== 'ready') throw new Error('LOCAL_APPLICATION_READINESS_UNCONFIRMED');
            await writeRouteMap(updated.endpoints);
            developmentState.application = { state: 'ready', message: 'The updated application is ready under the same API operation claim.' };
          },
          onError(error) {
            developmentState.application = { state: 'failed', message: `API-owned source update failed: ${error.message}` };
            io.stderr(`API-owned source update failed: ${error.message}`);
          },
        });
        try {
          await Promise.race([waitForAbort(abort.signal), nativeOperation.failed.then(cause => { throw cause; })]);
        }
        finally { await watcher.close(); await nativeOperation.stopApplication(); await rm(routeMap.path, { force: true }); }
        return 0;
      }
    }
    // The remaining target is aws-local, which uses MiniStack.
    const bundlePath = resolve(io.cwd, outDir, 'typekro', 'typekro-composition.json');
    const runtimeArtifacts = await readLocalRuntimeArtifacts(
      bundlePath,
      resolve(io.cwd, outDir),
      target,
    );
    const applicationHostFrameworkCredentials = await readLocalApplicationHostFrameworkCredentials(bundlePath);
    const generatedSecrets = installationSpec
      ? await applicationGeneratedSecretRequirements(
          bundlePath,
          graph.metadata.namespace,
          graph,
          installationSpec,
          profile,
        )
      : [];
    let plan = compileLocalSupervisorPlan({
      graph,
      target,
      profile,
      projectDigest,
      projectDirectory: projectRoot,
      runtimeArtifacts,
      applicationHostFrameworkCredentials,
      generatedSecrets,
      localResourceAuthorityModule: fileURLToPath(import.meta.resolve('@archimancy/server/local-resource-authority-process')),
      ...(installationSpec ? { installationSpec } : {}),
      ...(options.allowDockerSocket ? { allowDockerSocket: true } : {}),
    });
    const validation = validateLocalSupervisorPlan(plan);
    const planPath = resolve(io.cwd, outDir, 'local-supervisor-plan.json');
    await mkdir(dirname(planPath), { recursive: true });
    await writeFile(planPath, serializeLocalSupervisorPlan(plan));
    io.stdout(`Local supervisor plan: ${planPath}`);
    if (!validation.valid) {
      for (const diagnostic of validation.diagnostics) io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
      developmentState.application = { state: 'failed', message: validation.diagnostics.map(({ message }) => message).join(' ') };
      if (options.portal === false) return 1;
      await waitForAbort(abort.signal);
      return 1;
    }
    const applicationPlanPath = resolve(io.cwd, outDir, 'application-plan.json');
    let applicationPlan = compileLocalApplicationPlan({ graph, supervisor: plan, workspaceRoot: projectRoot });
    currentApplicationPlan = applicationPlan;
    await writeFile(applicationPlanPath, serializeApplicationPlan(applicationPlan));
    io.stdout(`Canonical application plan: ${applicationPlanPath}`);
    const applicationPlanErrors = localApplicationPlanErrors(applicationPlan);
    if (applicationPlanErrors.length > 0) {
      for (const diagnostic of applicationPlanErrors) io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
      developmentState.application = { state: 'failed', message: applicationPlanErrors.map(({ message }) => message).join(' ') };
      if (options.portal === false) return 1;
      await waitForAbort(abort.signal);
      return 1;
    }
    const secretErrors = localSelectedProviderSecretErrors(graph, runtime.supervisor?.hostEnvironment ?? process.env);
    if (secretErrors.length > 0) {
      for (const diagnostic of secretErrors) io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
      developmentState.application = { state: 'failed', message: secretErrors.map(({ message }) => message).join(' ') };
      if (options.portal === false) return 1;
      await waitForAbort(abort.signal);
      return 1;
    }

    const awsLocalPlan = target === 'aws-local'
      ? compileApplicationAwsDeploymentPlan({
          graph,
          environment: profile,
          profile,
          region: 'us-east-1',
          accountId: '000000000001',
          target: 'aws-local',
          includeApplicationHosts: false,
          ...(installationSpec ? { installationSpec } : {}),
        })
      : undefined;
    if (awsLocalPlan) {
      const awsPlanPath = resolve(io.cwd, outDir, 'aws-local-plan.json');
      await writeFile(awsPlanPath, serializeApplicationAwsDeploymentPlan(awsLocalPlan));
      await mkdir(stateDirectory, { recursive: true });
      await writeFile(resolve(stateDirectory, 'aws-local-plan.json'), serializeApplicationAwsDeploymentPlan(awsLocalPlan), { mode: 0o600 });
      io.stdout(`AWS-local target plan: ${awsPlanPath}`);
    }
    developmentState.evidence = awsLocalDevelopmentApplicationEvidence({
      graph,
      applicationPlan,
      projectRoot,
      applicationPlanPath,
      targetPlanPath: resolve(io.cwd, outDir, 'aws-local-plan.json'),
      ...(awsLocalPlan ? { awsLocalResources: awsLocalPlan.resources.length } : {}),
    });

    developmentState.runtime = { state: 'degraded', message: 'Starting declared local providers and application processes.' };
    let awsDeployment: ApplicationAwsDeployment | undefined;
    const session = await startLocalSupervisor(plan, io, {
      ...runtime.supervisor,
      stateRoot: stateDirectory,
      signal: abort.signal,
      ...(awsLocalPlan ? {
        lifecycle: {
          async resourceReady(resource, context) {
            if (resource.id !== 'target:ministack') return;
            const endpoint = context.bindings['endpoint:target:ministack:aws'];
            if (typeof endpoint !== 'string') throw new Error('MiniStack became ready without its AWS endpoint binding.');
            awsDeployment = createApplicationAwsDeployment({
              plan: awsLocalPlan,
              endpoint,
              stateRoot: resolve(stateDirectory, 'aws-state'),
              dev: true,
            });
            const applied = await awsDeployment.apply();
            const resolved: Record<string, string | number> = {};
            for (const targetResource of awsLocalPlan.resources) {
              for (const output of targetResource.outputs) {
                const value = applied.aws.directOutputs[targetResource.id]?.[output.name];
                if (value !== undefined) resolved[awsLocalOutputBindingId(targetResource.id, output.name)] = value;
              }
            }
            for (const binding of awsLocalPlan.runtimeBindings) {
              const targetResource = awsLocalPlan.resources.find(({ id }) => id === binding.resourceId);
              if (!targetResource) throw new Error(`AWS-local runtime binding ${binding.id} references missing resource ${binding.resourceId}.`);
              const output = (name: string): string | number | undefined => applied.aws.directOutputs[targetResource.id]?.[name];
              const host = output('endpoint');
              const port = output('port');
              const secretArn = output('secretArn');
              if (typeof host !== 'string' || (typeof port !== 'string' && typeof port !== 'number') || typeof secretArn !== 'string') throw new Error(`AWS-local runtime binding ${binding.id} is missing endpoint, port, or secret reference output.`);
              resolved[awsLocalRuntimeBindingId(binding.id)] = JSON.stringify({ kind: binding.kind, environmentName: binding.environmentName, database: binding.database, host, port: Number(port), secretArn });
            }
            const missing = plan.bindings.filter(({ kind, id }) => kind === 'targetOutput' && resolved[id] === undefined);
            if (missing.length > 0) throw new Error(`AWS-local reconciliation omitted required target outputs: ${missing.map(({ id }) => id).join(', ')}`);
            io.stdout(`AWS-local resources reconciled through Alchemy (${awsLocalPlan.resources.length} resources).`);
            return resolved;
          },
          async beforeReset() {
            if (awsDeployment) await awsDeployment.destroy();
          },
        },
      } : {}),
    });
    developmentState.runtime = { state: 'ready', message: `${session.state.resources.length} supervised resources are healthy.` };
    developmentState.application = { state: 'ready', message: 'The compiled application and its declared dependencies are ready.' };
    const applicationProcess = plan.resources.find(({ id, kind }) => kind === 'process' && id.startsWith('process:'));
    const applicationEndpoint = applicationProcess
      ? plan.bindings.find(({ owner, kind }) => owner === applicationProcess.id && kind === 'endpoint')
      : undefined;
    const url = applicationEndpoint ? session.state.bindings[applicationEndpoint.id] : undefined;
    if (typeof url === 'string') applicationOrigins.add(new URL(url).origin);
    io.stdout(`Local application ready${url ? ` at ${url}` : ''}. Source changes rebuild and reload application processes; retained provider volumes survive restarts.`);
    const watcher = (runtime.startWatcher ?? startLocalDevelopmentWatcher)({
      projectRoot,
      applicationEntrypoint,
      outDir: resolve(io.cwd, outDir),
      signal: abort.signal,
      async rebuild(changes) {
        developmentState.application = { state: 'building', message: `Rebuilding after ${changes.length} source change${changes.length === 1 ? '' : 's'}.` };
        const nextBuildCode = await runtime.runBuild(entrypoint, {
          outDir,
          typekro: true,
          compositionName: options.compositionName ?? configuration.compositionName ?? 'app',
          localDevelopment: true,
          outputRetention: 'retained',
          executionTarget: target,
          profile,
        }, io);
        if (nextBuildCode !== 0) {
          developmentState.application = { state: 'failed', message: `Rebuild failed with exit code ${nextBuildCode}; the last healthy runtime remains active.` };
          io.stderr(`Local rebuild failed with exit code ${nextBuildCode}; keeping the last healthy runtime active.`);
          return;
        }
        const nextGraph = await readLocalApplicationGraph(graphPath, profile, installationSpec);
        const nextRuntimeArtifacts = await readLocalRuntimeArtifacts(bundlePath, resolve(io.cwd, outDir), target);
        const nextApplicationHostFrameworkCredentials = await readLocalApplicationHostFrameworkCredentials(bundlePath);
        const nextGeneratedSecrets = installationSpec
          ? await applicationGeneratedSecretRequirements(bundlePath, nextGraph.metadata.namespace, nextGraph, installationSpec, profile)
          : [];
        const nextPlan = compileLocalSupervisorPlan({
          graph: nextGraph,
          target,
          profile,
          projectDigest,
          projectDirectory: projectRoot,
          runtimeArtifacts: nextRuntimeArtifacts,
          applicationHostFrameworkCredentials: nextApplicationHostFrameworkCredentials,
          generatedSecrets: nextGeneratedSecrets,
          localResourceAuthorityModule: fileURLToPath(import.meta.resolve('@archimancy/server/local-resource-authority-process')),
          ...(installationSpec ? { installationSpec } : {}),
          ...(options.allowDockerSocket ? { allowDockerSocket: true } : {}),
        });
        const nextValidation = validateLocalSupervisorPlan(nextPlan);
        if (!nextValidation.valid) {
          developmentState.application = { state: 'failed', message: nextValidation.diagnostics.map(({ message }) => message).join(' ') };
          for (const diagnostic of nextValidation.diagnostics) io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
          return;
        }
        if (!localPlansAreReloadCompatible(plan, nextPlan)) {
          developmentState.application = {
            state: 'failed',
            message: 'The rebuild changed AWS-local infrastructure, bindings, or process topology. Restart the local command to reconcile that structural target change safely.',
          };
          io.stderr('AWS-local rebuild changed the supervisor topology; refusing a partial target mutation. Restart the local command to reconcile the new graph safely.');
          return;
        }
        const nextApplicationPlan = compileLocalApplicationPlan({ graph: nextGraph, supervisor: nextPlan, workspaceRoot: projectRoot });
        const nextApplicationPlanErrors = localApplicationPlanErrors(nextApplicationPlan);
        if (nextApplicationPlanErrors.length > 0) {
          developmentState.application = { state: 'failed', message: nextApplicationPlanErrors.map(({ message }) => message).join(' ') };
          for (const diagnostic of nextApplicationPlanErrors) io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
          return;
        }
        const nextSecretErrors = localSelectedProviderSecretErrors(nextGraph, runtime.supervisor?.hostEnvironment ?? process.env);
        if (nextSecretErrors.length > 0) {
          developmentState.application = { state: 'failed', message: nextSecretErrors.map(({ message }) => message).join(' ') };
          for (const diagnostic of nextSecretErrors) io.stderr(`${diagnostic.code}: ${diagnostic.message}`);
          return;
        }
        await writeFile(planPath, serializeLocalSupervisorPlan(nextPlan));
        await writeFile(applicationPlanPath, serializeApplicationPlan(nextApplicationPlan));
        await session.reload();
        graph = nextGraph;
        plan = nextPlan;
        applicationPlan = nextApplicationPlan;
        currentApplicationPlan = nextApplicationPlan;
        developmentState.evidence = awsLocalDevelopmentApplicationEvidence({
          graph,
          applicationPlan,
          projectRoot,
          applicationPlanPath,
          targetPlanPath: resolve(io.cwd, outDir, 'aws-local-plan.json'),
          ...(awsLocalPlan ? { awsLocalResources: awsLocalPlan.resources.length } : {}),
        });
        developmentState.runtime = { state: 'ready', message: `${session.state.resources.length} supervised resources are healthy after reload.` };
        developmentState.application = { state: 'ready', message: 'The rebuilt application is active; providers and retained data were preserved.' };
      },
      onError(error) {
        developmentState.application = { state: 'failed', message: `Local source watcher failed: ${error.message}` };
        io.stderr(`Local source watcher failed: ${error.message}`);
      },
    });
    try {
      await Promise.race([
        waitForAbort(abort.signal),
        session.failed.then((error) => { throw error; }),
      ]);
    } finally {
      await watcher.close();
      await session.stop();
    }
    return 0;
  } catch (cause) {
    executionFailure = { cause };
    // Report the cause before joining retirement. A retirement that cannot
    // settle must not leave the process to exit with the failure unreported.
    io.stderr(`Local application failed: ${localFailureReason(cause)}`);
    throw cause;
  } finally {
    const failures: unknown[] = [];
    try { await nativeOperation?.close(); } catch (cause) { failures.push(cause); }
    studioBinding?.streamer.stop();
    try { await daemon.stop(); } catch (cause) { if (!failures.some(previous => Object.is(previous, cause))) failures.push(cause); }
    try { await agentHost?.close(); } catch (cause) { failures.push(cause); }
    if (startPending && executionFailure) await discardFailedLocalDevelopmentStart(stateDirectory, io);
    if (previousDevelopmentEnvironment) for (const [name, value] of Object.entries(previousDevelopmentEnvironment)) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    // Only remove a build directory this invocation created. Existing or
    // caller-selected output is never recursively deleted; provider state is
    // owned separately by stateDirectory and survives this cleanup.
    if (!outputExistedBeforeRun && !failures.length) {
      try { await rm(localOutputPath, { recursive: true, force: true }); } catch (cause) { failures.push(cause); }
    }
    stopSignals.release();
    if (failures.length) {
      if (executionFailure) {
        const original = executionFailure.cause;
        if (!failures.some(cause => Object.is(cause, original))) failures.unshift(original);
      }
      if (failures.length === 1) {
        // biome-ignore lint/correctness/noUnsafeFinally: joined cleanup failure must be reported; the original execution failure is preserved above.
        throw failures[0];
      }
      // biome-ignore lint/correctness/noUnsafeFinally: preserve both execution and joined shutdown failures rather than report a successful close.
      throw new AggregateError(failures, 'Local application execution and shutdown failed.', { cause: failures[0] });
    }
  }
}

async function localDevelopmentPathExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; }
  catch (cause) {
    if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return false;
    throw cause;
  }
}

function localPlansAreReloadCompatible(current: LocalSupervisorPlan, next: LocalSupervisorPlan): boolean {
  return serializeLocalSupervisorPlan(current) === serializeLocalSupervisorPlan(next);
}

function awsLocalDevelopmentApplicationEvidence(input: {
  readonly graph: ApplicationGraph;
  readonly applicationPlan: ApplicationPlan;
  readonly projectRoot: string;
  readonly applicationPlanPath: string;
  readonly targetPlanPath: string;
  readonly awsLocalResources?: number;
}): DevelopmentApplicationEvidence {
  const unresolved = input.applicationPlan.resolution.capabilities.filter(({ disposition }) =>
    disposition === 'unresolved' || disposition === 'incompatible');
  const gaps = input.applicationPlan.resolution.capabilities.reduce((total, capability) => total + capability.gaps.length, 0);
  const executionIdentities = [...new Set(input.applicationPlan.semantic.runtimeAccess.map(({ consumer }) => consumer.executionIdentity))].sort();
  const localTarget = {
    target: 'aws-local',
    lifecycleAuthority: 'alchemy',
    resources: input.awsLocalResources ?? 0,
    status: 'materialized' as const,
  };
  return {
    schemaVersion: 'archimancy.developmentEvidence/v1alpha1',
    sourceDigest: input.applicationPlan.sourceDigest,
    artifacts: {
      applicationPlan: portableDevelopmentPath(input.applicationPlanPath, input.projectRoot),
      targetPlan: portableDevelopmentPath(input.targetPlanPath, input.projectRoot),
    },
    semantic: {
      nodes: input.applicationPlan.semantic.nodes.length,
      executions: input.applicationPlan.semantic.executions.length,
      authorityGrants: input.applicationPlan.semantic.authority.length,
      dataFlows: input.applicationPlan.semantic.dataFlows.length,
      stateAuthorities: input.applicationPlan.semantic.state.length,
      exposures: input.applicationPlan.semantic.exposures.length,
    },
    providers: {
      total: input.applicationPlan.resolution.capabilities.length,
      resolved: input.applicationPlan.resolution.capabilities.length - unresolved.length,
      unresolved: unresolved.length,
      gaps,
    },
    runtimeAccess: {
      requirements: input.applicationPlan.semantic.runtimeAccess.length,
      executionIdentities,
    },
    telemetry: input.applicationPlan.semantic.observability.map(({ subject, signals, collector, export: exportTarget }) => ({
      subject,
      signals,
      collector,
      export: exportTarget,
    })),
    schedules: input.graph.nodes.flatMap((node) => node.kind === 'schedule'
      ? [{ id: node.definition.id, configuration: node.definition.configuration }]
      : []),
    datasets: input.graph.nodes.flatMap((node) => node.kind === 'lakehousePublication'
      ? [{ id: node.id, event: node.sourceEventId }]
      : []),
    actors: input.graph.nodes.flatMap((node) => node.kind === 'actor'
      ? [{
          id: node.definition.id,
          published: node.publication?.boundary === 'entrypoint-export',
          realtime: node.definition.requirements.realtimeConnections,
        }]
      : []),
    targetPlans: [
      localTarget,
      { target: 'aws', lifecycleAuthority: 'alchemy', resources: 0, status: 'external-evidence-required' as const },
      { target: 'kubernetes', lifecycleAuthority: 'alchemy/typekro', resources: 0, status: 'available-on-demand' as const },
    ],
    diagnostics: {
      errors: input.applicationPlan.diagnostics.filter(({ severity }) => severity === 'error').length,
      warnings: input.applicationPlan.diagnostics.filter(({ severity }) => severity === 'warning').length,
    },
  };
}

function portableDevelopmentPath(path: string, root: string): string {
  const value = relative(root, path);
  return value && !value.startsWith('..') ? value : path;
}

async function resetAwsLocalDeployment(
  stateDirectory: string,
  io: LocalSupervisorIo,
  runtime: LocalDevelopmentCommandRuntime,
): Promise<void> {
  const state = await readLocalSupervisorStatus(stateDirectory);
  const planPath = resolve(stateDirectory, 'aws-local-plan.json');
  const plan = await readAwsLocalPlan(planPath);
  if (!state && !plan) return;
  if (!state || !plan) {
    throw new Error(
      `AWS-local reset cannot prove its lifecycle authority at ${stateDirectory}: both supervisor state and aws-local-plan.json are required. Preserve the directory for inspection.`,
    );
  }
  if (state.target !== 'aws-local') throw new Error(`AWS-local reset found incompatible supervisor target ${state.target}.`);
  const target = state.resources.find(({ resourceId }) => resourceId === 'target:ministack' && resourceId && runtimeIdIsContainer(state, 'target:ministack'));
  if (!target) throw new Error('AWS-local reset cannot find the retained MiniStack container identity in supervisor state.');
  const endpoint = state.bindings['endpoint:target:ministack:aws'];
  if (typeof endpoint !== 'string') throw new Error('AWS-local reset cannot find the retained MiniStack endpoint binding.');
  await (runtime.resumeAwsLocalTarget ?? resumeAwsLocalTarget)(target.runtimeId, endpoint);
  const deployment = createApplicationAwsDeployment({
    plan,
    endpoint,
    stateRoot: resolve(stateDirectory, 'aws-state'),
    dev: true,
  });
  await deployment.destroy();
  io.stdout(`Destroyed ${plan.resources.length} AWS-local resources through Alchemy before supervisor reset.`);
}











function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function runtimeIdIsContainer(state: NonNullable<Awaited<ReturnType<typeof readLocalSupervisorStatus>>>, resourceId: string): boolean {
  return state.resources.some((resource) => resource.resourceId === resourceId && resource.kind === 'container');
}

async function readAwsLocalPlan(path: string): Promise<ApplicationAwsDeploymentPlan | undefined> {
  if (!await access(path).then(() => true).catch(() => false)) return undefined;
  const plan = JSON.parse(await readFile(path, 'utf8')) as ApplicationAwsDeploymentPlan;
  if (plan.apiVersion !== 'archimancy.awsPlan/v1alpha1') throw new Error(`Persisted AWS-local plan ${path} has an unsupported schema.`);
  const diagnostics = validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error');
  if (diagnostics.length > 0) throw new Error(`Persisted AWS-local plan ${path} is invalid: ${diagnostics.map(({ message }) => message).join(' ')}`);
  return plan;
}

async function resumeAwsLocalTarget(runtimeId: string, endpoint: string): Promise<void> {
  await runResetCommand('docker', ['start', runtimeId]);
  const health = `${endpoint.replace(/\/$/u, '')}/_ministack/health`;
  const deadline = Date.now() + 60_000;
  let last: unknown;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(health, { signal: AbortSignal.timeout(1_000) });
      if (response.ok) return;
      last = new Error(`HTTP ${response.status}`);
    } catch (cause) {
      last = cause;
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`Retained MiniStack container ${runtimeId} did not recover for reset: ${last instanceof Error ? last.message : String(last)}`);
}

async function runResetCommand(command: string, args: readonly string[]): Promise<void> {
  await new Promise<void>((resolveCommand, reject) => {
    const child = spawn(command, [...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    const stderr: Buffer[] = [];
    child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => code === 0
      ? resolveCommand()
      : reject(new Error(`${command} ${args.join(' ')} failed: ${Buffer.concat(stderr).toString('utf8').trim()}`)));
  });
}

async function waitForAbort(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return;
  await new Promise<void>((resolveStop) => signal.addEventListener('abort', () => resolveStop(), { once: true }));
}

export async function readLocalApplicationGraph(
  path: string,
  profile: string,
  installationSpec?: DeploymentJsonObject,
): Promise<ApplicationGraph> {
  const source = await readFile(path, 'utf8');
  const bundlePath = resolve(dirname(path), 'typekro-composition.json');
  const bundleSource = await readFile(bundlePath, 'utf8').catch((cause: unknown) => {
    if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ENOENT') return undefined;
    throw cause;
  });
  if (bundleSource !== undefined) {
    const bundle = jsonRecord(JSON.parse(bundleSource));
    const spec = jsonRecord(bundle?.spec);
    if (spec?.selectedProfile !== undefined) {
      if (typeof spec.selectedProfile !== 'string' || !spec.selectedProfile.trim()
        || spec.selectedProfile !== profile) {
        throw new Error(`Compiled application graph is bound to another or invalid assembly profile. Recompile with --profile ${profile}.`);
      }
      const graph = jsonRecord(spec.applicationGraph);
      if (bundle?.apiVersion !== 'archimancy.com/v1alpha1' || bundle.kind !== 'TypeKroCompositionBundle'
        || !graph || typeof graph.path !== 'string' || resolve(dirname(bundlePath), graph.path) !== resolve(path)
        || graph.digest !== `sha256:${createHash('sha256').update(source).digest('hex')}`) {
        throw new Error('Selected-profile application graph does not match its compiled path and digest. Recompile before startup.');
      }
    }
  }
  const candidate = JSON.parse(source) as ApplicationGraph;
  if (candidate.apiVersion !== 'archimancy.appGraph/v1alpha1' || candidate.kind !== 'ApplicationGraph' || !Array.isArray(candidate.nodes)) {
    throw new Error(`Generated local application graph ${path} is invalid.`);
  }
  return resolveApplicationInstallationValues(candidate, {
    name: candidate.metadata.name,
    ...installationSpec,
    // The CLI-selected profile is also the compilation/planning profile.
    profile,
  }, { preserveUnknownReferences: true });
}

function safeProjectDigest(projectDigest: string): string {
  return createHash('sha256').update(projectDigest).digest('hex').slice(0, 24);
}

// The operation authority is removed last: while it remains, its record still proves which objects the start
// created, so an interrupted discard can be run again.
const nativeDiscardDirectoryNames = ['native-operation-artifacts', 'native-operation-authority'] as const;

/** Remove one application's Local start by its own claim labels, then the state it leaves. */
async function discardLocalDevelopmentStart(stateDirectory: string, options: { readonly confirmRetained: boolean; readonly abandonedOnly?: boolean }) {
  const result = await discardApplicationLocalFailedStart({ authorityRoot: join(stateDirectory, 'native-operation-authority'),
    operationId: 'development', owner: `development-discard:${randomUUID()}`, confirmRetained: options.confirmRetained,
    ...(options.abandonedOnly ? { abandonedOnly: true } : {}) });
  if (result.skipped) return result;
  // The claim is released: nothing else holds this state, and no object it names remains.
  for (const name of nativeDiscardDirectoryNames) await rm(join(stateDirectory, name), { recursive: true, force: true });
  // An emptied state directory goes too; anything else in it (legacy or migration input) keeps it.
  try { await rmdir(stateDirectory); } catch (cause) {
    if (!(cause instanceof Error && 'code' in cause && ['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(String(cause.code)))) throw cause;
  }
  return result;
}

function discardedObjects(result: { readonly removed: readonly { readonly kind: string; readonly name: string }[] }): string {
  return result.removed.length ? result.removed.map(entry => `${entry.kind} ${entry.name}`).join(', ') : 'no Docker objects';
}

/** Discard and report it (`archimancy dev --discard-failed-start`, or a failed start's own cleanup). */
async function discardLocalDevelopmentStartCommand(stateDirectory: string, io: LocalSupervisorIo, confirmRetained: boolean): Promise<void> {
  const result = await discardLocalDevelopmentStart(stateDirectory, { confirmRetained });
  io.stdout(`Discarded the Local start of ${result.application}: removed ${discardedObjects(result)}`
    + ' and its operation state. The next archimancy dev starts fresh.');
}

/** Codes that mean there is nothing of a never-Ready start to remove. */
function nothingToDiscard(cause: unknown): boolean {
  const message = cause instanceof Error ? cause.message : String(cause);
  // Data from a run that reached Ready is kept without a word; that is ordinary retention.
  return message.startsWith('LOCAL_DISCARD_RETAINED_REFUSED') || message.startsWith('LOCAL_DISCARD_NO_AUTHORITY');
}

/**
 * Before a start: an earlier start of this application that was activated but never reached Ready (it failed, or
 * it or its teardown was interrupted) is removed by its own claims, so this start begins fresh. Every other
 * recorded frontier, including one that reached Ready, is left to the start's own admission.
 */
async function recoverAbandonedLocalDevelopmentStart(stateDirectory: string, io: LocalSupervisorIo): Promise<void> {
  let result: Awaited<ReturnType<typeof discardLocalDevelopmentStart>>;
  try { result = await discardLocalDevelopmentStart(stateDirectory, { confirmRetained: false, abandonedOnly: true }); }
  catch (cause) {
    if (nothingToDiscard(cause)) return;
    throw cause;
  }
  if (result.skipped) return;
  io.stdout(`Removed the earlier Local start of ${result.application} that never reached Ready: ${discardedObjects(result)}.`);
}

/** After a start fails before Ready: remove what that start created, or name the recovery. */
async function discardFailedLocalDevelopmentStart(stateDirectory: string, io: LocalSupervisorIo): Promise<void> {
  try { await discardLocalDevelopmentStartCommand(stateDirectory, io, false); }
  catch (cause) {
    if (nothingToDiscard(cause)) return;
    io.stderr(`The failed start could not be cleaned up: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
}

/**
 * A failure's message and, when it combines several failures, the distinct reasons beneath it: a combined
 * message ("Application apply and controller failed.") names none of them. Bounded in depth and count.
 */
export function localFailureReason(cause: unknown): string {
  const message = (value: unknown) => value instanceof Error ? value.message : String(value);
  const reasons: string[] = [];
  const pending: { readonly value: unknown; readonly depth: number }[] = [{ value: cause, depth: 0 }];
  const seen = new Set<unknown>();
  while (pending.length && reasons.length < 8) {
    const { value, depth } = pending.shift()!;
    if (seen.has(value)) continue;
    seen.add(value);
    const members = errorMembers(value);
    const inner = members?.length ? members.slice(0, 8) : value instanceof Error && value.cause !== undefined ? [value.cause] : [];
    if (value !== cause && !members?.length) {
      const text = message(value);
      if (!reasons.includes(text) && text !== message(cause)) reasons.push(text);
    }
    if (depth < 4) for (const next of inner) pending.push({ value: next, depth: depth + 1 });
  }
  return errorMembers(cause) && reasons.length ? `${message(cause)}\n${reasons.map(reason => `  - ${reason}`).join('\n')}` : message(cause);
}

function errorMembers(value: unknown): readonly unknown[] | undefined {
  if (!(value instanceof Error)) return undefined;
  const members: unknown = Reflect.get(value, 'errors');
  return Array.isArray(members) ? members : undefined;
}

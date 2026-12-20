import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  createApplicationDiscoveryReuse,
  DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY,
  discoverApplicationGraphWithExports,
  inheritLocalRuntimeCompilerDiscoveryFailure,
  localRuntimeAdmissionFailure,
  resolveLocalRuntimeListenerHostPolicy,
  resolveLocalRuntimePreflightHostPolicy,
} from '@archimancy/compiler';
import { type ApiLocalNativeOperationAdmission, openApiLocalNativeOperationController } from '@archimancy/server/local-native-operation-api';
import type { ApplicationDeploymentCommandIo } from './application-deployment-command-contract.js';
import { localCompileCacheDecisions } from './application-explain-command.js';
import { configuredInstallationSpec, readApplicationProjectConfiguration, resolveApplicationEntrypoint } from './application-project-config.js';

interface LocalAdmissionPreviewOptions {
  readonly profile?: string;
  readonly compositionName?: string;
  readonly maxParallelism?: number;
  readonly excludeNativePort?: readonly number[];
  readonly retainedOutputBudgetBytes?: number;
}

export async function runLocalAdmissionPreview(
  entrypoint: string | undefined,
  options: LocalAdmissionPreviewOptions,
  io: ApplicationDeploymentCommandIo,
): Promise<number> {
  const began = performance.now();
  let source: { entrypoint: string; compositionName: string; profile: string };
  try {
    const project = await readApplicationProjectConfiguration(io.cwd);
    const instance = options.profile === undefined && project.instance
      ? await configuredInstallationSpec(resolve(io.cwd, project.instance)) : undefined;
    source = {
      entrypoint: resolve(io.cwd, await resolveApplicationEntrypoint(entrypoint, project, io.cwd)),
      compositionName: options.compositionName ?? project.compositionName ?? 'app',
      profile: options.profile ?? (typeof instance?.profile === 'string' && instance.profile.trim() ? instance.profile : 'starter'),
    };
    if (!source.profile.trim() || !source.compositionName.trim()) throw new Error('LOCAL_ADMISSION_PREVIEW_OPTIONS_INVALID');
  } catch {
    io.stdout(JSON.stringify({ ok: false, code: 'LOCAL_ADMISSION_PREVIEW_OPTIONS_INVALID', phase: 'usage', ms: Math.round(performance.now() - began) }));
    return 2;
  }

  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  let root: string | undefined;
  let result: Readonly<{ ok: boolean; phase: string; code?: string }>;
  let credentials: ApiLocalNativeOperationAdmission['protectedCredentials'];
  let cacheDecisions: readonly string[] = [];
  try {
    const reuse = createApplicationDiscoveryReuse();
    // Missing declared public values use typed placeholders. No environment
    // file or protected credential source is needed for this fresh preview.
    const configurationEnvironment = Object.freeze({});
    const discovery = await discoverApplicationGraphWithExports(source.entrypoint, source.compositionName,
      { profile: source.profile, configuration: configurationEnvironment, configurationResolution: 'shape',
        ignorePrebuiltWebArtifacts: true, isolation: 'worker', reuse });
    if (!discovery.ok) throw inheritLocalRuntimeCompilerDiscoveryFailure(new Error('LOCAL_NATIVE_COMPILER_DISCOVERY_INVALID'), [discovery]);
    root = await mkdtemp(join(tmpdir(), 'archimancy-local-admission-'));
    root = await realpath(root);
    controller = await openApiLocalNativeOperationController({
      ...source,
      application: discovery.value.graph.metadata.name,
      operationId: 'admission-preview',
      apiOwner: `admission-preview:${randomUUID()}`,
      admissionOnly: true,
      admissionDiscovery: reuse,
      environment: 'fresh',
      stateRoot: join(root, 'authority'),
      privateArtifactRoot: join(root, 'artifacts'),
      releasedSnapshotRoot: join(root, 'released'),
      genericSupervisorRecordPaths: [join(root, 'supervisor', 'state.json'), join(root, 'supervisor', 'lease.json')],
      configurationEnvironment,
      ...(options.retainedOutputBudgetBytes === undefined ? {} : { retainedOutputBudgetBytes: options.retainedOutputBudgetBytes }),
      ...(options.excludeNativePort ? { localRuntimeListenerHostPolicy: resolveLocalRuntimeListenerHostPolicy({ excludedPorts: options.excludeNativePort }) } : {}),
      ...(options.maxParallelism === undefined ? {} : {
        localRuntimePreflightHostPolicy: resolveLocalRuntimePreflightHostPolicy({
          ...DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY, maxParallelism: options.maxParallelism,
        }),
      }),
    });
    const admission = await controller.admit();
    // The preview always admits into a new private state root. The operation
    // authority holds such an environment at FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF
    // (it has nothing to migrate, so a start creates it); for the preview that is
    // a ready admission, not a refusal.
    result = admission.phase === 'ready' || admission.code === 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF'
      ? { ok: true, phase: 'ready' }
      : { ok: false, phase: admission.phase, ...(admission.code ? { code: admission.code } : {}) };
    credentials = admission.protectedCredentials;
    cacheDecisions = localCompileCacheDecisions(admission.admissionObservation?.phases ?? []);
  } catch (error) {
    result = { ok: false, phase: 'compile', ...localRuntimeAdmissionFailure(error) };
    cacheDecisions = localCompileCacheDecisions(controller?.admissionObservation()?.phases ?? []);
  }
  try {
    if (controller && (await controller.closeWithin(120_000)).outcome !== 'closed') {
      throw new Error('LOCAL_ADMISSION_PREVIEW_CLOSE_UNCONFIRMED');
    }
    if (root) await rm(root, { recursive: true, force: true });
  } catch {
    if (result.ok) result = { ok: false, phase: 'close', code: 'LOCAL_ADMISSION_PREVIEW_CLOSE_UNCONFIRMED' };
  }
  io.stdout(JSON.stringify({ ...result, ms: Math.round(performance.now() - began), compileCache: cacheDecisions,
    ...(credentials?.length ? { protectedCredentials: credentials } : {}) }));
  return result.ok ? 0 : 1;
}

import { mergeSharedModulePreflightInputs, runtimeArtifactPreflightInputs } from './runtime-artifact-preflight-inputs.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { type ApplicationFrameworkCredentialKind, type ApplicationRuntimeArtifact, type ApplicationRuntimeArtifactRole, parseApplicationRuntimeExecutionFiles, validateApplicationEventConsumer, validateApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { assertGeneratedRuntimeExecutionFilesCurrent, generatedRuntimeExecutionFilesFailureDetails } from '../application-containers/execution-files.js';
import { decodeRetainedRuntimeMember, type RetainedRuntimeModule, retainedRuntimeLauncher } from '../retained-runtime-module.js';
import { observeCompilationPhase } from './compilation-observation.js';
import { assertLocalRuntimeEntrypoint, assertLocalRuntimeEntrypoints } from './local-runtime-entrypoint-validation.js';
import { type LocalRuntimeArtifactManifestSnapshot, localRuntimeManifestSnapshotValue } from './local-runtime-manifest-snapshot.js';

type ApplicationLocalRuntimeArtifact = ApplicationRuntimeArtifact;
const MAX_RUNTIME_ARTIFACT_BYTES = 64 * 1024 * 1024;

interface LocalRuntimeBundleEntry {
  readonly name: string;
  readonly nodeId: string;
  readonly source: string;
  readonly digest: string;
  readonly readiness?: NonNullable<ApplicationLocalRuntimeArtifact['readiness']>;
  readonly executionNodeIds?: readonly string[];
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly signalDatabaseConnectionEnvName?: string;
  readonly requiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
  readonly localSource?: string;
  readonly localDigest?: string;
  readonly localReadiness?: NonNullable<ApplicationLocalRuntimeArtifact['readiness']>;
  readonly localFrameworkCredentials?: ApplicationRuntimeArtifact['frameworkCredentials'];
  readonly localRuntimeEndpoints?: ApplicationRuntimeArtifact['runtimeEndpoints'];
  readonly localRequiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
  readonly container?: ApplicationLocalRuntimeArtifact['container'];
  readonly retainedPayload?: unknown;
  readonly runtimeEndpoints?: ApplicationLocalRuntimeArtifact['runtimeEndpoints'];
  readonly frameworkCredentials?: ApplicationLocalRuntimeArtifact['frameworkCredentials'];
  readonly workflowGateway?: ApplicationLocalRuntimeArtifact['workflowGateway'];
  readonly eventConsumer?: ApplicationLocalRuntimeArtifact['eventConsumer'];
  readonly processGroupMembers?: ApplicationLocalRuntimeArtifact['processGroupMembers'];
}

/**
 * Treats compiler output as an untrusted hand-off even though it is produced in
 * the same command. Only digest-verified entrypoints inside the build root may
 * become compiler-owned workload declarations. This grants no lifecycle lease.
 */
export async function readLocalRuntimeArtifacts(
  manifestPath: string,
  buildRoot: string,
  target: 'local' | 'aws-local' | 'aws' | 'kubernetes' = 'local',
  manifestSnapshot?: LocalRuntimeArtifactManifestSnapshot,
  applicationEntrypoint?: string,
): Promise<readonly ApplicationLocalRuntimeArtifact[]> {
  return observeCompilationPhase('artifact-inventory', async () => {
  const manifest = jsonRecord(manifestSnapshot ? localRuntimeManifestSnapshotValue(manifestSnapshot, manifestPath) : JSON.parse(await readFile(manifestPath, 'utf8')));
  if (manifest?.apiVersion !== 'archimancy.com/v1alpha1' || manifest.kind !== 'TypeKroCompositionBundle') {
    throw new Error(`Compiler bundle ${manifestPath} has an unsupported schema.`);
  }
  const spec = jsonRecord(manifest.spec);
  if (!spec) throw new Error(`Compiler bundle ${manifestPath} has no spec object.`);
  // The bundle names the application it was compiled from. Its installed
  // packages own the host-native files a Local module table may import.
  const nativePackageOwner = applicationEntrypoint
    ?? (typeof spec.entrypoint === 'string' && isAbsolute(spec.entrypoint) && resolve(spec.entrypoint) === spec.entrypoint ? spec.entrypoint : undefined);
  const groups: readonly (readonly [string, ApplicationRuntimeArtifactRole])[] = [
    ['processors', 'processor'],
    ['lakehousePublishers', 'lakehouse'],
    ['workflows', 'workflow'],
    ['reactive', 'reactive'],
    ['agents', 'agent'],
    ['http', 'http'],
    ['mcp', 'mcp'],
    ['jobs', 'job'],
  ];
  // Compatibility is checked before any executable path/read/parser or lowering.
  // Empty bundles have no generated JS validator cohort to check.
  for (const [field, role] of groups) {
    const entries = spec[field];
    if (entries !== undefined && (!Array.isArray(entries) || entries.length > 0)) {
      assertRuntimeSchemaValidationProtocol(spec, role);
      break;
    }
  }
  // Managed models have no Local process reader yet. Still refuse an old
  // executable cohort before a future consumer can reach its manifest.
  if (spec.managedModels !== undefined && (!Array.isArray(spec.managedModels) || spec.managedModels.length > 0)) {
    assertRuntimeSchemaValidationProtocol(spec, 'managed-model');
  }
  const artifacts: ApplicationLocalRuntimeArtifact[] = [];
  const identities = new Set<string>();
  for (const [field, role] of groups) {
    const raw = spec[field];
    if (raw === undefined) continue;
    if (!Array.isArray(raw)) throw new Error(`Compiler bundle ${manifestPath} field spec.${field} must be an array.`);
    for (const [index, value] of raw.entries()) {
      const entry = localRuntimeBundleEntry(value, field, index);
      const selectedSource = target === 'local' && entry.localSource ? entry.localSource : entry.source;
      const expectedDigest = target === 'local' && entry.localDigest ? entry.localDigest : entry.digest;
      const selectedReadiness = target === 'local' && entry.localReadiness ? entry.localReadiness : entry.readiness;
      const selectedCredentials = target === 'local' ? entry.localFrameworkCredentials ?? entry.frameworkCredentials : entry.frameworkCredentials;
      const selectedEndpoints = target === 'local' ? entry.localRuntimeEndpoints ?? entry.runtimeEndpoints : entry.runtimeEndpoints;
      const selectedReaders = target === 'local' ? entry.localRequiredNativeEnvironment ?? entry.requiredNativeEnvironment : entry.requiredNativeEnvironment;
      const source = isAbsolute(selectedSource) ? resolve(selectedSource) : resolve(dirname(manifestPath), selectedSource);
      assertPathInside(source, buildRoot, `${field}[${index}].source`);
      const container = entry.container ? {
        ...entry.container,
        contextPath: isAbsolute(entry.container.contextPath) ? resolve(entry.container.contextPath) : resolve(dirname(manifestPath), entry.container.contextPath),
        dockerfilePath: isAbsolute(entry.container.dockerfilePath) ? resolve(entry.container.dockerfilePath) : resolve(dirname(manifestPath), entry.container.dockerfilePath),
      } : undefined;
      if (container) {
        assertPathInside(container.contextPath, buildRoot, `${field}[${index}].container.contextPath`);
        assertPathInside(container.dockerfilePath, buildRoot, `${field}[${index}].container.dockerfilePath`);
      }
      const launcherDigest = await readArtifactDigest(source, buildRoot);
      const actualDigest = container && entry.retainedPayload !== undefined && (target === 'kubernetes' || target === 'aws')
        ? await readRetainedRuntimeDigest(entry.retainedPayload, source, container.contextPath, buildRoot, expectedDigest, launcherDigest)
        : launcherDigest;
      if (actualDigest !== expectedDigest) {
        throw new Error(`Compiler runtime artifact ${entry.nodeId} digest mismatch: expected ${expectedDigest}, received ${actualDigest}.`);
      }
      if (container) {
        if (container.executionFiles) {
          const files = container.executionFiles;
          // Local v2 is not a table-only execution exception: all selected
          // bytes are hashed below, every module is parsed with exact import
          // membership, and the full table is re-proven after parsing. Native
          // launch/reuse still requires its original nominal lowering/screen.
          if (files.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1'
            && target === 'aws-local') throw new Error('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
          const entry = files.files.find(file => file.kind === 'entrypoint');
          const dockerfile = files.files.find(file => file.kind === 'dockerfile');
          if (!entry || !dockerfile || resolve(join(container.contextPath, entry.path)) !== source || entry.digest !== launcherDigest
            || resolve(join(container.contextPath, dockerfile.path)) !== container.dockerfilePath) throw new Error('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
          try { await assertGeneratedRuntimeExecutionFilesCurrent(container.contextPath, buildRoot, container.executionFiles); }
          catch (cause) {
            const details = generatedRuntimeExecutionFilesFailureDetails(cause);
            if (!details) throw cause;
            // Family is selected from the fixed inventory groups, never a path,
            // authored member name, environment value or raw filesystem error.
            throw Object.assign(new Error(`LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=${field} index=${index} check=${details.check} kind=${details.memberKind ?? 'context'}`),
              { code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context: Object.freeze({ family: field, index, ...details }) });
          }
        }
      }
      const identity = `${role}:${entry.nodeId}`;
      if (identities.has(identity)) throw new Error(`Compiler bundle ${manifestPath} repeats runtime artifact ${identity}.`);
      identities.add(identity);
      const artifact: ApplicationLocalRuntimeArtifact = {
        name: entry.name,
        nodeId: entry.nodeId,
        role,
        source,
        digest: actualDigest,
        ...(selectedReadiness !== undefined ? { readiness: readRuntimeReadiness(selectedReadiness) } : {}),
        ...(entry.executionNodeIds !== undefined ? { executionNodeIds: entry.executionNodeIds } : {}),
        ...(entry.databaseConsumerNodeIds !== undefined ? { databaseConsumerNodeIds: entry.databaseConsumerNodeIds } : {}),
        ...(entry.signalDatabaseConnectionEnvName !== undefined ? { signalDatabaseConnectionEnvName: entry.signalDatabaseConnectionEnvName } : {}),
        ...(selectedReaders ? { requiredNativeEnvironment: selectedReaders } : {}),
        ...(container ? { container } : {}),
        ...(selectedEndpoints?.length ? { runtimeEndpoints: selectedEndpoints } : {}),
        ...(selectedCredentials?.length ? { frameworkCredentials: selectedCredentials } : {}),
        ...(entry.workflowGateway ? { workflowGateway: entry.workflowGateway } : {}),
        ...(entry.eventConsumer ? { eventConsumer: entry.eventConsumer } : {}),
        ...(entry.processGroupMembers ? { processGroupMembers: entry.processGroupMembers } : {}),
      };
      const artifactErrors = validateApplicationRuntimeArtifact(artifact);
      if (artifactErrors.length > 0) {
        throw new Error(`Compiler bundle entry spec.${field}[${index}] is invalid: ${artifactErrors.join('; ')}.`);
      }
      artifacts.push(artifact);
    }
  }
  const rawOperators = spec.operators;
  if (rawOperators !== undefined) {
    if (!Array.isArray(rawOperators) || rawOperators.length > 0) assertRuntimeSchemaValidationProtocol(spec, 'operator');
    if (!Array.isArray(rawOperators)) throw new Error(`Compiler bundle ${manifestPath} field spec.operators must be an array.`);
    for (const [index, value] of rawOperators.entries()) {
      const entry = jsonRecord(value);
      if (!entry || typeof entry.name !== 'string' || !entry.name.trim() || typeof entry.manifest !== 'string' || !entry.manifest.trim()) throw new Error(`Compiler bundle entry spec.operators[${index}] is incomplete or invalid.`);
      const operatorManifest = isAbsolute(entry.manifest) ? resolve(entry.manifest) : resolve(dirname(manifestPath), entry.manifest);
      assertPathInside(operatorManifest, buildRoot, `operators[${index}].manifest`);
      const parsed = jsonRecord(JSON.parse(await readFile(operatorManifest, 'utf8')));
      const operatorSpec = jsonRecord(parsed?.spec);
      const bundle = jsonRecord(operatorSpec?.bundle);
      const inventory = bundle?.artifacts;
      if (!Array.isArray(inventory)) throw new Error(`Compiler operator manifest ${operatorManifest} has no artifact inventory.`);
      const javascript = inventory.map(jsonRecord).find((artifact) => artifact?.kind === 'javascript-bundle');
      if (!javascript || typeof javascript.path !== 'string' || typeof javascript.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(javascript.digest)) throw new Error(`Compiler operator manifest ${operatorManifest} has no valid JavaScript dispatcher artifact.`);
      const source = isAbsolute(javascript.path) ? resolve(javascript.path) : resolve(dirname(operatorManifest), javascript.path);
      assertPathInside(source, buildRoot, `operators[${index}].source`);
      const actualDigest: `sha256:${string}` = await readArtifactDigest(source, buildRoot);
      if (actualDigest !== javascript.digest) throw new Error(`Compiler operator artifact ${entry.name} digest mismatch: expected ${javascript.digest}, received ${actualDigest}.`);
      const identity = `operator:${entry.name}`;
      if (identities.has(identity)) throw new Error(`Compiler bundle ${manifestPath} repeats runtime artifact ${identity}.`);
      identities.add(identity);
      artifacts.push({ name: entry.name, nodeId: `operator.${entry.name}`, role: 'operator', source, manifest: operatorManifest, digest: actualDigest });
    }
  }
  // Finish cheap schema/path/digest/membership checks for the whole set before
  // starting isolated parsing. The fixed isolated API scope can amortize this
  // ordered set; in-process CLI checks stay serial. Operators remain unchanged.
  if (target === 'local') await assertLocalRuntimeEntrypoints(mergeSharedModulePreflightInputs(artifacts.filter(artifact => artifact.role !== 'operator')
    .flatMap(artifact => runtimeArtifactPreflightInputs(artifact, nativePackageOwner))));
  if (target === 'local') for (const artifact of artifacts) {
    const container = artifact.container;
    if (container?.executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1')
      await assertGeneratedRuntimeExecutionFilesCurrent(container.contextPath, buildRoot, container.executionFiles);
  }
  return artifacts.sort((left, right) => `${left.role}:${left.nodeId}`.localeCompare(`${right.role}:${right.nodeId}`));

  });
}

function readRuntimeReadiness(value: unknown): { readonly path: string; readonly port: number } {
  const readiness = jsonRecord(value);
  if (!readiness || Object.keys(readiness).length !== 2
    || typeof readiness.path !== 'string' || typeof readiness.port !== 'number') {
    throw new Error('Compiler runtime artifact has an invalid readiness contract.');
  }
  if (!/^\/(?!\/)[^?#\r\n\0]*$/u.test(readiness.path) || readiness.path.includes('${')
    || !Number.isSafeInteger(readiness.port) || readiness.port < 1 || readiness.port > 65535) {
    throw new Error('Compiler runtime artifact readiness requires an exact HTTP path and valid workload port.');
  }
  return { path: readiness.path, port: readiness.port };
}

/** Exact standalone host emitted by the compiler, not a replacement for a Vite artifact. */
export async function readLocalApplicationHostArtifact(
  manifestPath: string, buildRoot: string, manifestSnapshot?: LocalRuntimeArtifactManifestSnapshot,
): Promise<ApplicationRuntimeArtifact | undefined> {
  return observeCompilationPhase('artifact-inventory', async () => {
  const bundle = jsonRecord(manifestSnapshot ? localRuntimeManifestSnapshotValue(manifestSnapshot, manifestPath) : JSON.parse(await readFile(manifestPath, 'utf8')));
  if (bundle?.apiVersion !== 'archimancy.com/v1alpha1' || bundle.kind !== 'TypeKroCompositionBundle') {
    throw new Error('Unsupported local host compiler bundle.');
  }
  const spec = jsonRecord(bundle.spec);
  if (!spec) throw new Error('Local host compiler bundle has no spec.');
  if (spec.applicationHost === undefined) return undefined;
  const host = jsonRecord(spec.applicationHost);
  if (!host || typeof host.nodeId !== 'string' || !host.nodeId.trim()) throw new Error('Local host requires a semantic provider identity.');
  if (host.localRuntime === undefined) return undefined;
  assertRuntimeSchemaValidationProtocol(spec, 'application-host');
  const runtime = jsonRecord(host.localRuntime);
  if (!runtime) throw new Error('Local host executable metadata is invalid.');
  if (runtime.privateConfigurationDelivery !== undefined && runtime.privateConfigurationDelivery !== 'environment') throw new Error('LOCAL_APPLICATION_HOST_PRIVATE_CONFIGURATION_DELIVERY_INVALID');
  if (runtime.listenerHandoff !== undefined && runtime.listenerHandoff !== 'loopback-http') throw new Error('LOCAL_APPLICATION_HOST_LISTENER_HANDOFF_INVALID');
  const entry = localRuntimeBundleEntry({ name: 'application-host', nodeId: host.nodeId,
    source: runtime.source, digest: runtime.digest, readiness: runtime.readiness,
    executionNodeIds: runtime.executionNodeIds ?? [host.nodeId], databaseConsumerNodeIds: host.databaseConsumerNodeIds ?? [],
    frameworkCredentials: host.frameworkCredentials ?? [], runtimeEndpoints: runtime.runtimeEndpoints ?? [],
  }, 'applicationHost', 0);
  if (!entry.readiness) throw new Error('Local host requires its generated readiness contract.');
  const source = resolve(dirname(manifestPath), entry.source);
  assertPathInside(source, buildRoot, 'applicationHost.localRuntime.source');
  const digest: `sha256:${string}` = await readArtifactDigest(source, buildRoot);
  if (digest !== entry.digest) throw new Error('Local host executable digest mismatch; recompile before startup.');
  const artifact: ApplicationRuntimeArtifact = { name: entry.name, nodeId: entry.nodeId, role: 'http', source, digest,
    readiness: entry.readiness, executionNodeIds: entry.executionNodeIds ?? [entry.nodeId],
    databaseConsumerNodeIds: entry.databaseConsumerNodeIds ?? [],
    frameworkCredentials: entry.frameworkCredentials ?? [], runtimeEndpoints: entry.runtimeEndpoints ?? [],
    ...(runtime.listenerHandoff === 'loopback-http' ? { listenerHandoff: runtime.listenerHandoff } : {}),
    ...(runtime.privateConfigurationDelivery === 'environment' ? { privateConfigurationDelivery: 'environment' } : {}),
  };
  const errors = validateApplicationRuntimeArtifact(artifact);
  if (errors.length) throw new Error(`Local host runtime artifact is invalid: ${errors.join('; ')}`);
  await assertLocalRuntimeEntrypoint({ workload: `${artifact.role}:${artifact.nodeId}`, source: artifact.source, digest: artifact.digest });
  return artifact;

  });
}

/** Read one digest-verified compiler-emitted host executable without claiming its lifecycle. */
export async function readLocalApplicationHostCommand(
  manifestPath: string,
  buildRoot: string,
): Promise<{ readonly command: string; readonly args: readonly string[] } | undefined> {
  const bundle = jsonRecord(JSON.parse(await readFile(manifestPath, 'utf8')));
  if (bundle?.apiVersion !== 'archimancy.com/v1alpha1' || bundle.kind !== 'TypeKroCompositionBundle') throw new Error('Unsupported local host compiler bundle.');
  const spec = jsonRecord(bundle.spec);
  if (!spec) throw new Error('Local host compiler bundle has no spec.');
  if (spec.applicationHost === undefined) return undefined;
  const host = jsonRecord(spec.applicationHost);
  if (!host || typeof host.nodeId !== 'string' || !host.nodeId.trim()) throw new Error('Local host requires a semantic provider identity.');
  if (host.localRuntime === undefined) return undefined;
  assertRuntimeSchemaValidationProtocol(spec, 'application-host');
  const runtime = jsonRecord(host.localRuntime);
  if (!runtime || typeof runtime.source !== 'string' || !runtime.source.trim()
    || typeof runtime.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(runtime.digest)) throw new Error('Local host executable metadata is invalid.');
  const source = resolve(dirname(manifestPath), runtime.source);
  assertPathInside(source, buildRoot, 'applicationHost.localRuntime.source');
  const digest = await readArtifactDigest(source, buildRoot);
  if (digest !== runtime.digest) throw new Error('Local host executable digest mismatch; recompile before startup.');
  return { command: 'node', args: [source] };
}

export async function readLocalApplicationHostFrameworkCredentials(
  manifestPath: string,
): Promise<NonNullable<ApplicationLocalRuntimeArtifact['frameworkCredentials']>> {
  const manifest = jsonRecord(JSON.parse(await readFile(manifestPath, 'utf8')));
  if (manifest?.apiVersion !== 'archimancy.com/v1alpha1' || manifest.kind !== 'TypeKroCompositionBundle') {
    throw new Error(`Compiler bundle ${manifestPath} has an unsupported schema.`);
  }
  const spec = jsonRecord(manifest.spec);
  if (!spec) throw new Error(`Compiler bundle ${manifestPath} has no spec object.`);
  if (spec.applicationHost === undefined) return [];
  const host = jsonRecord(spec.applicationHost);
  if (!host || typeof host.nodeId !== 'string' || !host.nodeId.trim()) {
    throw new Error(`Compiler bundle ${manifestPath} field spec.applicationHost is incomplete or invalid.`);
  }
  return localRuntimeFrameworkCredentialDependencies(
    host.frameworkCredentials,
    'applicationHost',
    0,
  );
}

/** Shape only; `validateApplicationRuntimeArtifact` proves scopes and membership against the artifact. */
function localProcessGroupMembers(value: unknown, field: string, index: number): NonNullable<ApplicationLocalRuntimeArtifact['processGroupMembers']> {
  if (!Array.isArray(value) || value.length === 0 || value.length > 64) throw new Error(`Compiler bundle entry spec.${field}[${index}] has invalid process group members.`);
  return value.map(item => {
    const member = jsonRecord(item);
    if (!member || typeof member.nodeId !== 'string' || typeof member.scope !== 'string') {
      throw new Error(`Compiler bundle entry spec.${field}[${index}] has an invalid process group member.`);
    }
    return { nodeId: member.nodeId, scope: member.scope,
      databaseConsumerNodeIds: localRuntimeExecutionNodeIds(member.databaseConsumerNodeIds ?? [], field, index, 'databaseConsumerNodeIds'),
      ...(member.requiredNativeEnvironment !== undefined ? { requiredNativeEnvironment: localRequiredNativeEnvironment(member.requiredNativeEnvironment) } : {}) };
  });
}

function localRuntimeBundleEntry(value: unknown, field: string, index: number): LocalRuntimeBundleEntry {
  const entry = jsonRecord(value);
  if (!entry) throw new Error(`Compiler bundle entry spec.${field}[${index}] must be an object.`);
  const nodeId = typeof entry.nodeId === 'string' ? entry.nodeId : typeof entry.serverId === 'string' ? entry.serverId : undefined;
  if (typeof entry.name !== 'string' || !entry.name.trim() || !nodeId?.trim() || typeof entry.source !== 'string' || !entry.source.trim() || typeof entry.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(entry.digest)) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}] is incomplete or invalid.`);
  }
  if (entry.signalDatabaseConnectionEnvName !== undefined && (field !== 'workflows'
    || typeof entry.signalDatabaseConnectionEnvName !== 'string'
    || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(entry.signalDatabaseConnectionEnvName))) {
    throw new Error('Compiler workflow signal database slot is malformed.');
  }
  const hasLocalSource = entry.localSource !== undefined;
  const hasLocalDigest = entry.localDigest !== undefined;
  if (hasLocalSource !== hasLocalDigest) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}] must declare localSource and localDigest together.`);
  }
  if (hasLocalSource && (
    typeof entry.localSource !== 'string'
    || !entry.localSource.trim()
    || typeof entry.localDigest !== 'string'
    || !/^sha256:[a-f0-9]{64}$/u.test(entry.localDigest)
  )) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}] has an invalid local runtime artifact.`);
  }
  if ((entry.localFrameworkCredentials !== undefined || entry.localRuntimeEndpoints !== undefined
    || entry.localRequiredNativeEnvironment !== undefined) && !hasLocalSource) {
    throw new Error('LOCAL_RUNTIME_METADATA_SOURCE_MISSING');
  }
  if (entry.localReadiness !== undefined && !hasLocalSource) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}] localReadiness requires its exact local source and digest.`);
  }
  return {
    name: entry.name,
    nodeId,
    source: entry.source,
    digest: entry.digest,
    ...(typeof entry.signalDatabaseConnectionEnvName === 'string' ? { signalDatabaseConnectionEnvName: entry.signalDatabaseConnectionEnvName } : {}),
    ...(entry.readiness !== undefined ? { readiness: readRuntimeReadiness(entry.readiness) } : {}),
    ...(entry.localReadiness !== undefined ? { localReadiness: readRuntimeReadiness(entry.localReadiness) } : {}),
    ...(entry.executionNodeIds !== undefined
      ? { executionNodeIds: localRuntimeExecutionNodeIds(entry.executionNodeIds, field, index) }
      : {}),
    ...(entry.databaseConsumerNodeIds !== undefined
      ? { databaseConsumerNodeIds: localRuntimeExecutionNodeIds(entry.databaseConsumerNodeIds, field, index, 'databaseConsumerNodeIds') }
      : {}),
    ...(typeof entry.localSource === 'string' && typeof entry.localDigest === 'string'
      ? { localSource: entry.localSource, localDigest: entry.localDigest } : {}),
    ...(entry.requiredNativeEnvironment !== undefined ? { requiredNativeEnvironment: localRequiredNativeEnvironment(entry.requiredNativeEnvironment) } : {}),
    ...(entry.localRequiredNativeEnvironment !== undefined ? { localRequiredNativeEnvironment: localRequiredNativeEnvironment(entry.localRequiredNativeEnvironment) } : {}),
    ...(entry.localRuntimeEndpoints !== undefined ? { localRuntimeEndpoints: localRuntimeEndpointDependencies(entry.localRuntimeEndpoints, field, index) } : {}),
    ...(entry.localFrameworkCredentials !== undefined ? { localFrameworkCredentials: localRuntimeFrameworkCredentialDependencies(entry.localFrameworkCredentials, field, index) } : {}),
    ...(entry.runtimeEndpoints !== undefined
      ? { runtimeEndpoints: localRuntimeEndpointDependencies(entry.runtimeEndpoints, field, index) }
      : {}),
    ...(entry.frameworkCredentials !== undefined
      ? { frameworkCredentials: localRuntimeFrameworkCredentialDependencies(entry.frameworkCredentials, field, index) }
      : {}),
    ...(entry.workflowGateway !== undefined ? { workflowGateway: localWorkflowGatewayAuthority(entry.workflowGateway) } : {}),
    ...(entry.eventConsumer !== undefined ? { eventConsumer: localEventConsumer(entry.eventConsumer) } : {}),
    ...(entry.processGroupMembers !== undefined && field === 'reactive'
      ? { processGroupMembers: localProcessGroupMembers(entry.processGroupMembers, field, index) } : {}),
    ...(entry.container ? {
      container: localRuntimeContainerArtifact(entry.container, field, index),
      retainedPayload: jsonRecord(entry.container)?.retainedPayload,
    } : {}),
  };
}

function localRuntimeExecutionNodeIds(value: unknown, field: string, index: number, membership: 'executionNodeIds' | 'databaseConsumerNodeIds' = 'executionNodeIds'): readonly string[] {
  if (!isStringArray(value) || value.some(nodeId => !nodeId.trim())) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}].${membership} must be an array of non-empty strings.`);
  }
  if (new Set(value).size !== value.length) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}].${membership} repeats a semantic node identity.`);
  }
  return [...value].sort();
}

function localRuntimeFrameworkCredentialDependencies(
  value: unknown,
  field: string,
  index: number,
): NonNullable<ApplicationLocalRuntimeArtifact['frameworkCredentials']> {
  if (!Array.isArray(value)) throw new Error(`Compiler bundle entry spec.${field}[${index}].frameworkCredentials must be an array.`);
  const credentials = value.map((candidate, credentialIndex) => {
    const credential = jsonRecord(candidate);
    if (!credential || !isFrameworkCredentialKind(credential.kind) || typeof credential.environmentName !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(credential.environmentName)) {
      throw new Error(`Compiler bundle entry spec.${field}[${index}].frameworkCredentials[${credentialIndex}] is incomplete or invalid.`);
    }
    return {
      kind: credential.kind,
      environmentName: credential.environmentName,
    };
  });
  if (new Set(credentials.map(({ environmentName }) => environmentName)).size !== credentials.length) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}].frameworkCredentials repeats an environment name.`);
  }
  return credentials;
}

function localRuntimeEndpointDependencies(
  value: unknown,
  field: string,
  index: number,
): NonNullable<ApplicationLocalRuntimeArtifact['runtimeEndpoints']> {
  if (!Array.isArray(value)) throw new Error(`Compiler bundle entry spec.${field}[${index}].runtimeEndpoints must be an array.`);
  const endpoints = value.map<NonNullable<ApplicationLocalRuntimeArtifact['runtimeEndpoints']>[number]>((candidate, endpointIndex) => {
    const endpoint = jsonRecord(candidate);
    if (!endpoint || typeof endpoint.nodeId !== 'string' || !endpoint.nodeId.trim() || typeof endpoint.environmentName !== 'string' || !endpoint.environmentName.trim()) {
      throw new Error(`Compiler bundle entry spec.${field}[${index}].runtimeEndpoints[${endpointIndex}] is incomplete or invalid.`);
    }
    const requiredAt = endpoint.requiredAt;
    if (requiredAt !== undefined && requiredAt !== 'startup' && requiredAt !== 'invocation') {
      throw new Error(`Compiler bundle entry spec.${field}[${index}].runtimeEndpoints[${endpointIndex}] has an invalid requiredAt.`);
    }
    return { nodeId: endpoint.nodeId, environmentName: endpoint.environmentName, ...(requiredAt ? { requiredAt } : {}) };
  });
  if (new Set(endpoints.map(({ environmentName }) => environmentName)).size !== endpoints.length) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}].runtimeEndpoints repeats an environment name.`);
  }
  return endpoints;
}

function localRuntimeContainerArtifact(value: unknown, field: string, index: number): NonNullable<ApplicationLocalRuntimeArtifact['container']> {
  const container = jsonRecord(value);
  const command = container?.command;
  if (!container || !isStringArray(command) || command.length === 0) {
    throw new Error(`Compiler bundle entry spec.${field}[${index}].container is incomplete or invalid.`);
  }
  const string = (key: string): string => {
    const entry = container[key];
    if (typeof entry !== 'string' || !entry.trim()) throw new Error(`Compiler bundle entry spec.${field}[${index}].container is incomplete or invalid.`);
    return entry;
  };
  const sourceDigest = container.sourceDigest;
  if (!isShaDigest(sourceDigest)) throw new Error(`Compiler bundle entry spec.${field}[${index}].container.sourceDigest is invalid.`);
  const executionFiles = container.executionFiles === undefined ? undefined : parseApplicationRuntimeExecutionFiles(container.executionFiles);
  if (container.executionFiles !== undefined && !executionFiles) throw new Error('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
  return {
    ...(executionFiles ? { executionFiles } : {}),
    image: string('image'), imageName: string('imageName'), tag: string('tag'), baseImage: string('baseImage'),
    contextPath: string('contextPath'), dockerfilePath: string('dockerfilePath'), entrypoint: string('entrypoint'),
    command, sourceDigest,
  };
}

function localWorkflowGatewayAuthority(value: unknown): NonNullable<ApplicationLocalRuntimeArtifact['workflowGateway']> {
  const authority = jsonRecord(value);
  if (!authority || typeof authority.endpoint !== 'string' || typeof authority.namespace !== 'string' || !Array.isArray(authority.callers)) throw new Error('Malformed workflow gateway authority.');
  const callers = authority.callers.map((value: unknown) => {
    const caller = jsonRecord(value);
    if (!caller || typeof caller.nodeId !== 'string' || typeof caller.identity !== 'string'
      || caller.requiredAt !== undefined && caller.requiredAt !== 'startup' && caller.requiredAt !== 'invocation') throw new Error('Malformed workflow gateway caller.');
    return { nodeId: caller.nodeId, identity: caller.identity,
      ...(caller.requiredAt === 'invocation' ? { requiredAt: 'invocation' as const } : caller.requiredAt === 'startup' ? { requiredAt: 'startup' as const } : {}) }; // typecast: Parsed closed phase discriminants; no permission grant.
  });
  return { endpoint: authority.endpoint, namespace: authority.namespace, callers };
}

function localEventConsumer(value: unknown): NonNullable<ApplicationLocalRuntimeArtifact['eventConsumer']> {
  const entry = jsonRecord(value);
  if (!entry || typeof entry.providerNodeId !== 'string' || typeof entry.name !== 'string'
    || !isStringArray(entry.filterSuffixes) || typeof entry.ackWaitMs !== 'number' || typeof entry.maxDeliver !== 'number'
    || (typeof entry.maxAckPending !== 'number' && entry.maxAckPending !== 'processorCapacity')) {
    throw new Error('Compiler event consumer is invalid: malformed declaration');
  }
  const consumer: NonNullable<ApplicationLocalRuntimeArtifact['eventConsumer']> = { providerNodeId: entry.providerNodeId, name: entry.name, filterSuffixes: entry.filterSuffixes,
    ackWaitMs: entry.ackWaitMs, maxDeliver: entry.maxDeliver, maxAckPending: entry.maxAckPending };
  const errors = validateApplicationEventConsumer(consumer);
  if (errors.length) throw new Error(`Compiler event consumer is invalid: ${errors.join('; ')}`);
  return consumer;
}

function assertPathInside(path: string, root: string, label: string): void {
  const normalizedRoot = resolve(root);
  const candidate = relative(normalizedRoot, path);
  if (candidate === '' || (!candidate.startsWith('..') && !isAbsolute(candidate))) return;
  throw new Error(`Compiler bundle ${label} escapes its build root: ${path}.`);
}

function jsonRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(entry => typeof entry === 'string');
}
function isShaDigest(value: unknown): value is `sha256:${string}` {
  return typeof value === 'string' && /^sha256:[a-f0-9]{64}$/u.test(value);
}
function isFrameworkCredentialKind(value: unknown): value is ApplicationFrameworkCredentialKind {
  return typeof value === 'string' && ['agent-query-context', 'context', 'cursor', 'http-context',
    'internal-operation', 'local-resource', 'task-operation-context', 'task-query-context', 'task-query-authority',
    'runtime-secret-writer', 'runtime-secret-custodian'].includes(value);
}

function isRetainedRuntimeLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_RUNTIME_ARTIFACT_BYTES;
}

async function readRetainedRuntimeDigest(
  value: unknown, sourcePath: string, context: string, root: string, expected: string, launcherDigest: string,
): Promise<`sha256:${string}`> {
  const payload = jsonRecord(value);
  const sourceName = basename(sourcePath);
  if (!payload || payload.sourcePath !== `${sourceName}.gz` || !isRetainedRuntimeLength(payload.originalBytes)
    || !isShaDigest(payload.originalDigest) || payload.originalDigest !== expected) {
    throw new Error('RETAINED_RUNTIME_INVALID_PAYLOAD');
  }
  const runtime = {
    sourcePath,
    payloadPath: join(context, payload.sourcePath),
    originalBytes: payload.originalBytes,
    originalDigest: payload.originalDigest,
  };
  let retained: RetainedRuntimeModule = runtime;
  if (payload.sourceMapPath !== undefined || payload.sourceMapBytes !== undefined || payload.sourceMapDigest !== undefined) {
    const { sourceMapPath, sourceMapBytes, sourceMapDigest } = payload;
    if (typeof sourceMapPath !== 'string' || !/^[a-zA-Z0-9_.-]+\.map\.gz$/u.test(sourceMapPath)
      || !isRetainedRuntimeLength(sourceMapBytes) || !isShaDigest(sourceMapDigest)) {
      throw new Error('RETAINED_RUNTIME_INVALID_SOURCE_MAP');
    }
    retained = { ...runtime, sourceMapPath: join(context, sourceMapPath.slice(0, -3)),
      packedSourceMapPath: join(context, sourceMapPath), sourceMapBytes, sourceMapDigest };
  }

  const expectedLauncher = `sha256:${createHash('sha256').update(retainedRuntimeLauncher(retained)).digest('hex')}`;
  const contextSource = join(context, sourceName);
  if (launcherDigest !== expectedLauncher
    || (contextSource !== sourcePath && await readArtifactDigest(contextSource, root) !== expectedLauncher)) {
    throw new Error('RETAINED_RUNTIME_LAUNCHER_DIGEST_MISMATCH');
  }
  if (retained.packedSourceMapPath) {
    await readArtifactDigest(retained.packedSourceMapPath, root, { bytes: retained.sourceMapBytes, digest: retained.sourceMapDigest });
  }
  return readArtifactDigest(runtime.payloadPath, root, { bytes: runtime.originalBytes, digest: runtime.originalDigest });
}

async function readArtifactDigest(
  path: string, root: string, retained?: { readonly bytes: number; readonly digest: string },
): Promise<`sha256:${string}`> {
  const [resolvedPath, resolvedRoot] = await Promise.all([realpath(path), realpath(root)]);
  assertPathInside(resolvedPath, resolvedRoot, 'runtime.source');
  const handle = await open(resolvedPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(MAX_RUNTIME_ARTIFACT_BYTES)) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
    const expected = Number(before.size);
    const digest = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(64 * 1024, expected + 1));
    const packed = retained && Buffer.allocUnsafe(expected);
    let bytes = 0;
    // The extra byte detects growth without retaining or reading a growing
    // executable to EOF. Hash only bytes read from this descriptor.
    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, expected - bytes + 1), null);
      if (!bytesRead) break;
      bytes += bytesRead;
      if (bytes > expected) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
      if (packed) buffer.copy(packed, bytes - bytesRead, 0, bytesRead);
      else digest.update(buffer.subarray(0, bytesRead));
    }
    const after = await handle.stat({ bigint: true }), named = await lstat(resolvedPath, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size || before.mtimeNs !== after.mtimeNs
      || named.dev !== before.dev || named.ino !== before.ino || named.isSymbolicLink() || named.size !== before.size
      || bytes !== expected) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    if (retained && packed) digest.update(decodeRetainedRuntimeMember(packed, retained.bytes, retained.digest));
    return `sha256:${digest.digest('hex')}`;
  } finally { await handle.close(); }
}

function localRequiredNativeEnvironment(value: unknown): NonNullable<ApplicationRuntimeArtifact['requiredNativeEnvironment']> {
  const record = jsonRecord(value);
  if (!record || record.apiVersion !== 'archimancy.requiredNativeEnvironment/v1alpha1'
    || record.coverage !== 'compiler-registered-readers' || !Array.isArray(record.environmentNames)
    || record.environmentNames.length > 1024 || record.environmentNames.some(name => typeof name !== 'string'
      || name.length > 256 || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name))
    || new Set(record.environmentNames).size !== record.environmentNames.length) {
    throw new Error('COMPILER_REQUIRED_NATIVE_ENVIRONMENT_METADATA_INVALID');
  }
  return { apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1', coverage: 'compiler-registered-readers',
    environmentNames: record.environmentNames.map(String).sort() };
}

/** Semantic compatibility only: bytes still need the existing verified inventory
 * and compiler issuance. A caller-edited marker grants no execution authority. */
function assertRuntimeSchemaValidationProtocol(spec: Record<string, unknown>, family: ApplicationRuntimeArtifactRole | 'application-host' | 'managed-model'): void {
  if (spec.runtimeSchemaValidationProtocol !== jsonSchemaCallableValidationProtocol) {
    const failure = new Error('LOCAL_RUNTIME_SCHEMA_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED');
    Object.defineProperties(failure, { code: { value: failure.message, enumerable: true }, family: { value: family, enumerable: true } });
    failure.message += `: family=${family}`;
    throw failure;
  }
}

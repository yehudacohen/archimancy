import { captureLocalRuntimeValueComparison, digestLocalRuntimeValue as digestApplicationDeploymentValue } from './pipeline/local-runtime-value-digest.js';
import { createHash } from 'node:crypto';
import type { ApplicationGraph } from '@archimancy/core';
import { lstat, readFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { isIssuedLocalRuntimeWorkloadContributions, isRetainedLocalRuntimeProcess } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationLocalRuntimeWorkloadContract, type ApplicationRuntimeArtifact, type ApplicationRuntimeExecutionFiles, applicationRuntimeArtifactId, parseApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { type LocalRuntimeModuleLocationRefusal, observeLocalRuntimeModuleLocation, observeLocalRuntimeModuleGraphLocation } from './local-runtime-module-location.js';
import { assertGeneratedRuntimeExecutionFilesCurrent } from './application-containers/execution-files.js';
import { recordLaunchFileVerification } from './pipeline/compilation-observation.js';
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesMember } from './pipeline/generated-native-private-credential-reader.js';
import { verifySharedQueryContainerDigest, verifySharedQueryExecutionLayout } from './pipeline/local-runtime-shared-query-layout.js';

interface LaunchIdentity {
  readonly artifact: ApplicationRuntimeArtifact;
  readonly digest: string;
  readonly family: 'http' | 'query-gateway';
  /** Present only after strict selected-file byte reproof AND closed module
   * screening. Never supplied by portable metadata alone. */
  readonly executionFilesDigest?: string;
  readonly assertCurrent: () => Promise<void>;
}
const issued = new WeakSet<LaunchIdentity>();
const bound = new WeakMap<object, ReadonlyMap<string, LaunchIdentity>>();
const hash = (value: string | Uint8Array) => 'sha256:' + createHash('sha256').update(value).digest('hex');
const maximumLaunchFileBytes = 64 * 1024 * 1024;
// Keep only a positive syntax-screen key per still-referenced input artifact.
// Current file reads, layout checks and nominal launch issuance still run on
// every capture. Neither module source nor a launch grant is retained here.
const independentLocations = new WeakMap<ApplicationRuntimeArtifact, string>();
// A fixed syntax refusal can also be reused for the same freshly hashed
// single-file bytes. It never supplies an affirmative launch identity.
const refusedSingleLocations = new WeakMap<ApplicationRuntimeArtifact, string>();

/** @internal Nominal fresh-lowering membership, not portable artifact metadata. */
export interface LocalRuntimeQueryLaunchContext { readonly graphDigest: string; }
const queryContexts = new WeakMap<LocalRuntimeQueryLaunchContext, ReadonlyMap<string, {
  readonly artifactDigest: string; readonly eligible: boolean; readonly retainedPrivateProviderFiles: boolean;
}>>();

const fileModuleSource = generatedNativeQueryPrivateProviderFiles();
const fileModuleDigest = hash(fileModuleSource);
/** Fixed layout DATA only. The changed artifact still needs selected-byte,
 * resolver, private-input/currentness and API execution proofs. */
export function hasNativeQueryPrivateProviderFileModule(artifact: ApplicationRuntimeArtifact): boolean {
  const files = artifact.container?.executionFiles;
  return files?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1'
    && files.files.some(file => file.kind === 'module' && file.path === nativeQueryPrivateProviderFilesMember
      && file.digest === fileModuleDigest && file.bytes === Buffer.byteLength(fileModuleSource));
}

/** @internal Resolve graph/nominal membership once per fresh preparation, not
 * once per emitted module. No graph, constructors or authority enter byte cache. */
export function captureLocalRuntimeQueryLaunchContext(graph: ApplicationGraph,
  workloads: ApplicationLocalRuntimeWorkloadContract, changedPrivateArtifactIds: readonly string[] = []): LocalRuntimeQueryLaunchContext {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads)
    || !captureLocalRuntimeValueComparison(graph, workloads.graphDigest)()) throw new Error('LOCAL_RUNTIME_LAUNCH_WORKLOAD_UNISSUED');
  const counts = new Map<string, number>(), gateways = new Map<string, Extract<ApplicationGraph['nodes'][number], { readonly kind: 'gateway' }>>();
  for (const node of graph.nodes) {
    counts.set(node.id, (counts.get(node.id) ?? 0) + 1);
    if (node.kind === 'gateway') gateways.set(node.id, node);
  }
  const hosts=graph.nodes.filter(node=>node.kind==='provider'&&node.interface==='ApplicationHost'&&!node.config?.qualification);
  const host=hosts.length===1?hosts[0]:undefined;
  const hostProcesses=host?workloads.processes.filter(process=>process.artifact.role==='http'&&process.artifact.nodeId===host.id):[];
  // Assignment is the selected host's nominal runtime endpoint projection, the
  // same receiver list emitted from its routing/readiness surface. A declared
  // provider alone cannot establish that this host serves the gateway.
  const hostedGateways=new Set(hostProcesses.length===1?hostProcesses[0]?.artifact.runtimeEndpoints?.map(endpoint=>endpoint.nodeId):[]);
  const records = new Map<string, { readonly artifactDigest: string; readonly eligible: boolean; readonly retainedPrivateProviderFiles: boolean }>();
  for (const process of workloads.processes) {
    const artifact = process.artifact, id = applicationRuntimeArtifactId(artifact);
    if (records.has(id)) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_AMBIGUOUS');
    const gateway = gateways.get(artifact.nodeId);
    const publicChildren = gateway && publicQueryChildExecutionMembership(graph, counts, gateway, artifact, hostedGateways);
    const privateInputs = process.configuration?.some(value => value.delivery === 'privateFile') || Boolean(process.privateCredentials?.length);
    const retainedPrivateProviderFiles = privateInputs && changedPrivateArtifactIds.includes(id) && hasNativeQueryPrivateProviderFileModule(artifact);
    records.set(id, Object.freeze({ artifactDigest: digestApplicationDeploymentValue(artifact),
      retainedPrivateProviderFiles,
      eligible: artifact.role === 'reactive' && counts.get(artifact.nodeId) === 1 && gateways.has(artifact.nodeId)
        && (artifact.executionNodeIds?.includes(artifact.nodeId) === true || publicChildren === true)
        && (!privateInputs || retainedPrivateProviderFiles) }));
  }
  const context = Object.freeze({ graphDigest: workloads.graphDigest });
  queryContexts.set(context, records); return context;
}

/** Public parent façade execution belongs to ApplicationHost. Accept only the
 * exact query-child projection emitted by typeKroExecutionNodeReferences; do
 * not add a parent id, change placement, or infer child membership from role. */
function publicQueryChildExecutionMembership(graph: ApplicationGraph, counts: ReadonlyMap<string, number>,
  gateway: Extract<ApplicationGraph['nodes'][number], { readonly kind: 'gateway' }>, artifact: ApplicationRuntimeArtifact, hostedGateways:ReadonlySet<string>): boolean {
  if (gateway.visibility !== 'public' || gateway.subscriptions.length || !gateway.queries.length
    || !hostedGateways.has(gateway.id)) return false;
  const expected = gateway.queries.map(query => query.nodeId), members = artifact.executionNodeIds;
  return !!members && members.length === expected.length && new Set(members).size === members.length
    && new Set(expected).size === expected.length && members.every(id => expected.includes(id) && counts.get(id) === 1
      && graph.nodes.some(node => node.id === id && node.kind === 'query'));
}

/** Compiler-owned narrow same-lifetime comparison proof, not a portable closure
 * or effect receipt. Captured hosts, relative/computed imports, location readers
 * and private-file hydration retain their full generation-path configuration. */
export interface LocalRuntimeQueryLaunchLocationRefusal extends LocalRuntimeModuleLocationRefusal {
  readonly member: 'entrypoint' | 'module';
}
type QueryLaunchRefusalObserver = (location: LocalRuntimeQueryLaunchLocationRefusal) => void;

export async function captureLocalRuntimeLaunchIdentity(input: ApplicationRuntimeArtifact,
  query?: LocalRuntimeQueryLaunchContext, onRefusal?: QueryLaunchRefusalObserver): Promise<LaunchIdentity | undefined> {
  const artifact = freeze(structuredClone(input));
  if (artifact.role === 'http') return capture(artifact, 'http', input);
  if (artifact.role !== 'reactive' || !query) return undefined;
  const records = queryContexts.get(query);
  if (!records) throw new Error('LOCAL_RUNTIME_LAUNCH_WORKLOAD_UNISSUED');
  const record = records.get(applicationRuntimeArtifactId(artifact));
  if (!record || record.artifactDigest !== digestApplicationDeploymentValue(artifact)) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_MISMATCH');
  if (!record.eligible) return undefined;
  if (record.retainedPrivateProviderFiles) return captureSharedQuery(artifact, input, true, onRefusal);
  return capture(artifact, 'query-gateway', input);
}

/** @internal Re-prove a relocated copy of the exact nominal source/layout. */
export async function relocateLocalRuntimeLaunchIdentity(origin: LaunchIdentity, input: ApplicationRuntimeArtifact): Promise<LaunchIdentity | undefined> {
  if (!issued.has(origin)) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_UNISSUED');
  const artifact = freeze(structuredClone(input)), container = artifact.container, previous = origin.artifact.container;
  if (!container || !previous) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_MISMATCH');
  const expected = { ...origin.artifact, source: artifact.source,
    container: { ...previous, contextPath: container.contextPath, dockerfilePath: container.dockerfilePath } };
  if (digestApplicationDeploymentValue(expected) !== digestApplicationDeploymentValue(artifact)) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_MISMATCH');
  await origin.assertCurrent();
  return capture(artifact, origin.family, input);
}

async function capture(artifact: ApplicationRuntimeArtifact, family: LaunchIdentity['family'],
  input: ApplicationRuntimeArtifact): Promise<LaunchIdentity | undefined> {
  const container = artifact.container;
  if (family === 'query-gateway' && container?.executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1')
    return captureSharedQuery(artifact, input);
  if (artifact.privateConfigurationDelivery || !container
    || resolve(dirname(artifact.source)) !== resolve(container.contextPath)
    || resolve(container.dockerfilePath) !== resolve(join(container.contextPath, 'Dockerfile'))) return undefined;
  const locationKey = `single:${artifact.digest}`;
  const locationAlreadyScreened = independentLocations.get(input) === locationKey;
  const executionFiles = family === 'query-gateway' && container.executionFiles !== undefined
    ? parseApplicationRuntimeExecutionFiles(container.executionFiles) : undefined;
  const entry = executionFiles?.files.find(file => file.kind === 'entrypoint');
  // The strict verifier below already hashes this exact entry from a checked
  // descriptor. Once the same bytes have a positive syntax screen, the older
  // whole-file Buffer is redundant for this v1 layout.
  const entryCovered = locationAlreadyScreened && executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v1alpha1'
    && entry?.digest === artifact.digest && entry.bytes <= maximumLaunchFileBytes
    && resolve(container.contextPath) === container.contextPath && artifact.source === join(container.contextPath, entry.path);
  let sourceBytes: number | undefined;
  if (!entryCovered) {
    const source = await regularBytes(artifact.source);
    if (hash(source) !== artifact.digest) throw new Error('LOCAL_RUNTIME_LAUNCH_SOURCE_CHANGED');
    sourceBytes = source.byteLength;
    if (!locationAlreadyScreened) {
      if (refusedSingleLocations.get(input) === locationKey) return undefined;
      if (!observeLocalRuntimeModuleLocation(source.toString('utf8')).independent) {
        refusedSingleLocations.set(input, locationKey);
        return undefined;
      }
      independentLocations.set(input, locationKey);
    }
  }
  if (family === 'query-gateway' && container.executionFiles !== undefined && !executionFiles) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
  if (executionFiles) {
    if (!entry || entry.path !== basename(artifact.source) || entry.digest !== artifact.digest
      || (sourceBytes !== undefined && entry.bytes !== sourceBytes)
      || executionFiles.files.some(file => file.kind === 'payload' || file.kind === 'migration-sql')) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
    // Data-only metadata cannot establish closure. The screen above has already
    // refused fs/loaders/external imports; fresh lowering bound this artifact.
    // Complete old/fresh generation inventories still reprove storage separately.
    await verifyLaunchExecutionFiles(container.contextPath, executionFiles);
  }
  const dockerfile = await regularBytes(container.dockerfilePath);
  const ignore = await regularBytes(join(container.contextPath, '.dockerignore'));
  // Exactly the maintained uncompressed, single-executable context. Packed
  // payloads/SQL and maps included in the image have no proof in this scope.
  // Image-excluded diagnostic maps are not execution inputs.
  const expectedIgnore = ['*', '!' + basename(artifact.source), '!Dockerfile', '!.dockerignore', ''].join('\n');
  if (ignore.toString('utf8') !== expectedIgnore) return undefined;
  const buildDigest = 'sha256:' + createHash('sha256').update(artifact.digest).update('\0').update(dockerfile)
    .update('\0').update('').update('\0').update('').digest('hex');
  if (buildDigest !== container.sourceDigest) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
  const identity: LaunchIdentity = Object.freeze({ artifact, family,
    ...(executionFiles ? { executionFilesDigest: executionFiles.digest } : {}),
    digest: hash(JSON.stringify({ source: artifact.digest, layout: buildDigest, ...(executionFiles ? { executionFiles: executionFiles.digest } : {}), ...(family === 'query-gateway' ? { family } : {}) })),
    async assertCurrent() {
      if (executionFiles) await assertGeneratedRuntimeExecutionFilesCurrent(container.contextPath, container.contextPath, executionFiles);
      if (hash(await regularBytes(artifact.source)) !== artifact.digest
        || !(await regularBytes(container.dockerfilePath)).equals(dockerfile)
        || !(await regularBytes(join(container.contextPath, '.dockerignore'))).equals(ignore)) throw new Error('LOCAL_RUNTIME_LAUNCH_LAYOUT_CHANGED');
    } });
  issued.add(identity); return identity;
}

/** Complete original byte graph. An intentional private query restart
 * proves the fixed file-reader dependency but never gains relocation reuse. */
async function captureSharedQuery(artifact: ApplicationRuntimeArtifact, input: ApplicationRuntimeArtifact,
  retainedPrivateProviderFiles = false,
  onRefusal?: QueryLaunchRefusalObserver): Promise<LaunchIdentity | undefined> {
  const files = await verifySharedQueryExecutionLayout(artifact, retainedPrivateProviderFiles);
  const container = artifact.container;
  if (!container || !files) return undefined;
  // The parsed and freshly verified contract digest includes every file's
  // bytes, relative path and role. The root and reader policy also affect the
  // syntax check, so a change to either requires a fresh observation.
  const locationKey = JSON.stringify([files.digest, container.contextPath, retainedPrivateProviderFiles]);
  if (independentLocations.get(input) !== locationKey) {
    // Only gather whole module bodies to run the syntax screen. Reusing it
    // still requires both complete descriptor-based execution-file proofs.
    const modules: { readonly path: string; readonly source: string }[] = [];
    for (const file of files.files) if (file.kind === 'entrypoint' || file.kind === 'module') {
      const path = join(container.contextPath, file.path), bytes = await regularBytes(path);
      if (bytes.byteLength !== file.bytes || hash(bytes) !== file.digest) throw new Error('LOCAL_RUNTIME_LAUNCH_SOURCE_CHANGED');
      modules.push({ path, source: bytes.toString('utf8') });
    }
    const location = observeLocalRuntimeModuleGraphLocation(container.contextPath, modules, retainedPrivateProviderFiles,
      onRefusal && ((refusal, member) => onRefusal(Object.freeze({
        ...refusal, member: member === artifact.source ? 'entrypoint' : 'module',
      }))));
    if (!location.independent) return undefined;
    independentLocations.set(input, locationKey);
  }
  const { source, buildDigest } = await verifySharedQueryContainerDigest(artifact, files);
  const identity: LaunchIdentity = Object.freeze({ artifact, family: 'query-gateway', executionFilesDigest: files.digest,
    digest: hash(JSON.stringify({ source, layout: buildDigest, executionFiles: files.digest, family: 'query-gateway' })),
    async assertCurrent() { await assertGeneratedRuntimeExecutionFilesCurrent(container.contextPath, container.contextPath, files); } });
  issued.add(identity); return identity;
}

/** @internal Capture one source/layout at a time. Results and nominal proofs
 * are unchanged; concurrent full-source reads must not multiply transient heap. */
export async function captureLocalRuntimeLaunchIdentities(artifacts: readonly ApplicationRuntimeArtifact[]): Promise<readonly (LaunchIdentity | undefined)[]> {
  const identities: (LaunchIdentity | undefined)[] = [];
  for (const artifact of artifacts) identities.push(await captureLocalRuntimeLaunchIdentity(artifact));
  return identities;
}

/** @internal Bound to the complete genuine compiler workload object, never a
 * serialized flag. A clone or a process with generation-specific private files
 * cannot acquire a launch comparison proof. */
export function bindLocalRuntimeLaunchIdentities(workloads: ApplicationLocalRuntimeWorkloadContract,
  identities: readonly { readonly artifactId: string; readonly identity: LaunchIdentity }[],
  previous: readonly ApplicationLocalRuntimeWorkloadContract[] = []): void {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads) || previous.some(root => !isIssuedLocalRuntimeWorkloadContributions(root)))
    throw new Error('LOCAL_RUNTIME_LAUNCH_WORKLOAD_UNISSUED');
  const entries = new Map<string, LaunchIdentity>();
  if (previous.length) {
    const origins = previous.map(root => ({ identities: bound.get(root), processes: new Map(root.processes.map(process => [process.nodeId, process])) }));
    const replaced = new Set(identities.map(value => value.artifactId));
    for (const process of workloads.processes) {
      // A restore can match the cold bytes at a different publication path.
      // Its fresh proof belongs to the replacement, even with the old digest.
      if (replaced.has(applicationRuntimeArtifactId(process.artifact))) continue;
      const key = process.props.configurationDigest;
      for (const origin of origins) {
        const identity = origin.identities?.get(key), original = origin.processes.get(process.nodeId);
        if (!identity || !original || original.props.configurationDigest !== key
          || original !== process && digestApplicationDeploymentValue(original) !== digestApplicationDeploymentValue(process)) continue;
        // The restart boundary still checks the exact published execution files.
        entries.set(key, identity);
        break;
      }
    }
  }
  for (const value of identities) {
    if (!issued.has(value.identity)) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_UNISSUED');
    const process = workloads.processes.find(entry => applicationRuntimeArtifactId(entry.artifact) === value.artifactId);
    if (!process || process.artifact.source !== value.identity.artifact.source || process.artifact.digest !== value.identity.artifact.digest
      || process.artifact.container?.sourceDigest !== value.identity.artifact.container?.sourceDigest) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_MISMATCH');
    if (process.configuration?.some(entry => entry.delivery === 'privateFile') || process.privateCredentials?.length) continue;
    if (entries.has(process.props.configurationDigest)) throw new Error('LOCAL_RUNTIME_LAUNCH_IDENTITY_AMBIGUOUS');
    entries.set(process.props.configurationDigest, value.identity);
  }
  bound.set(workloads, entries);
}

/** @internal Reuse exact retained declarations for comparison and verify
 * executable bytes for changed declarations and actual launches. */
export async function localRuntimeLaunchRestartIdentity(workloads: ApplicationLocalRuntimeWorkloadContract | undefined,
  props: { readonly configurationDigest: string; readonly cwd: string; readonly executable: string;
    readonly args: readonly string[]; readonly sourceArtifact?: { readonly path: string; readonly digest: string } },
  phase: 'compare' | 'launch' = 'launch'): Promise<string | undefined> {
  if (!workloads) return undefined;
  const retained = isRetainedLocalRuntimeProcess(workloads, props);
  if (!retained && !isIssuedLocalRuntimeWorkloadContributions(workloads)) return undefined;
  const identity = bound.get(workloads)?.get(props.configurationDigest);
  if (retained && phase === 'compare') return identity?.digest;
  if (retained && !identity) {
    const process = workloads.processes.find(entry => entry.props.configurationDigest === props.configurationDigest);
    const container = process?.artifact.container;
    if (container?.executionFiles) await verifyLaunchExecutionFiles(container.contextPath, container.executionFiles);
  }
  if (!identity) return undefined;
  const process = workloads.processes.find(entry => entry.props.configurationDigest === props.configurationDigest);
  if (!process || !props.sourceArtifact || props.cwd !== process.props.cwd || props.executable !== process.props.executable
    || props.sourceArtifact.path !== identity.artifact.source || props.sourceArtifact.digest !== identity.artifact.digest
    || props.args[0] !== identity.artifact.source) throw new Error('LOCAL_RUNTIME_LAUNCH_PROCESS_MISMATCH');
  await identity.assertCurrent();
  return identity.digest;
}

async function verifyLaunchExecutionFiles(contextPath: string, files: ApplicationRuntimeExecutionFiles): Promise<void> {
  const started = performance.now();
  let failed = true;
  try {
    await assertGeneratedRuntimeExecutionFilesCurrent(contextPath, contextPath, files);
    failed = false;
  } finally {
    recordLaunchFileVerification(files.apiVersion, started, failed);
  }
}

async function regularBytes(path: string): Promise<Buffer> {
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maximumLaunchFileBytes) throw new Error('LOCAL_RUNTIME_LAUNCH_FILE_INVALID');
  return readFile(path);
}


function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}

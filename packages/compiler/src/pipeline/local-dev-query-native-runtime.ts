import { runtimeArtifactPreflightInputs } from './runtime-artifact-preflight-inputs.js';
import type { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { observeCompilationPhase, observeCompilationSync } from './compilation-observation.js';
import { isLocalRuntimeRootEditBaseline } from './local-application-runtime.js';
import { captureLocalDevQueryRuntimeArtifactBytes, type LocalDevQueryRuntimeArtifactBytes, releaseLocalDevQueryRuntimeArtifactBytes, reproveLocalDevQueryRuntimeArtifactBytes, reproveLocalDevQueryRuntimeArtifactSetLowering, reproveLocalRootEditArtifactSet } from './local-dev-query-output-set.js';
import { assertLocalRuntimeEntrypoints, withIsolatedNativeRuntimePreflight } from './local-runtime-entrypoint-validation.js';
import type { LocalRuntimePreflightHostPolicy } from './local-runtime-preflight-host-policy.js';
import { digestLocalRuntimeValue as digestApplicationDeploymentValue } from './local-runtime-value-digest.js';

type Workloads = ReturnType<typeof compileLocalRuntimeWorkloadContributions>;
export interface LocalDevQueryNativeRuntimeCandidate {
  readonly kind: 'native-query-runtime-candidate'; readonly memberCount: number; readonly changedCount: number;
}
interface Origin { readonly artifacts: unknown; readonly workloads: Workloads; readonly changedIds: readonly string[]; readonly lowering: Awaited<ReturnType<typeof lower>>; }
const origins = new WeakMap<object, Origin>();
const fail = (check: 'origin' | 'membership' | 'unchanged-process' | 'topology' | 'resolver' | 'drift' | 'released'): never => {
  throw new Error(`LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=${check}`);
};
const same = (left: unknown, right: unknown) => observeCompilationSync('query-native-value-comparison',
  () => digestApplicationDeploymentValue(left) === digestApplicationDeploymentValue(right));

async function lower(value: unknown) {
  return observeCompilationPhase('query-native-lowering', () => reproveLocalDevQueryRuntimeArtifactSetLowering(value));
}

/** @internal Compose nominal native workloads from
 * the exact cold selected inputs and actual complete warm artifact projection.
 * Only changed query entries get full isolated preflight. No new cold-writer
 * completion, generation binding, Ready/claim, private credential adoption or
 * API effect authority is issued here. Owners must outlive all future users. */
export async function prepareLocalDevQueryNativeRuntime(artifacts: unknown, hostPolicy?: LocalRuntimePreflightHostPolicy,
  signal?: AbortSignal): Promise<LocalDevQueryNativeRuntimeCandidate> {
  const prepared = await lower(artifacts);
  const entries = prepared.workloads.processes
    .filter(process => prepared.changedIds.includes(applicationRuntimeArtifactId(process.artifact)))
    .flatMap(process => runtimeArtifactPreflightInputs(process.artifact, prepared.applicationEntrypoint));
  await withIsolatedNativeRuntimePreflight(() => assertLocalRuntimeEntrypoints(entries), hostPolicy, signal);
  const origin = { artifacts, workloads: prepared.workloads, changedIds: prepared.changedIds, lowering: prepared };
  await reproveNativeOrigin(origin);
  const token: LocalDevQueryNativeRuntimeCandidate = Object.freeze({ kind: 'native-query-runtime-candidate', memberCount: prepared.workloads.processes.length,
    changedCount: prepared.changedIds.length });
  origins.set(token, origin); return token;
}

async function reproveNativeOrigin(origin: Origin) {
  if (isLocalRuntimeRootEditBaseline(origin.lowering.baseline)) {
    await reproveLocalRootEditArtifactSet(origin.artifacts, origin.lowering);
    return origin.lowering;
  }
  const current = await lower(origin.artifacts);
  if (!same(current.workloads, origin.workloads) || !same(current.changedIds, origin.changedIds)) fail('drift');
  return current;
}

/** @internal Re-enter both byte owners, selected lowering and closed resolver.
 * The exact prepared nominal object is returned only after fresh comparison;
 * cloned handles are refused before any fields are read. Still no API selection. */
export async function reproveLocalDevQueryNativeRuntime(value: unknown): Promise<Workloads> {
  const origin = value && typeof value === 'object' ? origins.get(value) : undefined;
  if (!origin) return fail('origin');
  await reproveNativeOrigin(origin);
  return origin.workloads;
}


/** Historical execution bytes for an already-prepared nominal candidate, not a
 * prospective source/graph revision, cached API compilation or Ready receipt. */
export interface LocalDevQueryNativeRuntimeBytes {
  readonly kind: 'historical-native-query-runtime-bytes'; readonly memberCount: number;
}
const nativeByteReferences = new WeakMap<object, { readonly workloads: Workloads; readonly bytes: LocalDevQueryRuntimeArtifactBytes;
  released: boolean; closing?: Promise<void> }>();

/** @internal Capture only while the actual preparation/current-source origin is
 * valid. A later edit may supersede that origin while an already serving root
 * still needs these independently pinned historical bytes. No API grant occurs. */
export async function captureLocalDevQueryNativeRuntimeBytes(value: unknown): Promise<LocalDevQueryNativeRuntimeBytes> {
  const origin = value && typeof value === 'object' ? origins.get(value) : undefined;
  if (!origin) return fail('origin');
  const workloads = await reproveLocalDevQueryNativeRuntime(value);
  const bytes = await captureLocalDevQueryRuntimeArtifactBytes(origin.artifacts);
  try {
    if (await reproveLocalDevQueryNativeRuntime(value) !== workloads) fail('origin');
    const token: LocalDevQueryNativeRuntimeBytes = Object.freeze({ kind: 'historical-native-query-runtime-bytes', memberCount: workloads.processes.length });
    nativeByteReferences.set(token, { workloads, bytes, released: false }); return token;
  } catch (cause) { await releaseLocalDevQueryRuntimeArtifactBytes(bytes); throw cause; }
}

/** @internal Storage/metadata reproof only. Does not re-read current authored
 * source, rebrand a graph, issue credentials or adopt API validation metadata.
 * Use the prospective candidate reproof separately before issuing any new root. */
export async function reproveLocalDevQueryNativeRuntimeBytes(value: unknown): Promise<Workloads> {
  const record = value && typeof value === 'object' ? nativeByteReferences.get(value) : undefined;
  if (!record) return fail('origin');
  if (record.released) fail('released');
  const artifacts = await reproveLocalDevQueryRuntimeArtifactBytes(record.bytes);
  if (record.released) fail('released');
  if (!same(artifacts, record.workloads.processes.map(process => process.artifact))) fail('membership');
  return record.workloads;
}

/** @internal Invalidate immediately, join accepted strict reads, then release
 * only this reference's accounting. Call before either underlying storage owner
 * closes, after the owning application has joined users of its executable bytes. */
export function releaseLocalDevQueryNativeRuntimeBytes(value: unknown): Promise<void> {
  const record = value && typeof value === 'object' ? nativeByteReferences.get(value) : undefined;
  if (!record) return Promise.reject(new Error('LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=origin'));
  if (record.closing) return record.closing;
  record.released = true;
  record.closing = releaseLocalDevQueryRuntimeArtifactBytes(record.bytes); return record.closing;
}


/** @internal Exact preparation origin for the issuer's single-baseline byte
 * lifetime. Equal graphs, independent genuine baselines and caller DTOs cannot
 * be combined merely because every individual candidate was valid elsewhere. */
export async function reproveLocalDevQueryNativeRuntimeBinding(value: unknown) {
  const record = value && typeof value === 'object' ? origins.get(value) : undefined;
  if (!record) return fail('origin');
  const { baseline, graph, queryNodeId } = await reproveNativeOrigin(record);
  return Object.freeze({ workloads: record.workloads, baseline, graph, queryNodeId });
}

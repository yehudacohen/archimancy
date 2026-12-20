import { createHash } from 'node:crypto';
import { runtimeSharedChunkPathPattern } from '../bundling/runtime-shared-chunks.js';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseApplicationRuntimeExecutionFiles, type ApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { types } from 'node:util';
import type { ApplicationGraph, ApplicationQueryNode } from '@archimancy/core';
import { assertLocalDevReactiveWriterQuiescent } from '../bundling/local-dev-reactive-build-owner.js';
import { queryGatewayArtifactDirectory } from '../application-reactive/artifact-paths.js';
import { localQueryCallbackMembers, localQueryMemberOutput } from '../application-reactive/local-query-members.js';
import { localQueryMemberLinksOutput } from '../application-reactive/local-query-member-link.js';
import { applicationQueryEmissionGateways } from '../application-query-gateways.js';
import { generatedNativeQueryPrivateProviderFiles, nativeQueryPrivateProviderFilesMember } from './generated-native-private-credential-reader.js';
import { inspectLocalDevQueryArtifactComposition, type LocalDevQueryArtifactCompositionCandidate } from './local-dev-query-body.js';
import { localDevWarmRequestSyncProof } from './local-dev-warm-request.js';
import { snapshotLocalRuntimeCompilerJson } from './local-runtime-compiler-process.js';
import { captureLocalRuntimeValueDigestAndComparison } from './local-runtime-value-digest.js';

const version = 'archimancy.localDevQueryStage/v1alpha1';
const hash = (value: unknown) => `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
const privateProviderFilesSource = generatedNativeQueryPrivateProviderFiles();
const privateProviderFilesDigest = `sha256:${createHash('sha256').update(privateProviderFilesSource).digest('hex')}`;
const privateProviderFilesBytes = Buffer.byteLength(privateProviderFilesSource);
const fail = (check: string): never => { throw new Error(`LOCAL_DEV_QUERY_STAGE_CHECKPOINT_REQUIRED check=${check}`); };
export interface LocalDevQueryStagePlan { readonly kind: 'query-stage-plan'; readonly memberCount: number; readonly digest: string; }
interface Member {
  readonly nodeId: string;
  readonly contextPath: string;
  readonly sourcePath: string;
  readonly callbackPath?: string;
  readonly callbackLinksPath?: string;
}
interface Plan { readonly graph: ApplicationGraph; readonly graphDigest: string; readonly graphMatches: () => boolean; readonly graphProofKey: object; readonly privateRoot: string; readonly sharedContextPath: string; readonly members: readonly Member[]; }
const plans = new WeakMap<LocalDevQueryStagePlan, Plan>();
export interface LocalDevQueryStageRequest { readonly nonce: string; readonly binding: string; readonly revision: number; readonly sourceDigest: string; }
export interface LocalDevQueryStageFrame extends LocalDevQueryStageRequest {
  readonly apiVersion: typeof version; readonly kind: 'staged'; readonly planDigest: string;
  readonly entries: readonly { readonly index: number; readonly entryDigest: string; readonly layout?: 'shared';
    readonly executionFiles: ApplicationRuntimeExecutionFiles; readonly inputFingerprint?: string }[];
  readonly stageDigest: string;
}
function fields(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('frame');
  const keys = Reflect.ownKeys(value); if (keys.length > 10 || keys.some(key => typeof key !== 'string')) return fail('frame');
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    if (typeof key !== 'string') return fail('frame');
    const field = Object.getOwnPropertyDescriptor(value, key); if (!field?.enumerable || !Object.hasOwn(field, 'value')) return fail('frame');
    Object.defineProperty(result, key, { value: field.value, enumerable: true });
  }
  return result;
}
const isDigest = (value: unknown): value is string => typeof value === 'string' && value.length === 71 && /^sha256:[a-f0-9]{64}$/u.test(value);
function requestSnapshot(value: LocalDevQueryStageRequest): Readonly<LocalDevQueryStageRequest> {
  const request = fields(value);
  if (Object.keys(request).length !== 4 || typeof request.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(request.nonce)
    || !isDigest(request.binding) || !isDigest(request.sourceDigest) || typeof request.revision !== 'number'
    || !Number.isSafeInteger(request.revision) || request.revision < 1 || request.revision > 1024) return fail('request');
  return Object.freeze({ nonce: request.nonce, binding: request.binding, revision: request.revision, sourceDigest: request.sourceDigest });
}

/** @internal Same relative artifact layout as the cold compiler. */
export function localDevQueryStageDirectory(privateRoot: string): string {
  return join(privateRoot, 'typekro', 'reactive');
}

/** @internal Parent-selected file table only, never an authority or execution
 * receipt. Child frames cannot select paths, node ids, credentials or endpoints.
 * Actual producer and this table share the maintained physical-name function. */
export function createLocalDevQueryStagePlan(graph: ApplicationGraph, queryNodeId: string, privateRoot: string): LocalDevQueryStagePlan {
  if (!isAbsolute(privateRoot) || resolve(privateRoot) !== privateRoot || /[\r\n\0]/u.test(privateRoot)
    || graph.nodes.length > 8192 || new Set(graph.nodes.map(node => node.id)).size !== graph.nodes.length
    || !graph.nodes.some(node => node.id === queryNodeId && node.kind === 'query')) return fail('plan');
  const outDir = localDevQueryStageDirectory(privateRoot), all = graph.nodes.filter(node => node.kind === 'gateway' && node.materialization === 'generatedDeployment');
  const allPaths = all.map(node => queryGatewayArtifactDirectory(outDir, graph.metadata.name, node.name));
  if (new Set(allPaths).size !== allPaths.length) return fail('collision');
  const members = applicationQueryEmissionGateways(graph, queryNodeId).map(node => {
    const contextPath = queryGatewayArtifactDirectory(outDir, graph.metadata.name, node.name);
    const names = new Set(node.queries.map(query => query.nodeId));
    const callbacks = localQueryCallbackMembers(graph.nodes.filter((query): query is ApplicationQueryNode => query.kind === 'query' && names.has(query.id)));
    const directory = relative(outDir, contextPath).split(sep).join('/');
    return Object.freeze({ nodeId: node.id, contextPath, sourcePath: join(contextPath, 'runtime.mjs'),
      ...(callbacks.length ? { callbackPath: `${directory}/${localQueryMemberOutput}`, callbackLinksPath: `${directory}/${localQueryMemberLinksOutput}` } : {}) });
  }).sort((a, b) => a.nodeId < b.nodeId ? -1 : a.nodeId > b.nodeId ? 1 : 0);
  if (!members.length || members.length > 64) return fail('membership');
  const graphProof = captureLocalRuntimeValueDigestAndComparison(graph);
  const graphDigest = graphProof.digest, digest = hash([graphDigest, queryNodeId, privateRoot, members]);
  const plan: LocalDevQueryStagePlan = Object.freeze({ kind: 'query-stage-plan', memberCount: members.length, digest });
  plans.set(plan, Object.freeze({ graph, graphDigest, graphMatches: graphProof.matches, graphProofKey: Object.freeze({}), privateRoot, sharedContextPath: outDir, members: Object.freeze(members) })); return plan;
}
export function inspectLocalDevQueryStagePlan(plan: LocalDevQueryStagePlan) {
  const record = plans.get(plan); if (!record) return fail('plan');
  localDevWarmRequestSyncProof(record.graphProofKey, () => {
    if (!record.graphMatches()) fail('generation');
  }, () => {});
  return record;
}

/** Exact generated roles only. The frame cannot select a root, arbitrary
 * file, source callback, authority or unexamined executable neighbor. */
function stagedFiles(value: unknown, plan: Plan, member: Member, entryDigest: string, shared: boolean): ApplicationRuntimeExecutionFiles {
  let copied: unknown; try { copied = snapshotLocalRuntimeCompilerJson(value); } catch { return fail('member'); }
  const files = parseApplicationRuntimeExecutionFiles(copied);
  if (!shared) {
    if (!files || files.apiVersion !== 'archimancy.runtimeExecutionFiles/v1alpha1' || files.files.length !== 3
      || files.files.some(file => file.kind === 'entrypoint' ? file.path !== 'runtime.mjs' || file.digest !== entryDigest
        : file.kind !== 'dockerfile' && file.kind !== 'dockerignore')) return fail('member');
    return files;
  }
  const entry = relative(plan.sharedContextPath, member.sourcePath).split(sep).join('/');
  const directory = relative(plan.sharedContextPath, member.contextPath).split(sep).join('/');
  if (!files || files.apiVersion !== 'archimancy.runtimeExecutionFiles/v2alpha1'
    || files.files.reduce((sum, file) => sum + file.bytes, 0) > 256 * 1024 * 1024
    || files.files.some(file => file.kind === 'entrypoint' ? file.path !== entry || file.digest !== entryDigest
      : file.kind === 'dockerfile' ? file.path !== directory + '/Dockerfile'
      : file.kind === 'dockerignore' ? file.path !== directory + '/Dockerfile.dockerignore'
      : file.kind !== 'module' || (file.path !== member.callbackPath
        && file.path !== member.callbackLinksPath
        && !(file.path === nativeQueryPrivateProviderFilesMember && file.digest === privateProviderFilesDigest && file.bytes === privateProviderFilesBytes)
        && !runtimeSharedChunkPathPattern.test(file.path)))) return fail('member');
  return files;
}

/** Source child constructs data only while its actual writer is paused. The
 * stage digest binds the complete entry table, not a file inventory or custody.
 * Parent must independently inventory/copy/read back and retain actual pins. */
export function localDevQueryStagedFrame(plan: LocalDevQueryStagePlan, request: LocalDevQueryStageRequest,
  candidate: LocalDevQueryArtifactCompositionCandidate): LocalDevQueryStageFrame {
  assertLocalDevReactiveWriterQuiescent();
  const expected = inspectLocalDevQueryStagePlan(plan), header = requestSnapshot(request);
  const changed = inspectLocalDevQueryArtifactComposition(candidate), byId = new Map(changed.map(artifact => [artifact.nodeId, artifact]));
  if (changed.length !== expected.members.length || byId.size !== expected.members.length) return fail('membership');
  const entries = Object.freeze(expected.members.map((member, index) => {
    const artifact = byId.get(member.nodeId);
    if (!artifact || artifact.sourcePath !== member.sourcePath || !isDigest(artifact.digest)) return fail('member');
    const shared = artifact.container.contextPath === expected.sharedContextPath;
    if (!shared && artifact.container.contextPath !== member.contextPath) return fail('member');
    const executionFiles = stagedFiles(artifact.container.executionFiles, expected, member, artifact.digest, shared);
    const inputFingerprint = artifact.inputFingerprint;
    if (inputFingerprint !== undefined && !isDigest(inputFingerprint)) return fail('member');
    return Object.freeze({ index, entryDigest: artifact.digest, ...(shared ? { layout: 'shared' as const } : {}), executionFiles,
      ...(inputFingerprint ? { inputFingerprint } : {}) }); // typecast: fixed private frame discriminator.

  }));
  const frame = { apiVersion: version, kind: 'staged', ...header, planDigest: plan.digest, entries };
  return Object.freeze({ ...frame, apiVersion: version, kind: 'staged', stageDigest: hash(frame) });
}

/** Fixed parent plan/request, strict bounded data. This does NOT assert that a
 * remote writer is paused/alive or issue a cold child-completion receipt. */
export function readLocalDevQueryStagedFrame(plan: LocalDevQueryStagePlan, request: LocalDevQueryStageRequest, value: unknown): LocalDevQueryStageFrame {
  const expected = inspectLocalDevQueryStagePlan(plan), header = requestSnapshot(request), data = fields(value);
  if (Object.keys(data).length !== 9 || data.apiVersion !== version || data.kind !== 'staged' || data.planDigest !== plan.digest
    || data.nonce !== header.nonce || data.binding !== header.binding || data.revision !== header.revision || data.sourceDigest !== header.sourceDigest
    || !isDigest(data.stageDigest)) return fail('frame');
  // Reuse the maintained no-accessor/proxy/sparse-array JSON snapshot rather
  // than accepting hooks/toJSON or process-local nominal objects from a child.
  if (!data.entries || typeof data.entries !== 'object' || types.isProxy(data.entries) || !Array.isArray(data.entries)
    || Object.getPrototypeOf(data.entries) !== Array.prototype || Object.getOwnPropertyDescriptor(data.entries, 'length')?.value !== expected.members.length
    || Reflect.ownKeys(data.entries).length !== expected.members.length + 1) return fail('membership');
  const boundedEntries: LocalDevQueryStageFrame['entries'][number][] = [];
  for (const [index, member] of expected.members.entries()) {
    const field = Object.getOwnPropertyDescriptor(data.entries, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return fail('entries');
    const entry = fields(field.value);
    const shared = Object.hasOwn(entry, 'layout');
    const fingerprinted = Object.hasOwn(entry, 'inputFingerprint'), inputFingerprint = entry.inputFingerprint;
    if (entry.index !== index || !isDigest(entry.entryDigest) || !Object.hasOwn(entry, 'executionFiles')
      || Object.keys(entry).length !== 3 + Number(shared) + Number(fingerprinted)
      || (shared && entry.layout !== 'shared') || (fingerprinted && !isDigest(inputFingerprint))) return fail('member');
    const executionFiles = stagedFiles(entry.executionFiles, expected, member, entry.entryDigest, shared);
    boundedEntries.push(Object.freeze({ index, entryDigest: entry.entryDigest,
      ...(shared ? { layout: 'shared' as const } : {}), executionFiles,
      ...(isDigest(inputFingerprint) ? { inputFingerprint } : {}) })); // typecast: fixed private frame discriminator.
  }
  const entries = Object.freeze(boundedEntries);
  const frame = { apiVersion: version, kind: 'staged', ...header, planDigest: plan.digest, entries };
  if (data.stageDigest !== hash(frame)) return fail('digest');
  return Object.freeze({ ...frame, apiVersion: version, kind: 'staged', stageDigest: data.stageDigest });
}

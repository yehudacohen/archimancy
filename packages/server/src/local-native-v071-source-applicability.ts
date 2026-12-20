import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { applicationDeploymentCanonicalJsonV1Policy } from '@archimancy/deployment-contract';
import type { LocalNativeBlockedMigration, LocalNativeMigrationBlock } from './local-native-operation-authority.js';
import { digestLocalNativeValue } from './local-native-value-digest.js';

const digestApplicationDeploymentValue = (value: unknown): string =>
  digestLocalNativeValue(value, applicationDeploymentCanonicalJsonV1Policy);

/** Exact released code, never a caller-asserted source receipt. */
export const releasedV071NativeSource = Object.freeze({
  version: '0.7.1', commit: '3d482707d70e868c9e20267650c9ebfda573bc98',
  tree: '6bb855e183e71293c2d60881ebd2714411b4c5f6',
  deploymentGraphVersion: 'archimancy.deploymentGraph/v1alpha1',
  lifecycle: 'typekro-alchemy', nativeLocalFence: false,
});

export interface ReleasedV071NativeSourceAssessment {
  readonly release: typeof releasedV071NativeSource;
  readonly state: 'no-snapshot' | 'kubernetes-alchemy-candidate' | 'unqualified';
  readonly reason: string;
  readonly transfer: 'offline-quiescent-required';
  readonly migration: LocalNativeBlockedMigration;
}

/**
 * Only an API-owned sealed private *copy* is read, never mutable released
 * project paths. A separate offline collector/receipt must authenticate
 * completeness; a snapshot can classify a candidate but cannot fence a
 * released writer or grant any physical/native authority. Resource bodies,
 * which may contain Secrets, are never opened.
 */
export async function inspectReleasedV071NativeSource(input: {
  readonly snapshotRoot: string;
  readonly application: string;
  readonly environment: 'fresh' | 'retained';
}): Promise<ReleasedV071NativeSourceAssessment> {
  const result = (state: ReleasedV071NativeSourceAssessment['state'], reason: string,
    code: LocalNativeMigrationBlock, identity: unknown): ReleasedV071NativeSourceAssessment => Object.freeze({
    release: releasedV071NativeSource, state, reason, transfer: 'offline-quiescent-required',
    migration: Object.freeze({ state: 'blocked', code, assessmentDigest: digestApplicationDeploymentValue({
      release: releasedV071NativeSource, snapshotRoot: input.snapshotRoot, state, reason, identity,
    }) }),
  });
  const ambiguous = (reason: string) => result('unqualified', reason, 'V071_SOURCE_IDENTITY_AMBIGUOUS', null);
  const root = input.snapshotRoot;
  if (!isAbsolute(root) || resolve(root) !== root || !input.application.trim()) return ambiguous('SNAPSHOT_ROOT_OR_APPLICATION_INVALID');
  try {
    const parent = await optionalLstat(dirname(root));
    if (!parent) return ambiguous('SNAPSHOT_PARENT_ABSENT');
    if (!parent.isDirectory() || !owned(parent) || (parent.mode & 0o777) !== 0o700
      || await realpath(dirname(root)) !== dirname(root)) return ambiguous('SNAPSHOT_PARENT_NOT_PRIVATE');
    const initial = await optionalLstat(root);
    if (!initial) return result('no-snapshot', 'NO_SNAPSHOT_IS_NOT_FRESH_PROOF',
      input.environment === 'fresh' ? 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' : 'V071_SOURCE_RECEIPT_MISSING', null);
    if (!initial.isDirectory() || !owned(initial) || (initial.mode & 0o777) !== 0o500
      || await realpath(root) !== root) return ambiguous('SNAPSHOT_NOT_SEALED');
    const manifestBytes = await sealedFile(root, 'snapshot.json');
    const manifest: unknown = JSON.parse(manifestBytes.toString('utf8'));
    if (!record(manifest) || manifest.apiVersion !== 'archimancy.releasedSourceSnapshot/v1alpha1'
      || manifest.releaseCommit !== releasedV071NativeSource.commit || manifest.application !== input.application
      || typeof manifest.sourceGraphPath !== 'string' || !safeGraphSourcePath(manifest.sourceGraphPath)) {
      return ambiguous('SNAPSHOT_MANIFEST_UNQUALIFIED');
    }
    const graphBytes = await sealedFile(root, 'application-deployment-graph.json');
    const graph: unknown = JSON.parse(graphBytes.toString('utf8'));
    const stack = releasedStackIdentity(graph, input.application);
    if (!stack) return ambiguous('RELEASED_GRAPH_IDENTITY_UNQUALIFIED');
    const identities = await sealedEntries(root, 'identities');
    const stacks = await sealedEntries(root, 'alchemy-state');
    if (identities.length !== 1 || identities[0]?.name !== `${stack.key}.json` || !identities[0].isFile()
      || stacks.length !== 1 || stacks[0]?.name !== stack.key || !stacks[0].isDirectory()) {
      return ambiguous('ALCHEMY_STACK_INVENTORY_UNQUALIFIED');
    }
    const identityBytes = await sealedFile(root, 'identities', `${stack.key}.json`);
    const identity: unknown = JSON.parse(identityBytes.toString('utf8'));
    if (!record(identity) || identity.version !== 2 || identity.key !== stack.key
      || identity.digest !== stack.digest || identity.canonical !== stack.canonical
      || identity.strategy !== stack.strategy || releasedDigest(identity.identity) !== stack.identityDigest) {
      return ambiguous('ALCHEMY_STACK_IDENTITY_UNQUALIFIED');
    }
    const stages = await sealedEntries(root, 'alchemy-state', stack.key);
    if (stages.length !== 1 || stages[0]?.name !== 'installation' || !stages[0].isDirectory()) {
      return ambiguous('ALCHEMY_STAGE_INVENTORY_UNQUALIFIED');
    }
    const resources = await sealedEntries(root, 'alchemy-state', stack.key, 'installation');
    if (!resources.length || resources.some(entry => !entry.isFile() || !/^[A-Za-z0-9_-]+\.json$/u.test(entry.name)
      || entry.name === '__stack_output__.json')) return ambiguous('ALCHEMY_RESOURCE_INVENTORY_UNQUALIFIED');
    // Bind names and metadata, not potentially sensitive resource bodies.
    const inventory = await Promise.all(resources.map(async entry => {
      const stat = await lstat(join(root, 'alchemy-state', stack.key, 'installation', entry.name));
      if (!stat.isFile() || !owned(stat) || (stat.mode & 0o222) !== 0) throw new Error('UNSEALED_RESOURCE');
      return { name: entry.name, device: stat.dev, inode: stat.ino,
        size: stat.size, modified: stat.mtimeMs, changed: stat.ctimeMs };
    }));
    const final = await lstat(root);
    if (final.dev !== initial.dev || final.ino !== initial.ino || (final.mode & 0o777) !== 0o500
      || await realpath(root) !== root) return ambiguous('SNAPSHOT_REPLACED');
    return result('kubernetes-alchemy-candidate', 'RELEASED_NATIVE_LOCAL_FENCE_ABSENT',
      'V071_SOURCE_CODEC_UNAVAILABLE', { manifestDigest: hash(manifestBytes), sourceGraphPath: manifest.sourceGraphPath,
        graphDigest: hash(graphBytes), stackKey: stack.key, identityDigest: hash(identityBytes), inventory });
  } catch (cause) {
    return ambiguous(errorCode(cause) === 'ENOENT' ? 'SNAPSHOT_RACED_OR_INCOMPLETE' : 'SNAPSHOT_UNREADABLE_OR_MALFORMED');
  }
}

function releasedStackIdentity(graph: unknown, application: string) {
  if (!record(graph) || graph.apiVersion !== releasedV071NativeSource.deploymentGraphVersion
    || graph.kind !== 'ApplicationDeploymentGraph' || !record(graph.metadata)
    || !record(graph.metadata.identity) || graph.metadata.identity.application !== application
    || !['direct', 'kro'].includes(String(graph.metadata.strategy))
    || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) return undefined;
  const identity = graph.metadata.identity;
  const connection = record(identity.connection) ? identity.connection : undefined;
  const fields = [connection?.provider, connection?.cluster, connection?.digest,
    identity.application, identity.controlPlaneNamespace, identity.instance];
  if (fields.some(field => typeof field !== 'string' || !field.trim())
    || typeof identity.profile !== 'string' || !identity.profile.trim()) return undefined;
  const canonical = fields.map(field => `${new TextEncoder().encode(String(field)).length}:${field}`).join('|');
  // The released v0.7.1 serializer predates the v0.9 canonical-JSON policy.
  // Pin its exact stable key ordering for the small identity value domain.
  const digest = releasedDigest({ canonical });
  const safeApplication = application.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 28);
  return { key: `archimancy-${safeApplication || 'application'}-${digest.slice(7, 31)}`,
    digest, canonical, strategy: graph.metadata.strategy,
    identityDigest: releasedDigest(identity) };
}
function releasedDigest(value: unknown): string {
  const stable = (item: unknown): string => {
    if (item === null || typeof item !== 'object') return JSON.stringify(item);
    if (Array.isArray(item)) return `[${item.map(stable).join(',')}]`;
    return `{${Object.entries(item).filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
      .map(([key, field]) => `${JSON.stringify(key)}:${stable(field)}`).join(',')}}`;
  };
  return `sha256:${createHash('sha256').update(stable(value)).digest('hex')}`;
}
function safeGraphSourcePath(path: string): boolean {
  return !isAbsolute(path) && !path.includes('\\') && !path.includes('\0')
    && path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..')
    && path.endsWith('/typekro/application-deployment-graph.json');
}
async function sealedFile(root: string, ...segments: string[]): Promise<Buffer> {
  const handle = await open(join(root, ...segments), constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !owned(stat) || (stat.mode & 0o777) !== 0o400 || stat.size > 4 * 1024 * 1024) {
      throw new Error('UNSEALED_SNAPSHOT_FILE');
    }
    return await handle.readFile();
  } finally { await handle.close(); }
}
async function sealedEntries(root: string, ...segments: string[]) {
  const path = join(root, ...segments);
  const stat = await lstat(path);
  if (!stat.isDirectory() || !owned(stat) || (stat.mode & 0o777) !== 0o500 || await realpath(path) !== path) {
    throw new Error('UNSEALED_SNAPSHOT_DIRECTORY');
  }
  return (await readdir(path, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name));
}
async function optionalLstat(path: string) {
  try { return await lstat(path); }
  catch (cause) { if (errorCode(cause) === 'ENOENT') return undefined; throw cause; }
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function owned(stat: { uid: number }): boolean { return process.getuid?.() === undefined || stat.uid === process.getuid?.(); }
function hash(value: Buffer): string { return `sha256:${createHash('sha256').update(value).digest('hex')}`; }
function errorCode(cause: unknown): string | undefined {
  return typeof cause === 'object' && cause !== null && 'code' in cause && typeof cause.code === 'string' ? cause.code : undefined;
}

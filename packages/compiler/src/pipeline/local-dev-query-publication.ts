import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { types } from 'node:util';
import type { ApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import type { ArtifactBuildOutput } from '../bundling/artifact-build-cache.js';
import { readArtifactCacheWire } from '../bundling/artifact-cache-wire.js';
import { createPrivateArtifactOutputPublisher, type PublishedArtifactOutputPlacement, type ArtifactOutputPlacementPin, type ArtifactOutputPublisherPolicy } from '../bundling/artifact-output-publisher.js';
import { localRuntimeGenerationInventoryBudgetObservation, observeLocalRuntimeStagedArtifactFiles, type LocalRuntimeGenerationFileInventory } from './local-runtime-generation-inventory.js';
import { inspectLocalDevQueryStagePlan, readLocalDevQueryStagedFrame, type LocalDevQueryStagePlan, type LocalDevQueryStageRequest } from './local-dev-query-stage.js';

const maximumRequests = 1024, maximumBatchBytes = 256 * 1024 * 1024;
type Check = 'policy' | 'private-root' | 'context' | 'capacity' | 'source' | 'storage' | 'released' | 'closed';
const failures = new WeakSet<Error>();
const fail = (check: Check, options?: ErrorOptions): never => {
  const cause = new Error(`LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=${check}`, options);
  failures.add(cause); throw cause;
};
const capacity = (limit: string, observed: number, maximum: number, cause?: unknown): Error => {
  const failure = new Error('LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=capacity', {
    cause: new Error(`LOCAL_DEV_QUERY_PUBLICATION_CAPACITY limit=${limit} observed=${observed} maximum=${maximum}`, { cause }),
  });
  failures.add(failure); return failure;
};
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
const stable = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
  && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const within = (root: string, path: string) => { const name = relative(root, path); return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`); };
function policySnapshot(value: ArtifactOutputPublisherPolicy): Readonly<ArtifactOutputPublisherPolicy> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return fail('policy');
  const names = ['maximumPlacements', 'maximumStoredBytes', 'maximumOutputBytes', 'maximumOutputs'], fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== names.length || names.some(name => !fields[name]?.enumerable || !Object.hasOwn(fields[name], 'value'))) return fail('policy');
  const number = (name: string): number => { const n: unknown = fields[name]?.value; if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) return fail('policy'); return n; };
  const result = Object.freeze({ maximumPlacements: number('maximumPlacements'), maximumStoredBytes: number('maximumStoredBytes'), maximumOutputBytes: number('maximumOutputBytes'), maximumOutputs: number('maximumOutputs') });
  // First-tier compiler-host bounds, matching the existing byte publisher's
  // output-count/default byte ceiling, never an application capacity choice.
  if (result.maximumOutputs > 32 || result.maximumPlacements > 1024 || result.maximumOutputBytes > maximumBatchBytes) return fail('policy');
  return result;
}
async function readOutputs(context: string, inventory: LocalRuntimeGenerationFileInventory, maximum: number): Promise<readonly ArtifactBuildOutput[]> {
  const outputs: ArtifactBuildOutput[] = [];
  for (const file of inventory.files) {
    const path = join(context, file.path), named = await lstat(path);
    const valid = (info: Stats) => info.isFile() && !info.isSymbolicLink() && info.uid === ownUid() && info.nlink === 1
      && info.size === file.bytes && (info.mode & 0o777) === file.mode;
    if (!valid(named)) return fail('source');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat(); if (!valid(before) || !stable(named, before)) return fail('source');
      const contents = await readArtifactCacheWire(file.bytes, maximum, async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead);
      if (!stable(before, await handle.stat()) || !stable(before, await lstat(path))
        || `sha256:${createHash('sha256').update(contents).digest('hex')}` !== file.digest) return fail('source');
      outputs.push({ path, mode: file.mode, contents });
    } finally { await handle.close(); }
  }
  return outputs;
}
interface PublishedRecord { readonly pins: readonly ArtifactOutputPlacementPin[]; released: boolean; }

/** @internal Parent-side byte storage for warm query updates. It consumes only a
 * current source-owned query staging composition, copies changed contexts via
 * the maintained atomic publisher and holds its real pins. It does not spawn a
 * compiler, prove remote writer quiescence, issue a cold child-completion
 * receipt, rewrite executable paths, grant authority or replace any process.
 * The issuer must join all owning roots before closing this storage component. */
export async function createLocalDevQueryPublicationOwner(privateRoot: string, supplied: ArtifactOutputPublisherPolicy) {
  const policy = policySnapshot(supplied);
  let root: Stats;
  try {
    if (!isAbsolute(privateRoot) || resolve(privateRoot) !== privateRoot || dirname(privateRoot) === privateRoot || /[\r\n\0]/u.test(privateRoot)) return fail('private-root');
    root = await lstat(privateRoot);
    if (!root.isDirectory() || root.isSymbolicLink() || root.uid !== ownUid() || (root.mode & 0o777) !== 0o700 || await realpath(privateRoot) !== privateRoot) return fail('private-root');
  } catch (cause) { if (cause instanceof Error && failures.has(cause)) throw cause; return fail('private-root'); }
  const publicationRoot = join(privateRoot, 'dev-query-publications');
  const publisher = await createPrivateArtifactOutputPublisher(publicationRoot, policy).catch(() => fail('storage'));
  const currentRoot = async () => {
    const now = await lstat(privateRoot);
    if (now.dev !== root.dev || now.ino !== root.ino || now.uid !== root.uid || now.gid !== root.gid || now.mode !== root.mode
      || !now.isDirectory() || now.isSymbolicLink() || await realpath(privateRoot) !== privateRoot) fail('private-root');
  };
  const bounds = Object.freeze({ maximumEntries: policy.maximumOutputs * 33, maximumBytes: policy.maximumOutputBytes, maximumDepth: 32 });
  const held = new Set<PublishedRecord>();
  // Reuse the publisher's exact immutable byte object before copying an
  // unchanged staging member. Only this publisher's observed outputs enter
  // this map. The publisher's placement limit bounds the number of keys.
  let phase: 'open' | 'closing' | 'closed' = 'open', accepted = 0, completed = 0, queued = 0, serial: Promise<void> = Promise.resolve(), closing: Promise<void> | undefined;
  const release = (record: PublishedRecord) => { if (!record.released) { record.released = true; for (const pin of record.pins) pin.release(); held.delete(record); } };
  const enqueue = <T>(run: () => Promise<T>, publication = true): Promise<T> => {
    if (phase !== 'open') return Promise.reject(new Error('LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=closed'));
    if (queued >= maximumRequests) return Promise.reject(capacity('pending-requests', queued + 1, maximumRequests));
    if (publication && accepted >= maximumRequests) return Promise.reject(capacity('lifetime-requests', accepted + 1, maximumRequests));
    if (publication) accepted++; queued++;
    const pending = serial.then(run).finally(() => { queued--; }); serial = pending.then(() => {}, () => {}); return pending;
  };
  type StagedArtifact = Readonly<{ nodeId: string; sourcePath: string; digest: string; inputFingerprint?: string;
    container: Readonly<{ contextPath: string; executionFiles?: ApplicationRuntimeExecutionFiles }> }>;
  const publishChanged = async (changed: readonly StagedArtifact[], assertSource: () => void) => {
        const pins: ArtifactOutputPlacementPin[] = [], placements: { readonly nodeId: string; readonly placement: PublishedArtifactOutputPlacement;
          readonly files: LocalRuntimeGenerationFileInventory; readonly executionFiles?: ApplicationRuntimeExecutionFiles; readonly inputFingerprint?: string }[] = [];
        let check: Check = 'source';
        try {
          await currentRoot();
          const snapshots: { readonly artifact: typeof changed[number]; readonly inventory: LocalRuntimeGenerationFileInventory }[] = [];
          let bytes = 0;
          for (const artifact of changed) {
            const context = artifact.container.contextPath;
            if (!within(privateRoot, context) || within(context, publicationRoot) || within(publicationRoot, context)) fail('context');
            const executionFiles = artifact.container.executionFiles;
            const limit = { ...bounds, maximumBytes: policy.maximumOutputBytes - bytes };
            const inventory = await observeLocalRuntimeStagedArtifactFiles(privateRoot, context, limit, executionFiles);
            bytes += inventory.logicalBytes;
            if (inventory.files.length > policy.maximumOutputs)
              throw capacity('artifact-files', inventory.files.length, policy.maximumOutputs);
            // The publisher materializes file ancestors as private 0700 dirs;
            // reject empty directories rather than silently losing them.
            if (inventory.directories.some(dir => dir.path && !inventory.files.some(file => file.path.startsWith(`${dir.path}/`)))) fail('context');
            const entry = relative(context, artifact.sourcePath).split(sep).join('/');
            if (!inventory.files.some(file => file.path === entry && file.digest === artifact.digest)) fail('source');
            snapshots.push({ artifact, inventory });
          }
          for (const { artifact, inventory } of snapshots) {
            const executionFiles = artifact.container.executionFiles;
            assertSource();
            const context = artifact.container.contextPath;
            const entry = relative(context, artifact.sourcePath).split(sep).join('/');
            check = 'storage';
            const previous = await publisher.find(entry, inventory.files);
            check = 'source';
            const outputs = previous ? undefined : await readOutputs(context, inventory, policy.maximumOutputBytes);
            const current = await observeLocalRuntimeStagedArtifactFiles(privateRoot, context, bounds, executionFiles);
            if (current.digest !== inventory.digest) fail('source');
            assertSource(); await currentRoot();
            check = 'storage';
            const placement = previous ?? await publisher.publish(context, artifact.sourcePath, outputs ?? []);
            const pin = await publisher.pin(placement); pins.push(pin);
            // Observe the actual destination, including its publisher-normalized
            // directory modes. Staging metadata alone is not a published file
            // table; this data never enters the cold completed-inventory registry.
            const files = await observeLocalRuntimeStagedArtifactFiles(privateRoot, placement.directory, bounds, executionFiles);
            if (JSON.stringify(files.files) !== JSON.stringify(inventory.files) || files.logicalBytes !== inventory.logicalBytes) fail('storage');
            placements.push(Object.freeze({ nodeId: artifact.nodeId, placement, files,
              ...(artifact.inputFingerprint ? { inputFingerprint: artifact.inputFingerprint } : {}),
              ...(executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1' ? { executionFiles } : {}) })); check = 'source';
          }
          assertSource(); await currentRoot();
          const record: PublishedRecord = { pins: Object.freeze(pins), released: false }; held.add(record); completed++;
          return Object.freeze({ kind: 'query-output-publication-candidate', placements: Object.freeze(placements),
            assertCurrent: () => enqueue(async () => {
              try {
                if (record.released) fail('released'); await currentRoot();
                for (const pin of pins) await pin.assertCurrent();
                if (record.released) fail('released'); await currentRoot();
              } catch (cause) { if (cause instanceof Error && failures.has(cause)) throw cause; fail('storage'); }
            }, false), release: () => release(record) });
        } catch (cause) {
          for (const pin of pins) pin.release();
          if (cause instanceof Error && failures.has(cause)) throw cause;
          // Preserve the existing closed messages. The Error's non-enumerable
          // cause stays with the owner and is not part of the exchange DTO.
          if (cause instanceof Error && /^LOCAL_DEV_(?:QUERY_BODY|REACTIVE_BUILD|QUERY_STAGE)_CHECKPOINT_REQUIRED check=[a-z-]+$/u.test(cause.message)) throw cause;
          const inventoryBudget = localRuntimeGenerationInventoryBudgetObservation(cause);
          if (inventoryBudget) throw capacity(`inventory-${inventoryBudget.limit}`, inventoryBudget.observed, inventoryBudget.maximum, cause);
          if (cause instanceof Error && /BUDGET_EXCEEDED$/u.test(cause.message)) return fail('capacity', { cause });
          return fail(check, { cause });
        }
  };
  return Object.freeze({
    observation() { return Object.freeze({ state: phase, accepted, pending: queued, completedPublications: completed, activePins: [...held].reduce((n, record) => n + record.pins.length, 0), maximumRequests }); },
    /** Private parent byte-copy path. The request/plan are supplier-selected;
     * child data supplies only bounded entry digests. The caller must hold the
     * real child request paused until copying/reproof completes. Decoding this
     * frame itself proves no writer custody, generation, authority or launch. */
    publishStaged(plan: LocalDevQueryStagePlan, request: LocalDevQueryStageRequest, value: unknown) {
      try {
        const frame = readLocalDevQueryStagedFrame(plan, request, value);
        const selected = inspectLocalDevQueryStagePlan(plan);
        if (selected.privateRoot !== privateRoot) return Promise.reject(new Error('LOCAL_DEV_QUERY_PUBLICATION_CHECKPOINT_REQUIRED check=context'));
        const changed = selected.members.map((member, index) => {
          const entry = frame.entries[index]; if (!entry) return fail('source');
          return Object.freeze({ ...member, digest: entry.entryDigest, ...(entry.inputFingerprint ? { inputFingerprint: entry.inputFingerprint } : {}), container: Object.freeze({
            contextPath: entry.layout === 'shared' ? selected.sharedContextPath : member.contextPath,
            executionFiles: entry.executionFiles }) });
        });
        return enqueue(() => publishChanged(changed, () => { inspectLocalDevQueryStagePlan(plan); }));
      } catch (cause) { return Promise.reject(cause); }
    },
    close(): Promise<void> {
      if (closing) return closing;
      phase = 'closing';
      closing = serial.then(async () => {
        try { for (const record of [...held]) release(record); await publisher.close(); phase = 'closed'; }
        catch (cause) { if (cause instanceof Error && failures.has(cause)) throw cause; fail('storage'); }
      });
      return closing;
    },
  });
}

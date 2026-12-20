import { applicationArtifactReferenceIdentity, applicationArtifactStateKeep, recognizedApplicationArtifactState, successfulApplicationArtifactState,
  type ApplicationAlchemyArtifactKeepManifest, type ApplicationArtifactKeepSourceFence, type ApplicationArtifactStateVersion } from './artifact-keep-set.js';
import { constants, type BigIntStats } from 'node:fs';
import { assertCredentialSafeState } from './state-credential-guard.js';
import { type ApplicationAlchemyStateLocation, type ApplicationAlchemyStateStorage, applicationAlchemyStatePath, applicationAlchemyStateStorage } from './state-storage.js';
import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import {
  lstat,
  open,
  realpath,
} from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import {
  STATE_STORE_VERSION,
} from "alchemy/State/HttpStateApi";
import {
  type PersistedState,
  State,
  type StateService,
  StateStoreError,
} from "alchemy/State/State";
import {
  encodeState,
  reviveState,
} from "alchemy/State/StateEncoding";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

const stackOutputFile = "__stack_output__.json";

export interface ApplicationAlchemyStateOptions {
  /** A local directory, or the storage that holds the state root. */
  readonly root: ApplicationAlchemyStateLocation;
  readonly rejectSensitiveState?: boolean;
}

export interface ApplicationAlchemyStateSummary {
  readonly stack: string;
  readonly stage: string;
  readonly exists: boolean;
  readonly resourceCount: number;
  readonly hasStackOutput: boolean;
}

/** Non-secret structural evidence used before an in-place state migration. */
export async function inspectApplicationAlchemyState(input: {
  readonly root: ApplicationAlchemyStateLocation;
  readonly stack: string;
  readonly stage: string;
}): Promise<ApplicationAlchemyStateSummary> {
  const storage = applicationAlchemyStateStorage(input.root);
  const directory = stagePath(
    applicationAlchemyStatePath(storage, "alchemy-state"),
    input.stack,
    input.stage,
  );
  const listed = await storage.listFiles(directory);
  const entries = listed.length > 0 ? listed : undefined;
  if (!entries) {
    return {
      stack: input.stack,
      stage: input.stage,
      exists: false,
      resourceCount: 0,
      hasStackOutput: false,
    };
  }
  return {
    stack: input.stack,
    stage: input.stage,
    exists: true,
    resourceCount: entries.filter((entry) =>
      entry.endsWith(".json")
      && entry !== stackOutputFile
      && !entry.includes(".backup.")
      && !entry.includes(".tmp.")).length,
    hasStackOutput: entries.includes(stackOutputFile),
  };
}

/**
 * Filesystem Alchemy state with an explicit root, atomic writes, restrictive
 * permissions, corruption errors, and a fail-closed plaintext-secret guard.
 */
export function applicationAlchemyState(
  options: ApplicationAlchemyStateOptions,
): Layer.Layer<State, never, never> {
  return Layer.succeed(
    State,
    Effect.succeed(applicationAlchemyStateService(options)),
  );
}

export function applicationAlchemyStateService(
  options: ApplicationAlchemyStateOptions,
): StateService {
  const storage = applicationAlchemyStateStorage(options.root);
  const stateRoot = applicationAlchemyStatePath(storage, "alchemy-state");
  const rejectSensitiveState = options.rejectSensitiveState ?? true;
  const effect = <T>(operation: () => Promise<T>) =>
    Effect.tryPromise({
      try: operation,
      catch: (cause) =>
        new StateStoreError({
          message: cause instanceof Error ? cause.message : String(cause),
          ...(cause instanceof Error ? { cause } : {}),
        }),
    });
  const service: StateService = {
    id: "archimancy-local",
    getVersion: () => Effect.succeed(STATE_STORE_VERSION),
    listStacks: () => effect(() => storage.listDirectories(stateRoot)),
    listStages: (stack) =>
      effect(() => storage.listDirectories(join(stateRoot, safeSegment(stack, "stack")))),
    get: (request) =>
      effect(async () => {
        const value = await readStateFile(storage, resourcePath(stateRoot, request));
        if (value === undefined) return undefined;
        const state = persistedState(value);
        if (state.fqn !== request.fqn) throw new Error('Alchemy persisted state identity does not match its key.');
        return state;
      }),
    getReplacedResources: (request) =>
      Effect.gen(function* () {
        const fqns = yield* service.list(request);
        const states = yield* Effect.all(
          fqns.map((fqn) => service.get({ ...request, fqn })),
        );
        return states.filter(
          (state): state is Extract<PersistedState, { status: "replaced" }> =>
            state?.kind !== "action" && state?.status === "replaced",
        );
      }),
    set: (request) =>
      effect(async () => {
        if (request.value.fqn !== request.fqn) throw new Error('Alchemy state identity does not match its key.');
        if (rejectSensitiveState) assertCredentialSafeState(request.value);
        const path = resourcePath(stateRoot, request);
        const encoded = encodeState(request.value);
        const captured = persistedState(JSON.parse(JSON.stringify(encoded), reviveState));
        if (captured.fqn !== request.fqn) throw new Error('Alchemy state identity does not match its key.');
        // Preservation history of artifact references is a local-filesystem duty; an object store's
        // bucket versioning keeps prior versions, and its keep set is never issued (it fails closed).
        const keepHistory = storage.kind === "filesystem" && recognizedApplicationArtifactState(captured);
        if (keepHistory) {
          const old = await readArtifactStateVersion(path);
          const good = await readArtifactStateVersion(artifactSuccessfulPath(path));
          if (!good && old && successfulApplicationArtifactState(old.value)) {
            if (applicationArtifactStateKeep(old.value).fqn !== captured.fqn) throw new Error('APPLICATION_ARTIFACT_KEEP_STATE_INVALID');
            // Adopt only positive preservation history from the existing state;
            // no artifact bytes, build authority or deletion eligibility follows.
            await writeStateFile(storage, artifactSuccessfulPath(path), encodeState(old.value));
          }
        }
        await writeStateFile(storage, path, encoded);
        // Register at the existing resource-output persistence seam, not a
        // second registry. Failed/transitional states cannot replace last-good
        // output references. Equal successful outputs do not rotate history.
        if (keepHistory && successfulApplicationArtifactState(captured)) {
          const successfulPath = artifactSuccessfulPath(path);
          const previous = (await readArtifactStateVersion(successfulPath))?.value;
          if (previous === undefined || applicationArtifactReferenceIdentity(previous)
            !== applicationArtifactReferenceIdentity(captured)) {
            await writeStateFile(storage, successfulPath, encoded);
          }
        }
        return request.value;
      }),
    delete: (request) =>
      effect(() => storage.remove(resourcePath(stateRoot, request))),
    deleteStack: (request) =>
      effect(() =>
        storage.removeTree(
          request.stage
            ? stagePath(stateRoot, request.stack, request.stage)
            : join(stateRoot, safeSegment(request.stack, "stack")),
        ),
      ),
    list: (request) =>
      effect(async () => {
        const directory = stagePath(stateRoot, request.stack, request.stage);
        try {
          const entries = (await storage.listFiles(directory))
            .filter(
              (entry) =>
                entry.endsWith(".json") &&
                entry !== stackOutputFile &&
                !entry.includes(".backup.") &&
                !entry.includes(".tmp."),
            )
            .map((entry) => entry.slice(0, -5));
          const fqns: string[] = [];
          for (const entry of entries) {
            if (!entry.startsWith('fqn-sha256.')) { fqns.push(decodeFqn(entry)); continue; }
            const value = await readStateFile(storage, join(directory, `${entry}.json`));
            if (value === undefined) throw new Error('Alchemy hashed state disappeared during listing.');
            const state = persistedState(value);
            if (encodeFqn(state.fqn) !== entry) throw new Error('Alchemy hashed state identity does not match its key.');
            fqns.push(state.fqn);
          }
          return fqns.sort();
        } catch (cause) {
          if (errorCode(cause) === "ENOENT") return [];
          throw cause;
        }
      }),
    getOutput: (request) =>
      effect(() =>
        readStateFile(
          storage,
          join(stagePath(stateRoot, request.stack, request.stage), stackOutputFile),
        ),
      ),
    setOutput: (request) =>
      effect(async () => {
        if (rejectSensitiveState) assertCredentialSafeState(request.value);
        await writeStateFile(
          storage,
          join(stagePath(stateRoot, request.stack, request.stage), stackOutputFile),
          encodeState(request.value),
        );
        return request.value;
      }),
  };
  return service;
}

function resourcePath(
  root: string,
  request: { readonly stack: string; readonly stage: string; readonly fqn: string },
): string {
  return join(
    stagePath(root, request.stack, request.stage),
    `${encodeFqn(request.fqn)}.json`,
  );
}

function stagePath(root: string, stack: string, stage: string): string {
  return join(root, safeSegment(stack, "stack"), safeSegment(stage, "stage"));
}

function safeSegment(value: string, label: string): string {
  if (!/^[a-zA-Z0-9._-]+$/.test(value) || value === "." || value === "..") {
    throw new Error(`Alchemy state ${label} ${value} is not a safe path segment.`);
  }
  return value;
}

function encodeFqn(value: string): string {
  const legacy = Buffer.from(value, "utf8").toString("base64url");
  // Reserve room for atomic-write UUID and backup suffixes under NAME_MAX.
  // Short keys keep their historical path. Long canonical URIs cannot have
  // been successfully persisted by the previous temporary-file algorithm.
  return legacy.length <= 255 - '.json.tmp.'.length - 36 ? legacy
    : `fqn-sha256.${createHash('sha256').update(value).digest('hex')}`;
}

function decodeFqn(value: string): string {
  return Buffer.from(value, "base64url").toString("utf8");
}

async function readStateFile(storage: ApplicationAlchemyStateStorage, path: string): Promise<unknown | undefined> {
  const contents = await storage.readText(path);
  if (contents === undefined) return undefined;
  if (!contents.trim()) {
    throw new Error(`Alchemy state file ${path} is empty or truncated.`);
  }
  return JSON.parse(contents, reviveState);
}

async function writeStateFile(storage: ApplicationAlchemyStateStorage, path: string, value: unknown): Promise<void> {
  await storage.writeText(path, JSON.stringify(value, null, 2));
}

export function persistedState(value: unknown): PersistedState {
  if (!value || typeof value !== "object") {
    throw new Error("Alchemy persisted state must be an object.");
  }
  const kind = Reflect.get(value, "kind");
  if (kind === "action") {
    // typecast: Alchemy owns the versioned ActionState wire shape;
    // typecast: this store validates its object discriminator and otherwise preserves it.
    return value as PersistedState;
  }
  if (
    typeof Reflect.get(value, "resourceType") !== "string" ||
    typeof Reflect.get(value, "fqn") !== "string" ||
    typeof Reflect.get(value, "logicalId") !== "string" ||
    typeof Reflect.get(value, "status") !== "string"
  ) {
    throw new Error("Alchemy resource state is missing its required identity.");
  }
  // typecast: Alchemy validates lifecycle-specific state variants;
  // typecast: this storage boundary verifies the common persisted resource identity.
  return value as PersistedState;
}


function errorCode(cause: unknown): string | undefined {
  return cause && typeof cause === "object"
    ? String(Reflect.get(cause, "code") ?? "")
    : undefined;
}


/** Issued read-only preservation snapshot. The callback checks the actual
 * original state members again; a serialized manifest/digest alone cannot
 * establish live deployment currentness. Call under the owning operation's
 * existing lease before effects; this component acquires/releases no lease. */
export interface ApplicationAlchemyArtifactKeepSet {
  readonly manifest: ApplicationAlchemyArtifactKeepManifest;
}
function artifactSuccessfulPath(path: string): string {
  // Historical resource names may nearly fill NAME_MAX. Do not change their keys.
  return join(dirname(path), 'artifact-good-sha256.' + createHash('sha256').update(path).digest('hex'));
}

const issuedArtifactKeepSets = new WeakMap<ApplicationAlchemyArtifactKeepSet, () => Promise<void>>();
export async function assertApplicationAlchemyArtifactKeepSetCurrent(value: ApplicationAlchemyArtifactKeepSet): Promise<void> {
  const current = issuedArtifactKeepSets.get(value);
  if (!current) throw new Error('APPLICATION_ARTIFACT_KEEP_SET_UNISSUED');
  await current();
}

/** Exact selected stack/stage/resource keys only, not a filesystem/daemon census.
 * Unknown/missing/unrequested resources and all live/data/legacy duties require
 * augmenting evidence. This function never concludes that an absent reference
 * is disposable, and never evaluates a graph or provider output. */
export async function inspectApplicationAlchemyArtifactKeepSet(input: {
  readonly root: string; readonly stack: string; readonly stage: string;
  readonly resourceFqns: readonly string[];
}): Promise<ApplicationAlchemyArtifactKeepSet> {
  const fail = () => new Error('APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
  const selectedRoot = input.root, fqns = Object.freeze([...input.resourceFqns]);
  if (!isAbsolute(selectedRoot) || resolve(selectedRoot) !== selectedRoot || /[\0\r\n]/u.test(selectedRoot)
    || fqns.length > 4096 || new Set(fqns).size !== fqns.length
    || fqns.some(fqn => typeof fqn !== 'string' || !fqn || fqn.length > 32768 || /[\0\r\n]/u.test(fqn))) throw fail();
  const scope = Object.freeze({ stack: safeSegment(input.stack, 'stack'), stage: safeSegment(input.stage, 'stage') });
  const directory = stagePath(join(selectedRoot, 'alchemy-state'), scope.stack, scope.stage);
  const snapshots = new Map<string, Readonly<{ identity: BigIntStats; sha256: string }> | undefined>();
  let total = 0;
  const rootCurrent = async () => {
    if (await realpath(directory) !== directory) throw fail();
    const info = await lstat(directory, { bigint: true });
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== BigInt(process.geteuid?.() ?? -1) || (info.mode & 0o022n) !== 0n) throw fail();
    return info;
  };
  const root = await rootCurrent();
  const resources: ApplicationAlchemyArtifactKeepManifest['resources'][number][] = [], missing: string[] = [];
  const versions: readonly (readonly [ApplicationArtifactStateVersion, string])[] = [
    ['current', ''], ['previous', '.backup'], ['last-successful', '.last-successful'], ['previous-successful', '.last-successful.backup'],
  ];
  for (const fqn of fqns) {
    const path = resourcePath(join(selectedRoot, 'alchemy-state'), { ...scope, fqn });
    for (const [version, suffix] of versions) {
      const member = version === 'last-successful' ? artifactSuccessfulPath(path)
        : version === 'previous-successful' ? artifactSuccessfulPath(path) + '.backup' : path + suffix;
      const result = await readArtifactStateVersion(member, 32 * 1024 * 1024 - total); snapshots.set(member, result);
      if (!result) { if (version === 'current') missing.push(fqn); continue; }
      total += Number(result.identity.size);
      const state = applicationArtifactStateKeep(result.value);
      if (state.fqn !== fqn) throw fail();
      resources.push(Object.freeze({ fqn, version, state }));
    }
  }
  const current = async () => {
    const now = await rootCurrent();
    if (!sameArtifactStateIdentity(now, root)) throw fail();
    for (const [path, expected] of snapshots) {
      const actual = await readArtifactStateVersion(path, 4 * 1024 * 1024, expected);
      if (expected ? !actual || !sameArtifactStateIdentity(expected.identity, actual.identity) || expected.sha256 !== actual.sha256 : actual !== undefined) throw fail();
    }
    const after = await rootCurrent();
    if (!sameArtifactStateIdentity(after, root)) throw fail();
  };
  await current();
  const snapshotDigest = 'sha256:' + createHash('sha256').update(JSON.stringify({ scope, root: [root.dev.toString(), root.ino.toString()],
    members: [...snapshots].map(([path, row]) => [path, row ? [row.sha256, row.identity.dev.toString(), row.identity.ino.toString(), row.identity.size.toString(), row.identity.mtimeNs.toString(), row.identity.ctimeNs.toString()] : null]) })).digest('hex');
  const tuple = (row: BigIntStats) => Object.freeze([row.dev, row.ino, row.uid, row.gid, row.mode, row.nlink, row.size, row.mtimeNs, row.ctimeNs].map(value => value.toString()));
  const sourceFence: ApplicationArtifactKeepSourceFence = Object.freeze({ kind: 'filesystem-state',
    directory: Object.freeze({ path: directory, identity: tuple(root) }),
    members: Object.freeze([...snapshots].map(([path, row]) => Object.freeze({
      path, identity: row ? tuple(row.identity) : null, sha256: row?.sha256 ?? null,
    }))), maximumMemberBytes: 4194304, maximumTotalBytes: 33554432 });
  const value: ApplicationAlchemyArtifactKeepSet = Object.freeze({ manifest: Object.freeze({
    schema: 'archimancy.alchemyArtifactKeepSet/v1alpha1', scope, snapshotDigest, stateStorage: 'filesystem', sourceFence,
    resources: Object.freeze(resources), missingCurrentResources: Object.freeze(missing),
    coverage: 'explicit-resource-keys-only', deletionAuthority: false, liveUseCovered: false, legacyArtifactsCovered: false,
  }) });
  issuedArtifactKeepSets.set(value, current); return value;
}


function sameArtifactStateIdentity(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid && a.mode === b.mode
    && a.nlink === b.nlink && a.size === b.size && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
}
/** Bounded owned state version read; never follow a sidecar into private files. */
async function readArtifactStateVersion(path: string, remaining = 4 * 1024 * 1024,
  expected?: Readonly<{ identity: BigIntStats; sha256: string }>) {
  const fail = () => new Error('APPLICATION_ARTIFACT_KEEP_SET_UNAVAILABLE');
  let named: BigIntStats;
  try { named = await lstat(path, { bigint: true }); }
  catch (cause) { if (errorCode(cause) === 'ENOENT') return undefined; throw cause; }
  if (!named.isFile() || named.isSymbolicLink() || named.nlink !== 1n || named.uid !== BigInt(process.geteuid?.() ?? -1)
    || (named.mode & 0o777n) !== 0o600n || named.size > BigInt(Math.min(remaining, 4 * 1024 * 1024))
    || await realpath(path) !== path || expected && !sameArtifactStateIdentity(expected.identity, named)) throw fail();
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let bytes: Buffer;
  try {
    if (!sameArtifactStateIdentity(named, await fd.stat({ bigint: true }))) throw fail();
    bytes = Buffer.alloc(Number(named.size));
    let offset = 0;
    while (offset < bytes.length) {
      const part = await fd.read(bytes, offset, bytes.length - offset, offset);
      if (!part.bytesRead) throw fail(); offset += part.bytesRead;
    }
    if ((await fd.read(Buffer.alloc(1), 0, 1, bytes.length)).bytesRead
      || !sameArtifactStateIdentity(named, await fd.stat({ bigint: true }))
      || !sameArtifactStateIdentity(named, await lstat(path, { bigint: true }))) throw fail();
  } finally { await fd.close(); }
  if (!sameArtifactStateIdentity(named, await lstat(path, { bigint: true }))) throw fail();
  const value: unknown = JSON.parse(bytes.toString('utf8'), reviveState);
  return { identity: named, sha256: createHash('sha256').update(bytes).digest('hex'), value };
}

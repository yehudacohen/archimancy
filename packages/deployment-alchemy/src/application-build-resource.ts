import { isAbsolute, resolve } from 'node:path';
import { isProxy } from 'node:util/types';
import { type LocalApplicationWebBuildDeclaration, snapshotLocalApplicationWebBuild } from '@archimancy/deployment-contract';
import { Artifacts } from 'alchemy/Artifacts';
import { isResolved } from 'alchemy/Diff';
import * as Provider from 'alchemy/Provider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { type ApplicationBuildSnapshot, type ApplicationIncrementalBuildPlan, planApplicationIncrementalBuild } from './application-build-incremental-plan.js';

/** @internal The OUTER build resource. The generated application deployment is
 * a different Alchemy graph, with separate state and process/provider ownership.
 * Private configuration, graph bodies and source bytes NEVER enter these props. */
export interface ArchimancyBuildProps {
  readonly entrypoint: string;
  readonly compositionName?: string;
  readonly profile?: string;
  readonly web?: LocalApplicationWebBuildDeclaration;
}
export interface ArchimancyBuildOutput {
  /** Opaque references into the owning compiler's private successful store.
   * Neither string is execution/lease/unit authority or a serialized graph. */
  readonly baselineReference: string;
  readonly artifactReference: string;
  /** Present for Local query emission. References identify exact immutable
   * publications. Output bytes alone do not prove consumed build inputs. */
  readonly artifacts?: readonly Readonly<{
    nodeId: string;
    reference: string;
    digest: string;
    inputFingerprint?: string;
    members?: readonly Readonly<{ memberId: string; path: string; digest: string; exportName?: string }>[];
  }>[];
}
interface ArchimancyBuildResource extends Resource<'Archimancy.Build', ArchimancyBuildProps, ArchimancyBuildOutput> {}
export const ArchimancyBuild = Resource<ArchimancyBuildResource>('Archimancy.Build', { defaultRemovalPolicy: 'retain' });

/** @internal Same-plan preparation stays in Alchemy Artifacts, never its durable
 * state. A new provider/process MUST rediscover from the supplied entrypoint and
 * load the last successful baseline via its opaque reference. Preparation must
 * join all discovery workers before returning; no live process or context may
 * depend on an abandoned Plan being reconciled. The concrete
 * compiler adapter owns descriptor/full-content output verification, private
 * keyed configuration/toolchain identity and isolated compile generation. */
export interface PreparedArchimancyBuild {
  readonly current: ApplicationBuildSnapshot;
  readonly previous?: ApplicationBuildSnapshot;
  readonly verifiedOutputs: readonly string[];
  assertCurrent(): Promise<void>;
  /** Stage exactly this dependency-closed compile set while retaining verified
   * unchanged outputs. Do not modify a previous successful generation. Resolve
   * only after all compile/copy children have conclusively joined. */
  compile(plan: ApplicationIncrementalBuildPlan): Promise<{
    /** Recheck fresh inputs and ALL selected output bytes before committing a
     * new successful private baseline. A failure leaves last-good state usable. */
    commit(): Promise<ArchimancyBuildOutput>;
  }>;
}
export interface ArchimancyBuildCompiler {
  /** Discovery is mandatory even when previous output exists or props match.
   * No externally supplied desired graph, input fingerprint or target selector. */
  prepare(props: ArchimancyBuildProps, previous?: ArchimancyBuildOutput): Promise<PreparedArchimancyBuild>;
}
function captureProps(value: ArchimancyBuildProps): Readonly<ArchimancyBuildProps> {
  if (typeof value.entrypoint !== 'string' || !isAbsolute(value.entrypoint) || resolve(value.entrypoint) !== value.entrypoint
    || /[\0\r\n]/u.test(value.entrypoint) || value.entrypoint.length > 32768
    || [value.compositionName, value.profile].some(item => item !== undefined && (typeof item !== 'string' || !item || item.length > 4096))) {
    throw new Error('ARCHIMANCY_BUILD_INPUT_INVALID');
  }
  return Object.freeze({ entrypoint: value.entrypoint,
    ...(value.compositionName === undefined ? {} : { compositionName: value.compositionName }),
    ...(value.profile === undefined ? {} : { profile: value.profile }),
    ...(value.web === undefined ? {} : { web: snapshotLocalApplicationWebBuild(value.web) }) });
}
function sameProps(a: ArchimancyBuildProps, b: ArchimancyBuildProps): boolean {
  return a.entrypoint === b.entrypoint && a.compositionName === b.compositionName && a.profile === b.profile
    && JSON.stringify(a.web) === JSON.stringify(b.web);
}
function captureOutput(value: ArchimancyBuildOutput): ArchimancyBuildOutput {
  const invalid = () => new Error('ARCHIMANCY_BUILD_OUTPUT_INVALID');
  const uuid = (input: unknown): input is string => typeof input === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(input);
  const sha256 = (input: unknown): input is string => typeof input === 'string' && /^sha256:[a-f0-9]{64}$/u.test(input);
  if (!value || typeof value !== 'object' || isProxy(value)) throw invalid();
  const entries = Object.getOwnPropertyDescriptors(value);
  const names = Reflect.ownKeys(entries);
  if (names.length < 2 || names.some(key => key !== 'artifactReference' && key !== 'baselineReference' && key !== 'artifacts')
    || Object.values(entries).some(row => !Object.hasOwn(row, 'value'))) throw invalid();
  const baselineReference: unknown = entries.baselineReference?.value;
  const artifactReference: unknown = entries.artifactReference?.value;
  if (!uuid(baselineReference) || !uuid(artifactReference)) throw invalid();
  if (!entries.artifacts) return Object.freeze({ baselineReference, artifactReference });
  const supplied: unknown = entries.artifacts.value;
  if (isProxy(supplied) || !Array.isArray(supplied) || !supplied.length || supplied.length > 1024
    || Reflect.ownKeys(supplied).length !== supplied.length + 1) throw invalid();
  const artifacts = [], selected = new Set<string>();
  for (let index = 0; index < supplied.length; index++) {
    const row = Object.getOwnPropertyDescriptor(supplied, String(index));
    if (!row || !Object.hasOwn(row, 'value') || !row.value || typeof row.value !== 'object' || isProxy(row.value)) throw invalid();
    const fields = Object.getOwnPropertyDescriptors(row.value);
    if (Reflect.ownKeys(fields).some(key => key !== 'nodeId' && key !== 'reference' && key !== 'digest'
      && key !== 'members' && key !== 'inputFingerprint' && key !== 'callbackFingerprint')
      || Object.values(fields).some(item => !Object.hasOwn(item, 'value'))) throw invalid();
    const nodeId: unknown = fields.nodeId?.value, reference: unknown = fields.reference?.value;
    const digest: unknown = fields.digest?.value, inputFingerprint: unknown = fields.inputFingerprint?.value;
    // Old operational rows may still carry this field. Validate their shape
    // and discard it. New rows never store a callback-only fingerprint.
    const legacyFingerprint: unknown = fields.callbackFingerprint?.value;
    if (typeof nodeId !== 'string' || !nodeId || nodeId.length > 4096 || /[\0\r\n]/u.test(nodeId) || selected.has(nodeId)
      || !uuid(reference) || !sha256(digest) || (fields.callbackFingerprint && !sha256(legacyFingerprint))
      || (fields.inputFingerprint && !sha256(inputFingerprint))) throw invalid();
    selected.add(nodeId);
    const members = fields.members ? captureMemberOutputs(fields.members.value, sha256, invalid) : undefined;
    artifacts.push(Object.freeze({ nodeId, reference, digest,
      ...(sha256(inputFingerprint) ? { inputFingerprint } : {}), ...(members ? { members } : {}) }));
  }
  if (artifacts[0]?.reference !== artifactReference) throw invalid();
  return Object.freeze({ baselineReference, artifactReference, artifacts: Object.freeze(artifacts) });
}

function captureMemberOutputs(value: unknown, sha256: (input: unknown) => input is string, invalid: () => Error) {
  if (isProxy(value) || !Array.isArray(value) || value.length < 1 || value.length > 256
    || Reflect.ownKeys(value).length !== value.length + 1) throw invalid();
  const ids = new Set<string>(), references = new Set<string>();
  let layout: 'shared' | 'individual' | undefined;
  let sharedPath: string | undefined, sharedDigest: string | undefined;
  return Object.freeze(Array.from({ length: value.length }, (_, index) => {
    const record = Object.getOwnPropertyDescriptor(value, String(index));
    if (!record || !Object.hasOwn(record, 'value') || !record.value || typeof record.value !== 'object' || isProxy(record.value)) throw invalid();
    const fields = Object.getOwnPropertyDescriptors(record.value);
    const shared = fields.exportName !== undefined;
    const memberId: unknown = fields.memberId?.value, path: unknown = fields.path?.value, digest: unknown = fields.digest?.value;
    const exportName: unknown = fields.exportName?.value;
    if (Reflect.ownKeys(fields).length !== (shared ? 4 : 3)
      || Object.values(fields).some(field => !Object.hasOwn(field, 'value'))) throw invalid();
    if (typeof memberId !== 'string' || !memberId || memberId.length > 4096 || /[\0\r\n]/u.test(memberId) || ids.has(memberId)
      || typeof path !== 'string' || !sha256(digest)) throw invalid();
    ids.add(memberId);
    const kind = shared ? 'shared' : 'individual';
    if (layout !== undefined && layout !== kind) throw invalid();
    layout = kind;
    if (shared) {
      if (!/^[a-z0-9-]{1,253}\/members\.mjs$/u.test(path) || typeof exportName !== 'string'
        || !/^member_[a-f0-9]{12}$/u.test(exportName) || references.has(exportName)
        || (sharedPath !== undefined && (sharedPath !== path || sharedDigest !== digest))) throw invalid();
      sharedPath = path;
      sharedDigest = digest;
      references.add(exportName);
      return Object.freeze({ memberId, path, digest, exportName });
    }
    // Durable output from an earlier build is decoded to allow a later full reconcile.
    if (value.length > 8 || !/^[a-z0-9-]{1,253}\/members\/run-[a-f0-9]{12}\.mjs$/u.test(path) || references.has(path)) throw invalid();
    references.add(path);
    return Object.freeze({ memberId, path, digest });
  }));
}
const preparedKey = 'Archimancy.Build.current-discovery/v1';
const failure = (value: unknown) => value instanceof Error ? value : new Error('ARCHIMANCY_BUILD_FAILED', { cause: value });

async function prepareBuild(compiler: ArchimancyBuildCompiler, assertCurrent: () => Promise<void>,
  props: ArchimancyBuildProps, previous?: ArchimancyBuildOutput) {
  const captured = captureProps(props);
  const before = previous === undefined ? undefined : captureOutput(previous);
  await assertCurrent();
  const prepared = await compiler.prepare(captured, before);
  await prepared.assertCurrent(); await assertCurrent();
  const plan = planApplicationIncrementalBuild(prepared.current, prepared.previous, prepared.verifiedOutputs);
  return Object.freeze({ prepared, plan, props: captured });
}

async function commitBuild(pending: Awaited<ReturnType<typeof prepareBuild>>, assertCurrent: () => Promise<void>) {
  const { prepared, plan } = pending;
  await assertCurrent(); await prepared.assertCurrent();
  const generation = await prepared.compile(plan);
  await prepared.assertCurrent(); await assertCurrent();
  const result = await generation.commit();
  await prepared.assertCurrent(); await assertCurrent();
  return captureOutput(result);
}

/** The fresh admission's declared web build has no provider lease yet. It
 * uses the same build planning, output projection and currentness as reconcile. */
export async function compileLocalDeclaredApplicationWeb(
  props: ArchimancyBuildProps, compiler: ArchimancyBuildCompiler, assertCurrent: () => Promise<void>,
): Promise<ArchimancyBuildOutput> {
  if (!props.web) throw new Error('ARCHIMANCY_BUILD_INPUT_INVALID');
  return commitBuild(await prepareBuild(compiler, assertCurrent, props), assertCurrent);
}

/** @internal Standard Alchemy provider; not a second supervisor, watcher,
 * deployment lease or resource engine. */
export function archimancyBuildProvider(compiler: ArchimancyBuildCompiler, assertCurrent: () => Promise<void>) {
  // A sibling Plan failure must not abandon the owned discovery Promise. The
  // concrete compiler still owns its finite work/deadline and joins before return.
  const prepare = (props: ArchimancyBuildProps, previous?: ArchimancyBuildOutput) => Effect.uninterruptible(Effect.tryPromise({
    try: () => prepareBuild(compiler, assertCurrent, props, previous), catch: failure,
  }));
  return Provider.succeed(ArchimancyBuild, {
    version: 1,
    list: () => Effect.succeed([]),
    read: ({ output }) => Effect.succeed(output),
    diff: ({ olds, news, output }) => Effect.gen(function* () {
      if (!isResolved(news)) return undefined;
      const pending = yield* prepare(news, output);
      const artifacts = yield* Artifacts;
      yield* artifacts.set(preparedKey, pending);
      // A plan with no affected targets can still describe changed discovery
      // inputs outside those targets. Persist those inputs through reconcile.
      // A no-op requires the exact prior snapshot and freshly verified outputs.
      if (output && sameProps(olds, pending.props) && pending.plan.mode === 'unchanged'
        && JSON.stringify(pending.prepared.current) === JSON.stringify(pending.prepared.previous)) {
        return { action: 'noop' as const };
      }
      return { action: 'update' as const };
    }),
    reconcile: ({ news, output }) => Effect.uninterruptible(Effect.gen(function* () {
      const artifacts = yield* Artifacts;
      const pending = yield* artifacts.get<Readonly<{ prepared: PreparedArchimancyBuild; plan: ApplicationIncrementalBuildPlan; props: Readonly<ArchimancyBuildProps> }>>(preparedKey);
      if (pending && !sameProps(pending.props, captureProps(news))) throw new Error('ARCHIMANCY_BUILD_PREPARATION_CHANGED');
      const current = pending ?? (yield* prepare(news, output));
      return yield* Effect.tryPromise({
        try: () => commitBuild(current, assertCurrent), catch: failure,
      });
    })),
    // Successful build generations stay retained. Actual retirement belongs to
    // the compiler's bounded reference/custody store, never arbitrary rm(outDir).
    delete: () => Effect.void,
  });
}

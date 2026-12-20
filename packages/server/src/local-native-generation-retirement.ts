import type { LocalDevQueryArtifactSetCheckpoint } from '@archimancy/compiler/local-query-qualification';
import type { ApplicationAlchemyBorrowedOperationalLease } from '@archimancy/deployment-alchemy/local-postgres';
import type { LocalNativeApplicationProcess, LocalNativeCompilerExecutionAuthority, TrustedLocalNativeSelection } from './local-native-operation-authority.js';

// Private source-issued callback registry, not a serialized receipt, public
// controller option or a signal from the compiler child. Only an exact compiler
// execution object can nominate its completed-generation owner.
export type LocalNativeQueryCompiler = Readonly<{ request(source: string): Promise<unknown>; observation(): unknown }>;
export type LocalNativeRootQueryCompiler=Readonly<{requestNext():Promise<Readonly<{kind:'candidate';candidate:unknown}>|Readonly<{kind:'unchanged'}>|Readonly<{kind:'checkpoint-required';reason:'module'|'source'|'pending'|'capacity'|'capture'|'artifact-set';artifactSetDetail?:LocalDevQueryArtifactSetCheckpoint}>>;retireCompiler?():Promise<void>;observation():unknown}>;
export type LocalNativeBoundRootQueryPrime = Readonly<{ retireCompiler(): Promise<void> }>;
type QueryCandidateHooks = Readonly<{primeBound?:(assertCurrent:()=>Promise<void>)=>Promise<LocalNativeBoundRootQueryPrime>;openRoot?:(assertCurrent:()=>Promise<void>,lease:ApplicationAlchemyBorrowedOperationalLease)=>Promise<LocalNativeRootQueryCompiler>; select?: (candidate: unknown, assertCurrent: () => Promise<void>) => Promise<TrustedLocalNativeSelection>; open?: (queryId: string, assertCurrent: () => Promise<void>) => Promise<LocalNativeQueryCompiler>; prepare: (candidate: unknown, assertCurrent: () => Promise<void>) => Promise<unknown>; reprove: (candidate: unknown, assertCurrent: () => Promise<void>) => Promise<unknown> }>;
type WorkflowCandidateCompiler = (workerId: string, assertCurrent: () => Promise<void>) => Promise<unknown>;
type WorkflowCandidateReproof = (candidate: unknown, assertCurrent: () => Promise<void>) => Promise<unknown>;
const workflowCheckpointCode: 'LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED' = 'LOCAL_NATIVE_WORKFLOW_QUALIFICATION_CHECKPOINT_REQUIRED';
const workflowCheckpoint = (check: 'origin' | 'ready' | 'claim') => new Error(`${workflowCheckpointCode} check=${check}`);
/** @internal Post-Ready eligibility accounting only, never another application
 * authority, lease, generation writer, process controller or serialized grant. */
export interface LocalNativeQueryServingLineage { readonly kind: 'native-query-serving-lineage'; }
interface QueryServingLineageRecord { phase: 'open' | 'closed'; current?: LocalNativeCompilerExecutionAuthority; adopting?: LocalNativeCompilerExecutionAuthority; }
const queryServingLineages = new WeakMap<object, QueryServingLineageRecord>();
export function createLocalNativeQueryServingLineage(): LocalNativeQueryServingLineage {
  const token: LocalNativeQueryServingLineage = Object.freeze({ kind: 'native-query-serving-lineage' });
  queryServingLineages.set(token, { phase: 'open' }); return token;
}
/** Deny future query eligibility only. Existing issuer close still joins every
 * accepted writer/read, and is solely responsible for byte/process retirement. */
export function closeLocalNativeQueryServingLineage(value: unknown): void {
  const record = value && typeof value === 'object' ? queryServingLineages.get(value) : undefined;
  if (!record) throw workflowCheckpoint('origin');
  record.phase = 'closed'; delete record.current;
}
const owners = new WeakMap<object, { readonly workloads: NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>; readonly retire: (assertCurrent: () => Promise<void>) => Promise<void>;
  readonly assertSelection?: () => Promise<void>; readonly compileWorkflow?: WorkflowCandidateCompiler; readonly reproveWorkflow?: WorkflowCandidateReproof; readonly assertClaim?: () => Promise<void>; readonly query?: QueryCandidateHooks; readonly queryLineage?: QueryServingLineageRecord; readonly queryReadyCommitted?: boolean }>();
export function registerLocalNativeGenerationRetirement(compiler: LocalNativeCompilerExecutionAuthority,
  retire: (assertCurrent: () => Promise<void>) => Promise<void>, assertSelection?: () => Promise<void>, compileWorkflow?: WorkflowCandidateCompiler, reproveWorkflow?: WorkflowCandidateReproof, query?: QueryCandidateHooks, queryLineage?: LocalNativeQueryServingLineage): void {
  const lineage = queryLineage && queryServingLineages.get(queryLineage);
  if (queryLineage !== undefined && lineage?.phase !== 'open') throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
  if (!compiler.workloads || !Object.isFrozen(compiler) || owners.has(compiler) || typeof retire !== 'function'
    || (assertSelection !== undefined && typeof assertSelection !== 'function')
    || (compileWorkflow !== undefined && (typeof compileWorkflow !== 'function' || !assertSelection))
    || (reproveWorkflow !== undefined && (typeof reproveWorkflow !== 'function' || !compileWorkflow || !assertSelection))
    || (query !== undefined && (!assertSelection || !query || typeof query.prepare !== 'function' || typeof query.reprove !== 'function' || (query.open !== undefined && typeof query.open !== 'function') || (query.select !== undefined && typeof query.select !== 'function')))) throw new Error('LOCAL_APPLICATION_COMPILER_AUTHORITY_INVALID');
  owners.set(compiler, Object.freeze({ workloads: compiler.workloads, retire, ...(lineage ? { queryLineage: lineage } : {}), ...(assertSelection ? { assertSelection } : {}), ...(compileWorkflow ? { compileWorkflow } : {}), ...(reproveWorkflow ? { reproveWorkflow } : {}), ...(query ? { query:Object.freeze({ prepare:query.prepare,reprove:query.reprove,...(query.primeBound?{primeBound:query.primeBound}:{}),...(query.openRoot?{openRoot:query.openRoot}:{}),...(query.open ? {open:query.open} : {}),...(query.select ? {select:query.select} : {}) }) } : {}) }));
}
/** Called only after full apply/readiness and a successful, still-current Ready
 * commit. Recovery of the same root is idempotent. Missing registration is the
 * legacy/default-off path, not permission to retire some other root. */
export async function commitLocalNativeGenerationRetirement(compiler: LocalNativeCompilerExecutionAuthority,
  processes: readonly LocalNativeApplicationProcess[], assertCurrent: () => Promise<void>): Promise<void> {
  const owner = owners.get(compiler); if (!owner) return;
  if (owner.queryLineage && (owner.queryLineage.phase !== 'open'
    || owner.queryLineage.adopting !== undefined || owner.queryReadyCommitted && owner.queryLineage.current !== compiler)) throw workflowCheckpoint('origin');
  const expected = compiler.workloads?.processes;
  if (!expected || processes.length !== expected.length || new Set(processes.map(value => value.nodeId)).size !== expected.length
    || expected.some(declaration => !processes.some(value => value.nodeId === declaration.nodeId
      && value.configurationDigest === declaration.props.configurationDigest && value.healthUrl === declaration.props.healthUrl))) {
    throw new Error('LOCAL_APPLICATION_READINESS_RECEIPT_INVALID');
  }
  await assertCurrent();
  const lineage = owner.queryLineage;
  if (lineage) {
    if (lineage.phase !== 'open' || lineage.adopting !== undefined
      || owner.queryReadyCommitted && lineage.current !== compiler) throw workflowCheckpoint('origin');
    // This function is called AFTER the actual Ready commit. Deny the preceding
    // root before its retirement can await; a failed post-Ready cleanup must
    // never restore stale eligibility. A failed CAS does not call this function.
    delete lineage.current; lineage.adopting = compiler;
  }
  try {
    await owner.retire(assertCurrent);
    // This callback originates at the actual Ready CAS/lease boundary, never a
    // request, compiler frame or the prospective candidate caller. Preserve the
    // first same-root claim fence, including its sticky refusal across re-Ready.
    const registered = owners.get(compiler);
    if (registered) {
      if (registered.queryLineage?.phase === 'closed') throw workflowCheckpoint('claim');
      let assertClaim = registered.assertClaim;
      if (!assertClaim) {
        let failure: Error | undefined;
        assertClaim = async () => {
          if (failure) throw failure;
          try { await assertCurrent(); } catch { failure ??= workflowCheckpoint('claim'); throw failure; }
          if (failure) throw failure;
        };
      }
      owners.set(compiler, Object.freeze({ ...registered, assertClaim, queryReadyCommitted: true }));
      // This is after the actual owning Ready callback has joined. No staged
      // candidate, select() result or caller flag can perform this transition.
      if (registered.queryLineage) registered.queryLineage.current = compiler;
    }
  } finally { if (lineage?.adopting === compiler) delete lineage.adopting; }
}


/** @internal Prepared DEV generations must re-enter their exact issuer's
 * current selection guard. A clone, byte token, missing legacy guard or returned
 * diagnostic cannot acquire it. The expected root must be the exact native
 * baseline root, checked before private/source observers. No clone or equal
 * graph from another issuer can borrow its currentness. This is not claim/Ready
 * or effect authority, and does not prove a workflow engine is idle. */
export async function assertLocalNativeGenerationSelection(compiler: unknown, expectedWorkloads: unknown): Promise<NonNullable<LocalNativeCompilerExecutionAuthority['workloads']>> {
  const owner = compiler && typeof compiler === 'object' ? owners.get(compiler) : undefined;
  if (!owner?.assertSelection || owner.workloads !== expectedWorkloads) throw new Error('LOCAL_NATIVE_QUERY_SELECTION_CHECKPOINT_REQUIRED check=origin');
  await owner.assertSelection(); return owner.workloads;
}


/** @internal Fixed private issuer continuation. Origin and committed Ready are
 * checked before any caller fields/observers; the existing issuer joins claim,
 * selection and compiler work. No source/graph/path callback, process/Ready
 * grant or DEV option is accepted. Claim observations are point checks, not an
 * engine drain/version proof or an interruption of an in-flight compiler. */
export async function compileLocalNativeWorkflowQualificationCandidate(compiler: unknown, expectedWorkloads: unknown, workerId: string) {
  const owner = compiler && typeof compiler === 'object' ? owners.get(compiler) : undefined;
  if (!owner?.compileWorkflow || !owner.assertSelection || owner.workloads !== expectedWorkloads) throw workflowCheckpoint('origin');
  if (!owner.assertClaim) throw workflowCheckpoint('ready');
  return owner.compileWorkflow(workerId,owner.assertClaim);
}


/** @internal Re-enter the fixed issuer before interpreting an opaque candidate.
 * Exact native root and actual committed-Ready fence precede candidate access;
 * the issuer joins full byte/provenance reads with the same close/currentness
 * boundaries as compilation. This does not select or start any process. */
export async function reproveLocalNativeWorkflowQualificationCandidate(compiler: unknown, expectedWorkloads: unknown, candidate: unknown) {
  const owner = compiler && typeof compiler === 'object' ? owners.get(compiler) : undefined;
  if (!owner?.reproveWorkflow || !owner.assertSelection || owner.workloads !== expectedWorkloads) throw workflowCheckpoint('origin');
  if (!owner.assertClaim) throw workflowCheckpoint('ready');
  return owner.reproveWorkflow(candidate,owner.assertClaim);
}


function servingQueryOwner(compiler: unknown, expectedWorkloads: unknown) {
  const owner = compiler && typeof compiler === 'object' ? owners.get(compiler) : undefined;
  if (!owner?.query || !owner.assertSelection || owner.workloads !== expectedWorkloads) throw workflowCheckpoint('origin');
  if (!owner.assertClaim) throw workflowCheckpoint('ready');
  if (owner.queryLineage && (owner.queryLineage.phase !== 'open' || owner.queryLineage.current !== compiler)) throw workflowCheckpoint('origin');
  return { ...owner, query: owner.query, assertClaim: owner.assertClaim, assertSelection: owner.assertSelection };
}
/** Current nominal Ready/root metadata only. The issuer MUST retain its existing
 * lease/source/private-input checks before and after every accepted async use.
 * Persistent compiler cores retain historical claim fences, not this serving
 * position; each generation's facade checks this predicate on entry/return. */
export function assertLocalNativeQueryServingRoot(compiler: unknown, expectedWorkloads: unknown): void {
  servingQueryOwner(compiler, expectedWorkloads);
}
/** @internal Native Ready/root provenance before any candidate access. This is
 * the existing issuer join, never a request-selected compiler or apply grant. */
export function prepareLocalNativeQueryQualificationCandidate(compiler: unknown, expectedWorkloads: unknown, candidate: unknown) {
  let owner: ReturnType<typeof servingQueryOwner>;
  try { owner = servingQueryOwner(compiler, expectedWorkloads); } catch (cause) { return Promise.reject(cause); }
  return owner.query.prepare(candidate,owner.assertClaim);
}
/** @internal Re-enter the exact issuer/claim/storage join for an opaque prepared
 * query root; no compiler execution or Ready/process authority is issued. */
export function reproveLocalNativeQueryQualificationCandidate(compiler: unknown, expectedWorkloads: unknown, candidate: unknown) {
  let owner: ReturnType<typeof servingQueryOwner>;
  try { owner = servingQueryOwner(compiler, expectedWorkloads); } catch (cause) { return Promise.reject(cause); }
  return owner.query.reprove(candidate,owner.assertClaim);
}


/** @internal Exact committed-Ready issuer only. No caller path, executable,
 * graph, provider or credential data. Opens a compiler for one query. */
export function openLocalNativeQueryQualificationCompiler(compiler: unknown, expectedWorkloads: unknown, queryId: string): Promise<LocalNativeQueryCompiler> {
  let owner: ReturnType<typeof servingQueryOwner>;
  try { owner = servingQueryOwner(compiler, expectedWorkloads); if (!owner.query.open) throw workflowCheckpoint('origin'); } catch (cause) { return Promise.reject(cause); }
  if (typeof queryId !== 'string' || !queryId || queryId.length>2048 || /[\r\n\0]/u.test(queryId)) return Promise.reject(workflowCheckpoint('origin'));
  const use = owner.query.open; if (!use) return Promise.reject(workflowCheckpoint('origin'));
  return use.call(owner.query,queryId,owner.assertClaim);
}

/** @internal Re-enter an exact Ready issuer's tracked preparation. The issuer
 * alone projects compiler materialization from the tracked warm build. */
export function selectLocalNativeQueryQualificationCandidate(compiler: unknown, expectedWorkloads: unknown, candidate: unknown): Promise<TrustedLocalNativeSelection> {
  let owner: ReturnType<typeof servingQueryOwner>;
  try { owner = servingQueryOwner(compiler, expectedWorkloads); if (!owner.query.select) throw workflowCheckpoint('origin'); } catch (cause) { return Promise.reject(cause); }
  const use = owner.query.select; if (!use) return Promise.reject(workflowCheckpoint('origin'));
  return use.call(owner.query,candidate,owner.assertClaim);
}

/** @internal Owning Ready root only. No caller chooses query, source, path or
 * private input. This starts the fixed root compiler only when issuer host
 * policy explicitly selected the labelled experimental query-body DEV tier. */
export function openLocalNativeRootQueryCompiler(compiler:unknown,expectedWorkloads:unknown,lease:ApplicationAlchemyBorrowedOperationalLease):Promise<LocalNativeRootQueryCompiler>{
 let owner:ReturnType<typeof servingQueryOwner>;try{owner=servingQueryOwner(compiler,expectedWorkloads);if(!owner.query.openRoot)throw workflowCheckpoint('origin');}catch(cause){return Promise.reject(cause);}
 const use=owner.query.openRoot;if(!use)return Promise.reject(workflowCheckpoint('origin'));return use.call(owner.query,owner.assertClaim,lease);
}
/** @internal Pre-Ready warm root-query initialization for an issued bound root
 * under the live operational claim. Overlaps warm compiler bootstrap with
 * initial application startup. Returns only a retirement handle; never exposes
 * requestNext(), selection, or serving authority before Ready commits. */
export function primeLocalNativeRootQueryCompiler(compiler:unknown,expectedWorkloads:unknown,assertCurrent:()=>Promise<void>):Promise<LocalNativeBoundRootQueryPrime|undefined>{
 const owner=compiler&&typeof compiler==='object'?owners.get(compiler):undefined;
 if(!owner?.query?.primeBound||!owner.assertSelection||owner.workloads!==expectedWorkloads)return Promise.resolve(undefined);
 return owner.query.primeBound(assertCurrent);
}

import type { LocalDevDiscoveryWitnessBound } from '../bundling/artifact-witness-bound.js';
import { createHash } from 'node:crypto';
import ts from 'typescript';
import { isBuiltin } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import {types} from 'node:util';
import { type ArtifactWitnessMiss, ArtifactWitnessSession, type ArtifactWitnessSnapshot, revalidateArtifactFileWitnesses } from '../bundling/artifact-build-witnesses.js';
import type { BuildOptions, BuildResult } from '../bundling/compiler-esbuild-api.js';
import { build, withCompilerBuildPurpose } from '../bundling/observed-esbuild.js';
import {observeCompilationPhase} from './compilation-observation.js';
import {snapshotCompilerDiscoveryBaselines} from './entrypoint-discovery-baselines.js';
import { compilerDiscoveryBuildOptions } from './entrypoint-discovery-build.js';
import { observeLocalDevBodyModuleBaseline, observeLocalDevBodyModuleCurrent } from './local-dev-body-module-currentness.js';
import type { LocalDevExternalImport } from './local-dev-external-footprint.js';
import { isLocalDevBodySourceCandidate, type LocalDevBodySourceCandidate } from './local-dev-body-source-tracker.js';
import type { LocalDevDiscoveryClosureFailureCheck } from './local-dev-query-failure-phases.js';
import { assertColdLocalDevRuntimeFootprintCurrent,isColdLocalDevRuntimeFootprintOwner,type LocalDevRuntimeFootprintOwner } from './local-dev-runtime-footprint.js';
import {localDevCompilerUnitRequestPhase,withLocalDevCompilerUnitProofBoundary} from './local-dev-runtime-footprint-scope.js';

const maximumChecks = 2049, maximumInputs = 16384, maximumOutputBytes = 64 * 1024 * 1024;
const failures = new WeakMap<Error, LocalDevDiscoveryClosureFailureCheck>();
const fail = (check: LocalDevDiscoveryClosureFailureCheck, options?: ErrorOptions) => {
  const cause = new Error(`LOCAL_DEV_DISCOVERY_CLOSURE_CHECKPOINT_REQUIRED check=${check}`, options);
  failures.set(cause, check); return cause;
};
const digest = (source: string | Uint8Array) => `sha256:${createHash('sha256').update(source).digest('hex')}`;
const environment = () => JSON.stringify([process.cwd(), process.env.ARCHIMANCY_WORKSPACE_ROOT]);

/** @internal Compare the current discovery build to the exact retained cold
 * bundle identity. Only issued body candidates can substitute cold source
 * modules. Fresh build witnesses, currentness, and the cold runtime footprint
 * still apply; no discovery output is evaluated or published here.
 * Local warm rule: a later check reuses the last full resolver proof when the
 * witnessed consumed inputs revalidate and every edited module is the exact
 * candidate text with the baseline's dynamic module loads; otherwise both
 * fresh builds run. This closure only exists on the Local development path. */
export function createLocalDevDiscoveryClosure(input: { readonly entrypoint: string; readonly privateRoot: string;
  readonly sourceBundleDigest: string; readonly runtimeFootprint?: LocalDevRuntimeFootprintOwner } & (
  {readonly modulePath:string;readonly baselineSource:string;readonly modules?:never}|
  {readonly modules:readonly Readonly<{modulePath:string;baselineSource:string}>[];readonly modulePath?:never;readonly baselineSource?:never})) {
  const { entrypoint, privateRoot, sourceBundleDigest } = input;
  const modules=input.modules??[{modulePath:input.modulePath,baselineSource:input.baselineSource}];
  const baselines=snapshotCompilerDiscoveryBaselines(modules.map(row=>({path:row.modulePath,source:row.baselineSource})));
  if (!baselines.size||[entrypoint, privateRoot].some(path => typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/u.test(path))
    || !/^sha256:[a-f0-9]{64}$/u.test(sourceBundleDigest)) throw fail('input');
  const baselineDigests=new Map([...baselines].map(([path,row])=>[path,digest(row.source)])),capturedEnvironment=environment();
  const baselineSources=Object.freeze([...baselines.values()]);
  const originalModules = new Map<string, Awaited<ReturnType<typeof observeLocalDevBodyModuleBaseline>>>();
  const baselineLoads = new Map([...baselines].map(([path, row]) => [path, localDevModuleLoads(row.source)]));
  // Body candidates differ from the baseline only inside the edited callback
  // bodies, so the module keeps the baseline's loads exactly when each edited
  // body keeps its own. A non-literal load in either is a doubt.
  const sameModuleLoads = (current: ReadonlyMap<string, LocalDevBodySourceCandidate> | undefined) => {
    if (!current) return true;
    for (const candidate of current.values()) {
      if (candidate.nextSourceDigest === candidate.baselineSourceDigest) continue;
      // A module with any non-literal load is a doubt even outside the body.
      if (baselineLoads.get(candidate.sourceName) === undefined) return false;
      const next = localDevModuleLoads(candidate.callbackSource), before = localDevModuleLoads(candidate.baselineCallbackSource);
      if (next === undefined || before === undefined || next !== before) return false;
    }
    return true;
  };

  const outputPath = join(privateRoot, 'discovery-reproof.mjs');
  let baselineResolverWitness: ArtifactWitnessSnapshot | undefined, baselineMembers: string | undefined;
  // Local warm reuse: the last full resolver proof, reused while every
  // consumed input is unchanged (the witness revalidates) and each edited
  // module keeps the baseline's module loads. Any doubt runs the full builds.
  let provedResolution: { readonly members: string; readonly imports: readonly LocalDevExternalImport[] } | undefined;
  let witnessBound: LocalDevDiscoveryWitnessBound | undefined;
  let witnessFailure: ArtifactWitnessMiss | undefined;
  let lastWitness: ReturnType<ArtifactWitnessSession['observation']> | undefined;
  let state: 'open' | 'closing' | 'closed' = 'open', ready = false, checks = 0, resolverChecks = 0, reusedResolutions = 0;
  let failure: Error | undefined, pending: Promise<void> | undefined, initialization: Promise<void> | undefined, closing: Promise<void> | undefined;
  const checkOpen = () => { if (state !== 'open') throw fail('closed'); if (failure) throw failure; };
  const checkResult = (result: Pick<BuildResult, 'metafile' | 'outputFiles'>) => {
    if (!result.metafile || Object.keys(result.metafile.inputs).length > maximumInputs
      || Object.keys(result.metafile.outputs).length !== 1 || result.outputFiles?.length !== 1) throw fail('output');
    const included=new Set(Object.keys(result.metafile.inputs).map(path=>resolve(path)));
    if([...baselines.keys()].some(path=>!included.has(path)))throw fail('member');
    for (const output of Object.values(result.metafile.outputs)) {
      if (output.imports.some(value => value.external && !isBuiltin(value.path)) && !isColdLocalDevRuntimeFootprintOwner(input.runtimeFootprint,sourceBundleDigest)) throw fail('external');
    }
    const output = result.outputFiles[0];
    if (!output || output.path !== outputPath || output.contents.byteLength > maximumOutputBytes) throw fail('output');
    if (digest(output.contents) !== sourceBundleDigest) throw fail('resolver');
    return digest(JSON.stringify(Object.entries(result.metafile.inputs).sort(([a], [b]) => a.localeCompare(b))));
  };

  const accept = (supplied?: LocalDevBodySourceCandidate|readonly LocalDevBodySourceCandidate[]): Promise<void> => {
    let candidates:ReadonlyMap<string,LocalDevBodySourceCandidate>|undefined;
    try {
      checkOpen(); if (pending) throw fail('busy'); if (checks >= maximumChecks) throw fail('capacity');
      if(supplied!==undefined){
        if(types.isProxy(supplied))throw fail('candidate');
        const rows:unknown[]=[];
        if(Array.isArray(supplied)){
          if(Object.getPrototypeOf(supplied)!==Array.prototype)throw fail('candidate');
          const size=Object.getOwnPropertyDescriptor(supplied,'length')?.value;
          if(typeof size!=='number'||size<1||size>1024||Reflect.ownKeys(supplied).length!==size+1)throw fail('candidate');
          for(let index=0;index<size;index++){const field=Object.getOwnPropertyDescriptor(supplied,String(index));if(!field?.enumerable||!Object.hasOwn(field,'value'))throw fail('candidate');rows.push(field.value);}
        }else rows.push(supplied);
        const current=new Map<string,LocalDevBodySourceCandidate>();if(!ready)throw fail('candidate');
        for(const candidate of rows){
          if(!isLocalDevBodySourceCandidate(candidate)||candidate.baselineSourceDigest!==baselineDigests.get(candidate.sourceName))throw fail('candidate');
          const before=current.get(candidate.sourceName);if(before&&before.nextSourceDigest!==candidate.nextSourceDigest)throw fail('candidate');current.set(candidate.sourceName,candidate);
        }
        if(current.size!==baselines.size)throw fail('candidate');candidates=current;
      }
      checks++;
    } catch (cause) { return Promise.reject(cause); }
    const run = withLocalDevCompilerUnitProofBoundary(async () => {
      if (environment() !== capturedEnvironment) throw fail('environment');
      const previous = baselineResolverWitness;
      const loadsKept = sameModuleLoads(candidates);
      const reuseResolution = Boolean(provedResolution && previous && loadsKept);
      const requestPhase = reuseResolution ? localDevCompilerUnitRequestPhase() : undefined;
      if (previous && requestPhase !== 'after') {
        witnessFailure = await observeCompilationPhase('query-discovery-witness', () => revalidateArtifactFileWitnesses(previous));
        if (witnessFailure) throw fail('witness');
      }
      // On the fresh-build path, bracket the esbuild pair with an opening footprint
      // check before observing sources and a closing check after builds finish. On
      // the reuse fast path no build runs, so the single superset proof below covers
      // the full import table without duplicating resolver spawns and file hashes.
      if (input.runtimeFootprint && !reuseResolution) {
        await assertColdLocalDevRuntimeFootprintCurrent(input.runtimeFootprint, sourceBundleDigest, []);
      }
      const observe = async () => {
        const result:Awaited<ReturnType<typeof observeLocalDevBodyModuleBaseline>>[]=[];
        for (const [path, baselineDigest] of baselineDigests) {
          const candidate = candidates?.get(path);
          if (candidate && candidate.nextSourceDigest !== baselineDigest) {
            result.push(await observeLocalDevBodyModuleCurrent(candidate));
          } else {
            const current = await observeLocalDevBodyModuleBaseline(path, baselineDigest, originalModules.get(path));
            originalModules.set(path, current);
            result.push(current);
          }
        }
        return result;
      };
      let before: Awaited<ReturnType<typeof observe>>;
      try { before = await observe(); } catch (cause) { throw fail('module', { cause }); }
      // Native resolution and the maintained classifiers can retain decisions.
      // Re-running callbacks on the same context is not an independent proof.
      // A fresh canonical build owns new plugin/classifier instances and an
      // esbuild build graph; never execute its output or let it accept externals.
      // Record the reuse decision in the observation (closed names only).
      await observeCompilationPhase(!provedResolution || !previous ? 'query-discovery-reuse-no-prior'
        : loadsKept ? 'query-discovery-reuse-applied' : 'query-discovery-reuse-module-loads', async () => {});
      if (provedResolution && previous && loadsKept) {
        // The witnessed inputs revalidated above; body-only edits that keep the
        // baseline module loads resolve to the same graph and import tables.
        const reused = provedResolution;
        const edited = candidates && [...candidates.values()].some(candidate => candidate.nextSourceDigest !== candidate.baselineSourceDigest);
        if (input.runtimeFootprint) await assertColdLocalDevRuntimeFootprintCurrent(input.runtimeFootprint, sourceBundleDigest,
          reused.imports, edited ? reused.imports : undefined);
        if (baselineMembers !== undefined && reused.members !== baselineMembers) throw fail('resolver');
        let after: Awaited<ReturnType<typeof observe>>;
        try { after = await observe(); } catch (cause) { throw fail('module', { cause }); }
        if(before.some((row,index)=>{const next=after[index];return !next||row.realPath!==next.realPath||row.device!==next.device||row.inode!==next.inode;}))throw fail('module');
        if (environment() !== capturedEnvironment) throw fail('environment');
        if (requestPhase !== 'before') {
          witnessFailure ??= await observeCompilationPhase('query-discovery-witness',()=>revalidateArtifactFileWitnesses(previous));
          if (witnessFailure) throw fail('witness');
        }
        checkOpen(); reusedResolutions++; return;
      }
      const resolverWitness = new ArtifactWitnessSession();
      resolverChecks++;
      const proofOptions: (BuildOptions & {write:false;metafile:true})[] = [{ ...compilerDiscoveryBuildOptions(entrypoint, outputPath, baselineSources, resolverWitness),
        write: false, metafile: true }];
      // When the actual source table exactly matches the cold body modules,
      // the witnessed canonical build already covers both views.
      const editedView = input.runtimeFootprint && candidates
        && [...candidates.values()].some(candidate => candidate.nextSourceDigest !== candidate.baselineSourceDigest);
      if(editedView)proofOptions.push({ ...compilerDiscoveryBuildOptions(entrypoint, outputPath),write:false,metafile:true });
      // At most TWO independent read-only builds, each with fresh plugin state.
      // A synchronous failure becomes a rejected promise; BOTH accepted builds
      // join before any output is consumed or a failure leaves this owner.
      // Existing observed-esbuild queue policy is not bypassed if present.
      // Pair wall time differs from the sum of its overlapping build spans.
      // Observation adds no queue, cache, omitted proof or execution authority.
      const resolverBuilds=()=>observeCompilationPhase('query-discovery-resolver-pair',()=>
        Promise.allSettled(proofOptions.map((options,index)=>Promise.resolve().then(()=>
          observeCompilationPhase(index===0?'query-discovery-baseline-build':'query-discovery-edited-build',()=>
            withCompilerBuildPurpose('source-reproof',()=>build(options)))))));
      // The retained cold digest and the fresh canonical witness already
      // cover the masked baseline. A second rebuild on a long-lived discovery
      // context adds no fresh resolver proof. Keep the warm context in the
      // actual query emitter, where it rebuilds the selected gateway.
      const proofs = await resolverBuilds();
      lastWitness = resolverWitness.observation();
      const baselineProof=proofs[0];if(!baselineProof)throw fail('build');
      if(baselineProof.status==='rejected'){
        if(resolverWitness.capacityExceeded()){
          witnessFailure ??= 'witness-bound';
          if (lastWitness.bound) witnessBound = Object.freeze({ ...lastWitness.bound, origin: 'resolver' });
          throw fail('witness', { cause: baselineProof.reason });
        }
        throw baselineProof.reason;
      }
      const fresh=baselineProof.value;
      let editedImports: readonly LocalDevExternalImport[] | undefined;
      if(editedView){
        const editedProof=proofs[1];if(!editedProof)throw fail('build');
        if(editedProof.status==='rejected')throw editedProof.reason;
        const edited=editedProof.value;
        const original=Object.keys(fresh.metafile?.inputs??{}).sort();
        if(!edited.metafile||JSON.stringify(Object.keys(edited.metafile.inputs).sort())!==JSON.stringify(original))throw fail('member');
        editedImports = Object.values(edited.metafile.outputs).flatMap(row => row.imports);
      }
      const members = checkResult(fresh);
      // Both fresh results have to fit the original external footprint.
      // Validate the two import tables against one opening and final byte
      // check of that same footprint and one fresh Node resolution replay.
      if (input.runtimeFootprint) await assertColdLocalDevRuntimeFootprintCurrent(input.runtimeFootprint, sourceBundleDigest,
        Object.values(fresh.metafile?.outputs ?? {}).flatMap(row => row.imports), editedImports);
      if (baselineMembers !== undefined && members !== baselineMembers) throw fail('resolver');
      const resolverSnapshot = resolverWitness.snapshot();
      witnessFailure ??= await observeCompilationPhase('query-discovery-witness',()=>revalidateArtifactFileWitnesses(resolverSnapshot));
      if (!witnessFailure && baselineResolverWitness && JSON.stringify(resolverSnapshot) !== JSON.stringify(baselineResolverWitness)) witnessFailure = 'resolution-changed';
      if (witnessFailure) {
        if (lastWitness.bound) witnessBound = Object.freeze({ ...lastWitness.bound, origin: 'resolver' });
        throw fail('witness');
      }
      let after: Awaited<ReturnType<typeof observe>>;
      try { after = await observe(); } catch (cause) { throw fail('module', { cause }); }
      if(before.some((row,index)=>{const next=after[index];return !next||row.realPath!==next.realPath||row.device!==next.device||row.inode!==next.inode;}))throw fail('module');
      if (environment() !== capturedEnvironment) throw fail('environment');
      witnessFailure ??= await observeCompilationPhase('query-discovery-witness',()=>revalidateArtifactFileWitnesses(resolverSnapshot));
      if (witnessFailure) throw fail('witness');
      checkOpen(); baselineResolverWitness ??= resolverSnapshot; baselineMembers ??= members; ready = true;
      provedResolution = Object.freeze({ members, imports: Object.freeze(Object.values(fresh.metafile?.outputs ?? {}).flatMap(row => row.imports)) });
    });
    const accepted = run.catch(cause => {
      failure ??= types.isNativeError(cause) && failures.has(cause) ? cause : fail('build', { cause });
      throw failure;
    }).finally(() => { pending = undefined; });
    pending = accepted; return accepted;
  };
  return Object.freeze({
    initialize() { try { checkOpen(); } catch (cause) { return Promise.reject(cause); } initialization ??= accept(); return initialization; },
    assertCurrent(candidate: LocalDevBodySourceCandidate|readonly LocalDevBodySourceCandidate[]) {
      if (!ready) return Promise.reject(failure ?? fail('baseline'));
      return accept(candidate);
    },
    observation() { return Object.freeze({ state, ready, checks, resolverChecks, reusedResolutions, busy: pending !== undefined, checkpointRequired: failure !== undefined, failureCheck: failure ? failures.get(failure) : undefined, maximumChecks, maximumInputs, maximumOutputBytes, ...(lastWitness ? { witness: lastWitness } : {}), ...(witnessFailure ? { witnessFailure } : {}), ...(witnessBound ? { witnessBound } : {}) }); },
    close(): Promise<void> {
      if (closing) return closing; state = 'closing';
      closing = (async () => { await pending?.catch(() => {});
        originalModules.clear(); state = 'closed';
      })();
      return closing;
    },
  });
}

/** @internal The dynamic module loads a module text names (import(),
 * require), as a canonical signature, read from the syntax tree so comments
 * and strings never count. Undefined when a load is not a plain string
 * literal, or the text uses import.meta, createRequire or a bare `require`,
 * which counts as a doubt. */
export function localDevModuleLoads(source: string): string | undefined {
  const file = ts.createSourceFile('module.tsx', source, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const rows: string[] = [];
  let doubt = false;
  const literal = (node: ts.Node | undefined) => node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : undefined;
  const visit = (node: ts.Node): void => {
    if (doubt) return;
    if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || ts.isIdentifier(node.expression) && node.expression.text === 'require')) {
      const target = node.arguments.length === 1 ? literal(node.arguments[0]) : undefined;
      if (target === undefined) { doubt = true; return; }
      rows.push(`${node.expression.kind === ts.SyntaxKind.ImportKeyword ? 'import' : 'require'}:${target}`);
      return;
    }
    if (ts.isMetaProperty(node) && node.keywordToken === ts.SyntaxKind.ImportKeyword) { doubt = true; return; }
    if (ts.isIdentifier(node) && (node.text === 'require' || node.text === 'createRequire')) { doubt = true; return; }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return doubt ? undefined : JSON.stringify(rows.sort());
}

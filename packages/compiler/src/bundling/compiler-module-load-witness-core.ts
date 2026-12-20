import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootFamily,type CompilerModuleRootRefusal} from './compiler-module-root-refusal.js';
import {compilerExecutionUnitContains,compilerExecutionUnitContainsToolchainAsset,compilerExecutionUnitHasUnqualifiedCode,compilerExecutionUnitOwnedToolchainResolveEdge,compilerExecutionUnitUnqualifiedCodeObservation,compilerExecutionUnitSourceMatches,type CompilerExecutionUnitOwner} from './compiler-execution-unit.js';
import type { LoadHookSync, ResolveHookSync } from 'node:module';
import { isBuiltin } from 'node:module';
import { fileURLToPath,pathToFileURL } from 'node:url';
import { extname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { types } from 'node:util';
import type { ArtifactWitnessSession, ArtifactWitnessMiss, ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';

/** Data observation only; deliberately not assignable to a cache witness or
 * an execution/currentness receipt. The nested subset still supports explicit
 * byte revalidation without claiming complete startup/resolution coverage. */
export interface CompilerModuleLoadObservation {
  readonly executionClosureQualified: false;
  readonly unobservedFileTargets: number;
  readonly fileWitnesses: ArtifactWitnessSnapshot;
  readonly diagnostics?: Readonly<{rootRefusal?:CompilerModuleRootRefusal;checks:readonly Readonly<{code:CompilerModuleObservationCheck;count:number}>[];misses:readonly Readonly<{code:ArtifactWitnessMiss;count:number}>[];targets:readonly Readonly<{kind:CompilerModuleTargetClass;loaded:number;unobserved:number}>[]}>;
}

/** Node's deterministic resolution refusals that a fresh metadata-only
 * resolver can repeat. They become negative rows instead of unclosed proofs. */
export const compilerModuleMissingResolutionCodes = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND', 'ERR_PACKAGE_PATH_NOT_EXPORTED'] as const;
/** A recorded negative row's outcome: `[null, 'unresolved', code]`. */
export function compilerModuleMissingResolution(outcome: unknown): string | undefined {
  return Array.isArray(outcome) && outcome.length === 3 && outcome[0] === null && outcome[1] === 'unresolved'
    && compilerModuleMissingResolutionCodes.some(code => code === outcome[2]) ? String(outcome[2]) : undefined;
}
export const compilerModuleObservationChecks=['closed','read','capacity','metadata-capacity','resolve-shape','load-shape','source-budget','source-unavailable','unit-non-module-asset','unit-unlisted-module','format-unsupported','root','root-normalization','root-lexical','root-physical','next-resolve-threw','next-load-threw','no-file-load','resolve-without-load'] as const;
export type CompilerModuleObservationCheck=typeof compilerModuleObservationChecks[number];
export const compilerModuleTargetClasses = ['javascript','json','native','wasm','other'] as const;
export type CompilerModuleTargetClass = typeof compilerModuleTargetClasses[number];
const targetClass=(url:string):CompilerModuleTargetClass=>{try{const suffix=extname(fileURLToPath(url));return ['.js','.mjs','.cjs'].includes(suffix)?'javascript':suffix==='.json'?'json':suffix==='.node'?'native':suffix==='.wasm'?'wasm':'other';}catch{return 'other';}};

const maximumText = 32768, maximumConditions = 64, maximumAttributes = 32, maximumMetadataBytes = 4 * 1024 * 1024;
const sourceFormats = new Set(['module', 'commonjs', 'commonjs-sync', 'json']);
// JSON arrays collapse undefined to null; preserve these distinct loader hints.
const formatHint = (value: unknown) => value === undefined ? ['unspecified'] : value === null ? ['null'] : ['value', value];
const typedArray = Object.getPrototypeOf(Uint8Array.prototype);
const bufferOf = Object.getOwnPropertyDescriptor(typedArray, 'buffer')?.get;
const offsetOf = Object.getOwnPropertyDescriptor(typedArray, 'byteOffset')?.get;
const lengthOf = Object.getOwnPropertyDescriptor(typedArray, 'byteLength')?.get;
function sourceBytes(source: unknown): string | Uint8Array | undefined {
  if (typeof source === 'string') return source;
  if (types.isArrayBuffer(source)) return new Uint8Array(source);
  if (types.isUint8Array(source)) {
    // Use intrinsic view getters; own/subclass accessors are not loader bytes.
    const backing: unknown = bufferOf?.call(source), offset: unknown = offsetOf?.call(source), length: unknown = lengthOf?.call(source);
    if (types.isArrayBuffer(backing) && typeof offset === 'number' && typeof length === 'number') return new Uint8Array(backing, offset, length);
  }
  return;
}
function record(value: unknown, allowed: readonly string[], ownContext = false): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || (!ownContext && ![Object.prototype, null].includes(Object.getPrototypeOf(value)))) return;
  // Node22 supplies ModuleResolveContext/ModuleLoadContext class instances.
  // Only the context's own data descriptors matter: never read its prototype,
  // inherited fields, constructor, getters or serialization methods. Require all
  // context fields as own properties, including optional undefined hints, so
  // Node cannot consume an inherited hint absent from this observation.
  const keys = Reflect.ownKeys(value);
  if (keys.length > allowed.length || (ownContext && keys.length !== allowed.length)) return;
  const copied: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string' || !allowed.includes(key)) return;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return;
    copied[key] = field.value;
  }
  return copied;
}
const text = (value: unknown): value is string => typeof value === 'string' && value.length <= maximumText && !/[\0\r\n]/u.test(value);
function conditions(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || types.isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype) return;
  const length = Object.getOwnPropertyDescriptor(value, 'length')?.value;
  if (!Number.isSafeInteger(length) || length < 0 || length > maximumConditions || Reflect.ownKeys(value).length !== length + 1) return;
  const copied: string[] = [];
  for (let index = 0; index < length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !text(field.value)) return;
    copied.push(field.value);
  }
  return copied;
}
function attributes(value: unknown): readonly (readonly [string, string])[] | undefined {
  if (!value || typeof value !== 'object' || types.isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) return;
  const keys = Reflect.ownKeys(value);
  if (keys.length > maximumAttributes) return;
  const copied: [string, string][] = [];
  for (const key of keys) {
    if (typeof key !== 'string' || !text(key)) return;
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !text(field.value)) return;
    copied.push([key, field.value]);
  }
  return copied.sort(([a], [b]) => a.localeCompare(b));
}
function context(value: unknown, phase: 'resolve' | 'load') {
  const fields = record(value, phase === 'resolve' ? ['conditions', 'importAttributes', 'parentURL'] : ['conditions', 'importAttributes', 'format'], true);
  if (!fields) return;
  const selectedConditions = phase === 'load' && fields.conditions === undefined ? [] : conditions(fields.conditions);
  const selectedAttributes = fields.importAttributes === undefined ? null : attributes(fields.importAttributes);
  if (!selectedConditions || selectedAttributes === undefined || (phase === 'resolve' && fields.parentURL !== undefined && !text(fields.parentURL))
    || (phase === 'load' && fields.format !== undefined && fields.format !== null && !text(fields.format))) return;
  // CommonJS supplies an own undefined attribute hint; never collapse it with
  // an empty map or accept a missing own field/null/malformed attribute value.
  const key = JSON.stringify([selectedConditions, selectedAttributes === null ? ['unspecified'] : ['value', selectedAttributes], phase === 'resolve' ? fields.parentURL : formatHint(fields.format)]);
  return key.length <= maximumText ? key : undefined;
}
function loadContextAfter(value: unknown, returnedSource: unknown) {
  const unchanged = context(value, 'load');
  if (unchanged !== undefined) return { key: unchanged, sourceAdded: false };
  // Node22 defaultLoadSync adds its bytes as an own context.source field. Only
  // that exact returned source may be added: never inspect/serialize its object or
  // permit a pre-existing source hint, accessor, extra key or changed hint.
  const fields = record(value, ['conditions', 'importAttributes', 'format', 'source'], true);
  if (!fields || fields.source !== returnedSource) return;
  const key = context({ conditions: fields.conditions, importAttributes: fields.importAttributes, format: fields.format }, 'load');
  return key === undefined ? undefined : { key, sourceAdded: true };
}
// The fixed Node22 unit does not accept a new loader condition/attribute set.
// App-only observations retain their full conditions and must match cold later.
function knownCompilerUnitContext(encoded:string){
 const [selectedConditions,selectedAttributes]=JSON.parse(encoded);
 if(!Array.isArray(selectedConditions)||selectedConditions.some(value=>!['node','import','require','module-sync','node-addons'].includes(value)))return false;
 return Array.isArray(selectedAttributes)&&(selectedAttributes[0]==='unspecified'||(selectedAttributes[0]==='value'&&Array.isArray(selectedAttributes[1])&&selectedAttributes[1].every((row:unknown)=>Array.isArray(row)&&row.length===2&&row[0]==='type'&&row[1]==='json')));
}
// Skip only direct fully-specified canonical file edges. Bare/extensionless
// lookup outcomes can change through package metadata, so keep/reprove them.
function directUnitEdge(specifier:string,parent:string,target:string){
 if(!specifier.startsWith('./')&&!specifier.startsWith('../')&&!specifier.startsWith('file:')&&!isAbsolute(specifier))return false;
 try{const url=new URL(specifier,parent);return !url.search&&!url.hash&&/\.(?:mjs|cjs|js|json)$/u.test(url.pathname)&&url.href===target;}catch{return false;}
}
function location(value: unknown): { readonly builtin: boolean; readonly path?: string } | undefined {
  if (!text(value)) return;
  if (isBuiltin(value)) return { builtin: true };
  try { const url = new URL(value); if (url.protocol === 'file:') return { builtin: false, path: fileURLToPath(url) }; }
  catch { /* Unknown/virtual loader locations do not become file authority. */ }
  return;
}

/** @internal Observer preparation only. These synchronous hooks never register
 * themselves, choose resolution, replace source, evaluate code or grant reuse.
 * The future isolated compiler must install before its first relevant load and
 * separately prove startup, cached modules, native resolution and side inputs.
 * Raw paths/loader metadata stay in the private bounded witness, not logs/IPC. */
export type CompilerModuleLoadWitnessSession = Pick<ArtifactWitnessSession, 'file' | 'ineligible' | 'resolution' | 'observation' | 'snapshot'>;
export function createCompilerModuleLoadWitnessWithSession(witness: CompilerModuleLoadWitnessSession, allowedRoots?: readonly string[], compilerUnit?:CompilerExecutionUnitOwner,rootFamilies:readonly CompilerModuleRootFamily[]=[]) {
  const inside = (path: string) => !allowedRoots || allowedRoots.some(root => { const local = relative(root, path); return local !== '..' && !local.startsWith('../') && !isAbsolute(local); });
  const loaded = new Set<string>(), unresolved = new Set<string>();
  // References to already bounded loader coordinates stay private. This map
  // tracks only the same bounded unresolved set, never another file read.
  const pendingContexts=new Map<string,Readonly<{specifier:string;parent:unknown;context:string;ambiguous:boolean}>>();
  let firstRootRefusal:CompilerModuleRootRefusal|undefined;
  const misses=new Map<ArtifactWitnessMiss,number>(),checks=new Map<CompilerModuleObservationCheck,number>();
  const check=(code:CompilerModuleObservationCheck)=>{checks.set(code,Math.min(65535,(checks.get(code)??0)+1));};
  const miss=(code:ArtifactWitnessMiss)=>{misses.set(code,Math.min(65535,(misses.get(code)??0)+1));witness.ineligible(code);};
  let state: 'open' | 'closed' = 'open', resolves = 0, loads = 0, fileLoads = 0, metadataBytes = 0;
  const target = (url: string) => {
    if (loaded.has(url) || unresolved.has(url)) return true;
    if (loaded.size + unresolved.size < witness.observation().maximumWitnesses) return true;
    check('capacity');miss('witness-bound'); return false;
  };
  const observe = (use: () => void) => {
    if (state !== 'open') { check('closed');miss('supplier-changed'); return; }
    if (witness.observation().incomplete) return;
    try { use(); } catch { check('read');miss('read-indeterminate'); }
  };
  const resolution = (query: string, outcome: string) => {
    const bytes = Buffer.byteLength(query) + Buffer.byteLength(outcome);
    if (bytes > maximumMetadataBytes - metadataBytes) { check('metadata-capacity');miss('witness-bound'); return false; }
    metadataBytes += bytes; witness.resolution(query, outcome); return true;
  };
  const resolve: ResolveHookSync = (specifier, supplied, nextResolve) => {
    // Always delegate exactly once with the original objects. Observer loss
    // withholds a future proof; it must not change Node's current load outcome.
    let before: string | undefined;
    observe(() => { resolves++; before = context(supplied, 'resolve'); });
    let result: ReturnType<typeof nextResolve>;
    try { result = nextResolve(specifier, supplied); }
    catch (cause) {
      // A deterministic "not found" (an optional dependency probe, a platform
      // package that is absent) is a negative resolution row. The warm owner
      // re-runs Node's metadata-only resolver and requires the same refusal;
      // any other failure still withholds the proof.
      const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
      let recorded = false;
      observe(() => {
        if (typeof code !== 'string' || !compilerModuleMissingResolutionCodes.some(known => known === code) || !text(specifier)
          || before === undefined || before !== context(supplied, 'resolve')) return;
        recorded = resolution(JSON.stringify(['node-resolve', specifier, before]), JSON.stringify([null, 'unresolved', code]));
      });
      if (!recorded) { check('next-resolve-threw');miss('resolution-unclosed'); }
      throw cause;
    }
    observe(() => {
      const fields = record(result, ['url', 'format', 'importAttributes', 'shortCircuit']);
      const selected = fields && location(fields.url);
      const selectedAttributes = fields?.importAttributes === undefined ? null : attributes(fields.importAttributes);
      if (!text(specifier) || before === undefined || before !== context(supplied, 'resolve') || !fields || !selected
        || (fields.format !== undefined && fields.format !== null && !text(fields.format))
        || selectedAttributes === undefined || (fields.shortCircuit !== undefined && typeof fields.shortCircuit !== 'boolean')) {
        check('resolve-shape');miss('resolution-unclosed'); return;
      }
      // Sealed supplier-to-supplier edges are covered by ONE original unit
      // content+namespace digest. App-to-supplier edges still retain conditions.
      const parent=Object.getOwnPropertyDescriptor(supplied,'parentURL')?.value;
      const supplierTarget=typeof fields.url==='string'&&compilerExecutionUnitContains(compilerUnit,fields.url);
      const toolchainLookup=typeof parent==='string'&&compilerExecutionUnitContains(compilerUnit,parent)&&typeof fields.url==='string'&&compilerExecutionUnitContainsToolchainAsset(compilerUnit,fields.url)&&knownCompilerUnitContext(before)&&JSON.parse(before)[0].includes('import')&&!JSON.parse(before)[0].includes('require');
      if((supplierTarget||(typeof parent==='string'&&compilerExecutionUnitContains(compilerUnit,parent)))&&!knownCompilerUnitContext(before)){check('resolve-shape');miss('resolution-unclosed');return;}
      if(compilerUnit&&typeof parent==='string'&&compilerExecutionUnitContains(compilerUnit,parent)&&(selected.builtin||(supplierTarget&&directUnitEdge(specifier,parent,String(fields.url)))||compilerExecutionUnitOwnedToolchainResolveEdge(compilerUnit,parent,specifier,String(fields.url))))return;
      if (!resolution(JSON.stringify(['node-resolve', specifier, before]), JSON.stringify([fields.url, formatHint(fields.format), selectedAttributes, fields.shortCircuit]))) return;
      if (!supplierTarget && !toolchainLookup && !selected.builtin && typeof fields.url === 'string' && !loaded.has(fields.url) && target(fields.url)) {
        unresolved.add(fields.url);const previous=pendingContexts.get(fields.url);
        if(!previous)pendingContexts.set(fields.url,Object.freeze({specifier,parent,context:before,ambiguous:false}));
        else if(previous.specifier!==specifier||previous.context!==before)pendingContexts.set(fields.url,Object.freeze({...previous,ambiguous:true}));
      }
    });
    return result;
  };
  const load: LoadHookSync = (url, supplied, nextLoad) => {
    let before: string | undefined;
    observe(() => { loads++; before = context(supplied, 'load'); });
    let result: ReturnType<typeof nextLoad>;
    try { result = nextLoad(url, supplied); }
    catch (cause) { check('next-load-threw');miss('read-indeterminate'); throw cause; }
    observe(() => {
      const fields = record(result, ['format', 'source', 'shortCircuit', 'responseURL']), selected = location(url);
      const supplierTarget=compilerExecutionUnitContains(compilerUnit,url);
      // A resolve-only native helper must NEVER become an executable module.
      if(compilerExecutionUnitContainsToolchainAsset(compilerUnit,url)){check('format-unsupported');miss('configuration-unclosed');return;}
      if(compilerExecutionUnitHasUnqualifiedCode(compilerUnit,url)){
        check('source-unavailable');
        const observed=compilerExecutionUnitUnqualifiedCodeObservation(compilerUnit,url);
        if(observed)check(observed==='sealed-asset'?'unit-non-module-asset':'unit-unlisted-module');
        miss('configuration-unclosed');return;
      }
      if (!supplierTarget && fields && typeof fields.source === 'string') {
        // A cheap code-unit bound precedes source comparison/UTF-8 sizing.
        // file() separately enforces exact cumulative bytes before I/O/hash.
        const budget = witness.observation();
        if (fields.source.length > budget.maximumReadBytes - budget.observedBytes) { check('source-budget');miss('witness-bound'); return; }
      }
      const after = fields && loadContextAfter(supplied, fields.source);
      if (before === undefined || !after || before !== after.key || !fields || !selected
        || (fields.format !== undefined && fields.format !== null && !text(fields.format))
        || (fields.shortCircuit !== undefined && typeof fields.shortCircuit !== 'boolean')
        || (fields.responseURL !== undefined && fields.responseURL !== url)) { check('load-shape');miss('resolution-unclosed'); return; }
      // Node's defaultLoadSync includes responseURL. An unchanged response URL
      // is metadata only; a redirected result cannot confer file-read authority.
      if(supplierTarget){
        if(!resolution(JSON.stringify(['node-load',url,before]),JSON.stringify([formatHint(fields.format),fields.shortCircuit,formatHint(fields.responseURL),after.sourceAdded])))return;
        if(!knownCompilerUnitContext(before)){check('load-shape');miss('resolution-unclosed');return;}
        if(fields.format!==undefined&&fields.format!==null&&!['module','commonjs','commonjs-sync','json'].includes(String(fields.format))){check('format-unsupported');miss('resolution-unclosed');return;}
        const bytes=sourceBytes(fields.source);
        // Real Node22 ambiguous .js require returns format undefined WITH
        // source bytes. Require those bytes even for a sealed unit; opaque or
        // null source is never promoted by a file-name/membership observation.
        if(bytes===undefined||!compilerExecutionUnitSourceMatches(compilerUnit,url,bytes)){check('source-unavailable');miss('supplier-changed');}
        return;
      }
      if(compilerUnit&&selected.builtin&&fields.format==='builtin')return;
      if (!resolution(JSON.stringify(['node-load', url, before]), JSON.stringify([formatHint(fields.format), fields.shortCircuit, formatHint(fields.responseURL), after.sourceAdded]))) return;
      if (selected.builtin && fields.format === 'builtin') return;
      // No source means Node returned a cached/opaque load, never an empty file.
      // Other view types and SharedArrayBuffer are deliberately unsupported.
      const bytes = sourceBytes(fields.source);
      // Real Node22 ambiguous .js require returns format undefined WITH source
      // bytes (same rule as sealed supplier units above). Require those exact
      // bytes and a require context; opaque or non-.js loads still refuse.
      const loadConditions: unknown = JSON.parse(before)[0];
      const ambiguousRequireJs = selected.path !== undefined && fields.format === undefined && bytes !== undefined
        && extname(selected.path) === '.js'
        && Array.isArray(loadConditions) && loadConditions.includes('require');
      if (!selected.path || (!ambiguousRequireJs && (typeof fields.format !== 'string' || !sourceFormats.has(fields.format)))) { check('format-unsupported');miss('resolution-unclosed'); return; }
      if (bytes === undefined || !target(url)) { check('source-unavailable');miss('resolution-unclosed'); return; }
      // Observation never grants a new file-read root. Node's own load is
      // delegated unchanged; outside-root bytes only withhold the future proof.
      // Keep the exact original short-circuit order and I/O. This closed
      // reason distinguishes containment predicates, never a path/read grant.
      const selectedPath=selected.path;
      let rootFailure:CompilerModuleObservationCheck|undefined;
      if(resolvePath(selectedPath)!==selectedPath)rootFailure='root-normalization';
      else if(!inside(selectedPath))rootFailure='root-lexical';
      else if(!inside(realpathSync(selectedPath)))rootFailure='root-physical';
      if(rootFailure){
        check('root');check(rootFailure);
        try{
          const edge=pendingContexts.get(url),parentLocation=edge&&location(edge.parent);
          const parent=edge?.ambiguous?'ambiguous':typeof edge?.parent==='string'&&compilerExecutionUnitContains(compilerUnit,edge.parent)?'compiler-unit':parentLocation?.builtin?'builtin':parentLocation?.path?(allowedRoots===undefined?'unobserved':inside(parentLocation.path)?'selected-root':'outside'):'unobserved';
          const specifier=!edge?'unobserved':edge.ambiguous?'ambiguous':isBuiltin(edge.specifier)?'builtin':edge.specifier.startsWith('file:')?'file':isAbsolute(edge.specifier)?'absolute':edge.specifier.startsWith('./')||edge.specifier.startsWith('../')?'relative':'bare';
          // Labels refer only to the fixed entry's already selected roots.
          // Counting leading parent segments performs NO realpath or file IO.
          const roots=(rootFamilies.length<=6?rootFamilies:[]).filter(row=>allowedRoots?.includes(row.root)).map(row=>{
            const parts=relative(row.root,selectedPath).split(sep);let up=0;while(parts[up]==='..')up++;return {role:row.role,up:Math.min(128,up)};
          });
          const queryAt=url.indexOf('?'),fragmentAt=url.indexOf('#'),hasQuery=queryAt>=0&&(fragmentAt<0||queryAt<fragmentAt),hasFragment=fragmentAt>=0,suffix=hasQuery?(hasFragment?'query-and-fragment':'query'):(hasFragment?'fragment':'none'),coordinate=pathToFileURL(selectedPath).href;
          // Coordinate membership is diagnostic only: no query/format/byte
          // exemption is granted and the exact original URL still refuses.
          const unitRelation=compilerExecutionUnitContains(compilerUnit,coordinate)?'module-coordinate':compilerExecutionUnitContainsToolchainAsset(compilerUnit,coordinate)?'toolchain-coordinate':compilerExecutionUnitHasUnqualifiedCode(compilerUnit,coordinate)?'unqualified-code-coordinate':'other';
          const refusalFormat = fields.format === 'module' || fields.format === 'json' ? fields.format : 'commonjs';
          firstRootRefusal??=snapshotCompilerModuleRootRefusal({predicate:rootFailure==='root-normalization'?'normalization':rootFailure==='root-lexical'?'lexical':'physical',target:targetClass(url),format:refusalFormat,targetStore:selectedPath.split(sep).includes('node_modules')?'node-modules':'other',suffix,unitRelation,parent,specifier,roots});
        }catch{/* Diagnostic loss never changes the original refusal/delegation. */}
        miss('configuration-unclosed');return;
      }
      witness.file(selected.path, bytes); fileLoads++; loaded.add(url); unresolved.delete(url);pendingContexts.delete(url);
    });
    return result;
  };
  // Node opens a required native addon with dlopen, outside the load hook, so
  // its resolved URL is never "loaded" there. A CommonJS require of an owned
  // `.node` file is witnessed by the addon's own bytes instead (the same file
  // the resolution row names); any other unloaded target stays unobserved.
  const maximumNativeAddonBytes = 16 * 1024 * 1024; // the external footprint's per-file bound
  const witnessRequiredNativeAddons = () => {
    if (state !== 'open') return;
    for (const url of [...unresolved]) {
      observe(() => {
        const edge = pendingContexts.get(url), selected = location(url);
        if (targetClass(url) !== 'native' || !edge || edge.ambiguous || !selected?.path) return;
        const conditions: unknown = JSON.parse(edge.context)[0];
        if (!Array.isArray(conditions) || !conditions.includes('require')) return;
        const selectedPath = selected.path;
        if (resolvePath(selectedPath) !== selectedPath || !inside(selectedPath) || !inside(realpathSync(selectedPath))) return;
        const info = lstatSync(selectedPath);
        if (!info.isFile() || info.size > maximumNativeAddonBytes) return;
        witness.file(selectedPath, readFileSync(selectedPath)); fileLoads++; loaded.add(url); unresolved.delete(url); pendingContexts.delete(url);
      });
    }
  };
  const incomplete = () => fileLoads === 0 || unresolved.size > 0;
  return Object.freeze({
    hooks: Object.freeze({ resolve, load }),
    snapshot(): CompilerModuleLoadObservation {
      witnessRequiredNativeAddons();
      let fileWitnesses = witness.snapshot();
      if (incomplete()) {
        const reasons = new Set<ArtifactWitnessMiss>(fileWitnesses.ineligible); reasons.add('resolution-unclosed');
        fileWitnesses = Object.freeze({ ...fileWitnesses, ineligible: Object.freeze([...reasons].sort()) });
      }
      const counts=new Map(misses);for(const code of fileWitnesses.ineligible)if(!counts.has(code))counts.set(code,1);
      const selectedChecks=new Map(checks);if(fileLoads===0)selectedChecks.set('no-file-load',1);if(unresolved.size)selectedChecks.set('resolve-without-load',Math.min(65535,unresolved.size));
      const diagnostics=Object.freeze({...(firstRootRefusal?{rootRefusal:firstRootRefusal}:{}),checks:Object.freeze([...selectedChecks].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([code,count])=>Object.freeze({code,count}))),misses:Object.freeze([...counts].sort(([a],[b])=>a<b?-1:a>b?1:0).map(([code,count])=>Object.freeze({code,count}))),
        targets:Object.freeze(compilerModuleTargetClasses.map(kind=>Object.freeze({kind,loaded:Math.min(65535,[...loaded].filter(url=>targetClass(url)===kind).length),unobserved:Math.min(65535,[...unresolved].filter(url=>targetClass(url)===kind).length)})))});
      return Object.freeze({ executionClosureQualified: false, unobservedFileTargets: unresolved.size, fileWitnesses, diagnostics });
    },
    observation() { return Object.freeze({ state, resolves, loads, fileLoads, unobservedFileTargets: unresolved.size,
      metadataBytes, maximumMetadataBytes, witness: witness.observation(), incomplete: incomplete() || witness.observation().incomplete, executionClosureQualified: false }); },
    close() { state = 'closed'; },
  });
}

/** Pure data encoding for bounded census/tests. Neither function installs a
 * hook, issues a unit token, reads files, or grants membership/reuse authority. */
export {context as compilerModuleLoadContextKey,directUnitEdge as isDirectCompilerUnitEdgeData};

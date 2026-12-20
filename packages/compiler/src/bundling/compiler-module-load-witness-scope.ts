import type {CompilerModuleRootFamily} from './compiler-module-root-refusal.js';
import {compilerExecutionUnitUnqualifiedCodeObservation,type CompilerExecutionUnitOwner} from './compiler-execution-unit.js';
import { registerHooks } from 'node:module';
import { types } from 'node:util';
import { createCompilerModuleLoadWitnessWithSession } from './compiler-module-load-witness-core.js';
import { createDeferredCompilerModuleLoadSession } from './compiler-module-load-deferred-session.js';

type Witness = ReturnType<typeof createCompilerModuleLoadWitnessWithSession>;
export type CompilerModuleLoadWitnessView = Pick<Witness, 'snapshot' | 'observation'>;
let active = false;
const failure = (check: 'input' | 'busy' | 'install-incomplete' | 'retirement-incomplete' | 'unqualified-unit') =>
  new Error(`COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=${check}`);

/** @internal Isolated-compiler observation owner. The new fixed cold/warm
 * entries are source-wired but await focused selection; ordinary cold discovery
 * does not install it. Node hooks are process-wide; one loaded
 * owner instance accepts one awaited body at a time. This is not a sandbox or
 * complete-startup/side-input proof. A failed install/deregister quarantines this
 * instance until the containing process is retired; never stack another trace.
 * Live registration needs the focused startup/retirement gate before selection. */
export async function withCompilerModuleLoadWitness<T>(use: (view: CompilerModuleLoadWitnessView) => Promise<T>, allowedRoots?: readonly string[],compilerUnit?:CompilerExecutionUnitOwner,rootFamilies:readonly CompilerModuleRootFamily[]=[],
  onRequiredUnitRefusal?:(value:Readonly<{url:string;role:'sealed-asset'|'unlisted'}>)=>void) {
  if (typeof use !== 'function' || types.isProxy(use)) throw failure('input');
  if(onRequiredUnitRefusal!==undefined&&(typeof onRequiredUnitRefusal!=='function'||types.isProxy(onRequiredUnitRefusal)))throw failure('input');
  if (active) throw failure('busy');
  active = true;
  const deferred = createDeferredCompilerModuleLoadSession();
  const witness = createCompilerModuleLoadWitnessWithSession(deferred.session, allowedRoots, compilerUnit,rootFamilies);
  let requiredPolicyOpen=true,requiredFailure:Error|undefined;
  let retire: () => void;
  try {
    // The observer remains passive. Only the fixed required-cold owner selects
    // this separate negative policy: delegate once, record the private operand,
    // then refuse before Node evaluates an already-unqualified supplier module.
    // No raw coordinate enters the public view, snapshot or thrown message.
    const required=onRequiredUnitRefusal;
    const hooks=required?{...witness.hooks,load:(...args:Parameters<typeof witness.hooks.load>)=>{
      const result=witness.hooks.load(...args);
      if(!requiredPolicyOpen)return result;
      if(requiredFailure)throw requiredFailure;
      const role=compilerExecutionUnitUnqualifiedCodeObservation(compilerUnit,args[0]);
      if(role){
        requiredFailure=failure('unqualified-unit');
        try{required(Object.freeze({url:args[0],role}));}catch{/* Diagnostic I/O cannot authorize or suppress the required refusal. */}
        throw requiredFailure;
      }
      return result;
    }}:witness.hooks;
    const registration = registerHooks(hooks), deregister = registration.deregister;
    if (typeof deregister !== 'function') throw failure('install-incomplete');
    // Keep the exact returned instance and method. Later property replacement
    // must not change which hook registration this owner retires.
    retire = () => { Reflect.apply(deregister, registration, []); };
  } catch {
    requiredPolicyOpen=false;
    witness.close();
    // Even a throwing install might have changed process-wide loader state.
    // Without a returned retirement handle, no retry can prove absence.
    throw failure('install-incomplete');
  }
  const view: CompilerModuleLoadWitnessView = Object.freeze({ snapshot: witness.snapshot, observation: witness.observation });
  let result: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cause: unknown };
  try {
    // Only Node builtins/the Node-only observer have loaded before install.
    // Keep the policy's own descriptor reader inside this SAME observation.
    // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
    const { ArtifactWitnessSession } = await import('./artifact-build-witnesses.js');
    deferred.bind(new ArtifactWitnessSession());
    result = { ok: true, value: await use(view) };
  }
  catch (cause) { result = { ok: false, cause }; }
  if(result.ok&&requiredFailure)result={ok:false,cause:requiredFailure};
  requiredPolicyOpen=false;
  witness.close();
  try { retire(); }
  catch {
    const retirement = failure('retirement-incomplete');
    if (!result.ok) throw new AggregateError([result.cause, retirement], retirement.message);
    throw retirement;
  }
  active = false;
  if (!result.ok) throw result.cause;
  return Object.freeze({ value: result.value, snapshot: witness.snapshot(), observation: witness.observation() });
}

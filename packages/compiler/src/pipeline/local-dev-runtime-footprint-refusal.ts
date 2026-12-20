import { types } from 'node:util';
import { type CompilerFailureCause, readCompilerFailureCause } from './compiler-failure-cause.js';
import { type LocalDevQueryProcessFailurePhase, localDevQueryFailurePacket, localDevQueryProcessFailurePhases, localDevQueryProcessVersion, localDevQueryStartupPacket } from './local-dev-query-failure-phases.js';

function own(value:unknown,key:string){
  if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return;
  const field=Object.getOwnPropertyDescriptor(value,key);return field?.enumerable&&Object.hasOwn(field,'value')?field.value:undefined;
}
/** Error/startup data only before the heavy decoder is available. Correlation
 * does not validate the request or grant work. A refusal forwards only its
 * bounded, redacted cause; no exception object or path is forwarded. */
export function localDevRuntimeFootprintDiagnostic(value:unknown,phase:LocalDevQueryProcessFailurePhase,kind:'refused'|'startup',cause?:CompilerFailureCause){
  const nonce=own(value,'nonce'),binding=own(value,'binding');
  if(typeof nonce!=='string'||!/^[a-f0-9]{64}$/u.test(nonce)||typeof binding!=='string'||!/^sha256:[a-f0-9]{64}$/u.test(binding))return;
  return kind==='refused'?localDevQueryFailurePacket({nonce,binding},phase,undefined,cause):localDevQueryStartupPacket({nonce,binding},phase);
}
/** Existing independent boot/wall monitors remain armed. A hung event loop can
 * prevent courtesy delivery; absence is inconclusive and never healthy. */
export async function reportLocalDevRuntimeFootprintDiagnostic(value:unknown,phase:LocalDevQueryProcessFailurePhase,kind:'refused'|'startup',send:(packet:unknown)=>Promise<void>,cause?:CompilerFailureCause){
  const packet=localDevRuntimeFootprintDiagnostic(value,phase,kind,cause);if(!packet)return;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([send(packet),new Promise<void>(resolve=>{timer=setTimeout(resolve,100);})]);}
  catch{/* Diagnostic failure cannot delay existing retirement. */}
  finally{if(timer!==undefined)clearTimeout(timer);}
}

/** Fixed bootstrap Worker notice only. A retiring notice cannot prove a kill,
 * and an imminent notice cannot grant readiness or extend either clock. */
export function isLocalDevRuntimeStartupImminent(value:unknown):boolean {
  if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return false;
  const keys=Reflect.ownKeys(value);if(keys.length!==4||keys.some(key=>typeof key!=='string'||!['kind','stage','reason','index'].includes(key)))return false;
  return own(value,'kind')==='termination-notice'&&own(value,'stage')==='imminent'&&own(value,'reason')==='wall'&&own(value,'index')===0;
}
/** Existing correlated startup channel only; no new descriptor/output file or
 * arbitrary Worker data. A blocked main loop may lose this advisory entirely. */
export async function reportLocalDevRuntimeStartupImminent(value:unknown,notice:unknown,send:(packet:unknown)=>Promise<void>){
  if(isLocalDevRuntimeStartupImminent(notice))await reportLocalDevRuntimeFootprintDiagnostic(value,'footprint-boot-wall-imminent','startup',send);
}

/** Same closed courtesy packet for the cold parent. Correlation grants no work,
 * result, health or deadline extension; malformed packets remain protocol errors. */
export function readLocalRuntimeCompilerStartupDiagnostic(value:unknown,request:Readonly<{nonce:string;binding:string}>){
  if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return;
  const keys=Reflect.ownKeys(value),named=keys.includes('cause');
  if(keys.length!==(named?6:5)||keys.some(key=>typeof key!=='string'||!['apiVersion','kind','nonce','binding','phase','cause'].includes(key)))return;
  const apiVersion=own(value,'apiVersion'),kind=own(value,'kind'),nonce=own(value,'nonce'),binding=own(value,'binding'),phase=own(value,'phase');
  if(apiVersion!==localDevQueryProcessVersion||(kind!=='startup'&&kind!=='refused')||nonce!==request.nonce||binding!==request.binding)return;
  const selected=localDevQueryProcessFailurePhases.find(candidate=>candidate===phase);if(!selected)return;
  // Only a refusal names a cause, and only an already redacted, bounded one.
  const cause=named?readCompilerFailureCause(own(value,'cause')):undefined;if(named&&(kind!=='refused'||!cause))return;
  return kind==='startup'?localDevQueryStartupPacket(request,selected):localDevQueryFailurePacket(request,selected,undefined,cause);
}

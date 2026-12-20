import { types } from 'node:util';

/** Closed diagnostic DATA only. No coordinate, byte, read or execution grant. */
export type CompilerModuleRootRole='compiler'|'dependencies'|'source'|'workspace-dependencies'|'source-dependencies'|'discovery';
export const compilerModuleRootRoles=Object.freeze<CompilerModuleRootRole[]>(['compiler','dependencies','source','workspace-dependencies','source-dependencies','discovery']);
/** Private fixed-entry metadata; these coordinates NEVER add an allowed root. */
export interface CompilerModuleRootFamily {readonly role:CompilerModuleRootRole;readonly root:string;}
export interface CompilerModuleRootRefusal {
 readonly predicate:'normalization'|'lexical'|'physical';
 readonly target:'javascript'|'json'|'native'|'wasm'|'other';
 readonly format:'module'|'commonjs'|'json';
 readonly targetStore:'node-modules'|'other';
 readonly suffix:'none'|'query'|'fragment'|'query-and-fragment';
 readonly unitRelation:'module-coordinate'|'toolchain-coordinate'|'unqualified-code-coordinate'|'other';
 readonly parent:'compiler-unit'|'selected-root'|'outside'|'builtin'|'unobserved'|'ambiguous';
 readonly specifier:'relative'|'file'|'absolute'|'bare'|'builtin'|'unobserved'|'ambiguous';
 readonly roots:readonly Readonly<{role:CompilerModuleRootRole;up:number}>[];
}
const invalid=():never=>{throw new Error('COMPILER_MODULE_ROOT_REFUSAL_INVALID');};
function fields(value:unknown,names:readonly string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return invalid();
 const keys=Reflect.ownKeys(value);if(keys.length!==names.length||keys.some(key=>typeof key!=='string'||!names.includes(key)))return invalid();
 const result:Record<string,unknown>=Object.create(null);
 for(const name of names){const d=Object.getOwnPropertyDescriptor(value,name);if(!d?.enumerable||!Object.hasOwn(d,'value'))return invalid();result[name]=d.value;}
 return result;
}
function choice<T extends string>(value:unknown,values:readonly T[]):T {const selected=values.find(v=>v===value);return selected??invalid();}
export function snapshotCompilerModuleRootRefusal(value:unknown):CompilerModuleRootRefusal{
 const row=fields(value,['predicate','target','format','targetStore','suffix','unitRelation','parent','specifier','roots']);
 const targetStore=choice<CompilerModuleRootRefusal['targetStore']>(row.targetStore,['node-modules','other']);
 const suffix=choice<CompilerModuleRootRefusal['suffix']>(row.suffix,['none','query','fragment','query-and-fragment']),unitRelation=choice<CompilerModuleRootRefusal['unitRelation']>(row.unitRelation,['module-coordinate','toolchain-coordinate','unqualified-code-coordinate','other']);
 const predicate=choice<CompilerModuleRootRefusal['predicate']>(row.predicate,['normalization','lexical','physical']),target=choice<CompilerModuleRootRefusal['target']>(row.target,['javascript','json','native','wasm','other']),format=choice<CompilerModuleRootRefusal['format']>(row.format,['module','commonjs','json']),parent=choice<CompilerModuleRootRefusal['parent']>(row.parent,['compiler-unit','selected-root','outside','builtin','unobserved','ambiguous']),specifier=choice<CompilerModuleRootRefusal['specifier']>(row.specifier,['relative','file','absolute','bare','builtin','unobserved','ambiguous']);
 if(!Array.isArray(row.roots)||types.isProxy(row.roots)||row.roots.length>compilerModuleRootRoles.length||Reflect.ownKeys(row.roots).length!==row.roots.length+1)return invalid();
 const seen=new Set<string>(),roots=[];
 for(let i=0;i<row.roots.length;i++){
  const d=Object.getOwnPropertyDescriptor(row.roots,String(i));if(!d?.enumerable||!Object.hasOwn(d,'value'))return invalid();
  const item=fields(d.value,['role','up']),role=compilerModuleRootRoles.find(v=>v===item.role);
  if(!role||seen.has(role)||typeof item.up!=='number'||!Number.isSafeInteger(item.up)||item.up<0||item.up>128)return invalid();
  seen.add(role);roots.push(Object.freeze({role,up:item.up}));
 }
 return Object.freeze({predicate,target,format,targetStore,suffix,unitRelation,parent,specifier,roots:Object.freeze(roots)});
}

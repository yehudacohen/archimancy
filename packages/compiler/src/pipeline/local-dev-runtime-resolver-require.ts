import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
/** Metadata resolution only; never require/import the target. The caller must
 * independently prove this is an ACTUALLY observed cold require row that the
 * shared edge rule admits (unit to unit, or owned parent to owned target).
 * A filename cannot issue a format/load witness; actual warm load rows still
 * must match cold, and unit bytes/Node tuple bracket this resolver. */
export function compareCapturedUnitRequire(query:readonly unknown[],outcome:unknown):boolean{
 try{
  if(query.length!==3||query[0]!=='node-resolve'||typeof query[1]!=='string'||typeof query[2]!=='string')return false;
  const context=JSON.parse(query[2]);if(!Array.isArray(context)||context.length!==3||!Array.isArray(context[0])||!context[0].includes('require')||context[0].some((v:unknown)=>!['node','require','module-sync','node-addons'].includes(String(v)))||typeof context[2]!=='string'||!context[2].startsWith('file:')||!['["unspecified"]','["value",[]]'].includes(JSON.stringify(context[1])))return false;
  if(!Array.isArray(outcome)||outcome.length!==4||typeof outcome[0]!=='string'||!outcome[0].startsWith('file:')||(outcome[3]!==undefined&&outcome[3]!==null&&outcome[3]!==false))return false;
  const resolved=createRequire(context[2]).resolve(query[1]);return isAbsolute(resolved)&&pathToFileURL(resolved).href===outcome[0];
 }catch{return false;}
}

/** A recorded negative row: Node's fresh resolver must refuse the same way
 * again (an optional dependency is still absent). Never loads anything. */
export function compareCapturedMissingResolution(query:readonly unknown[],code:string,parent:string,resolveImport:(specifier:string,parent:string)=>unknown):boolean{
 try{
  if(query.length!==3||query[0]!=='node-resolve'||typeof query[1]!=='string'||typeof query[2]!=='string'||!parent.startsWith('file:'))return false;
  const context=JSON.parse(query[2]);if(!Array.isArray(context)||!Array.isArray(context[0]))return false;
  try{if(context[0].includes('require'))createRequire(parent).resolve(query[1]);else resolveImport(query[1],parent);}
  catch(cause){return cause instanceof Error&&Object.getOwnPropertyDescriptor(cause,'code')?.value===code;}
  return false;
 }catch{return false;}
}

// Pure bounded diagnostic DATA, not a failure or authority proof.
import {types} from 'node:util';
const phases=new Set(['before-names','open-names','identity-names','command-names','identity-after-names','after-names','before-verbose','open-verbose','identity-verbose','command-verbose','identity-after-verbose','after-verbose','before-metadata','open-metadata','identity-metadata','command-metadata','identity-after-metadata','after-metadata','listings']);
const portableChecks=new Set(['guard','metadata','provenance','archive','timeout','root','layout','capacity','changed']);
const tarChecks=new Set(['input','member','deadline','guard','channel','spawn','child']);
const tarPhases=new Set(['operation','before-journal','after-guard-before-attempt','collection']);
function data(value,keys){
 if(!value||typeof value!=='object'||types.isProxy(value)||![Object.prototype,null].includes(Object.getPrototypeOf(value))||Reflect.ownKeys(value).length!==keys.length)return;
 const out=Object.create(null);for(const key of keys){const d=Object.getOwnPropertyDescriptor(value,key);if(!d?.enumerable||!Object.hasOwn(d,'value'))return;out[key]=d.value;}return out;
}
export function projectPortableArchiveFailure(value){
 const unknown=()=>Object.freeze({schema:'compiler-portable-archive-failure/v1',phase:'unavailable',deadlineExpired:null,origin:'unavailable',portableCheck:null,tarFailure:null,diagnosticOnly:true,classificationAuthoritative:false});
 const row=data(value,['phase','deadlineExpired','portableCheck','tarFailure']);
 if(!row||!phases.has(row.phase)||typeof row.deadlineExpired!=='boolean'||!(row.portableCheck===null||portableChecks.has(row.portableCheck)))return unknown();
 let tarFailure=null;
 if(row.tarFailure!==null){
  const tar=data(row.tarFailure,['schema','check','phase','diagnosticOnly','classificationAuthoritative']);
  if(!tar||tar.schema!=='fixed-tar-courier-failure/v1'||!tarChecks.has(tar.check)||!tarPhases.has(tar.phase)||tar.diagnosticOnly!==true||tar.classificationAuthoritative!==false)return unknown();
  tarFailure=Object.freeze({...tar});
 }
 if(row.portableCheck!==null&&tarFailure!==null)return unknown();
 return Object.freeze({schema:'compiler-portable-archive-failure/v1',phase:row.phase,deadlineExpired:row.deadlineExpired,origin:row.portableCheck!==null?'portable':tarFailure!==null?'tar':'unavailable',portableCheck:row.portableCheck,tarFailure,diagnosticOnly:true,classificationAuthoritative:false});
}

import{AsyncLocalStorage}from'node:async_hooks';
import type{ApplicationGraph}from'@archimancy/core';

interface Proof{readonly graph:ApplicationGraph;readonly queryNodeId:string;readonly assertCurrent:()=>void;}
const proofs=new WeakMap<object,Proof>(),active=new AsyncLocalStorage<{proof:Proof;open:boolean}>();
/** @internal Registration by the maintained cold table after complete source
 * preparation only. This process-local token never crosses IPC or grants any
 * application/credential/Ready authority. It is not a public authoring seam. */
export function registerLocalDevQueryRootEmission(proof:Proof):object{const token=Object.freeze({});proofs.set(token,Object.freeze({...proof}));return token;}
/** @internal The cold table wraps this INSIDE its descriptor-checked complete
 * body scope. Legacy single-query body scopes never enter this corridor. */
export async function withLocalDevQueryRootEmission<T>(token:object,use:()=>Promise<T>):Promise<T>{
 const proof=proofs.get(token);if(!proof||active.getStore())throw new Error('LOCAL_DEV_QUERY_ROOT_BODY_TABLE_CHECKPOINT_REQUIRED check=candidate');
 proof.assertCurrent();const scope={proof,open:true};
 try{return await active.run(scope,async()=>{const result=await use();proof.assertCurrent();return result;});}
 finally{scope.open=false;}
}
/** Selection check only; byte/closure/currentness and actual Ready remain the
 * owning producer's obligations. No cached filesystem or authority decision. */
export function isLocalDevQueryRootEmission(graph:ApplicationGraph,queryNodeId:string):boolean{
 const scope=active.getStore();if(!scope?.open||scope.proof.graph!==graph||scope.proof.queryNodeId!==queryNodeId)return false;
 scope.proof.assertCurrent();return true;
}

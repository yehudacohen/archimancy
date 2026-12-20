// Own cold graph/capture metadata, syntax parsing and real descriptor reads.
// No loader, compiler child, application, API Ready or process effect selected.
import{createHash}from'node:crypto';
import{writeFile}from'node:fs/promises';
import{expect,it}from'vitest';
import{createLocalDevQueryRootBodyTable}from'../src/pipeline/local-dev-query-root-body-table.js';
import{localDevQueryBodySource}from'../src/pipeline/local-dev-query-body.js';
import{localDevQueryBodyFixture as fixture}from'./fixtures/local-dev-query-body.js';
import{createLocalDevReactiveBuildOwner,assertLocalDevReactiveQueryEmission}from'../src/bundling/local-dev-reactive-build-owner.js';
import{isLocalDevQueryRootEmission}from'../src/pipeline/local-dev-query-root-emission.js';
import{withPreparedLocalDevQueryBodies}from'../src/pipeline/local-dev-query-body.js';
const row=(index:number,source:string)=>({index,source,sourceDigest:'sha256:'+createHash('sha256').update(source).digest('hex')});
async function setup(){const f=await fixture({captureSibling:true});const sibling=f.siblingCapture;if(!sibling){await f.close();throw Error('NEUTRAL_CAPTURE');}const input={graph:f.graph,modules:[{modulePath:f.file,baselineSource:f.source},{modulePath:sibling.file,baselineSource:sibling.source}]};const table=createLocalDevQueryRootBodyTable(input);return{f,sibling,input,table};}
it('independently reconstructs all current bodies from the cold table across A then B and restoration',async()=>{const{f,sibling,table}=await setup();try{
 const a=f.source.replace('input.value + 1','input.value + 22'),b=sibling.source.replace('ok: true','ok: false');await writeFile(f.file,a);await writeFile(sibling.file,b);
 const second=table.prepare([row(0,a),row(1,b)],f.other.id);expect(table.preparedBodies(second)).toHaveLength(2);
 await table.withBodyScope(second,async()=>{expect(localDevQueryBodySource(f.graph,f.node,f.callback,undefined,f.gateway.id).source).toContain('input.value + 22');expect(localDevQueryBodySource(f.graph,f.other,f.other.handlerSource,f.other.handlerDependencies,f.gateway.id).source).toContain('ok: false');});
 await writeFile(f.file,f.source);const restored=table.prepare([row(0,f.source),row(1,b)],f.node.id);
 await table.withBodyScope(restored,async()=>{expect(localDevQueryBodySource(f.graph,f.node,f.callback,undefined,f.gateway.id).source).toBe(f.callback);expect(localDevQueryBodySource(f.graph,f.other,f.other.handlerSource,f.other.handlerDependencies,f.gateway.id).source).toContain('ok: false');});
}finally{table.close();await f.close();}});
it('rejects unknown query, changed structural text, extra or reordered modules and dishonest bytes',async()=>{const{f,sibling,table}=await setup();try{const sources=[row(0,f.source),row(1,sibling.source)];expect(()=>table.prepare(sources,'never-captured')).toThrow('check=capture');expect(()=>table.prepare([row(0,f.source+'\nexport const outside=1;'),sources[1]],f.node.id)).toThrow('check=source');expect(()=>table.prepare([...sources,row(2,'')],f.node.id)).toThrow('check=source');expect(()=>table.prepare([...sources].reverse(),f.node.id)).toThrow('check=source');expect(()=>table.prepare([{...sources[0],sourceDigest:'sha256:'+'0'.repeat(64)},sources[1]],f.node.id)).toThrow('check=source');}finally{table.close();await f.close();}});
it('refuses cloned and foreign preparations while independent instances derive the same fixed membership',async()=>{const{f,sibling,input,table}=await setup();const child=createLocalDevQueryRootBodyTable(input);try{const sources=[row(0,f.source),row(1,sibling.source)],token=table.prepare(sources,f.node.id),own=child.prepare(sources,f.node.id);expect(own).toEqual(token);expect(()=>child.selectedBody(token)).toThrow('check=candidate');expect(()=>table.sources({...token})).toThrow('check=candidate');}finally{table.close();child.close();await f.close();}});
it('refuses a stale unchanged module descriptor before emitter work',async()=>{const{f,sibling,table}=await setup();try{const token=table.prepare([row(0,f.source.replace('input.value + 1','input.value + 2')),row(1,sibling.source)],f.node.id);await writeFile(sibling.file,sibling.source+'\n');let invoked=false;await expect(table.withBodyScope(token,async()=>{invoked=true;})).rejects.toThrow('check=file-digest');expect(invoked).toBe(false);}finally{table.close();await f.close();}});
it('requires only the changed writer and keeps both source witnesses',async()=>{
 const{f,sibling,table}=await setup();
 try{
  const token=table.prepare([row(0,f.source.replace('input.value + 1','input.value + 2')),row(1,sibling.source)],f.node.id);
  expect(table.preparedBodies(token).map(body=>body.queryNodeId)).toEqual([f.node.id]);
  expect(table.sourceBodies(token)).toHaveLength(2);
  await expect(table.withBodyScope(token,async()=>{})).rejects.toThrow('check=not-emitted');
  await expect(table.withBodyScope(token,async()=>{
   return localDevQueryBodySource(f.graph,f.node,f.callback,undefined,f.gateway.id).source;
  })).resolves.toContain('input.value + 2');
 }finally{table.close();await f.close();}
});
it('rejects graph changes and invalidates its nominal preparations on metadata close',async()=>{const{f,sibling,table}=await setup();try{const sources=[row(0,f.source),row(1,sibling.source)],token=table.prepare(sources,f.node.id);Object.assign(f.node,{name:f.node.name+'-changed'});expect(()=>table.selectedBody(token)).toThrow('check=generation');table.close();expect(()=>table.prepare(sources,f.node.id)).toThrow('check=closed');expect(()=>table.sources(token)).toThrow('check=closed');expect(table.observation().eligibleQueries).toBe(2);}finally{table.close();await f.close();}});
it('permits target switching only within the complete nominal root scope and keeps legacy scopes bound',async()=>{const{f,sibling,table}=await setup();const root=createLocalDevReactiveBuildOwner({graph:f.graph,applicationEntrypoint:f.file}),legacy=createLocalDevReactiveBuildOwner({graph:f.graph,applicationEntrypoint:f.file});try{
 const a=f.source.replace('input.value + 1','input.value + 2');await writeFile(f.file,a);const sources=[row(0,a),row(1,sibling.source)],first=table.prepare(sources,f.node.id),second=table.prepare(sources,f.other.id);
 const write=()=>{localDevQueryBodySource(f.graph,f.node,f.callback,undefined,f.gateway.id);localDevQueryBodySource(f.graph,f.other,f.other.handlerSource,f.other.handlerDependencies,f.gateway.id);};
 expect(isLocalDevQueryRootEmission(f.graph,f.node.id)).toBe(false);
 for(const token of[first,second])await root.run(()=>table.withBodyScope(token,async()=>{expect(isLocalDevQueryRootEmission(f.graph,token.queryNodeId)).toBe(true);assertLocalDevReactiveQueryEmission(f.graph,token.queryNodeId);write();}));
 expect(isLocalDevQueryRootEmission(f.graph,f.other.id)).toBe(false);expect(root.observation().builds).toBe(0);
 await legacy.run(()=>withPreparedLocalDevQueryBodies(table.preparedBodies(first),table.selectedBody(first),async()=>{assertLocalDevReactiveQueryEmission(f.graph,f.node.id);write();}));
 await expect(legacy.run(()=>withPreparedLocalDevQueryBodies(table.preparedBodies(second),table.selectedBody(second),async()=>{assertLocalDevReactiveQueryEmission(f.graph,f.other.id);write();}))).rejects.toThrow('check=body-target');
}finally{await root.close();await legacy.close();table.close();await f.close();}});

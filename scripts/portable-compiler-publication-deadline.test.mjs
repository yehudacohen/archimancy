import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const publication=await readFile(new URL('./portable-compiler-unit-publication.mjs',import.meta.url),'utf8');
const reader=await readFile(new URL('./mixed-portable-archive-reader.mjs',import.meta.url),'utf8');
const bootstrap=await readFile(new URL('./compiler-checkpoint-bootstrap-publication.mjs',import.meta.url),'utf8');
const tar=await readFile(new URL('./fixed-tar-courier.mjs',import.meta.url),'utf8');
// Evaluate the actual source guard expression with a neutral monotonic clock.
// No producer/module import, archive, SDK, native child or emitted code runs.
function guardFor(source,budget,clock,beforeCommand){
 const expression=source.match(/const guard=async\(\)=>\{if\(performance\.now\(\)>=until\)[^\n]+?;\};/u)?.[0];
 assert.ok(expression,'actual before/after guard expression must remain visible');
 const fail=check=>Error('NEUTRAL_PUBLICATION_'+check);
 return new Function('performance','beforeCommand','fail','until',expression+'return guard;')({now:()=>clock.now},beforeCommand,fail,clock.now+budget);
}
test('cold publication allows work after ninety seconds and refuses its exact fixed boundary',async()=>{
 assert.match(publication,/until=performance\.now\(\)\+480000/u);
 const clock={now:0};let calls=0;const guard=guardFor(publication,480000,clock,async()=>{calls++;});
 clock.now=95000;await guard();assert.equal(calls,1);
 clock.now=479999;await guard();assert.equal(calls,2);
 clock.now=480000;await assert.rejects(guard(),/NEUTRAL_PUBLICATION_timeout/u);assert.equal(calls,2);
});
test('guard refuses after an awaited proof crosses the deadline',async()=>{
 const clock={now:0};const guard=guardFor(publication,480000,clock,async()=>{clock.now=480001;});
 await assert.rejects(guard(),/NEUTRAL_PUBLICATION_timeout/u);
});
test('same absolute publication deadline remains through final compiler verification',async()=>{
 assert.match(publication,/mixedPending\.set\(result,\{[^\n]*\bguard,[^\n]*\buntil,/u);
 const finish=publication.slice(publication.indexOf('export async function finishMixedPortablePublication'));
 assert.match(finish,/state\.guard/u);assert.match(finish,/state\.until/u);
 const clock={now:0};let calls=0;const guard=guardFor(publication,480000,clock,async()=>{calls++;});
 clock.now=130000;await guard();clock.now=479000;await guard();
 clock.now=480001;await assert.rejects(guard(),/NEUTRAL_PUBLICATION_timeout/u);assert.equal(calls,2);
});
test('member proof is finite and individual bootstrap/tar bounds remain independent',async()=>{
 assert.match(reader,/until=performance\.now\(\)\+480000/u);
 const clock={now:0};let calls=0;const guard=guardFor(reader,480000,clock,async()=>{calls++;});
 clock.now=479999;await guard();clock.now=480000;await assert.rejects(guard(),/NEUTRAL_PUBLICATION_timeout/u);assert.equal(calls,1);
 assert.match(bootstrap,/until=started\+90000/u);
 const expression=tar.match(/Math\.min\(5000,deadline-performance\.now\(\)\)/u)?.[0];assert.ok(expression);
 const remaining=new Function('deadline','performance','return '+expression+';');
 assert.equal(remaining(480000,{now:()=>0}),5000);
 assert.equal(remaining(480000,{now:()=>479500}),500);
 assert.equal(remaining(480000,{now:()=>480000}),0);
});

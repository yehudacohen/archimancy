import { expect,it } from 'vitest';
import { ArtifactWitnessSession,revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { ArtifactResolutionFrameStore,decodeArtifactResolutionFrame,resolutionFrameFormat,validArtifactResolutionFrames,copyArtifactResolutionEncoding } from '../src/bundling/artifact-resolution-frame-codec.js';
import { ArtifactBuildByteCache,completeArtifactWitness,createMemoryArtifactByteCacheStore } from '../src/bundling/artifact-build-cache.js';
const decoded = (store:ArtifactResolutionFrameStore) => { const snapshot=store.snapshot();return snapshot.rows.map(row => decodeArtifactResolutionFrame(row,snapshot.encoding)); };
const words=['ordinary','shared/neutral/path/with/a/long/name','🦊','\\"quoted\\"','\u0000\u0001','\ud800','\udfff','\\\\\\','\n\t\r','é漢字'];
let seed=7321;
function next() { seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed; }
function noise(length:number) { return Array.from({length},() => String.fromCharCode(33+next()%89)).join(''); }
it('roundtrips 512 differential raw text/escaping/Unicode vectors without normalizing a code unit',() => {
  for(let index=0;index<512;index++) {
    const query=JSON.stringify(['v',words[next()%words.length],noise(40),index]);
    const outcome=index%2 ? JSON.stringify({path:words[next()%words.length],raw:noise(31)}) : words[next()%words.length] ?? '';
    const store=new ArtifactResolutionFrameStore();expect(store.record(query,'participant',outcome).kind).toBe('stored');
    expect(decoded(store)).toEqual([{query,parts:[['participant',outcome]]}]);expect(validArtifactResolutionFrames(store.snapshot().rows,store.snapshot().encoding)).toBe(true);
  }
});
it('preserves malformed/non-JSON raw strings, escaped quotes and trailing incomplete lexemes',() => {
  for(const query of ['x "long shared quoted lexeme" y','"unterminated','"escape\\" then continuation" tail','\\"not JSON"','']) {
    const store=new ArtifactResolutionFrameStore();store.record(query,'part',query);expect(decoded(store)).toEqual([{query,parts:[['part',query]]}]);
  }
});
it('canonicalizes dictionary IDs, row and participant order across independent completion schedules',() => {
  const capture=(reverse:boolean) => {const store=new ArtifactResolutionFrameStore();const events=[['q"first sufficiently long lexeme"','0:first','"one sufficiently long output"'],['q"second sufficiently long lexeme"','1:second','"second sufficiently long output"'],['q"first sufficiently long lexeme"','2:last','plain']];for(const event of reverse?events.reverse():events)store.record(event[0]??'',event[1]??'',event[2]??'');return store.snapshot();};
  expect(capture(false)).toEqual(capture(true));
});
it('retains exact first observations; unchanged repetitions spend zero bytes and changed repetitions cannot rewrite',() => {
  const store=new ArtifactResolutionFrameStore();store.record('query','part','original');const before=store.snapshot(),cost=store.observation();
  for(let index=0;index<100;index++)expect(store.record('query','part','original').kind).toBe('unchanged');
  expect(store.observation()).toEqual(cost);expect(store.record('query','part','changed').kind).toBe('changed');expect(store.snapshot()).toEqual(before);
});
it('charges new dictionary words and leaves both dictionary and frame untouched on refused growth',() => {
  const store=new ArtifactResolutionFrameStore();store.record('query','first','"first long dictionary word"');const first=store.observation();store.record('query','second','"second long dictionary word"');expect(store.observation().metadataBytes).toBeGreaterThan(first.metadataBytes);
  const payload = 'x'.repeat(10000);
  for(let index=0;index<2000;index++) {const cost=store.observation();const before=cost.metadataBytes > 16 * 1024 * 1024 - 20000 ? store.snapshot() : undefined;const value=store.record('unique-'+index,'part',payload);if(value.kind==='bound'){expect(value.bound.limit).toBe('resolution-frame-metadata-bytes');expect(value.bound.maximum).toBe(16 * 1024 * 1024);expect(cost.metadataBytes).toBeGreaterThan(4 * 1024 * 1024);if(before)expect(store.snapshot()).toEqual(before);expect(store.observation()).toEqual(cost);return;}}
  throw Error('NEUTRAL_BOUND_NOT_REACHED');
});
it('retains a finite explicit dictionary bound without mutating the refused row',() => {
  const store=new ArtifactResolutionFrameStore();
  for(let index=0;index<65536;index++)expect(store.record('query-'+Math.floor(index/16),'p'+index.toString(36),'').kind).toBe('stored');
  const before=store.observation();const result=store.record('extra','one-more','');expect(result).toMatchObject({kind:'bound',bound:{limit:'resolution-frame-dictionary-count',maximum:65536}});expect(store.observation()).toEqual(before);
});
it('keeps per-frame cell/raw query/outcome/logical frame bounds unchanged',() => {
  const store=new ArtifactResolutionFrameStore();expect(store.record('x'.repeat(16385),'p','x').kind).toBe('invalid');expect(store.record('q','p','x'.repeat(16385)).kind).toBe('invalid');expect(store.record('q','p'.repeat(513),'x').kind).toBe('invalid');
  for(let index=0;index<16;index++)expect(store.record('q',String(index),'').kind).toBe('stored');expect(store.record('q','17','').kind).toBe('bound');
  const other=new ArtifactResolutionFrameStore();other.record('q','first','a'.repeat(9000));expect(other.record('q','second','b'.repeat(9000))).toMatchObject({kind:'bound',bound:{limit:'resolution-frame-bytes'}});
});
it('checks native and frame aggregates independently and does not borrow state from another session',() => {
  const payload = 'y'.repeat(10000);
  for(const mode of ['frame','native']) {const store=new ArtifactResolutionFrameStore(mode==='frame'?'frame':'native');let refused=false;for(let index=0;index<2000;index++){const r=store.record('q'+index,'part',payload);if(r.kind==='bound'){expect(r.bound.limit).toBe(mode==='frame'?'resolution-frame-metadata-bytes':'native-resolution-metadata-bytes');expect(r.bound.maximum).toBe(16 * 1024 * 1024);refused=true;break;}}expect(refused).toBe(true);expect(store.observation().metadataBytes).toBeGreaterThan(4 * 1024 * 1024);expect(store.observation().metadataBytes).toBeLessThanOrEqual(16 * 1024 * 1024);}
  const one=new ArtifactResolutionFrameStore(),two=new ArtifactResolutionFrameStore();one.record('"shared long lexeme"','p','value');expect(two.has('"shared long lexeme"')).toBe(false);expect(two.observation().dictionaryEntries).toBe(0);
});
it('charges every stored wire byte including dictionary and structural/reference bytes',() => {
  const store=new ArtifactResolutionFrameStore();for(let index=0;index<40;index++)store.record(JSON.stringify(['query','a sufficiently long shared path',index]),'part',JSON.stringify({path:'a sufficiently long shared path',value:index}));
  const snapshot=store.snapshot();expect(store.observation().metadataBytes).toBe(Buffer.byteLength(JSON.stringify({format:resolutionFrameFormat,strings:snapshot.encoding.strings,resolutions:snapshot.rows})));
});
it('rejects missing/unused/duplicate dictionaries, unknown tags, invalid references and noncanonical tapes',async() => {
  const store=new ArtifactResolutionFrameStore();store.record('"long shared original query"','p','"long shared original output"');const s=store.snapshot(),row=s.rows[0];if(!row)throw Error('NEUTRAL_ROW');
  expect(validArtifactResolutionFrames(s.rows,undefined)).toBe(false);
  expect(validArtifactResolutionFrames(s.rows,{...s.encoding,strings:[...s.encoding.strings,'unused']})).toBe(false);
  expect(validArtifactResolutionFrames(s.rows,{...s.encoding,strings:[...s.encoding.strings,s.encoding.strings[0]??'']})).toBe(false);
  expect(validArtifactResolutionFrames([{...row,query:row.query.replace('/v1','/v2')}],undefined)).toBe(false);
  expect(validArtifactResolutionFrames([{...row,outcome:'[["ffff",[""]]]'}],s.encoding)).toBe(false);
  expect(validArtifactResolutionFrames([{...row,query:' '+row.query}],s.encoding)).toBe(false);
  const session=new ArtifactWitnessSession();session.resolutionPart('"long shared original query"','p','out');const snapshot=session.snapshot();const {resolutionEncoding:_removed,...missing}=snapshot;expect(await revalidateArtifactFileWitnesses(missing)).toBe('resolution-unclosed');
});
it.each([10,40,84])('keeps complete neutral %i-module/40-edge evidence with repeated long coordinates losslessly',modules => {
  const store=new ArtifactResolutionFrameStore();let oldBytes=0;const expected=new Map<string,readonly [string,string][]>();
  for(let module=0;module<modules;module++)for(let edge=0;edge<40;edge++) {
    const root='/neutral/'+('shared-path-component/'.repeat(20));
    const query=JSON.stringify(['discovery-resolution/v2','file','./dependency-'+edge+'.ts',root+'module-'+module+'.ts',root,'import-statement',[],[]]);
    const parts:[string,string][]=[[JSON.stringify([0,'neutral-long-participant',0]),JSON.stringify({fallthrough:true})],[JSON.stringify([4,'native',0]),JSON.stringify({path:root+'dependency-'+edge+'.ts',namespace:'file',suffix:'',external:false,sideEffects:true,pluginData:[],errors:0,warnings:0})]];
    oldBytes+=Buffer.byteLength(query)+Buffer.byteLength(JSON.stringify(parts));expected.set(query,parts);
    for(const [participant,outcome]of parts)expect(store.record(query,participant,outcome).kind).toBe('stored');
  }
  console.log(JSON.stringify({fixture:'neutral-resolution-metadata',modules,edgesPerModule:40,legacyRawMetadataBytes:oldBytes,...store.observation()}));
  expect(store.observation().metadataBytes).toBeLessThan(oldBytes);expect(store.observation().metadataBytes).toBeLessThan(4194304);
  for(const value of decoded(store)){if(!value)throw Error('NEUTRAL_DECODE');expect(value.parts).toEqual(expected.get(value.query));}
  if(modules===84)expect(oldBytes).toBeGreaterThan(4194304);
});
it('copies and compares the complete dictionary in byte-cache replay, never just the reference IDs',async() => {
  const store=createMemoryArtifactByteCacheStore(),cache=new ArtifactBuildByteCache(store);const identity={supplierDigest:'a'.repeat(64),optionsDigest:'b'.repeat(64),generatedInputsDigest:'c'.repeat(64)};
  const session=new ArtifactWitnessSession();session.resolutionPart('"long shared original query"','part','"long shared original outcome"');const witness=completeArtifactWitness(session,{configurationClosed:true,resolutionsClosed:true,pluginLoadsClosed:true});
  expect(await cache.publish(identity,witness,[{path:'/neutral/output.js',mode:0o600,contents:new Uint8Array([1])}])).toBe(true);
  expect((await cache.lookup(identity,async previous=>{expect(previous.resolutionEncoding).toEqual(witness.snapshot.resolutionEncoding);return witness;})).hit).toBe(true);
  const changed=new ArtifactWitnessSession();changed.resolutionPart('"long shared original query"','part','"long shared changed outcome"');
  expect(await cache.lookup(identity,async()=>completeArtifactWitness(changed,{configurationClosed:true,resolutionsClosed:true,pluginLoadsClosed:true}))).toMatchObject({hit:false,reason:'resolution-changed'});
});

it('refuses oversized store dictionaries before reading any element or invoking a getter',() => {
  const source:string[]=[];source.length=65537;let reads=0;
  Object.defineProperty(source,'0',{enumerable:true,get(){reads++;throw Error('NEUTRAL_NOT_READ');}});
  expect(()=>copyArtifactResolutionEncoding({format:resolutionFrameFormat,strings:source})).toThrow('RESOLUTION_ENCODING_INVALID');expect(reads).toBe(0);
  const proxy=new Proxy([],{get(){reads++;throw Error('NEUTRAL_NOT_READ');}});
  expect(()=>copyArtifactResolutionEncoding({format:resolutionFrameFormat,strings:proxy})).toThrow('RESOLUTION_ENCODING_INVALID');expect(reads).toBe(0);
  expect(()=>copyArtifactResolutionEncoding({format:resolutionFrameFormat,get strings(){reads++;return [];}})).toThrow('RESOLUTION_ENCODING_INVALID');expect(reads).toBe(0);
});
it('owns the store dictionary before replay awaits and later mutable-store changes cannot alter that snapshot',async() => {
  const memory=createMemoryArtifactByteCacheStore();let retained:Awaited<ReturnType<typeof memory.read>>;
  const store={read:async(key:string)=>{const value=await memory.read(key);if(!value)return;const encoding=value.witness.snapshot.resolutionEncoding;if(!encoding)throw Error('NEUTRAL_ENCODING');retained={...value,witness:{...value.witness,snapshot:{...value.witness.snapshot,resolutionEncoding:{format:encoding.format,strings:[...encoding.strings]}}}};return retained;},write:memory.write};
  const cache=new ArtifactBuildByteCache(store),identity={supplierDigest:'d'.repeat(64),optionsDigest:'e'.repeat(64),generatedInputsDigest:'f'.repeat(64)},session=new ArtifactWitnessSession();session.resolutionPart('"long original query"','part','"long original outcome"');const witness=completeArtifactWitness(session,{configurationClosed:true,resolutionsClosed:true,pluginLoadsClosed:true});
  expect(await cache.publish(identity,witness,[{path:'/neutral/output.js',mode:0o600,contents:new Uint8Array([1])}])).toBe(true);
  const result=await cache.lookup(identity,async previous=>{
    const strings=retained?.witness.snapshot.resolutionEncoding?.strings;if(!strings)throw Error('NEUTRAL_ENCODING');
    Object.defineProperty(strings,'0',{value:'CHANGED',enumerable:true,writable:true,configurable:true});
    await Promise.resolve();expect(previous.resolutionEncoding).toEqual(witness.snapshot.resolutionEncoding);return witness;
  });expect(result.hit).toBe(true);
});

// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// In-memory ownership/child adapters ONLY: no files, hooks, native or child.
import {beforeEach,expect,it,vi} from 'vitest';
const f=vi.hoisted(()=>({events:[] as string[],fail:'',shape:'workspace',mode:0o700}));
function event(name:string){f.events.push(name);if(f.fail.split('|').includes(name))throw Error(`NEUTRAL_${name}`);}
vi.mock('node:fs/promises',()=>({mkdir:async()=>{event('mkdir');},mkdtemp:async()=>{event('mkdtemp');return '/neutral/.archimancy-tmp/canonical-toolchain-fixed';},realpath:async(value:string)=>value,lstat:async()=>({isDirectory:()=>true,isSymbolicLink:()=>false,uid:process.geteuid?.(),mode:f.mode})}));
vi.mock('../src/bundling/compiler-execution-unit-location.js',()=>({fixedCompilerExecutionUnitLocation:()=>({shape:f.shape,installationRoot:'/neutral'})}));
vi.mock('../src/bundling/compiler-owned-toolchain-artifact.js',()=>({createCanonicalCompilerOwnedToolchain:()=>({initialize:async()=>{event('initialize');return {};},close:async()=>{event('writer-close');}}),retainCompilerOwnedToolchain:()=>{event('retain');return {};},reproveCompilerOwnedToolchain:async()=>{event('proof');return {executable:'/neutral/private/bin/esbuild',version:'0.28.2'};},releaseCompilerOwnedToolchain:()=>{event('proof-release');}}));
vi.mock('../src/bundling/compiler-owned-api-port.js',()=>({openCompilerOwnedApiPort:async()=>{event('api-open');return {};},stopCompilerOwnedApiService:async()=>{event('stop');await Promise.resolve();event('stop-returned');},closeCompilerOwnedApiPort:async()=>{event('api-close');}}));
vi.mock('../src/bundling/compiler-canonical-child-custody.js',()=>({observeCanonicalCompilerChildren:()=>{event('observe');return {beginRetirement:()=>{event('retirement');},join:async()=>{event('child-join');},assertSucceeded:()=>{event('child-success');},retire:()=>{event('observer-retire');}};}}));
import {withCanonicalCompilerOwnedApi} from '../src/bundling/compiler-canonical-owned-api.js';
beforeEach(()=>{f.events=[];f.fail='';f.shape='workspace';f.mode=0o700;});
const guard=async()=>{event('guard');},work=async()=>{event('work');return 'neutral-result';};
it('keeps the genuine writer through awaited own-service stop and actual child join before port release',async()=>{expect(await withCanonicalCompilerOwnedApi(guard,work)).toBe('neutral-result');expect(f.events).toEqual(['guard','mkdir','mkdtemp','initialize','retain','proof','proof-release','observe','api-open','guard','work','retirement','stop','stop-returned','child-join','child-success','observer-retire','api-close','writer-close']);});
it('does not create a writer or storage when the initial claim/current-source guard refuses',async()=>{f.fail='guard';await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('NEUTRAL_guard');expect(f.events).toEqual(['guard']);});
it('does not turn installed publication absence into canonical bootstrap',async()=>{f.shape='installed';await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('check=root');expect(f.events).toEqual([]);});
it('refuses a writable storage parent before initializing a writer',async()=>{f.mode=0o777;await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('check=storage');expect(f.events).toEqual(['guard','mkdir']);});
it('closes an unissued source initializer without importing the API',async()=>{f.fail='initialize';await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('NEUTRAL_initialize');expect(f.events).not.toContain('api-open');expect(f.events.at(-1)).toBe('writer-close');});
it('releases an acquisition proof use even if its proof fails, before any API selection',async()=>{f.fail='proof';await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('NEUTRAL_proof');expect(f.events).toContain('proof-release');expect(f.events).not.toContain('api-open');});
it('keeps the original work failure after completed joined retirement',async()=>{f.fail='work';await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('NEUTRAL_work');expect(f.events).not.toContain('child-success');expect(f.events.slice(-4)).toEqual(['child-join','observer-retire','api-close','writer-close']);});
it.each(['stop','stop-returned','child-join','child-success','observer-retire','api-close'])('does not release the writer when %s is uncertain',async phase=>{f.fail=phase;await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow();expect(f.events).not.toContain('writer-close');});
it('does not hide incomplete writer retirement behind a successful work result',async()=>{f.fail='writer-close';await expect(withCanonicalCompilerOwnedApi(guard,work)).rejects.toThrow('check=retirement');});
it('retains both the work failure and custody failure',async()=>{await expect(withCanonicalCompilerOwnedApi(guard,async()=>{event('work');f.fail='child-join';throw Error('NEUTRAL_BODY');})).rejects.toBeInstanceOf(AggregateError);expect(f.events).not.toContain('writer-close');});

it.each(['stop','stop-returned'])('attempts child join after %s rejects, while retaining writer and original stop failure',async phase=>{
 f.fail=phase;let failure:unknown;try{await withCanonicalCompilerOwnedApi(guard,work);}catch(cause){failure=cause;}
 expect(failure).toBeInstanceOf(AggregateError);expect(f.events).toContain('child-join');
 expect(f.events).not.toContain('api-close');expect(f.events).not.toContain('writer-close');
 if(!(failure instanceof AggregateError))throw Error('EXPECTED_AGGREGATE');
 expect(failure.errors[0].message).toContain('check=service-stop');
 expect(failure.errors[0].cause.message).toBe(`NEUTRAL_${phase}`);
});

it('retains work, stop and join errors together and never releases the writer',async()=>{
 let failure:unknown;
 try{await withCanonicalCompilerOwnedApi(guard,async()=>{f.fail='stop|child-join';throw Error('NEUTRAL_BODY');});}catch(cause){failure=cause;}
 expect(failure).toBeInstanceOf(AggregateError);expect(f.events).toContain('stop');expect(f.events).toContain('child-join');expect(f.events).not.toContain('writer-close');
 if(!(failure instanceof AggregateError))throw Error('EXPECTED_AGGREGATE');
 expect(failure.errors.map(e=>e.message)).toEqual(['NEUTRAL_BODY','COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=service-stop','COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=child-join']);
});

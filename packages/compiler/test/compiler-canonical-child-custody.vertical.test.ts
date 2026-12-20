// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// In-memory diagnostic/event adapters; NO real child, signal, native or loader.
import {beforeEach,expect,it,vi} from 'vitest';
interface NeutralChild {pid:number|undefined;spawnfile:string;spawnargs:string[];refs:number;spawn:(options:{detached:boolean})=>number;emit:(event:string,...args:unknown[])=>boolean;}
const f=vi.hoisted(()=>({subscriber:undefined as undefined|((value:unknown)=>void),retired:0,Child:undefined as undefined|(new()=>NeutralChild)}));
// static-import-exception: loaded inside this test's isolated scope.
vi.mock('node:child_process',async()=>{const {EventEmitter}=await import('node:events');class Child extends EventEmitter {pid:number|undefined;spawnfile='';spawnargs:string[]=[];refs=0;spawn(_options:{detached:boolean}){return 0;}ref(){this.refs++;return this;}}f.Child=Child;return {ChildProcess:Child};});
vi.mock('node:diagnostics_channel',()=>({channel:()=>({subscribe(use:(value:unknown)=>void){f.subscriber=use;},unsubscribe(){f.retired++;}})}));
import {observeCanonicalCompilerChildren} from '../src/bundling/compiler-canonical-child-custody.js';
beforeEach(()=>{f.subscriber=undefined;f.retired=0;});
function child(){if(!f.Child)throw Error('NEUTRAL_CHILD_ADAPTER_REQUIRED');const value=new f.Child();f.subscriber?.({process:value});return value;}
function spawn(value:NeutralChild,program='/neutral/private/bin/esbuild'){value.spawn({detached:false});value.pid=7;value.spawnfile=program;value.spawnargs=[program,'--service=0.28.2','--ping'];value.emit('spawn');}
it('registers pre-spawn identity, then records actual PID and joins the actual close before retirement',async()=>{const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2'),value=child();expect(ledger.observation().children).toMatchObject([{pid:null,spawned:false,closeJoined:false,dispatchEntered:false,dispatchRefused:false,code:null,signal:null}]);expect(()=>ledger.retire()).toThrow('child-custody');spawn(value);expect(value.refs).toBe(1);let joined=false;const pending=ledger.join(1000).then(()=>{joined=true;});await Promise.resolve();expect(joined).toBe(false);value.emit('close',0,null);await pending;ledger.assertSucceeded();ledger.retire();expect(f.retired).toBe(1);});
it.each(['wrong executable','wrong version','extra args','missing pid'])('keeps %s refused and identified through close',async shape=>{const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2'),value=child();value.pid=shape==='missing pid'?undefined:9;value.spawnfile=shape==='wrong executable'?'/neutral/unexpected':'/neutral/private/bin/esbuild';value.spawnargs=[value.spawnfile,shape==='wrong version'?'--service=other':'--service=0.28.2','--ping'];if(shape==='extra args')value.spawnargs.push('--unknown');value.emit('spawn');value.emit('close',0,null);await ledger.join(10);expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();});
it('retains a constructed failed-spawn row rather than deriving no-command from no PID',async()=>{const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2'),value=child();value.spawn({detached:false});value.emit('error',Error('NEUTRAL'));value.emit('close',-1,null);await ledger.join(10);expect(ledger.observation().children).toHaveLength(1);expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();});
it('does not convert absent service, duplicate service or signalled exit to success',async()=>{let ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2');expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2');for(let i=0;i<2;i++){const value=child();spawn(value);value.emit('close',null,'SIGTERM');}await ledger.join(10);expect(ledger.observation().children).toHaveLength(2);expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();});
it('a bounded wait refusal does not invent close or retire the observer',async()=>{const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2'),value=child();spawn(value);await expect(ledger.join(1)).rejects.toThrow('child-custody');expect(()=>ledger.retire()).toThrow('child-custody');expect(f.retired).toBe(0);value.emit('close',0,null);await ledger.join(10);ledger.retire();});

it('accepts the genuine API own-service SIGTERM only after explicit retirement, and still requires actual close',async()=>{const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2'),value=child();spawn(value);ledger.beginRetirement();expect(()=>ledger.assertSucceeded()).toThrow('child-custody');value.emit('close',null,'SIGTERM');await ledger.join(10);ledger.assertSucceeded();expect(ledger.observation().children[0]).toMatchObject({code:null,signal:'SIGTERM',closeJoined:true});ledger.retire();});
it('does not accept SIGKILL even during requested retirement',async()=>{const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2'),value=child();spawn(value);ledger.beginRetirement();value.emit('close',null,'SIGKILL');await ledger.join(10);expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();});

it('forwards the native attempt, actual PID and actual retirement close to the supplied private journal',async()=>{
 const events:unknown[]=[];const journal={nativeAttempt:()=>{events.push('attempt');return 1;},created:(id:number,pid:number)=>{events.push({id,pid});},nativeClosed:(id:number,record:unknown)=>{events.push({id,record});},nativeUnidentifiedClosed:()=>{throw Error('UNEXPECTED_NO_PID_CLOSE');}};
 const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',journal),value=child();expect(events).toEqual([]);spawn(value);ledger.beginRetirement();value.emit('close',null,'SIGTERM');await ledger.join(10);ledger.assertSucceeded();ledger.retire();expect(events).toEqual(['attempt',{id:1,pid:7},{id:1,record:{code:null,signal:'SIGTERM',retirementRequested:true}}]);
});
it('journal failure retains the child and refuses successful custody',async()=>{
 const journal={nativeAttempt:()=>1,created:()=>{throw Error('NEUTRAL_WRITE_FAILED');},nativeClosed:()=>{},nativeUnidentifiedClosed:()=>{}};
 const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',journal),value=child();spawn(value);value.emit('close',0,null);await ledger.join(10);expect(ledger.observation().children[0]).toMatchObject({pid:7,closeJoined:true});expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();
});

it('records only an actual error followed by no-PID close as failed unidentified DATA',async()=>{
 const events:unknown[]=[];const journal={nativeAttempt:()=>1,created:()=>{throw Error('NO_PID');},nativeClosed:()=>{throw Error('NO_PID');},nativeUnidentifiedClosed:(id:number,record:unknown)=>events.push({id,record})};
 const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',journal),value=child();
 value.spawn({detached:false});value.emit('error',Error('NEUTRAL'));expect(events).toEqual([]);expect(()=>ledger.retire()).toThrow();
 value.emit('close',-13,null);await ledger.join(10);
 expect(events).toEqual([{id:1,record:{code:-13,signal:null,errorObserved:true}}]);
 expect(()=>ledger.assertSucceeded()).toThrow('child-custody');ledger.retire();
});
it('no-PID close without actual error stays unjournaled and cannot qualify',async()=>{
 const unidentified=vi.fn();const journal={nativeAttempt:()=>1,created:vi.fn(),nativeClosed:vi.fn(),nativeUnidentifiedClosed:unidentified};
 const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',journal),value=child();
 value.spawn({detached:false});value.emit('close',-13,null);await ledger.join(10);expect(unidentified).not.toHaveBeenCalled();expect(()=>ledger.assertSucceeded()).toThrow();ledger.retire();
});
it('a no-PID journal write failure still resolves the actual close join and refuses success',async()=>{
 const journal={nativeAttempt:()=>1,created:vi.fn(),nativeClosed:vi.fn(),nativeUnidentifiedClosed:()=>{throw Error('NEUTRAL_WRITE');}};
 const ledger=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',journal),value=child();
 value.spawn({detached:false});value.emit('error',Error('NEUTRAL'));value.emit('close',-13,null);await ledger.join(10);expect(()=>ledger.assertSucceeded()).toThrow();ledger.retire();
});

it('gates failed attempt persistence before dispatch and retains actual child close if its birth write fails',async()=>{
 let attempts=0;
 const refused=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',{
  nativeAttempt:()=>{attempts++;throw Error('JOURNAL_ATTEMPT_REFUSED');},
  created:()=>{throw Error('UNEXPECTED');},nativeClosed:()=>{throw Error('UNEXPECTED');},nativeUnidentifiedClosed:()=>{throw Error('UNEXPECTED');},
 });
 const before=child();expect(()=>before.spawn({detached:false})).toThrow('child-custody');
 await refused.join(10);expect(attempts).toBe(1);
 expect(refused.observation().children[0]).toMatchObject({pid:null,dispatchEntered:false,dispatchRefused:true,closeJoined:false});
 expect(()=>refused.assertSucceeded()).toThrow();refused.retire();
 const born=observeCanonicalCompilerChildren('/neutral/private/bin/esbuild','0.28.2',{
  nativeAttempt:()=>1,created:()=>{throw Error('JOURNAL_BIRTH_WRITE_REFUSED');},nativeClosed:()=>{},nativeUnidentifiedClosed:()=>{},
 });
 const current=child();spawn(current);expect(()=>born.retire()).toThrow();
 expect(born.observation().children[0]).toMatchObject({pid:7,dispatchEntered:true,dispatchRefused:false,closeJoined:false});
 current.emit('close',0,null);await born.join(10);
 expect(born.observation().children[0]).toMatchObject({pid:7,closeJoined:true});
 expect(()=>born.assertSucceeded()).toThrow();born.retire();
});

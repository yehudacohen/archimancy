// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Only the registration/retirement seam is inert. No real Node loader is
// installed, no module is evaluated and no process/provider is started.
import type { ModuleHooks, RegisterHooksOptions } from 'node:module';
import { beforeEach, expect, it, vi } from 'vitest';

// typecast: Optional inert registry handles retained only by the hoisted test seam.
const seam = vi.hoisted(() => ({ installed:0,retired:0,failInstall:false,failRetire:false,
  refusedUrl:undefined as string|undefined,
  hooks:undefined as RegisterHooksOptions | undefined,registration:undefined as ModuleHooks | undefined }));
vi.mock('../src/bundling/compiler-execution-unit.js',async original=>({...await original<typeof import('../src/bundling/compiler-execution-unit.js')>(),
  compilerExecutionUnitUnqualifiedCodeObservation:(_unit:unknown,url:string)=>url===seam.refusedUrl?'unlisted':undefined,
}));
vi.mock('node:module', async original => ({ ...await original<typeof import('node:module')>(),registerHooks(hooks: RegisterHooksOptions) {
  seam.installed++; seam.hooks = hooks;
  if (seam.failInstall) throw Error('PRIVATE_INSTALL_VALUE');
  const registration = { deregister() {
    expect(this).toBe(registration); seam.retired++;
    if (seam.failRetire) throw Error('PRIVATE_RETIRE_VALUE');
  } };
  seam.registration = registration; return registration;
} }));
beforeEach(() => { vi.resetModules(); Object.assign(seam,{ installed:0,retired:0,failInstall:false,failRetire:false,refusedUrl:undefined,hooks:undefined,registration:undefined }); });
async function owner() {
  // static-import-exception: isolate quarantined registration failures in a new
  // inert module instance; this never resets an actual process-wide Node hook.
  // static-import-exception: loaded after this test's mocks and module state are in place.
  return (await import('../src/bundling/compiler-module-load-witness-scope.js')).withCompilerModuleLoadWitness;
}
it('installs only on explicit use, keeps the exact body result and retires before returning a data receipt', async () => {
  const run = await owner(); expect(seam.installed).toBe(0);
  const value = Object.freeze({ neutral:true });
  const result = await run(async view => {
    expect(seam.installed).toBe(1); expect(seam.retired).toBe(0);
    expect(Object.isFrozen(view)).toBe(true); expect(view).not.toHaveProperty('hooks');
    expect(view.observation()).toMatchObject({ state:'open',executionClosureQualified:false });
    return value;
  });
  expect(result.value).toBe(value); expect(Object.isFrozen(result)).toBe(true);
  expect(seam.retired).toBe(1); expect(result.observation).toMatchObject({ state:'closed',executionClosureQualified:false,incomplete:true });
  expect(result.snapshot.fileWitnesses.ineligible).toEqual(['resolution-unclosed']);
  await run(async () => 2); expect(seam.installed).toBe(2); expect(seam.retired).toBe(2);
});
it('keeps one registration through awaited work, refuses overlap before installation, and never retires early', async () => {
  const run = await owner(); let release = () => {}, entered = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reached = new Promise<void>(resolve => { entered = resolve; });
  const accepted = run(async () => { entered(); await held; return 1; });
  await reached;
  try {
    await expect(run(async () => 2)).rejects.toThrow('check=busy');
    expect(seam.installed).toBe(1); expect(seam.retired).toBe(0);
  } finally { release(); }
  await expect(accepted).resolves.toMatchObject({ value:1 }); expect(seam.retired).toBe(1);
});
it('preserves a body exception after the exact registration has retired', async () => {
  const run = await owner(), cause = new Error('PRIVATE_BODY_VALUE');
  await expect(run(async () => { throw cause; })).rejects.toBe(cause);
  expect(seam.retired).toBe(1);
  await expect(run(async () => 3)).resolves.toMatchObject({ value:3 });
});
it('captures the retirement method once instead of trusting a later property replacement', async () => {
  const run = await owner(); let foreign = 0;
  await run(async () => { if (!seam.registration) throw Error('NEUTRAL_REGISTRATION'); seam.registration.deregister = () => { foreign++; }; });
  expect(seam.retired).toBe(1); expect(foreign).toBe(0);
});
it('quarantines uncertain installation and never attempts another registration in the same owner', async () => {
  const run = await owner(); seam.failInstall = true;
  await expect(run(async () => 1)).rejects.toThrow('COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=install-incomplete');
  seam.failInstall = false;
  await expect(run(async () => 2)).rejects.toThrow('check=busy');
  expect(seam.installed).toBe(1); expect(seam.retired).toBe(0);
});
it('keeps uncertain retirement quarantined and withholds its private error', async () => {
  const run = await owner(); seam.failRetire = true;
  const error = await run(async () => 1).then(() => undefined,cause => cause);
  expect(error).toEqual(new Error('COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=retirement-incomplete'));
  expect(error).not.toHaveProperty('cause');
  seam.failRetire = false;
  await expect(run(async () => 2)).rejects.toThrow('check=busy');
  expect(seam.installed).toBe(1); expect(seam.retired).toBe(1);
});
it('preserves the primary failure and a closed retirement failure without declaring success', async () => {
  const run = await owner(), primary = new Error('PRIVATE_PRIMARY_VALUE'); seam.failRetire = true;
  const error = await run(async () => { throw primary; }).then(() => undefined,cause => cause);
  expect(error).toBeInstanceOf(AggregateError);
  if (!(error instanceof AggregateError)) throw Error('NEUTRAL_COMBINED_FAILURE');
  expect(error.message).toBe('COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=retirement-incomplete');
  expect(error.errors).toHaveLength(2); expect(error.errors[0]).toBe(primary);
  expect(error.errors[1]).toEqual(new Error('COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=retirement-incomplete'));
  await expect(run(async () => 2)).rejects.toThrow('check=busy');
});
it('refuses proxy callbacks without invoking them or installing hooks', async () => {
  const run = await owner(); let calls = 0;
  const callback = new Proxy(async () => {},{ apply() { calls++; throw Error('PRIVATE_PROXY'); } });
  await expect(run(callback)).rejects.toThrow('check=input'); expect(calls).toBe(0); expect(seam.installed).toBe(0);
  const negativePolicy=new Proxy(()=>{},{apply(){calls++;throw Error('PRIVATE_PROXY');}});
  await expect(run(async()=>{},undefined,undefined,[],negativePolicy)).rejects.toThrow('check=input');
  expect(calls).toBe(0);expect(seam.installed).toBe(0);
});
it('closed callbacks still delegate after retirement while invalidating the retained observation', async () => {
  const run = await owner(); let view: Parameters<Parameters<typeof run>[0]>[0] | undefined;
  await run(async selected => { view = selected; });
  const resolve = seam.hooks?.resolve; if (!resolve || !view) throw Error('NEUTRAL_HOOK');
  const result = { url:'node:fs',format:'builtin' }; let calls = 0;
  expect(resolve('fs',{ conditions:['node','import'],importAttributes:{},parentURL:undefined },() => { calls++; return result; })).toBe(result);
  expect(calls).toBe(1); expect(view.snapshot().fileWitnesses.ineligible).toContain('supplier-changed');
  expect(seam.retired).toBe(1);
});

it.each([false,true])('required cold refuses after one delegated load even if private capture fails=%s',async captureFails=>{
  const run=await owner(),url='file:///PRIVATE/unlisted-supplier.js',rows:unknown[]=[];seam.refusedUrl=url;
  let loads=0,evaluated=false;
  const error=await run(async view=>{
    expect(view).not.toHaveProperty('unqualifiedUnitLoad');
    const load=seam.hooks?.load;if(!load)throw Error('NEUTRAL_HOOK');
    load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>{loads++;return{format:'module',source:'throw Error("MUST_NOT_EVALUATE");'};});
    evaluated=true;
  },undefined,undefined,[],value=>{rows.push(value);if(captureFails)throw Error('PRIVATE_CAPTURE_IO');}).then(()=>undefined,cause=>cause);
  expect(loads).toBe(1);expect(evaluated).toBe(false);expect(seam.retired).toBe(1);
  expect(rows).toEqual([{url,role:'unlisted'}]);expect(Object.isFrozen(rows[0])).toBe(true);
  expect(error).toEqual(new Error('COMPILER_MODULE_LOAD_WITNESS_UNAVAILABLE check=unqualified-unit'));
  expect(JSON.stringify(error)).not.toContain('PRIVATE');expect(String(error)).not.toContain(url);
});

it('ordinary cold keeps load identity; required cold preserves a nextLoad exception instead of replacing it',async()=>{
  const run=await owner(),url='file:///PRIVATE/unlisted-supplier.js',returned={format:'module',source:'export const value=1;'};seam.refusedUrl=url;
  await run(async()=>{const load=seam.hooks?.load;if(!load)throw Error('NEUTRAL_HOOK');expect(load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>returned)).toBe(returned);});
  let captured=0;const original=new Error('PRIVATE_NODE_LOAD_FAILURE');
  await expect(run(async()=>{const load=seam.hooks?.load;if(!load)throw Error('NEUTRAL_HOOK');load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>{throw original;});},undefined,undefined,[],()=>{captured++;})).rejects.toBe(original);
  expect(captured).toBe(0);expect(seam.retired).toBe(2);
});

it('latches a caught required refusal once and retires its policy before late callbacks',async()=>{
  const run=await owner(),url='file:///PRIVATE/unlisted-supplier.js',rows:unknown[]=[];seam.refusedUrl=url;
  const returned={format:'module',source:'export const value=1;'};let first:unknown;
  await expect(run(async()=>{
    const load=seam.hooks?.load;if(!load)throw Error('NEUTRAL_HOOK');
    for(let n=0;n<2;n++)try{load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>returned);}catch(cause){if(n===0)first=cause;else expect(cause).toBe(first);}
    return 'MUST_NOT_BECOME_SUCCESS';
  },undefined,undefined,[],value=>{rows.push(value);})).rejects.toThrow('check=unqualified-unit');
  expect(rows).toHaveLength(1);expect(seam.retired).toBe(1);
  const load=seam.hooks?.load;if(!load)throw Error('NEUTRAL_HOOK');
  expect(load(url,{conditions:['node','import'],importAttributes:{},format:'module'},()=>returned)).toBe(returned);
  expect(rows).toHaveLength(1);
});

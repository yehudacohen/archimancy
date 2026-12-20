// typecast-file-boundary: Inert NATS/transport fixtures cross typed SDK boundaries; no real broker qualification.
// Real Alchemy/SQLite provider and shared manager transport control; NATS is inert.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as ConfigProvider from 'effect/ConfigProvider';
import { TimeoutError } from '@nats-io/transport-node';
import { JetStreamApiCodes, JetStreamApiError, type StreamInfo } from '@nats-io/jetstream';
import { afterEach, expect, it, vi } from 'vitest';
const seam = vi.hoisted(() => ({ failure: undefined as Error | undefined, closeFailure: undefined as Error | undefined,
  step: 'stream-info', calls: [] as string[], live: undefined as StreamInfo | undefined }));
vi.mock('@nats-io/transport-node', async original => ({ ...await original<typeof import('@nats-io/transport-node')>(),
  connect: async () => { seam.calls.push('connection-open'); if (seam.step === 'connection-open') throw seam.failure;
    return { close: async () => { seam.calls.push('connection-close'); if (seam.step === 'connection-close') throw seam.failure; if (seam.closeFailure) throw seam.closeFailure; } }; } }));
vi.mock('@nats-io/jetstream', async original => ({ ...await original<typeof import('@nats-io/jetstream')>(),
  jetstreamManager: async () => { seam.calls.push('manager-open'); if (seam.step === 'manager-open') throw seam.failure;
    return { streams: {
      info: async () => { seam.calls.push('stream-info'); if (seam.step === 'stream-info') throw seam.failure;
        if (!seam.live) throw new JetStreamApiError({code:404,err_code:JetStreamApiCodes.StreamNotFound,description:'neutral absent'});
        return seam.live; },
      add: async (config: StreamInfo['config']) => { seam.calls.push('stream-add'); if (seam.step === 'stream-add') throw seam.failure;
        seam.live = {config,created:'2026-10-12T00:00:00Z',state:{messages:0,bytes:0}} as StreamInfo; return seam.live; },
      delete: async () => { seam.calls.push('stream-delete'); if (seam.step === 'stream-delete') throw seam.failure; return true; },
    } }; } }));
vi.mock('alchemy/AlchemyContext', async original => {
  const actual = await original<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists the inert facade; real providers/state remain.
  const layer = await import('effect/Layer');
  return {...actual,AlchemyContextLive:layer.succeed(actual.AlchemyContext,{dotAlchemy:'neutral-stream-diagnostics',dev:true,adopt:false})};
});
vi.mock('alchemy/Util/ConfigProvider', () => ({loadConfigProvider:()=>{throw new Error('NO_AMBIENT_CONFIGURATION');}}));
import { ApplicationJetStreamStream, applicationJetStreamStreamProviderLayer, observeApplicationJetStreamStream } from '../src/jetstream-stream.js';
import { applicationReaggregateFailure, registerApplicationRecoveryFailureDiagnostic } from '../src/application-failure-diagnostics.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';
const props = {servers:['nats://127.0.0.1:4222'],stream:'NEUTRAL_EVENTS',subjectPrefix:'neutral',ownershipId:'sha256:'+ 'a'.repeat(64)};
afterEach(()=>{vi.restoreAllMocks();seam.failure=undefined;seam.closeFailure=undefined;seam.live=undefined;seam.calls=[];});
function originalPresent(value: unknown, original: unknown, seen=new Set<object>()): boolean {
  if (Object.is(value,original)) return true;
  if (!value || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) return value.some(entry=>originalPresent(entry,original,seen));
  return ['cause','error','errors','defect','failure','reasons'].some(key=>originalPresent(Object.getOwnPropertyDescriptor(value,key)?.value,original,seen));
}

it.each(['connection-open','manager-open','stream-info','stream-add','connection-close'])('names %s through the real configured stream provider and preserves the original timeout', async step=>{
  const root=await mkdtemp(join(tmpdir(),'neutral-stream-frontier-'));const original=Object.freeze(new TimeoutError());
  seam.step=step;seam.failure=original;seam.calls=[];seam.live=undefined;
  if (step==='connection-open') { let clock=1000;vi.spyOn(Date,'now').mockImplementation(()=>clock+=31000); }
  try {
    let caught:unknown;
    try { await withConfiguredApplicationAlchemyStack({name:'neutral-stream-frontier',stage:'local',assertCurrent:async()=>{},
      providers:applicationJetStreamStreamProviderLayer(undefined,async()=>{}),
      runtime:{state:applicationAlchemyState({root}),configuration:ConfigProvider.fromUnknown({}),dev:true}},
      stack=>stack.apply(ApplicationJetStreamStream('neutral-stream',props))); }
    catch(cause){caught=cause;}
    expect(caught).toBeDefined();expect(originalPresent(caught,original)).toBe(true);
    registerApplicationRecoveryFailureDiagnostic(caught,{phase:'recovery-apply',check:'stack-recovery-apply',elapsedMs:30});
    const combined=applicationReaggregateFailure([caught],[],'neutral failure');
    expect(combined).toMatchObject({primaryFailure:{code:'JETSTREAM_STREAM_REQUEST_FAILED',resourceId:'neutral-stream',reason:step,transportFailure:'timeout',
      recovery:{phase:'recovery-apply',check:step,resourceId:'neutral-stream',elapsedMs:expect.any(Number)}}});
    const snapshot=Reflect.get(Object(combined),'primaryFailure');
    expect(JSON.stringify(snapshot)).not.toContain('nats://');expect(JSON.stringify(snapshot)).not.toContain('stack-recovery-apply');
    expect(seam.calls.filter(x=>x===step)).toHaveLength(1);
  } finally {await rm(root,{recursive:true,force:true});}
});

it('preserves the first request diagnostic when the actual finally close also fails',async()=>{
  const root=await mkdtemp(join(tmpdir(),'neutral-stream-close-'));const original=new TimeoutError();const closing=new Error('NEUTRAL_SECRET_CLOSE_MESSAGE');
  seam.step='stream-info';seam.failure=original;seam.closeFailure=closing;
  try {
    let caught:unknown;try {await withConfiguredApplicationAlchemyStack({name:'neutral-stream-close',stage:'local',assertCurrent:async()=>{},
      providers:applicationJetStreamStreamProviderLayer(undefined,async()=>{}),runtime:{state:applicationAlchemyState({root}),configuration:ConfigProvider.fromUnknown({}),dev:true}},
      stack=>stack.apply(ApplicationJetStreamStream('neutral-stream',props)));}catch(cause){caught=cause;}
    expect(originalPresent(caught,closing)).toBe(true);
    const combined=applicationReaggregateFailure([caught],[],'neutral failure');
    expect(combined).toMatchObject({primaryFailure:{reason:'stream-info',resourceId:'neutral-stream'}});
    expect(JSON.stringify(Reflect.get(Object(combined),'primaryFailure'))).not.toContain('NEUTRAL_SECRET');
    expect(seam.calls).toEqual(['connection-open','manager-open','stream-info','connection-close']);
  } finally{await rm(root,{recursive:true,force:true});}
});

it('names the standalone retained readiness request with retained messages present',async()=>{
  seam.step='none';seam.live=undefined;seam.calls=[];const root=await mkdtemp(join(tmpdir(),'neutral-retained-stream-'));
  try {
    const retained=await withConfiguredApplicationAlchemyStack({name:'neutral-retained-stream',stage:'local',assertCurrent:async()=>{},
      providers:applicationJetStreamStreamProviderLayer(undefined,async()=>{}),runtime:{state:applicationAlchemyState({root}),configuration:ConfigProvider.fromUnknown({}),dev:true}},
      stack=>stack.apply(ApplicationJetStreamStream('neutral-stream',props)));
    const current = (() : StreamInfo | undefined => seam.live)();
    if(!current)throw new Error('Missing genuine created stream output');
    seam.live={...current,state:{...current.state,messages:13,bytes:4096}};
    const observed=await observeApplicationJetStreamStream(props,undefined,{stream:retained},async()=>{},'neutral-stream');
    expect(observed).toEqual(retained);
    const failure=new TimeoutError();seam.step='stream-info';seam.failure=failure;seam.calls=[];
    await expect(observeApplicationJetStreamStream(props,undefined,{stream:retained},async()=>{},'neutral-stream')).rejects.toBe(failure);
    registerApplicationRecoveryFailureDiagnostic(failure,{phase:'providers',check:'jetstream-readiness',elapsedMs:10,resourceId:'neutral-broker'});
    expect(applicationReaggregateFailure([failure],[],'neutral')).toMatchObject({primaryFailure:{reason:'stream-info',
      recovery:{phase:'providers',check:'stream-info',resourceId:'neutral-stream'}}});
    expect(seam.calls).toEqual(['connection-open','manager-open','stream-info','connection-close']);
  }finally{await rm(root,{recursive:true,force:true});}
});

// IPC data/state-machine tests only. No child, Worker, process signal, genuine
// discovery, file publication or application/provider execution is performed.
import{createHash}from'node:crypto';
import { createApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { describe, expect, it, vi } from 'vitest';
import { createLocalDevQueryChildChannel } from '../src/pipeline/local-dev-query-child-channel.js';
import {localDevQueryRootBodyRequest, localDevQueryBodyRequest, localDevQueryStageExchange } from '../src/pipeline/local-dev-query-protocol.js';
import { localDevQueryProcessBoot, localDevQueryProcessControl, localDevQueryProcessSession, readLocalDevQueryProcessBoot,
  readLocalDevQueryProcessControl, localDevQueryProcessFailurePhases, localDevQueryProcessRefusal, readLocalDevQueryProcessRefusal } from '../src/pipeline/local-dev-query-process-protocol.js';
import type { LocalDevQueryCompilerProducer } from '../src/pipeline/local-dev-query-compiler-boot.js';
import type { LocalDevQueryStageFrame } from '../src/pipeline/local-dev-query-stage.js';

const digest = `sha256:${'a'.repeat(64)}` as const;
function bootFixture() {
  return localDevQueryProcessBoot({ entrypoint: '/private/tmp/neutral/app.ts', compositionName: 'composition', profile: 'local', outDir: '/private/tmp/neutral/compiler',
    sourceBundleDigest: digest, graphDigest: digest, sourcePlanDigest: digest, requirementsDigest: digest, expectedRuntimeSourceIdentity: digest,
    retainedOutputBudgetBytes: 1024 * 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] },
  { modulePath: '/private/tmp/neutral/query.ts', baselineSource: 'export const query = () => 1;', queryNodeId: 'query:neutral' }, 'b'.repeat(64),
  { timeBudgetMs: 60_000, maximumGroupRssBytes: 1024 * 1024 * 1024 });
}
function channelFixture(onSend?: (value: unknown) => Promise<void>,root=false) {
  const base=bootFixture(),boot=root?localDevQueryProcessBoot(base.input,{...base.selection,rootModules:[{modulePath:base.selection.modulePath,baselineSource:base.selection.baselineSource}]},base.nonce,{timeBudgetMs:base.timeBudgetMs,maximumGroupRssBytes:base.maximumGroupRssBytes}):base, session = localDevQueryProcessSession(boot), sent: unknown[] = [];
  let onRequest: LocalDevQueryCompilerProducer['request'] = async () => { throw new Error('NEUTRAL_REQUEST_UNSET'); };
  const request = vi.fn((value: unknown) => onRequest(value)), close = vi.fn(async () => {}), retire = vi.fn(() => {});
  const owner: LocalDevQueryCompilerProducer = { request, close, observation: () => ({ state: 'open', revision: 0, completed: 0,
    waitingForAdvance: false, busy: false, maximumRequests: 1024 }) };
  const channel = createLocalDevQueryChildChannel({ boot, owner, retire, send: async value => { sent.push(value); await onSend?.(value); } });
  const source='export const query = () => 2;',body=root?localDevQueryRootBodyRequest(session,1,boot.selection.queryNodeId,[{index:0,source,sourceDigest:'sha256:'+createHash('sha256').update(source).digest('hex')}]):localDevQueryBodyRequest(session,1,source);
  const staged: LocalDevQueryStageFrame = { apiVersion: 'archimancy.localDevQueryStage/v1alpha1', kind: 'staged', nonce: boot.nonce,
    binding: boot.binding, revision: 1, sourceDigest: body.sourceDigest, planDigest: digest, stageDigest: digest, entries: [{ index: 0, entryDigest: digest, executionFiles: createApplicationRuntimeExecutionFiles([
      { path: 'runtime.mjs', kind: 'entrypoint', bytes: 0, mode: 0o600, digest },
      { path: 'Dockerfile', kind: 'dockerfile', bytes: 0, mode: 0o600, digest },
      { path: '.dockerignore', kind: 'dockerignore', bytes: 0, mode: 0o600, digest },
    ]) }] };
  return { boot, channel, sent, request, close, retire, body, staged, setRequest: (use: typeof onRequest) => { onRequest = use; } };
}

describe('fixed warm query boot data', () => {
  it('round trips the bounded maintained descriptor and binds the exact query/source selection', () => {
    const boot = bootFixture(), copy = readLocalDevQueryProcessBoot(JSON.parse(JSON.stringify(boot)));
    expect(copy).toEqual(boot); expect(Object.isFrozen(copy?.selection)).toBe(true); expect(Object.isFrozen(copy?.input)).toBe(true);
    for (const selection of [{ ...boot.selection, queryNodeId: 'query:other' }, { ...boot.selection, baselineSource: 'export const query = () => 3;' },
      { ...boot.selection, modulePath: '/private/tmp/neutral/other.ts' }]) expect(readLocalDevQueryProcessBoot({ ...boot, selection })).toBeUndefined();
    expect(readLocalDevQueryProcessBoot({ ...boot, input: { ...boot.input, profile: 'other' } })).toBeUndefined();
    expect(copy).not.toHaveProperty('executable'); expect(copy).not.toHaveProperty('environment');
  });
  it('refuses unknown fields, paths, limits and data hooks without reading accessors or proxy traps', () => {
    const boot = bootFixture(); let reads = 0;
    const invalid = [{ ...boot, extra: true }, { ...boot, nonce: 'short' }, { ...boot, kind: 'other' }, { ...boot, timeBudgetMs: 0 },
      { ...boot, timeBudgetMs: 2147483648 }, { ...boot, maximumGroupRssBytes: 131072 * 1024 * 1024 + 1 },
      { ...boot, selection: { ...boot.selection, modulePath: '../query.ts' } },
      { ...boot, selection: { ...boot.selection, baselineSource: 'x'.repeat(4 * 1024 * 1024 + 1) } },
      { ...boot, get selection() { reads++; return boot.selection; } },
      { ...boot, selection: { ...boot.selection, get baselineSource() { reads++; return boot.selection.baselineSource; } } },
      new Proxy(boot, { ownKeys() { reads++; throw new Error('NEUTRAL_PROXY'); } })];
    for (const value of invalid) expect(readLocalDevQueryProcessBoot(value)).toBeUndefined();
    expect(reads).toBe(0);
  });
  it('correlates closed controls and refuses copies with extras, wrong nonce, hooks or another kind', () => {
    const boot = bootFixture(), close = localDevQueryProcessControl(boot, 'close'); let reads = 0;
    expect(readLocalDevQueryProcessControl(JSON.parse(JSON.stringify(close)), boot, 'close')).toEqual(close);
    for (const value of [{ ...close, nonce: 'c'.repeat(64) }, { ...close, kind: 'closed' }, { ...close, extra: true },
      { ...close, get binding() { reads++; return close.binding; } }]) expect(readLocalDevQueryProcessControl(value, boot, 'close')).toBeUndefined();
    expect(reads).toBe(0);
  });
});

it('installs the exact advance wait before sending and keeps each accepted request until its validated reply is sent', async () => {
  let advance: (() => void) | undefined;
  const f = channelFixture(async () => { advance?.(); });
  f.setRequest(async () => {
    const ack = await f.channel.staged(f.staged);
    return localDevQueryStageExchange('validated-stage', f.staged, ack.outputDigest);
  });
  advance = () => { advance = undefined; f.channel.receive(JSON.parse(JSON.stringify(localDevQueryStageExchange('advance-stage', f.staged, digest)))); };
  f.channel.receive(JSON.parse(JSON.stringify(f.body)));
  await vi.waitFor(() => expect(f.sent).toHaveLength(2));
  expect(f.sent[0]).toEqual(f.staged); expect(f.sent[1]).toEqual(localDevQueryStageExchange('validated-stage', f.staged, digest));
  await vi.waitFor(() => expect(f.channel.observation().busy).toBe(false));
  f.channel.receive(localDevQueryProcessControl(f.boot, 'close')); await f.channel.done;
  expect(f.close).toHaveBeenCalledTimes(1); expect(f.retire).not.toHaveBeenCalled();
  expect(f.sent[2]).toEqual(localDevQueryProcessControl(f.boot, 'closed'));
});

it('treats an advance replay before the send callback completes as a protocol failure', async () => {
  let unblock: () => void = () => {};
  const hold = new Promise<void>(resolve => { unblock = resolve; }), f = channelFixture(async () => hold);
  f.setRequest(async () => { const ack = await f.channel.staged(f.staged); return localDevQueryStageExchange('validated-stage', f.staged, ack.outputDigest); });
  f.channel.receive(f.body); await vi.waitFor(() => expect(f.channel.observation().waitingForAdvance).toBe(true));
  const ack = localDevQueryStageExchange('advance-stage', f.staged, digest);
  f.channel.receive(ack); f.channel.receive(ack);
  await expect(f.channel.done).rejects.toThrow('check=exchange'); expect(f.retire).toHaveBeenCalledTimes(1);
  unblock(); await vi.waitFor(() => expect(f.channel.observation().busy).toBe(false));
  expect(f.sent).toHaveLength(1);
});

it('joins close through an accepted request waiting on advance, without issuing a validated result', async () => {
  const f = channelFixture();
  f.setRequest(async () => { const ack = await f.channel.staged(f.staged); return localDevQueryStageExchange('validated-stage', f.staged, ack.outputDigest); });
  f.channel.receive(f.body); await vi.waitFor(() => expect(f.channel.observation().waitingForAdvance).toBe(true));
  f.channel.receive(localDevQueryProcessControl(f.boot, 'close')); await f.channel.done;
  expect(f.channel.observation()).toMatchObject({ state: 'closed', busy: false });
  expect(f.sent).toEqual([f.staged, localDevQueryProcessControl(f.boot, 'closed')]);
  expect(f.close).toHaveBeenCalledTimes(1); expect(f.retire).not.toHaveBeenCalled();
});

it('fails closed on wrong advances, concurrent requests and untrusted owner errors without sending their text', async () => {
  for (const mode of ['advance', 'request', 'owner-error']) {
    const f = channelFixture();
    f.setRequest(async () => {
      if (mode === 'owner-error') throw new Error('NEUTRAL_PRIVATE_VALUE /private/neutral');
      const ack = await f.channel.staged(f.staged); return localDevQueryStageExchange('validated-stage', f.staged, ack.outputDigest);
    });
    f.channel.receive(f.body);
    if (mode !== 'owner-error') {
      await vi.waitFor(() => expect(f.channel.observation().waitingForAdvance).toBe(true));
      f.channel.receive(mode === 'request' ? f.body : { ...localDevQueryStageExchange('advance-stage', f.staged, digest), stageDigest: `sha256:${'f'.repeat(64)}` });
    }
    await expect(f.channel.done).rejects.toThrow('check=exchange'); expect(f.retire).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(f.channel.observation().busy).toBe(false));
    expect(JSON.stringify(f.sent)).not.toContain('NEUTRAL_PRIVATE_VALUE'); expect(JSON.stringify(f.sent)).not.toContain('/private/neutral');
  }
});

it('does not report closed when owner disposal or the terminal send fails', async () => {
  for (const mode of ['dispose', 'send']) {
    const f = channelFixture(mode === 'send' ? async () => { throw new Error('NEUTRAL_SEND_FAILURE'); } : undefined);
    if (mode === 'dispose') f.close.mockRejectedValueOnce(new Error('NEUTRAL_DISPOSE_FAILURE'));
    f.channel.receive(localDevQueryProcessControl(f.boot, 'close'));
    await expect(f.channel.done).rejects.toThrow('check=exchange'); expect(f.channel.observation().state).toBe('failed'); expect(f.retire).toHaveBeenCalledTimes(1);
  }
});


it('accepts only bound finite entry-failure phases and never reads refusal data hooks', () => {
  const boot = bootFixture(); let reads = 0;
  for (const phase of localDevQueryProcessFailurePhases) {
    const frame = localDevQueryProcessRefusal(boot, phase);
    expect(readLocalDevQueryProcessRefusal(JSON.parse(JSON.stringify(frame)), boot)).toEqual(frame);
    for (const bad of [{ ...frame, nonce: 'f'.repeat(64) }, { ...frame, binding: digest.replaceAll('a', 'f') },
      { ...frame, phase: 'PRIVATE/path/error' }, { ...frame, message: 'PRIVATE' }, { ...frame, get phase() { reads++; return phase; } },
      new Proxy(frame, { ownKeys() { reads++; throw Error('NEUTRAL_PROXY'); } })]) expect(readLocalDevQueryProcessRefusal(bad, boot)).toBeUndefined();
    expect(readLocalDevQueryProcessControl(frame, boot, 'ready')).toBeUndefined();
  }
  expect(reads).toBe(0);
  expect(() => Reflect.apply(localDevQueryProcessRefusal, undefined, [boot, 'not-closed'])).toThrow('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');
});

it('root boot binds the full immutable cold table while retaining the legacy boot shape unchanged',()=>{const base=bootFixture(),selection={...base.selection,rootModules:[{modulePath:base.selection.modulePath,baselineSource:base.selection.baselineSource},{modulePath:'/private/tmp/neutral/second.ts',baselineSource:'export const other=()=>1;'}]},policy={timeBudgetMs:base.timeBudgetMs,maximumGroupRssBytes:base.maximumGroupRssBytes},boot=localDevQueryProcessBoot(base.input,selection,base.nonce,policy);expect(readLocalDevQueryProcessBoot(JSON.parse(JSON.stringify(boot)))).toEqual(boot);expect(base.selection).not.toHaveProperty('rootModules');expect(boot.binding).not.toBe(base.binding);expect(Object.isFrozen(boot.selection.rootModules)).toBe(true);for(const rootModules of [[...selection.rootModules].reverse(),[selection.rootModules[0],{...selection.rootModules[1],baselineSource:'changed'}]])expect(readLocalDevQueryProcessBoot({...boot,selection:{...boot.selection,rootModules}})).toBeUndefined();});
it('refuses root boot missing its anchor, duplicate paths or hook-bearing rows without reading hooks',()=>{const base=bootFixture(),policy={timeBudgetMs:base.timeBudgetMs,maximumGroupRssBytes:base.maximumGroupRssBytes};let reads=0;for(const rootModules of [[],[{modulePath:'/private/tmp/neutral/other.ts',baselineSource:base.selection.baselineSource}],[{modulePath:base.selection.modulePath,baselineSource:base.selection.baselineSource},{modulePath:base.selection.modulePath,baselineSource:base.selection.baselineSource}],[{get modulePath(){reads++;return base.selection.modulePath;},baselineSource:base.selection.baselineSource}]])expect(()=>localDevQueryProcessBoot(base.input,{...base.selection,rootModules},base.nonce,policy)).toThrow('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');expect(reads).toBe(0);});
it('the same child channel correlates a root request and joins its staged/validated exchange',async()=>{let advance:(()=>void)|undefined;const f=channelFixture(async()=>{advance?.();},true);f.setRequest(async()=>{const ack=await f.channel.staged(f.staged);return localDevQueryStageExchange('validated-stage',f.staged,ack.outputDigest);});advance=()=>{advance=undefined;f.channel.receive(localDevQueryStageExchange('advance-stage',f.staged,digest));};f.channel.receive(f.body);await vi.waitFor(()=>expect(f.sent).toHaveLength(2));await vi.waitFor(()=>expect(f.channel.observation().busy).toBe(false));expect(f.request).toHaveBeenCalledWith(f.body,expect.any(Function));f.channel.receive(localDevQueryProcessControl(f.boot,'close'));await f.channel.done;expect(f.close).toHaveBeenCalledTimes(1);expect(f.retire).not.toHaveBeenCalled();});
it('a root child channel refuses a legacy source-only request before invoking the producer',async()=>{const f=channelFixture(undefined,true);f.channel.receive(localDevQueryBodyRequest(localDevQueryProcessSession(f.boot),1,'export const query=()=>2;'));await expect(f.channel.done).rejects.toThrow('check=exchange');expect(f.request).not.toHaveBeenCalled();expect(f.retire).toHaveBeenCalledTimes(1);});


it('binds a short initialization watchdog separately from the finite warm session in the boot data',()=>{
  const base=bootFixture(),boot=localDevQueryProcessBoot(base.input,base.selection,base.nonce,{timeBudgetMs:1800000,initializationBudgetMs:180000,maximumGroupRssBytes:base.maximumGroupRssBytes,proofDeadlineMs:60_000});
  expect(readLocalDevQueryProcessBoot(JSON.parse(JSON.stringify(boot)))).toEqual(boot);
  expect(boot.initializationBudgetMs).toBe(180000);expect(boot.timeBudgetMs).toBe(1800000);
  expect(boot.proofDeadlineMs).toBe(60_000); expect(boot.binding).toBe(base.binding);
  for(const proofDeadlineMs of [0,-1,NaN,Infinity,1.5,120_001])expect(readLocalDevQueryProcessBoot({...boot,proofDeadlineMs})).toBeUndefined();
  expect(readLocalDevQueryProcessBoot({...boot,timeBudgetMs:10_000,initializationBudgetMs:10_000})?.proofDeadlineMs).toBe(10_000);
  for(const value of [0,-1,NaN,Infinity,1.5,1800001])expect(readLocalDevQueryProcessBoot({...base,initializationBudgetMs:value})).toBeUndefined();
  const {initializationBudgetMs:_missing,...legacy}=boot;expect(readLocalDevQueryProcessBoot(legacy)).toBeUndefined();
});

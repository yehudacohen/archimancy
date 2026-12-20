// typecast-file-boundary: Real private scope/receipt component with synthetic
// non-executable artifact metadata. No bundle, process, provider or launch grant.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { GeneratedApplicationWorkflowArtifact } from '../src/application-workflows/types.js';
import { withLocalDevWorkflowQualificationEmission as withScope, captureLocalDevWorkflowEmission as capture,
  bindLocalDevWorkflowEmissionSource as bind, recordLocalDevWorkflowEmission as record, inspectLocalDevWorkflowEmission as inspect } from '../src/application-workflows/local-dev-emission.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
const output = 'export const neutral = 1;', generated = 'export const source = 2;';
const digest = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
function artifact(): GeneratedApplicationWorkflowArtifact { return { workerId:'worker.neutral',sourcePath:'/private/tmp/neutral-qualification/worker.mjs',digest:digest(output),sizeBytes:Buffer.byteLength(output) } as GeneratedApplicationWorkflowArtifact; }
it('leaves ordinary emission unselected without inspecting caller entries', () => {
  let reads = 0; const hostile = new Proxy([], { get() { reads++; throw new Error('private'); } });
  expect(capture(hostile,'kubernetes')).toBeUndefined(); expect(reads).toBe(0);
});
it('captures one exact Local contract, output and source without issuing authority', () => {
  const contract = localDevWorkflowContract(15,true), value = artifact();
  withScope(contract,() => { const token = capture([{ contract }],'local'); if (!token) throw new Error('NEUTRAL_TOKEN'); bind(token,contract,generated); expect(record(token,contract,value,generated,output)).toBe(value); });
  expect(inspect(value)).toEqual({ kind:'qualification-emission-candidate',workerId:value.workerId,sourcePath:value.sourcePath,digest:value.digest,
    sizeBytes:value.sizeBytes,generatedSourceDigest:digest(generated),membershipDigest:expect.stringMatching(/^sha256:[a-f0-9]{64}$/u) });
  expect(Object.isFrozen(value)).toBe(true); expect(Object.isFrozen(inspect(value))).toBe(true);
  for (const key of ['authority','credentials','generation','idle','channel','pid','tenant','source']) expect(inspect(value)).not.toHaveProperty(key);
});
it.each(['target','empty','extra','copy','reuse'])('refuses scope %s before source work', kind => {
  const contract = localDevWorkflowContract(1,false);
  withScope(contract,() => {
    if (kind === 'reuse') expect(capture([{ contract }],'local')).toBeDefined();
    const entries = kind === 'empty' ? [] : kind === 'extra' ? [{ contract },{ contract }] : [{ contract:kind === 'copy' ? { ...contract } : contract }];
    expect(() => capture(entries,kind === 'target' ? 'kubernetes' : 'local')).toThrow('check=selection');
  });
});
it('refuses empty membership/non-Local before invoking the callback', () => {
  let calls = 0; const contract = localDevWorkflowContract(0,false);
  expect(() => withScope(contract,() => { calls++; })).toThrow('check=selection');
  expect(() => withScope({ ...localDevWorkflowContract(1,false),executionTarget:'kubernetes' },() => { calls++; })).toThrow('check=selection'); expect(calls).toBe(0);
});
it('refuses copied/proxied preparations and exited scopes without inspecting properties', () => {
  const contract = localDevWorkflowContract(1,false); let gets = 0;
  const token = withScope(contract,() => { const token = capture([{ contract }],'local'); if (!token) throw new Error('NEUTRAL_TOKEN');
    for (const fake of [{ ...token },new Proxy(token,{ get() { gets++; throw new Error('private'); } })]) expect(() => bind(fake,contract,generated)).toThrow('check=preparation'); return token; });
  expect(() => bind(token,contract,generated)).toThrow('check=preparation'); expect(gets).toBe(0);
});
it('refuses membership drift, source rebinding, different source, bad output and repeated completion', () => {
  const tasks = [...localDevWorkflowContract(1,false).tasks], contract = { ...localDevWorkflowContract(1,false),tasks };
  withScope(contract,() => { const token = capture([{ contract }],'local'); if (!token) throw new Error('NEUTRAL_TOKEN'); bind(token,contract,generated);
    expect(() => bind(token,contract,generated)).toThrow('check=source'); expect(() => record(token,contract,artifact(),generated+' ',output)).toThrow('check=source');
    expect(() => record(token,contract,{ ...artifact(),digest:digest('foreign') },generated,output)).toThrow('check=output');
    expect(() => record(token,contract,{ ...artifact(),sourcePath:'relative.mjs' },generated,output)).toThrow('check=output');
    const first = tasks[0]; if (!first) throw new Error('NEUTRAL_TASK'); tasks[0] = { ...first,task:{ ...first.task,name:'changed' } };
    expect(() => record(token,contract,artifact(),generated,output)).toThrow('check=membership'); tasks[0] = first;
    const issued = record(token,contract,artifact(),generated,output); expect(inspect(issued)).toBeDefined(); expect(() => record(token,contract,artifact(),generated,output)).toThrow('check=preparation');
  });
});
it('copies, JSON and proxies cannot borrow exact artifact correspondence', () => {
  const contract = localDevWorkflowContract(1,false), value = artifact();
  withScope(contract,() => { const token = capture([{ contract }],'local'); if (!token) throw new Error('NEUTRAL_TOKEN'); bind(token,contract,generated); record(token,contract,value,generated,output); });
  let gets = 0; for (const fake of [{ ...value },JSON.parse(JSON.stringify(value)),new Proxy(value,{ get() { gets++; throw new Error('private'); } })]) expect(() => inspect(fake)).toThrow('check=artifact'); expect(gets).toBe(0);
});
it('isolates concurrent async scopes and leaves later normal emission unselected', async () => {
  const one = localDevWorkflowContract(1,false), two = localDevWorkflowContract(4,false);
  const tokens = await Promise.all([one,two].map(contract => withScope(contract,async () => { await Promise.resolve(); return capture([{ contract }],'local'); })));
  expect(tokens[0]).not.toBe(tokens[1]); expect(capture([{ contract:one }],'local')).toBeUndefined();
});
it('keeps qualification conditional in the maintained emitter and records only after packing', () => {
  const text = readFileSync(new URL('../src/application-workflows/emitter.ts',import.meta.url),'utf8');
  expect(text).toContain('if (!qualification) {');
  expect(text).toContain('prepareWorkflowWorkerBatch([entry],');
  expect(text).toContain('...(first.qualification ? [localDevWorkflowQualificationPlugin(first.generatedEntrypoint)] : [])');
  expect(text).toContain('qualification ? generatedLocalDevWorkflowQualificationSource(contract,registeredReaders)');
  expect(text).toContain('return recordLocalDevWorkflowEmission(worker.qualification,contract,artifact,generatedSource,retainedOutput);');
  expect(text.indexOf('const container = await emitGeneratedApplicationContainer(')).toBeLessThan(text.indexOf('return recordLocalDevWorkflowEmission('));
});

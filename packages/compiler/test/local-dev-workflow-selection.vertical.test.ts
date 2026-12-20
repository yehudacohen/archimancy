// typecast-file-boundary: Inert emitted metadata and exact real private scopes;
// no esbuild, compiler child, provider or executable is started.
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import type { GeneratedApplicationWorkflowArtifact } from '../src/application-workflows/types.js';
import { withLocalDevWorkflowQualificationSelection as select, emitSelectedLocalDevWorkflowEntries as emitSelected,
  captureLocalDevWorkflowEmission as capture, bindLocalDevWorkflowEmissionSource as bind,
  recordLocalDevWorkflowEmission as record, inspectLocalDevWorkflowEmission as inspect } from '../src/application-workflows/local-dev-emission.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
const hash = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const output = 'export const neutral=1;', source = 'export const generated=1;';
function entry(id: string) { const contract = localDevWorkflowContract(1,false); return { contract:{ ...contract,worker:{ ...contract.worker,id } },ownsProvider:true }; }
function harness() {
  const batches: string[][] = [], qualified: string[] = [];
  const emit: Parameters<typeof emitSelected>[2] = async entries => {
    batches.push(entries.map(entry => entry.contract.worker.id));
    const token = capture(entries,'local');
    return entries.map(({ contract }) => {
      const artifact = { workerId:contract.worker.id,sourcePath:`/private/tmp/neutral/${contract.worker.id}/runtime.mjs`,
        digest:hash(output),sizeBytes:Buffer.byteLength(output) } as GeneratedApplicationWorkflowArtifact;
      if (token) { qualified.push(contract.worker.id); bind(token,contract,source); return record(token,contract,artifact,source,output); }
      return artifact;
    });
  };
  return { batches,qualified,emit };
}
it('keeps the ordinary one-call corridor and does not inspect entries in the selector', async () => {
  const input = [entry('one'),entry('two')], h = harness();
  const artifacts = await emitSelected(input,'kubernetes',h.emit);
  expect(h.batches).toEqual([['one','two']]); expect(h.qualified).toEqual([]);
  for (const artifact of artifacts) expect(() => inspect(artifact)).toThrow('check=artifact');
  let reads = 0; const trap = new Proxy(input,{ get() { reads++; throw new Error('PRIVATE'); } });
  await emitSelected(trap,'kubernetes',async same => { expect(same).toBe(trap); return []; }); expect(reads).toBe(0);
});
it('selects exactly one genuine contract, leaves siblings ordinary and preserves declared order', async () => {
  const input = [entry('one'),entry('two'),entry('three')], h = harness();
  const result = await select('two',() => emitSelected(input,'local',h.emit));
  expect(h.batches).toEqual([['two'],['one','three']]); expect(h.qualified).toEqual(['two']);
  expect(result.value.map(value => value.workerId)).toEqual(['one','two','three']);
  const [one,two,three] = result.value; if (!one || !two || !three) throw new Error('NEUTRAL_ARTIFACTS');
  expect(inspect(two)).toBe(result.candidate);
  expect(() => inspect(one)).toThrow('check=artifact'); expect(() => inspect(three)).toThrow('check=artifact');
  expect(Object.isFrozen(result)).toBe(true);
});
it.each(['missing','duplicate','foreign-target','reused'])('refuses %s before another emission effect', async kind => {
  const one = entry('one'), h = harness();
  await expect(select('one',async () => {
    if (kind === 'reused') await emitSelected([one],'local',h.emit);
    return emitSelected(kind === 'missing' ? [entry('other')] : kind === 'duplicate' ? [one,one] : [one],kind === 'foreign-target' ? 'kubernetes' : 'local',h.emit);
  })).rejects.toThrow('check=selection');
  expect(h.batches.length).toBe(kind === 'reused' ? 1 : 0);
});
it('refuses a missing emitter, ordinary/copy result, or dropped sibling rather than labelling it qualified', async () => {
  await expect(select('one',async () => [])).rejects.toThrow('check=selection');
  const one = entry('one');
  for (const mode of ['none','copy','sibling']) {
    const h = harness();
    await expect(select('one',() => emitSelected([one,entry('two')],'local',async entries => {
      const values = await h.emit(entries);
      return mode === 'none' || mode === 'sibling' && entries[0]?.contract.worker.id === 'two' ? [] : mode === 'copy' ? values.map(value => ({ ...value })) : values;
    }))).rejects.toThrow('check=artifact');
  }
});
it('does not turn an async selection failure into an ordinary success or leak its scope', async () => {
  const h = harness();
  await expect(select('one',async () => { await Promise.resolve(); throw new Error('NEUTRAL_STOP'); })).rejects.toThrow('NEUTRAL_STOP');
  await emitSelected([entry('one')],'local',h.emit); expect(h.qualified).toEqual([]);
  const both = await Promise.all(['one','two'].map(id => select(id,() => emitSelected([entry(id)],'local',h.emit))));
  expect(both.map(value => value.candidate.workerId)).toEqual(['one','two']);
});

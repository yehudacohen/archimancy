// typecast-file-boundary: Opt-in fresh-built supplier module correspondence.
// Prototype-only SDK dispatch; no client init/worker/engine/network/credential.
// Canonical claim, bounded child and exact PID/group join belong to the owner.
import { expect, it } from 'vitest';
it.skipIf(process.env.ARCHIMANCY_LOCAL_HATCHET_ROOT_CANDIDATE_BUILT_GATE !== '1')('keeps built root dispatch and candidate batches in one supplier registry', async () => {
  // static-import-exception: loaded inside this test's isolated scope.
  const { HatchetClient } = await import('@hatchet-dev/typescript-sdk/v1/client/client.js');
  // static-import-exception: exercises the built package output.
  const root: typeof import('../src/local-dev-worker-root.js') = await import(new URL('../dist/local-dev-worker-root.js', import.meta.url).href);
  // static-import-exception: exercises the built package output.
  const candidates: typeof import('../src/local-dev-root-record-candidates.js') = await import(new URL('../dist/local-dev-root-record-candidates.js', import.meta.url).href);
  // static-import-exception: loaded after this test's mocks and module state are in place.
  const source = await import('../src/local-dev-root-record-candidates.js');
  const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let dispatched = 0;
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {}, runNoWait: async () => ({ runId: Promise.resolve(id(++dispatched)) }) }) as import('@hatchet-dev/typescript-sdk/v1/client/client.js').HatchetClient;
  const owner = root.prepareLocalDevHatchetRootDispatch(client);
  try {
    expect(() => candidates.prepareLocalDevHatchetRootRecordCandidates(owner)).toThrow('NOT_FENCED');
    for (let index = 0; index < 129; index++) await owner.gateway.start('neutral.root.v1', {});
    await owner.fenceRoots(); const cursor = candidates.prepareLocalDevHatchetRootRecordCandidates(owner), first = cursor.batch(0);
    expect(cursor.batchCount).toBe(2); expect(first.runIds).toEqual(Array.from({length:128},(_,n)=>id(n+1)));
    expect(cursor.batch(1).runIds).toEqual([id(129)]); expect(cursor.reprove(first)).toBe(first);
    expect(() => cursor.reprove(JSON.parse(JSON.stringify(first)))).toThrow('BATCH_UNREGISTERED');
    // A source/dist duplicate must refuse instead of silently accepting an
    // observation from another supplier module graph's nominal registry.
    expect(() => source.prepareLocalDevHatchetRootRecordCandidates(owner)).toThrow('ROOT_DISPATCH_UNREGISTERED');
    owner.resumeRoots(); await owner.fenceRoots(); expect(() => cursor.reprove(first)).toThrow('NOT_FENCED');
    expect(candidates.prepareLocalDevHatchetRootRecordCandidates(owner).batch(0).runIds).toEqual(first.runIds);
    expect(dispatched).toBe(129);
    console.info(JSON.stringify({gate:'built-root-candidate-module-correspondence',identifiedRoots:129,batches:2,copiedBatchRefused:true,
      sourceDistRegistryRefused:true,resumeRefenceInvalidates:true,selectedClient:false,worker:false,engine:false,ipcAuthority:false,idleProof:false}));
  } finally { await owner.closeDispatch(); }
}, 30_000);

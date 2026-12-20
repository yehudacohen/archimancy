// typecast-file-boundary: Opt-in fresh built supplier module-graph gate, with
// prototype-only SDK dispatch. No client init, actual worker/engine, pool or IPC.
// External runner holds the canonical host claim through exact PID/group join.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { expect, it } from 'vitest';
const enabled = process.env.ARCHIMANCY_LOCAL_DEV_WORKFLOW_ENTRY_BUILT_GATE === '1';
it.skipIf(!enabled)('connects built root/entry/sender/receiver in one canonical supplier graph', async () => {
  // static-import-exception: exercises the built package output.
  const rootModule: typeof import('../src/local-dev-worker-root.js') = await import(new URL('../dist/local-dev-worker-root.js',import.meta.url).href);
  // static-import-exception: exercises the built package output.
  const entryModule: typeof import('../src/local-dev-root-record-entry.js') = await import(new URL('../dist/local-dev-root-record-entry.js',import.meta.url).href);
  // static-import-exception: exercises the built package output.
  const receiverModule: typeof import('../src/local-dev-root-record-receiver.js') = await import(new URL('../dist/local-dev-root-record-receiver.js',import.meta.url).href);
  const { prepareLocalDevHatchetRootDispatch } = rootModule, { prepareLocalDevHatchetRootRecordEntry } = entryModule,
    { prepareLocalDevHatchetRootRecordReceiver } = receiverModule;
  const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
  let sequence = 0;
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config:{}, runNoWait:async () => ({ runId:Promise.resolve(id(++sequence)) }) }) as HatchetClient;
  const root = prepareLocalDevHatchetRootDispatch(client), entry = prepareLocalDevHatchetRootRecordEntry(root), channel = {};
  const session = { nonce:'a'.repeat(64), binding:`sha256:${'b'.repeat(64)}`, generation:1, request:1 };
  const receiver = prepareLocalDevHatchetRootRecordReceiver(channel,session,async () => {});
  let receipt: Awaited<ReturnType<typeof receiver.receive>> | undefined;
  try {
    for (let n = 0; n < 129; n++) await root.gateway.start('neutral.root.v1', {});
    await entry.request(session,async frame => { receipt = await receiver.receive(channel,JSON.parse(JSON.stringify(frame))); });
    expect((await receiver.reprove(receipt)).runIds).toEqual(Array.from({ length:129 },(_, n) => id(n+1)));
    expect(entry.observation().phase).toBe('sent');
    expect(root.gatewayAdmissionObservation()).toMatchObject({ state:'fenced',dispatchDrained:true });
    expect(root.observation()).toMatchObject({ state:'fenced',dispatchDrained:true });
    await expect(root.gateway.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED');
    await expect(entry.request(session,async () => {})).rejects.toThrow('ALREADY_USED');
    await expect(receiver.reprove({ ...receipt })).rejects.toThrow('UNREGISTERED');
    // static-import-exception: loaded after this test's mocks and module state are in place.
    const { prepareLocalDevHatchetRootDispatch: sourceRoot } = await import('../src/local-dev-worker-root.js');
    const foreignClient = Object.assign(Object.create(HatchetClient.prototype), { _config:{} }) as HatchetClient;
    const source = sourceRoot(foreignClient);
    try { expect(() => prepareLocalDevHatchetRootRecordEntry(source)).toThrow('ROOT_DISPATCH_UNREGISTERED'); }
    finally { await source.closeDispatch(); }
  } finally { await entry.close(); await receiver.close(); await root.closeDispatch(); }
  expect(sequence).toBe(129);
  expect(entry.observation().phase).toBe('closed'); expect(receiver.observation().phase).toBe('closed');
});

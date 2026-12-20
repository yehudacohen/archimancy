// typecast-file-boundary: Execute exact generated qualification initialization
// fragment with an inert prototype SDK client, maintained root/entry/sender and
// synthetic parent handle. No full emitted module, SDK init, worker or process.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../../runtime-hatchet/src/local-dev-worker-root.js';
import { prepareLocalDevHatchetRootRecordEntry } from '../../runtime-hatchet/src/local-dev-root-record-entry.js';
import { prepareLocalDevHatchetRootRecordReceiver } from '../../runtime-hatchet/src/local-dev-root-record-receiver.js';
import { createLocalDevHatchetRootRecordChildChannel } from '../../runtime-hatchet/src/local-dev-root-record-child-channel.js';
import { localDevRootRecordControl, readLocalDevRootRecordControl } from '../../runtime-hatchet/src/local-dev-root-record-protocol.js';
import { readLocalDevRootRecordFrame } from '../../runtime-hatchet/src/local-dev-root-record-wire.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { generatedLocalDevWorkflowQualificationSource } from '../src/application-workflows/source.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
const session = () => ({ nonce:'a'.repeat(64), binding:`sha256:${'b'.repeat(64)}`, generation:1, request:1 });
const runId = '10000000-0000-4000-8000-000000000001';
function fragment(source: string) {
  const module = ts.createSourceFile('workflow-worker.generated.ts', source, ts.ScriptTarget.Latest, true);
  const names = ['localDevRootDispatch','localDevRootTransferEntry','localDevRootTransferChannel'];
  const declarations = module.statements.filter((statement): statement is ts.VariableStatement => ts.isVariableStatement(statement))
    .filter(statement => statement.declarationList.declarations.length === 1 && statement.declarationList.declarations.some(declaration => ts.isIdentifier(declaration.name) && names.includes(declaration.name.text)));
  expect(declarations).toHaveLength(3);
  const entry = declarations[1]; expect(entry?.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)).toBe(true);
  const initializer = entry?.declarationList.declarations[0]?.initializer;
  expect(initializer && ts.isCallExpression(initializer) && initializer.expression.getText(module) === 'prepareLocalDevHatchetRootRecordEntry'
    && initializer.arguments.length === 1 && initializer.arguments[0]?.getText(module) === 'localDevRootDispatch').toBe(true);
  const factory = declarations[2]?.declarationList.declarations[0]?.initializer;
  expect(factory && ts.isArrowFunction(factory) && ts.isCallExpression(factory.body)
    && factory.body.expression.getText(module) === 'createLocalDevHatchetRootRecordChildChannel'
    && factory.body.arguments.length === 3 && factory.body.arguments[0]?.getText(module) === 'localDevRootTransferEntry').toBe(true);
  const javascript = ts.transpileModule(declarations.map(statement => `${statement.declarationList.getText(module)};`).join('\n'),
    { compilerOptions:{ target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext },reportDiagnostics:true });
  expect(javascript.diagnostics).toEqual([]);
  return `${javascript.outputText}\nreturn { root:localDevRootDispatch, entry:localDevRootTransferEntry, channel:localDevRootTransferChannel };`;
}
it.each(Array.from({ length:15 }, (_, n) => n+1).flatMap(mask => [false,true].map(callers => ({ mask,callers }))))(
  'connects exact generated root/entry/sender/parent-data receipt mask=$mask callers=$callers', async ({ mask,callers }) => {
    const source = generatedLocalDevWorkflowQualificationSource(localDevWorkflowContract(mask,callers), createApplicationRequiredNativeEnvironment());
    const dispatch = vi.fn(async () => ({ runId:Promise.resolve(runId) }));
    const client = Object.assign(Object.create(HatchetClient.prototype), { _config:{}, runNoWait:dispatch }) as HatchetClient;
    const result = new Function('hatchet','prepareLocalDevHatchetRootDispatch','prepareLocalDevHatchetRootRecordEntry','createLocalDevHatchetRootRecordChildChannel',fragment(source))(
      client,prepareLocalDevHatchetRootDispatch,prepareLocalDevHatchetRootRecordEntry,createLocalDevHatchetRootRecordChildChannel,
    ) as { root:ReturnType<typeof prepareLocalDevHatchetRootDispatch>; entry:ReturnType<typeof prepareLocalDevHatchetRootRecordEntry>;
      channel:(input:unknown,send:(frame:unknown) => Promise<void>) => ReturnType<typeof createLocalDevHatchetRootRecordChildChannel> };
    await result.root.gateway.start('neutral.root.v1', {});
    const channel = {}, current = vi.fn(async () => {}), receiver = prepareLocalDevHatchetRootRecordReceiver(channel,session(),current);
    let receipt: Awaited<ReturnType<typeof receiver.receive>> | undefined, joined = false;
    const child = result.channel(session(),async value => {
      const data = readLocalDevRootRecordFrame(value,session());
      if (data) {
        receipt = await receiver.receive(channel,JSON.parse(JSON.stringify(data)));
        child.receive(localDevRootRecordControl(session(),'accept-root-candidates',data.fenceRevision));
      } else {
        expect(receipt).toBeDefined();
        expect(readLocalDevRootRecordControl(value,session(),'root-candidates-joined',receipt?.fenceRevision)).toBeDefined();
        expect(result.entry.observation().phase).toBe('sent'); joined = true;
      }
    });
    try {
      child.receive(localDevRootRecordControl(session(),'request-root-candidates',0)); await child.completed;
      expect(joined).toBe(true); expect(() => result.channel(session(),async () => {})).toThrow('ALREADY_BOUND');
      expect((await receiver.reprove(receipt)).runIds).toEqual([runId]); expect(current).toHaveBeenCalledTimes(4);
      expect(result.root.observation()).toMatchObject({ state:'fenced',dispatchDrained:true });
      expect(result.root.gatewayAdmissionObservation()).toMatchObject({ state:'fenced',dispatchDrained:true });
      await expect(result.root.gateway.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED'); expect(dispatch).toHaveBeenCalledOnce();
      expect(source.indexOf('const localDevRootDispatch =')).toBeLessThan(source.indexOf('export const localDevRootTransferEntry ='));
      expect(source.indexOf('export const localDevRootTransferEntry =')).toBeLessThan(source.indexOf('const worker = await'));
      const module = ts.createSourceFile('workflow-worker.generated.ts',source,ts.ScriptTarget.Latest,true);
      const imports = module.statements.filter(ts.isImportDeclaration).filter(statement => statement.getText(module).includes('prepareLocalDevHatchetRootRecordEntry'));
      expect(imports).toHaveLength(1); expect(imports[0]?.getText(module)).toContain('archimancy-internal:local-dev-workflow-qualification');
      expect(source).not.toContain("process.on('message'"); expect(source).not.toContain('process.send(');
    } finally { await child.close(); await result.entry.close(); await receiver.close(); await result.root.closeDispatch(); }
  },
);

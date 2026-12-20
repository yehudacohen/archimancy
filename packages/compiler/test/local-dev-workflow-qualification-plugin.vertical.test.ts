// typecast-file-boundary: Inert esbuild callback registry only; no build/service/process or emitted module execution. Real fixed package resolution and production callbacks run.
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import type { OnLoadArgs, OnResolveArgs, PluginBuild } from 'esbuild';
import { expect, it } from 'vitest';
import { localDevWorkflowQualificationPlugin, localDevWorkflowQualificationSpecifier as specifier } from '../src/application-workflows/local-dev-qualification.js';
const entry = '/private/tmp/archimancy-neutral-qualification/workflow-worker.generated.ts';
async function fixture() {
  let resolve!: Parameters<PluginBuild['onResolve']>[1], load!: Parameters<PluginBuild['onLoad']>[1];
  await localDevWorkflowQualificationPlugin(entry).setup({
    onResolve(options, use) { expect(options.filter.test(specifier)).toBe(true); resolve = use; },
    onLoad(options, use) { expect(options.namespace).toBe('archimancy-local-dev-workflow-qualification'); load = use; },
  } as PluginBuild);
  const args: OnResolveArgs = { path: specifier, importer: entry, namespace: 'file', kind: 'import-statement', resolveDir: dirname(entry), pluginData: undefined, with: {} };
  const result = await resolve(args); if (!result?.namespace) throw new Error('NEUTRAL_RESOLUTION');
  const loadArgs: OnLoadArgs = { path: specifier, namespace: result.namespace, suffix: '', pluginData: result.pluginData, with: {} };
  return { resolve, load, args, loadArgs };
}
it('resolves only the owned static import to the fixed supplier dist helper with an exact local binding', async () => {
  const f = await fixture(), result = await f.load(f.loadArgs);
  const runtimeEntry = createRequire(import.meta.url).resolve('@archimancy/runtime-hatchet');
  expect(result).toEqual({ loader: 'js', resolveDir: dirname(runtimeEntry),
    contents: `export { prepareLocalDevHatchetCallbackDeclarations, inspectLocalDevHatchetCallbackDeclarations } from ${JSON.stringify(join(dirname(runtimeEntry), 'local-dev-worker-declarations.js'))};\nexport { prepareLocalDevHatchetRootDispatch, inspectLocalDevHatchetRootDispatch } from ${JSON.stringify(join(dirname(runtimeEntry), 'local-dev-worker-root.js'))};\nexport { prepareLocalDevHatchetRootRecordEntry } from ${JSON.stringify(join(dirname(runtimeEntry), 'local-dev-root-record-entry.js'))};\nexport { createLocalDevHatchetRootRecordChildChannel } from ${JSON.stringify(join(dirname(runtimeEntry), 'local-dev-root-record-child-channel.js'))};\nexport { attachLocalDevHatchetRootRecordChildPort } from ${JSON.stringify(join(dirname(runtimeEntry), 'local-dev-root-record-child-port.js'))};` });
  expect(Object.isFrozen(f.loadArgs.pluginData)).toBe(true);
});
it.each(['relative','dot','foreign-name','query','newline'])('refuses a noncanonical entry (%s)', shape => {
  const value = shape === 'relative' ? 'workflow-worker.generated.ts' : shape === 'dot' ? '/private/tmp/../tmp/workflow-worker.generated.ts' : shape === 'foreign-name' ? '/private/tmp/other.ts' : shape === 'query' ? `${entry}?debug` : `${entry}\n`;
  expect(() => localDevWorkflowQualificationPlugin(value)).toThrow('QUALIFICATION_ENTRY_REFUSED');
});
it.each(['sibling','namespace','dynamic','require','attribute','query'])('refuses a foreign import shape (%s) with a closed diagnostic', async shape => {
  const f = await fixture(), args = { ...f.args };
  if (shape === 'sibling') args.importer = '/private/tmp/private-source.ts';
  if (shape === 'namespace') args.namespace = 'foreign';
  if (shape === 'dynamic') args.kind = 'dynamic-import';
  if (shape === 'require') args.kind = 'require-call';
  if (shape === 'attribute') args.with = { type: 'json' };
  if (shape === 'query') args.path += '?private';
  expect(await f.resolve(args)).toEqual({ errors: [{ text: 'LOCAL_DEV_WORKFLOW_QUALIFICATION_RESOLVE_REFUSED' }] });
});
it.each(['copy','foreign-binding','path','namespace','suffix','attribute'])('refuses an unmatched virtual module load (%s)', async shape => {
  const f = await fixture(), args = { ...f.loadArgs };
  if (shape === 'copy') args.pluginData = { ...args.pluginData };
  if (shape === 'foreign-binding') args.pluginData = (await fixture()).loadArgs.pluginData;
  if (shape === 'path') args.path = 'foreign';
  if (shape === 'namespace') args.namespace = 'foreign';
  if (shape === 'suffix') args.suffix = '?private';
  if (shape === 'attribute') args.with = { type: 'json' };
  expect(await f.load(args)).toEqual({ errors: [{ text: 'LOCAL_DEV_WORKFLOW_QUALIFICATION_LOAD_REFUSED' }] });
});

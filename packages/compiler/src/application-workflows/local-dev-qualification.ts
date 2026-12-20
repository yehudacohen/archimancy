import { createRequire } from 'node:module';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { Plugin } from 'esbuild';

/** @internal Fixed virtual helper for unselected workflow qualification only. */
export const localDevWorkflowQualificationSpecifier = 'archimancy-internal:local-dev-workflow-qualification';
const namespace = 'archimancy-local-dev-workflow-qualification';
const requireModule = createRequire(import.meta.url);
const refused = (phase: 'ENTRY' | 'RESOLVE' | 'LOAD' | 'HELPER') => new Error(`LOCAL_DEV_WORKFLOW_QUALIFICATION_${phase}_REFUSED`);

/** @internal One qualification entry per build. Resolve only its static import
 * to the selected supplier package's fixed private dist module. No authored
 * source/path, environment override, global registry or package export. This is
 * lexical correspondence, not filesystem/source custody or provider authority.
 * A canonical build and bundled SDK-identity proof remain separate gates. */
export function localDevWorkflowQualificationPlugin(entryPath: string): Plugin {
  if (typeof entryPath !== 'string' || entryPath.length > 4096 || /[\0\r\n]/u.test(entryPath)
    || !isAbsolute(entryPath) || resolve(entryPath) !== entryPath || basename(entryPath) !== 'workflow-worker.generated.ts') throw refused('ENTRY');
  let runtimeEntry: string;
  try { runtimeEntry = requireModule.resolve('@archimancy/runtime-hatchet'); } catch { throw refused('HELPER'); }
  if (!isAbsolute(runtimeEntry) || basename(runtimeEntry) !== 'index.js' || basename(dirname(runtimeEntry)) !== 'dist') throw refused('HELPER');
  const helperPath = join(dirname(runtimeEntry), 'local-dev-worker-declarations.js');
  const rootPath = join(dirname(runtimeEntry), 'local-dev-worker-root.js');
  const entryModulePath = join(dirname(runtimeEntry), 'local-dev-root-record-entry.js');
  const childModulePath = join(dirname(runtimeEntry), 'local-dev-root-record-child-channel.js');
  const childPortPath = join(dirname(runtimeEntry), 'local-dev-root-record-child-port.js');
  const binding = Object.freeze({});
  return {
    name: 'archimancy-local-dev-workflow-qualification',
    setup(build) {
      build.onResolve({ filter: /^archimancy-internal:local-dev-workflow-qualification$/ }, args => {
        if (args.path !== localDevWorkflowQualificationSpecifier || args.importer !== entryPath || args.namespace !== 'file'
          || args.kind !== 'import-statement' || Object.keys(args.with ?? {}).length) return { errors: [{ text: refused('RESOLVE').message }] };
        return { path: localDevWorkflowQualificationSpecifier, namespace, pluginData: binding };
      });
      build.onLoad({ filter: /.*/, namespace }, args => {
        if (args.path !== localDevWorkflowQualificationSpecifier || args.namespace !== namespace || args.pluginData !== binding
          || args.suffix !== '' || Object.keys(args.with ?? {}).length) return { errors: [{ text: refused('LOAD').message }] };
        return { loader: 'js', resolveDir: dirname(runtimeEntry),
          contents: `export { prepareLocalDevHatchetCallbackDeclarations, inspectLocalDevHatchetCallbackDeclarations } from ${JSON.stringify(helperPath)};\nexport { prepareLocalDevHatchetRootDispatch, inspectLocalDevHatchetRootDispatch } from ${JSON.stringify(rootPath)};\nexport { prepareLocalDevHatchetRootRecordEntry } from ${JSON.stringify(entryModulePath)};\nexport { createLocalDevHatchetRootRecordChildChannel } from ${JSON.stringify(childModulePath)};\nexport { attachLocalDevHatchetRootRecordChildPort } from ${JSON.stringify(childPortPath)};` };
      });
    },
  };
}

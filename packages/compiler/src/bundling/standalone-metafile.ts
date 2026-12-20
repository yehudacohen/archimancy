import { resolve } from 'node:path';
import type { Metafile } from 'esbuild';

/** @internal Scope a standalone entry's recorded input closure, including tree-shaken parsed modules. */
export function standaloneEntryMetafile(meta: Metafile, entryPoint: string, sourcePath: string, sourceMapPath: string, canonicalEntryPoint = entryPoint, workingDirectory = process.cwd()): Metafile {
  const entryPoints = new Set([resolve(workingDirectory, entryPoint), resolve(workingDirectory, canonicalEntryPoint)]);
  const entry = Object.entries(meta.outputs).find(([path, output]) => resolve(workingDirectory, path) === resolve(workingDirectory, sourcePath)
    && output.entryPoint !== undefined && entryPoints.has(resolve(workingDirectory, output.entryPoint)));
  if (!entry?.[1].entryPoint) throw new Error('WORKFLOW_RUNTIME_BATCH_ENTRY_UNRESOLVED');
  const root = Object.keys(meta.inputs).find(path => resolve(workingDirectory, path) === resolve(workingDirectory, entry[1].entryPoint ?? ''));
  if (!root) throw new Error('WORKFLOW_RUNTIME_BATCH_INPUT_UNRESOLVED');
  const inputs: Metafile['inputs'] = Object.create(null);
  // Metadata can contain a deep parsed import chain even when few bytes survive
  // tree-shaking. Keep the original depth-first order without recursion: full
  // compilation must not depend on the JavaScript call-stack size. This is
  // metadata scoping, not a complete dependency/content or reuse proof.
  const pending = [root];
  while (pending.length) {
    const path = pending.pop();
    if (path === undefined || Object.hasOwn(inputs, path)) continue;
    const input = meta.inputs[path];
    if (!input) throw new Error('WORKFLOW_RUNTIME_BATCH_INPUT_UNRESOLVED');
    inputs[path] = input;
    for (let index = input.imports.length - 1; index >= 0; index--) {
      const imported = input.imports[index];
      if (!imported) throw new Error('WORKFLOW_RUNTIME_BATCH_INPUT_UNRESOLVED');
      if (!imported.external) pending.push(imported.path);
    }
  }
  const wanted = new Set([resolve(workingDirectory, sourcePath), resolve(workingDirectory, sourceMapPath)]);
  const outputs: Metafile['outputs'] = Object.create(null);
  for (const [path, output] of Object.entries(meta.outputs)) if (wanted.has(resolve(workingDirectory, path))) {
    if (output.imports.some(imported => !imported.external)) throw new Error('WORKFLOW_RUNTIME_BATCH_SHARED_CHUNK_FORBIDDEN');
    outputs[path] = output;
  }
  if (Object.keys(outputs).length !== 2) throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_UNRESOLVED');
  return { inputs, outputs };
}

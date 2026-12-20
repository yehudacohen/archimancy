import { assertWorkflowGeneratedInputsCurrent, type WorkflowGeneratedInput } from './generated-input.js';
import { applicationBuildPluginInputName, decodeApplicationBuildPluginInputObservation, decodeApplicationBuildInputObservation } from '../bundling/application-build-input-observation.js';
import { realpath } from 'node:fs/promises';
import { resolve } from 'node:path';
import type { BuildOptions, Metafile } from 'esbuild';
import { applicationBuildInputLoader } from '../bundling/application-build-input-loader.js';
import { currentArtifactWitnessSession, type ArtifactWitnessSnapshot } from '../bundling/artifact-build-witnesses.js';
import type { ArtifactBuildOutput } from '../bundling/artifact-build-cache.js';
import { describeArtifactOutputPlacement } from '../bundling/artifact-output-placement.js';
import { build } from '../bundling/observed-esbuild.js';
import { standaloneEntryMetafile } from '../bundling/standalone-metafile.js';

/** Prepared by the owning workflow emitter, never a target selector or grant. */
export interface PreparedWorkflowBuildTarget {
  readonly generatedInputs?: readonly WorkflowGeneratedInput[];
  readonly pluginInputs?: ArtifactWitnessSnapshot['virtual'];
  readonly workerId: string;
  readonly name: string;
  readonly generatedEntrypoint: string;
  readonly sourcePath: string;
  readonly sourceMapPath: string;
}

/** @internal The existing standalone batch build and actual per-target SDK
 * input association. Capture original prepared identities BEFORE the first
 * await; do not reconstruct consumed membership from current desired entries.
 * No output is evaluated, reread as an input or considered reusable here.
 *
 * The caller still owns fresh preparation, generated-contract identity,
 * configuration/resolver/plugin/unit closure, finalization and publication.
 * Scoped metafiles are DATA, not content or currentness proof.
 */
export async function buildPreparedWorkflowBatch<T extends PreparedWorkflowBuildTarget>(
  prepared: readonly T[],
  outDir: string,
  options: Omit<BuildOptions, 'entryPoints' | 'outdir' | 'outExtension' | 'splitting'>,
): Promise<readonly Readonly<{ worker: T; metafile: Metafile; workingDirectory?: string; witness?: ArtifactWitnessSnapshot; pluginInputs?: ArtifactWitnessSnapshot['virtual']; outputs?: readonly ArtifactBuildOutput[] }>[]> {
  const captured = prepared.map(worker => Object.freeze({
    worker, workerId: worker.workerId, name: worker.name, generatedEntrypoint: worker.generatedEntrypoint,
    sourcePath: worker.sourcePath, sourceMapPath: worker.sourceMapPath,
  }));
  if (!captured.length) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
  if (captured.length > 2) throw new Error('WORKFLOW_RUNTIME_BATCH_SIZE_INVALID');
  const expected = new Set(captured.flatMap(worker => [resolve(worker.sourcePath), resolve(worker.sourceMapPath)]));
  if (expected.size !== captured.length * 2 || new Set(captured.map(worker => worker.generatedEntrypoint)).size !== captured.length) {
    throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_COLLISION');
  }
  const assertIdentities = () => {
    for (const selected of captured) {
      if (selected.worker.workerId !== selected.workerId || selected.worker.name !== selected.name || selected.worker.generatedEntrypoint !== selected.generatedEntrypoint
        || selected.worker.sourcePath !== selected.sourcePath || selected.worker.sourceMapPath !== selected.sourceMapPath) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
    }
  };
  const witness = currentArtifactWitnessSession();
  const expectedGenerated = new Map<string, WorkflowGeneratedInput>();
  const expectedPlugins = new Map<string, ArtifactWitnessSnapshot['virtual'][number]>();
  if (witness) {
    let members = 0, metadataBytes = 0;
    for (const selected of captured) {
      const plugins = selected.worker.pluginInputs;
      if (plugins) {
        const names = new Set<string>();
        if (plugins.length > 16384) witness.ineligible('witness-bound');
        else for (const row of plugins) {
          if (++members > 16384) { witness.ineligible('witness-bound'); break; }
          const frame = decodeApplicationBuildPluginInputObservation(row.label);
          metadataBytes += typeof row.label === 'string' ? Buffer.byteLength(row.label) + 128 : 128;
          if (metadataBytes > 4 * 1024 * 1024) { witness.ineligible('witness-bound'); break; }
          if (!frame || !/^[a-f0-9]{64}$/u.test(row.digest)) { witness.ineligible('plugin-unclosed'); continue; }
          const name = applicationBuildPluginInputName(frame), prior = expectedPlugins.get(name);
          if (names.has(name)) witness.ineligible('plugin-unclosed'); names.add(name);
          if (prior && (prior.label !== row.label || prior.digest !== row.digest)) witness.ineligible('input-changed');
          expectedPlugins.set(name, Object.freeze({ label: row.label, digest: row.digest }));
        }
      }
      const generated = selected.worker.generatedInputs;
      if (!generated) continue;
      if (generated.length > 16384) { witness.ineligible('witness-bound'); continue; }
      for (const row of generated) {
        if (++members > 16384) { witness.ineligible('witness-bound'); break; }
        if (typeof row.path !== 'string' || row.path.length > 32768 || /[\0\r\n]/u.test(row.path) || resolve(row.path) !== row.path
          || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/u.test(row.digest)) {
          witness.ineligible('plugin-unclosed'); continue;
        }
        metadataBytes += Buffer.byteLength(row.path) + 128;
        if (metadataBytes > 4 * 1024 * 1024) { witness.ineligible('witness-bound'); break; }
        const prior = expectedGenerated.get(row.path);
        if (prior && (prior.bytes !== row.bytes || prior.digest !== row.digest)) witness.ineligible('input-changed');
        expectedGenerated.set(row.path, Object.freeze({ path: row.path, bytes: row.bytes, digest: row.digest }));
      }
    }
  }

  const pluginInputs = Object.freeze([...expectedPlugins.values()]);
  const workingDirectory = options.absWorkingDir ?? process.cwd();
  // Capture the original SDK invocation and output-delivery decision BEFORE
  // the new current-input awaits. Do not select later caller property values.
  // This is the existing shallow options capture, not deep plugin/config proof.
  const bytesRequested = options.write === false;
  const buildOptions: BuildOptions & { metafile: true } = {
    ...options,
    ...(witness ? { absWorkingDir: workingDirectory, plugins: [...options.plugins ?? [], applicationBuildInputLoader(witness, undefined, pluginInputs)] } : {}),
    entryPoints: captured.map(worker => ({ in: worker.generatedEntrypoint, out: worker.name + '/workflow-worker' })),
    outdir: outDir, outExtension: { '.js': '.mjs' }, splitting: false, metafile: true,
  };
  // Fresh original generated bytes BEFORE target compilation, not a later
  // desired-file reconstruction. Actual parser/SDK witnesses below remain
  // separate and must still match; this check issues no complete closure.
  if (witness && expectedGenerated.size) await assertWorkflowGeneratedInputsCurrent([...expectedGenerated.values()]);
  assertIdentities();
  const result = await build(buildOptions);
  if (Object.keys(result.metafile.outputs).some(path => !expected.has(resolve(workingDirectory, path)))
    || Object.keys(result.metafile.outputs).length !== expected.size) {
    throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_UNEXPECTED');
  }
  let outputBytes: readonly ArtifactBuildOutput[] | undefined;
  if (bytesRequested) {
    // Bind actual SDK-returned bytes before any subsequent await. These are
    // compiler output DATA, never a reread reconstruction of consumed inputs.
    if (!result.outputFiles || result.outputFiles.length !== expected.size) throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_UNEXPECTED');
    const original = result.outputFiles.map(file => ({ path: file.path, contents: file.contents, mode: 0o600 }));
    if (original.some(file => !expected.has(file.path)
      || !Object.entries(result.metafile.outputs).some(([path, metadata]) => resolve(workingDirectory, path) === file.path && metadata.bytes === file.contents.byteLength))) {
      throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_UNEXPECTED');
    }
    const first = captured[0]; if (!first) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
    const before = describeArtifactOutputPlacement(outDir, first.sourcePath, original);
    const copied = original.map(file => Object.freeze({ path: file.path, mode: file.mode, contents: new Uint8Array(file.contents) }));
    if (describeArtifactOutputPlacement(outDir, first.sourcePath, copied).digest !== before.digest) throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_CHANGED');
    outputBytes = Object.freeze(copied);
  }
  assertIdentities();
  const consumed = witness?.snapshot();
  if (consumed) for (const row of consumed.virtual) {
    const pluginFrame = decodeApplicationBuildPluginInputObservation(row.label);
    const plugin = pluginFrame && expectedPlugins.get(applicationBuildPluginInputName(pluginFrame));
    if (plugin && (plugin.label !== row.label || plugin.digest !== row.digest)) throw new Error('WORKFLOW_RUNTIME_BATCH_PLUGIN_INPUT_CHANGED');
    const frame = decodeApplicationBuildInputObservation(row.label);
    const expected = frame && expectedGenerated.get(frame.path);
    if (frame && expected && (expected.bytes !== frame.bytes || expected.digest !== row.digest)) {
      throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATED_INPUT_CHANGED');
    }
  }

  const scoped: Readonly<{ worker: T; metafile: Metafile; workingDirectory?: string; witness?: ArtifactWitnessSnapshot; pluginInputs?: ArtifactWitnessSnapshot['virtual']; outputs?: readonly ArtifactBuildOutput[] }>[] = [];
  for (const selected of captured) {
    const metafile = standaloneEntryMetafile(result.metafile, selected.generatedEntrypoint,
      selected.sourcePath, selected.sourceMapPath, await realpath(selected.generatedEntrypoint), workingDirectory);
    scoped.push(Object.freeze({ worker: selected.worker, metafile, ...(consumed ? { workingDirectory, witness: consumed, pluginInputs } : {}),
      ...(outputBytes ? { outputs: Object.freeze(outputBytes.filter(output => output.path === selected.sourcePath || output.path === selected.sourceMapPath)) } : {}) }));
  }
  // All actual build and per-entry scope work has joined before the caller can
  // begin finalization. A later scope failure cannot publish an earlier target.
  assertIdentities();
  return Object.freeze(scoped);
}

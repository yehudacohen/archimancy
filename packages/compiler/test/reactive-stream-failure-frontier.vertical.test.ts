// Real emitter and filesystem; bundler/environment ports inject finite neutral
// faults. Generated source/payload is DATA and is never imported or evaluated.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Metafile } from 'esbuild';
import type { Result } from '@archimancy/core';
import { afterEach, expect, it, vi } from 'vitest';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';
import { emitGeneratedApplicationReactive, type GeneratedApplicationReactiveArtifact } from '../src/application-reactive/index.js';
import { observeCompilationPhase } from '../src/pipeline/compilation-observation.js';
import { issuedCompilerEmissionResultFailure, withCompilerArtifactEmissionResult } from '../src/pipeline/compiler-emission-failure.js';
import { redactedCompilerFailureMessage } from '../src/pipeline/compiler-failure-cause.js';
import { throwLocalRuntimeCompilerEmissionFailure } from '../src/application-containers/execution-file-diagnostic.js';
import { localRuntimeCompilerFailureReply } from '../src/pipeline/local-runtime-compiler-failure-reply.js';
import { type LocalRuntimeCompilerProcessRequest, localRuntimeCompilerBinding, localRuntimeCompilerFailureReplyError, LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION } from '../src/pipeline/local-runtime-compiler-process.js';

const ports = vi.hoisted(() => ({
  fault: '', builds: 0,
  // A first line with a path, an assignment and URL credentials, then private text on later lines.
  cause: new Error(`NEUTRAL_FRONTIER_FAULT /private/PRIVATE_DIRECTORY/file.ts NEUTRAL_KEY=PRIVATE_VALUE https://neutral:PRIVATE_PASSWORD@neutral.test/x ${'n'.repeat(400)}\nPRIVATE_SECOND_LINE`),
}));
vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>();
  return { ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      const path = String(args[0]);
      if ((ports.fault === 'callbacks' && path.endsWith('/handle.generated.ts'))
        || (ports.fault === 'source' && path.endsWith('/stream-processor.generated.ts'))) throw ports.cause;
      return actual.writeFile(...args);
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      if (ports.fault === 'artifact' && String(args[0]).endsWith('/runtime.mjs')) throw ports.cause;
      return actual.readFile(...args);
    },
  };
});
vi.mock('../src/application-callable-provider-runtime.js', async original => {
  const actual = await original<typeof import('../src/application-callable-provider-runtime.js')>();
  return { ...actual, applicationCallableProviderEnvironment: (...args: Parameters<typeof actual.applicationCallableProviderEnvironment>) => {
    if (ports.fault === 'runtime-contract') throw ports.cause;
    return actual.applicationCallableProviderEnvironment(...args);
  } };
});
vi.mock('../src/bundling/local-dev-reactive-build-owner.js', async original => {
  const actual = await original<typeof import('../src/bundling/local-dev-reactive-build-owner.js')>();
  return { ...actual, buildReactive: async (options: Parameters<typeof actual.buildReactive>[0]) => {
    ports.builds++;
    if (ports.fault === 'batch') throw ports.cause;
    const meta: Metafile = { inputs: {}, outputs: {} };
    if (ports.fault === 'outputs') return { metafile: meta, errors: [], warnings: [] };
    if (!Array.isArray(options.entryPoints) || typeof options.outdir !== 'string') throw new Error('NEUTRAL_BUNDLER_SHAPE');
    // static-import-exception: loaded inside this test's isolated scope.
    const fs = await import('node:fs/promises');
    for (const entry of options.entryPoints) {
      if (typeof entry !== 'object' || entry === null || typeof entry.in !== 'string' || typeof entry.out !== 'string') throw new Error('NEUTRAL_ENTRY_SHAPE');
      const path = resolve(options.outdir, entry.out + '.mjs');
      const text = 'export const neutral = true;\n';
      await fs.writeFile(path, text); await fs.writeFile(path + '.map', '{}\n');
      meta.inputs[entry.in] = { bytes: 1, imports: [] };
      meta.outputs[path] = { bytes: Buffer.byteLength(text), imports: [], exports: ['neutral'], entryPoint: entry.in, inputs: { [entry.in]: { bytesInOutput: 1 } } };
      meta.outputs[path + '.map'] = { bytes: 3, imports: [], exports: [], inputs: {} };
    }
    return { metafile: meta, errors: [], warnings: [] };
  } };
});
afterEach(() => { ports.fault = ''; ports.builds = 0; });
async function emittedResult(options: Parameters<typeof emitGeneratedApplicationReactive>[0]): Promise<Result<readonly GeneratedApplicationReactiveArtifact[]>> {
  return { ok: true, value: await emitGeneratedApplicationReactive(options) };
}


const request = (): LocalRuntimeCompilerProcessRequest => {
  const hash = 'a'.repeat(64), input = { entrypoint: '/neutral/application.ts', compositionName: 'composition', profile: 'neutral', outDir: '/neutral/output',
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash,
    retainedOutputBudgetBytes: 700 * 1024 * 1024, configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  return { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'b'.repeat(64), binding: localRuntimeCompilerBinding(input), input,
    timeBudgetMs: 1000, maximumGroupRssBytes: 8192 * 1024 * 1024 };
};
function bridge(error: unknown): unknown {
  try { throwLocalRuntimeCompilerEmissionFailure(error); } catch (cause) { return cause; }
}

// Emission failures carry a bounded, redacted cause in the private compiler
// refusal (6e7af87b, accepted in coordination DECISIONS Nov 18). The cause is
// the first line only, at most 300 characters, with absolute paths,
// NAME=value assignments and URL credentials redacted. The parent's refusal
// message stays the closed code; the original error stays in this process.
it.each([
  ['layout', 'reactive-stream-layout', 0, 'REACTIVE_RUNTIME_BATCH_OUTPUT_COLLISION'],
  ['contracts', 'reactive-stream-contracts', 0, undefined],
  ['aws-group', 'reactive-stream-contracts', 0, undefined],
  ['callbacks', 'reactive-stream-callbacks', 0, 'NEUTRAL_FRONTIER_FAULT'],
  ['source', 'reactive-stream-source', 0, 'NEUTRAL_FRONTIER_FAULT'],
  ['runtime-contract', 'reactive-stream-runtime-contract', 0, 'NEUTRAL_FRONTIER_FAULT'],
  ['batch', 'reactive-stream-batch', 1, 'NEUTRAL_FRONTIER_FAULT'],
  ['outputs', 'reactive-stream-batch', 1, 'RUNTIME_ENTRY_GROUP_ENTRY_UNRESOLVED'],
  ['artifact', 'reactive-stream-artifact', 1, 'NEUTRAL_FRONTIER_FAULT'],
] as const)('retains actual stream emitter %s frontier with only a bounded, redacted private cause', async (fault, check, builds, code) => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-stream-frontier-'));
  try {
    ports.fault = fault; ports.builds = 0;
    const initial = reactiveProcessorGraphFixture('event', fault === 'contracts' ? 0 : 2, 8);
    const processor = initial.nodes.find(node => node.kind === 'streamProcessor');
    if (!processor) throw new Error('NEUTRAL_PROCESSOR_REQUIRED');
    const graph = fault === 'layout'
      ? { ...initial, nodes: [...initial.nodes, { ...processor, id: 'streamProcessor.neutral-collision' }] }
      : fault === 'aws-group'
        ? { ...initial, nodes: initial.nodes.map(node => node === processor ? { ...processor, processorGroup: 'neutral-shared' } : node) }
        : initial;
    const result = await withCompilerArtifactEmissionResult(() => observeCompilationPhase('emit-reactive', () =>
      emittedResult({ graph, outDir: root, entrypoint: import.meta.filename, executionTarget: fault === 'aws-group' ? 'aws-local' : 'local' })));
    expect(result.ok).toBe(false); if (result.ok) throw new Error('NEUTRAL_FAILURE_REQUIRED');
    const issued = issuedCompilerEmissionResultFailure(result.error);
    const { cause, ...closed } = issued?.emissionFailure ?? {};
    expect(closed).toEqual({ phase: 'emit-reactive', category: 'emission-boundary', check });
    // Bounded and redacted: one line, at most 800 characters, already in redacted form.
    expect(cause?.errorClass).toBe('Error');
    expect(cause?.code).toBe(code);
    expect(cause?.message).toBeTypeOf('string');
    expect(cause?.message?.length).toBeLessThanOrEqual(800);
    expect(cause?.message).toBe(redactedCompilerFailureMessage(cause?.message ?? ''));
    expect(cause?.message).not.toMatch(/[\r\n]/u);
    if (code === 'NEUTRAL_FRONTIER_FAULT') {
      expect(cause?.message).toBe(redactedCompilerFailureMessage(ports.cause.message));
      expect(cause?.message).toMatch(/^NEUTRAL_FRONTIER_FAULT <path>\/file\.ts NEUTRAL_KEY=<redacted> https:/u);
      expect(cause?.message?.length).toBeLessThanOrEqual(800);
    }
    // Private refusal only: the child's reply frame carries the redacted cause and
    // nothing else; the parent's refusal message is the closed code, and the
    // original error is a non-enumerable, process-local cause.
    const thrown = bridge(result.error);
    expect(Object.getOwnPropertyDescriptor(thrown, 'cause')?.enumerable).toBe(false);
    const req = request(), frame = localRuntimeCompilerFailureReply(thrown, req);
    expect(frame).toMatchObject({ ok: false, code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure: issued?.emissionFailure });
    const parent = localRuntimeCompilerFailureReplyError(frame, req);
    expect(parent.message).toBe('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
    expect(parent).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', emissionFailure: issued?.emissionFailure });
    for (const projected of [frame, thrown, parent]) {
      expect(JSON.stringify(projected)).not.toContain('PRIVATE_');
      expect(JSON.stringify(projected)).not.toContain(root);
    }
    expect(ports.builds).toBe(builds);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('keeps successful stream artifact bytes and leaves no failure identity on success', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-stream-success-'));
  try {
    const result = await withCompilerArtifactEmissionResult(() => emittedResult({
      graph: reactiveProcessorGraphFixture('event', 2, 8), outDir: root,
      entrypoint: import.meta.filename, executionTarget: 'local',
    }));
    expect(result.ok).toBe(true); if (!result.ok) throw new Error('NEUTRAL_SUCCESS_REQUIRED');
    expect(result.value).toHaveLength(1); expect(result.value[0]?.kind).toBe('streamProcessorWorker');
    expect(result.value[0]?.sizeBytes).toBe(Buffer.byteLength('export const neutral = true;\n'));
    expect(ports.builds).toBe(1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

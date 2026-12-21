// typecast-file-boundary: Neutral serialized graph fixture exercises the REAL
// reactive emitter; it grants no API/native physical or credential authority.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationGraph } from '@archimancy/core';
import { expect, it } from 'vitest';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { reactiveProcessorGraphFixture as fixture } from './fixtures/reactive-processor-graph.js';
import { emitGeneratedApplicationReactive, type GeneratedApplicationReactiveArtifact } from '../src/application-reactive/index.js';

async function emit(graph: ApplicationGraph, target: 'local' | 'kubernetes' | 'aws-local', inspect: (source: string, artifact: GeneratedApplicationReactiveArtifact) => void) {
  const output = await mkdtemp(join(tmpdir(), 'archimancy-neutral-reactive-capacity-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: output,
      entrypoint: import.meta.filename, executionTarget: target });
    const artifact = artifacts.find(value => value.kind === 'streamProcessorWorker');
    if (!artifact) throw new Error('Missing real stream-processor artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'stream-processor.generated.ts'), 'utf8');
    inspect(source, artifact);
  } finally { await rm(output, { recursive: true, force: true }); }
}

function selectedControls(source: string, environment: Readonly<Record<string, string>>) {
  const parsed = ts.createSourceFile('generated.ts', source, ts.ScriptTarget.Latest, true);
  const declarations = parsed.statements.filter(statement =>
    (ts.isFunctionDeclaration(statement) && (statement.name?.text === 'requiredEnv' || statement.name?.text === 'requiredIntegerEnv'))
    || (ts.isVariableStatement(statement) && statement.declarationList.declarations.some(declaration =>
      ts.isIdentifier(declaration.name) && ['processorConcurrency', 'processorMaxAckPending'].includes(declaration.name.text))));
  expect(declarations).toHaveLength(4);
  const script = declarations.map(statement => statement.getText(parsed)).join('\n');
  return runInNewContext(script + '; ({ concurrency: processorConcurrency, maxAckPending: processorMaxAckPending })', { process: { env: environment } });
}

it.each([['event', 3, 37], ['batch', 7, 113]] as const)('actual Local %s emitter uses selected concrete capacity without required capacity env', async (invocation, concurrency, maxAckPending) => {
  await emit(fixture(invocation, concurrency, maxAckPending), 'local', source => {
    expect(source).toContain(`const processorConcurrency = ${concurrency};`);
    expect(source).toContain(`const processorMaxAckPending = ${maxAckPending};`);
    expect(source).not.toContain("requiredIntegerEnv('ARCHIMANCY_PROCESSOR_CONCURRENCY'");
    expect(source).not.toContain("requiredIntegerEnv('ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING'");
    expect(selectedControls(source, {})).toEqual({ concurrency, maxAckPending });
    expect(selectedControls(source, { ARCHIMANCY_PROCESSOR_CONCURRENCY: '64', ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING: '65536' })).toEqual({ concurrency, maxAckPending });
    expect(source).toContain('concurrency: processorConcurrency');
    expect(source).toContain(invocation === 'batch' ? 'runApplicationStreamBatchProcessor' : 'runApplicationStreamProcessor');
    // Genuine DB/credential slots stay required; removing ambient capacity
    // dependency must not become a blanket environment-default change.
    expect(source).toContain('const databaseUrl = requiredEnv("NEUTRAL_DATABASE_URL")');
  });
}, 60_000);

it.each(['kubernetes', 'aws-local'] as const)('actual %s emitter retains required integer env bounds for deployment projection', async target => {
  await emit(fixture('event', 5, 91), target, source => {
    expect(() => selectedControls(source, {})).toThrow('Missing required environment variable ARCHIMANCY_PROCESSOR_CONCURRENCY');
    expect(() => selectedControls(source, { ARCHIMANCY_PROCESSOR_CONCURRENCY: '5' })).toThrow('Missing required environment variable ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING');
    expect(() => selectedControls(source, { ARCHIMANCY_PROCESSOR_CONCURRENCY: '5', ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING: '4' })).toThrow('ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING must be 5..65536');
    expect(selectedControls(source, { ARCHIMANCY_PROCESSOR_CONCURRENCY: '5', ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING: '91' })).toEqual({ concurrency: 5, maxAckPending: 91 });
    expect(source).toContain("const processorConcurrency = requiredIntegerEnv('ARCHIMANCY_PROCESSOR_CONCURRENCY', 1, 64);");
    expect(source).toContain("const processorMaxAckPending = requiredIntegerEnv('ARCHIMANCY_PROCESSOR_MAX_ACK_PENDING', processorConcurrency, 65536);");
  });
}, 60_000);

it.each([
  [undefined, 37], [3, undefined], [Infinity, 37], [3, Infinity], [0, 37], [65, 100], [1.5, 37], [NaN, 37], [3, 2], [3, 65537], [3, 4.5],
  ['${schema.spec.capacity}', 37], [3, '${schema.spec.maxAckPending}'],
] as const)('Local emitter refuses unresolved/out-of-range selected capacity %s/%s instead of env fallback', async (concurrency, maxAckPending) => {
  const output = await mkdtemp(join(tmpdir(), 'archimancy-neutral-refused-capacity-'));
  try {
    await expect(emitGeneratedApplicationReactive({ graph: fixture('event', concurrency, maxAckPending),
      outDir: output, entrypoint: import.meta.filename, executionTarget: 'local' })).rejects.toThrow(/(?:Local stream processor concurrency and maxAckPending|Canonical JSON requires a finite number)/u);
  } finally { await rm(output, { recursive: true, force: true }); }
}, 60_000);

it('names the refused processor and numeric controls without printing unresolved strings or control characters', async () => {
  const output = await mkdtemp(join(tmpdir(), 'archimancy-neutral-control-diagnostic-'));
  try {
    const graph = fixture('event', 'neutral-private-configuration-value', 37);
    const candidate: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.kind === 'streamProcessor'
      ? { ...node, id: 'streamProcessor.neutral\n[forged-header]' } : node) };
    let error: unknown;
    try { await emitGeneratedApplicationReactive({ graph: candidate, outDir: output,
      entrypoint: import.meta.filename, executionTarget: 'local' }); } catch (cause) { error = cause; }
    expect(error).toBeInstanceOf(Error);
    if (!(error instanceof Error)) throw new Error('Missing actual compile refusal');
    expect(error.message).toContain('processor=streamProcessor.neutral??forged-header?');
    expect(error.message).toContain('concurrency=string; maxAckPending=37');
    expect(error.message).not.toContain('neutral-private-configuration-value');
    for (const character of ['\r', '\n', String.fromCharCode(27)]) expect(error.message).not.toContain(character);
  } finally { await rm(output, { recursive: true, force: true }); }
});

it('preserves registered Local DB readers on a processor without schedule bindings', async () => {
  await emit(fixture('event', 3, 37), 'local', (source, artifact) => {
    expect(source).not.toContain('schedules/manage');
    expect(artifact.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1',
      coverage: 'compiler-registered-readers', environmentNames: ['NEUTRAL_DATABASE_URL'] });
  });
  await emit(fixture('event', 3, 37), 'kubernetes', (_source, artifact) => expect(artifact.requiredNativeEnvironment).toBeUndefined());
}, 60000);

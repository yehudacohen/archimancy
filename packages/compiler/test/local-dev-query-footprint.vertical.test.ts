// Source-only compiler membership/negative serialized fixtures. No executable,
// process, provider effect or admission authority is produced by this test.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { writeQueryCallbackModule } from '../src/application-reactive/index.js';
import { applicationQueryEmissionGateways, applicationQueryExecutionGateways } from '../src/application-query-gateways.js';
import { assertLocalDevQueryBodyWriter, localDevQueryBodyArtifactSelection, localDevQueryBodySource, prepareLocalDevQueryBodyCandidate, withPreparedLocalDevQueryBody } from '../src/pipeline/local-dev-query-body.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';
import { reactiveProcessorGraphFixture } from './fixtures/reactive-processor-graph.js';

it('includes every emitted copy even when remote execution prefers the private callback receiver', async () => {
  const f = await localDevQueryBodyFixture({ splitSiblings: true, duplicatePublication: true });
  try {
    const gateways = applicationQueryEmissionGateways(f.graph, f.node.id); expect(gateways).toHaveLength(2);
    const receiver = gateways[1]; if (!receiver) throw new Error('NEUTRAL_RECEIVER');
    Object.assign(receiver, { visibility: 'internal', inference: 'http-query-dependencies' });
    expect(applicationQueryExecutionGateways(f.graph, f.node.id).map(node => node.id)).toEqual([receiver.id]);
    expect(applicationQueryEmissionGateways(f.graph, f.node.id).map(node => node.id)).toEqual(gateways.map(node => node.id));
    const prepared = prepareLocalDevQueryBodyCandidate(f.graph, f.node.id, f.candidate);
    if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
    expect(prepared.artifactNodeIds).toEqual(gateways.map(node => node.id).sort()); expect(Object.isFrozen(prepared.artifactNodeIds)).toBe(true);
    expect(localDevQueryBodyArtifactSelection(f.graph)).toBeUndefined();
    // Duplicate writes to one copy cannot hide a missed second copy.
    await expect(withPreparedLocalDevQueryBody(prepared, async () => {
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, receiver.id);
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, receiver.id);
    })).rejects.toThrow('check=not-emitted');
    await withPreparedLocalDevQueryBody(prepared, async () => {
      expect(localDevQueryBodyArtifactSelection(f.graph)).toEqual(prepared.artifactNodeIds);
      for (const gateway of gateways) expect(localDevQueryBodySource(f.graph, f.node, f.callback, undefined, gateway.id).source).toContain('input.value + 2');
    });
  } finally { await f.close(); }
});

it('classifies actual writer roles rather than guessing a run callback from its generated filename', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      await expect(writeQueryCallbackModule(f.root, 'unknown-role', f.callback, undefined, f.node, f.graph)).rejects.toThrow('check=writer');
      expect(() => assertLocalDevQueryBodyWriter(f.graph, f.node, undefined)).toThrow('check=writer');
      expect(() => localDevQueryBodySource(f.graph, f.node, f.callback, undefined, 'foreign-artifact')).toThrow('check=writer');
      await writeQueryCallbackModule(f.root, 'arbitrary-run-prefix', f.callback, undefined, f.node, f.graph, { nodeId: f.gateway.id, role: 'run' });
      await writeQueryCallbackModule(f.root, 'arbitrary-authorization-prefix', f.node.authorizationSource, f.node.authorizationDependencies, f.node, f.graph, { nodeId: f.gateway.id, role: 'authorization' });
    });
    expect(await readFile(join(f.root, 'arbitrary-run-prefix.generated.ts'), 'utf8')).toContain('input.value + 2');
    expect(await readFile(join(f.root, 'arbitrary-authorization-prefix.generated.ts'), 'utf8')).toContain('() => false');
    await expect(readFile(join(f.root, 'unknown-role.generated.ts'))).rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await f.close(); }
});

it.each(['streamProcessor', 'commandHandler'])('requires a checkpoint for an inline query body in a %s instead of leaving a stale copy', async kind => {
  const f = await localDevQueryBodyFixture();
  try {
    // Labelled guard-only negative shape; this deliberately has no execution
    // authority and is never sent to a full emitter or native admission.
    const serialized = reactiveProcessorGraphFixture('event', 2, 8).nodes.find(node => node.kind === 'streamProcessor');
    if (!serialized) throw new Error('NEUTRAL_INLINE_COPY');
    Object.assign(serialized, { kind, queryBindings: [{ identifier: 'read', query: { nodeId: f.node.id } }] });
    expect(prepareLocalDevQueryBodyCandidate({ ...f.graph, nodes: [...f.graph.nodes, serialized] }, f.node.id, f.candidate))
      .toEqual({ kind: 'checkpoint-required', reason: 'inline-query-consumer' });
  } finally { await f.close(); }
});

it('requires a checkpoint for non-generated copies, missing boundaries and specialized query bodies', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const removed = { ...f.graph, nodes: f.graph.nodes.filter(node => node.id !== f.gateway.id) };
    expect(prepareLocalDevQueryBodyCandidate(removed, f.node.id, f.candidate)).toEqual({ kind: 'checkpoint-required', reason: 'query-emission-boundary' });
    const runtimeOnly = { ...f.gateway }; Object.assign(runtimeOnly, { materialization: 'runtimeOnly' });
    expect(prepareLocalDevQueryBodyCandidate({ ...f.graph, nodes: f.graph.nodes.map(node => node.id === runtimeOnly.id ? runtimeOnly : node) }, f.node.id, f.candidate))
      .toEqual({ kind: 'checkpoint-required', reason: 'query-runtime-only' });
    for (const field of ['kubernetes', 'projection', 'search', 'selection']) {
      const specialized = { ...f.node }; Object.assign(specialized, { [field]: {} });
      expect(prepareLocalDevQueryBodyCandidate({ ...f.graph, nodes: f.graph.nodes.map(node => node.id === specialized.id ? specialized : node) }, f.node.id, f.candidate))
        .toEqual({ kind: 'checkpoint-required', reason: 'query-shape' });
    }
    expect(prepareLocalDevQueryBodyCandidate({ ...f.graph, nodes: [...f.graph.nodes, f.gateway] }, f.node.id, f.candidate))
      .toEqual({ kind: 'checkpoint-required', reason: 'graph-membership' });
  } finally { await f.close(); }
});

// Local warm path: an unchanged callback is written again from the memo; the
// text is the same as a fresh generation, and a changed body regenerates.
it('writes an unchanged warm callback module identically across requests', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const prepared = prepareLocalDevQueryBodyCandidate(f.graph, f.node.id, f.candidate);
    if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
    const write = (directory: string) => withPreparedLocalDevQueryBody(prepared, async () => {
      await writeQueryCallbackModule(directory, 'neutral-run', f.callback, undefined, f.node, f.graph, { nodeId: f.gateway.id, role: 'run' });
    });
    for (const name of ['first', 'second']) { await mkdir(join(f.root, name), { recursive: true }); await write(join(f.root, name)); }
    const first = await readFile(join(f.root, 'first', 'neutral-run.generated.ts'), 'utf8');
    expect(await readFile(join(f.root, 'second', 'neutral-run.generated.ts'), 'utf8')).toBe(first);
    expect(first).toContain('input.value + 2');
  } finally { await f.close(); }
});

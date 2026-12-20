// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Real parent syntax/capture and bounded descriptor reader. No imports of the
// authored fixture, compiler/helper process, Worker, emitter, provider or signal.
import { writeFile } from 'node:fs/promises';
import { beforeEach, expect, it, vi } from 'vitest';
import { createLocalDevQueryParentBodyTracker } from '../src/pipeline/local-dev-query-parent-body.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';

// Hold the actual descriptor reader after open, then always resume its real
// implementation. No file bytes/currentness result are replaced or fabricated.
const reads = vi.hoisted(() => ({ hold: undefined as undefined | (() => Promise<void>) }));
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, visitArtifactCacheWire: async (...args: Parameters<typeof actual.visitArtifactCacheWire>) => {
    const hold = reads.hold; reads.hold = undefined; await hold?.(); return actual.visitArtifactCacheWire(...args);
  } };
});
beforeEach(() => { reads.hold = undefined; });

async function fixture() {
  const f = await localDevQueryBodyFixture({ splitSiblings: true });
  const owner = createLocalDevQueryParentBodyTracker({ graph: f.graph, modulePath: f.file, baselineSource: f.source, queryNodeId: f.node.id });
  return { ...f, owner, close: async () => { await owner.close(); await f.close(); } };
}
it('derives only the selected run-body and its complete affected gateway set from the parent baseline', async () => {
  const f = await fixture();
  try {
    const candidate = f.owner.prepare(f.source.replace('+ 1', '+ 2'));
    expect(candidate).toMatchObject({ kind: 'parent-query-body-source-candidate', queryNodeId: f.node.id, artifactNodeIds: [f.gateway.id] });
    expect(Object.isFrozen(candidate)).toBe(true); expect(Object.isFrozen(candidate.artifactNodeIds)).toBe(true);
    expect(candidate.remainingChecks).toContain('selected-envelope');
    const first = await f.owner.observeCurrent(candidate), second = await f.owner.observeCurrent(candidate);
    expect(second).toEqual(first); expect(f.graph.nodes.find(node => node.id === f.node.id)).toBe(f.node);
    expect(f.node.kind === 'query' ? f.node.handlerSource : undefined).toBe(f.callback);
  } finally { await f.close(); }
});
it('rejects structural copies and candidates from another parent, without trusting their displayed digests', async () => {
  const first = await fixture(), second = await fixture();
  try {
    const candidate = first.owner.prepare(first.source.replace('+ 1', '+ 2'));
    await expect(first.owner.observeCurrent({ ...candidate })).rejects.toThrow('check=parent-body-candidate');
    await expect(second.owner.observeCurrent(candidate)).rejects.toThrow('check=parent-body-candidate');
  } finally { await first.close(); await second.close(); }
});
it('supersedes old tokens and rejects a matching source digest when the actual selected file differs', async () => {
  const f = await fixture();
  try {
    const before = f.owner.prepare(f.source.replace('+ 1', '+ 2'));
    const after = f.owner.prepare(f.source.replace('+ 1', '+ 3'));
    await expect(f.owner.observeCurrent(before)).rejects.toThrow('check=parent-body-candidate');
    await expect(f.owner.observeCurrent(after)).rejects.toThrow('check=file-digest');
    await writeFile(f.file, f.source.replace('+ 1', '+ 3')); await f.owner.observeCurrent(after);
  } finally { await f.close(); }
});
it.each(['outside-body', 'free-global', 'unchanged'])('refuses %s before issuing any parent source token', async mode => {
  const f = await fixture();
  try {
    const source = mode === 'outside-body' ? f.source.replace('MUST_NOT_EVALUATE', 'CHANGED_OUTSIDE_BODY')
      : mode === 'free-global' ? f.source.replace('input.value + 1', 'process.pid') : f.source;
    expect(() => f.owner.prepare(source)).toThrow('CHECKPOINT_REQUIRED');
    // A rejected inspection does not manufacture a currentness observation.
    const valid = f.owner.prepare(f.source.replace('+ 1', '+ 2')); await f.owner.observeCurrent(valid);
  } finally { await f.close(); }
});
it('refuses graph drift and closed-parent tokens without mutating or rebranding the graph', async () => {
  const f = await fixture();
  try {
    const candidate = f.owner.prepare(f.source.replace('+ 1', '+ 2'));
    const name = f.graph.metadata.name; Object.assign(f.graph.metadata, { name: 'changed-neutral-parent' });
    await expect(f.owner.observeCurrent(candidate)).rejects.toThrow('check=generation');
    expect(() => f.owner.prepare(f.source.replace('+ 1', '+ 3'))).toThrow('check=generation');
    Object.assign(f.graph.metadata, { name }); await f.owner.close();
    await expect(f.owner.observeCurrent(candidate)).rejects.toThrow('check=closed');
    expect(() => f.owner.prepare(f.source.replace('+ 1', '+ 3'))).toThrow('check=closed');
  } finally { await f.close(); }
});


it('rejects overlapping preparation/observation and joins its accepted descriptor read before close completes', async () => {
  const f = await fixture(); let entered: () => void = () => {}, unblock: () => void = () => {};
  const reading = new Promise<void>(resolve => { entered = resolve; }), held = new Promise<void>(resolve => { unblock = resolve; });
  let observing: ReturnType<typeof f.owner.observeCurrent> | undefined;
  try {
    const candidate = f.owner.prepare(f.source.replace('+ 1', '+ 2'));
    reads.hold = async () => { entered(); await held; };
    observing = f.owner.observeCurrent(candidate); void observing.catch(() => {}); await reading;
    expect(() => f.owner.prepare(f.source.replace('+ 1', '+ 3'))).toThrow('check=busy');
    await expect(f.owner.observeCurrent(candidate)).rejects.toThrow('check=busy');
    let closed = false; const closing = f.owner.close().then(() => { closed = true; });
    await Promise.resolve(); expect(closed).toBe(false);
    expect(() => f.owner.prepare(f.source.replace('+ 1', '+ 3'))).toThrow('check=closed');
    unblock(); await expect(observing).rejects.toThrow('check=closed'); await closing; expect(closed).toBe(true);
  } finally { unblock(); await observing?.catch(() => {}); await f.close(); }
});

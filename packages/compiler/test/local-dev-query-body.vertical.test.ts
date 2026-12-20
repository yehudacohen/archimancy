// Private preparation/source only. Graph authoring is in-process; no module
// evaluation, esbuild helper, parser, provider, process replacement or authority.
import { expect, it } from 'vitest';
import { createLocalDevReactiveBuildOwner } from '../src/bundling/local-dev-reactive-build-owner.js';
import { assertLocalDevQueryBodyEmission, localDevQueryBodySource, prepareLocalDevQueryBodyCandidate, withPreparedLocalDevQueryBody } from '../src/pipeline/local-dev-query-body.js';
import { localDevQueryBodyFixture as fixture } from './fixtures/local-dev-query-body.js';


it('overlays only the prepared query body in scope and keeps the graph, sibling and unselected writes unchanged', async () => {
  const f = await fixture();
  try {
    const before = JSON.stringify(f.graph);
    expect(localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id).source).toBe(f.callback);
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      expect(localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id).source).toContain('input.value + 2');
      expect(localDevQueryBodySource(f.graph, f.other, f.other.handlerSource, f.other.handlerDependencies).source).toBe(f.other.handlerSource);
    });
    expect(JSON.stringify(f.graph)).toBe(before);
    expect(localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id).source).toBe(f.callback);
    expect(f.prepared.remainingChecks).toContain('selected-envelope'); expect(f.prepared.remainingChecks).toContain('source-currentness');
    expect(f.prepared).not.toHaveProperty('eligible'); expect(f.prepared).not.toHaveProperty('authority');
  } finally { await f.close(); }
});

it('refuses copied tokens, nested scopes and missing target writes instead of pretending a producer used the edit', async () => {
  const f = await fixture();
  try {
    let entered = false;
    await expect(withPreparedLocalDevQueryBody({ ...f.prepared }, async () => { entered = true; })).rejects.toThrow('check=candidate');
    expect(entered).toBe(false);
    await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {})).rejects.toThrow('check=not-emitted');
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {})).rejects.toThrow('check=nested');
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
    });
  } finally { await f.close(); }
});

it('refuses graph mutation, foreign graph/node and changed callback material', async () => {
  const f = await fixture();
  try {
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      expect(() => localDevQueryBodySource({ ...f.graph }, f.node, f.callback, undefined, f.gateway.id)).toThrow('check=generation');
      expect(() => localDevQueryBodySource(f.graph, { ...f.node }, f.callback, undefined, f.gateway.id)).toThrow('check=callback');
      expect(() => localDevQueryBodySource(f.graph, f.node, 'async () => 99', undefined, f.gateway.id)).toThrow('check=callback');
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
    });
    const original = f.graph.metadata.name;
    Object.assign(f.graph.metadata, { name: original + '-changed' });
    await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {})).rejects.toThrow('check=generation');
    Object.assign(f.graph.metadata, { name: original });
    await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
      Object.assign(f.graph.metadata, { name: original + '-changed' });
    })).rejects.toThrow('check=generation');
    Object.assign(f.graph.metadata, { name: original });
  } finally { await f.close(); }
});

it('caps duplicate target writes and refuses missing/duplicate/non-query selection', async () => {
  const f = await fixture();
  try {
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      for (let index = 0; index < 64; index++) localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
      expect(() => localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id)).toThrow('check=capacity');
    });
    for (const id of ['absent', f.graph.nodes.find(node => node.kind !== 'query')?.id ?? 'absent']) {
      expect(prepareLocalDevQueryBodyCandidate(f.graph, id, f.candidate)).toEqual({ kind: 'checkpoint-required', reason: 'query-member' });
    }
    expect(prepareLocalDevQueryBodyCandidate({ ...f.graph, nodes: [...f.graph.nodes, f.node] }, f.node.id, f.candidate))
      .toEqual({ kind: 'checkpoint-required', reason: 'query-member' });
  } finally { await f.close(); }
});

it('permits source emission only for the exact Local graph, leaving other targets untouched outside a private scope', async () => {
  const f = await fixture();
  try {
    for (const target of ['kubernetes', 'aws-local', 'aws']) expect(() => assertLocalDevQueryBodyEmission(f.graph, target)).not.toThrow();
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      for (const target of ['kubernetes', 'aws-local', 'aws']) expect(() => assertLocalDevQueryBodyEmission(f.graph, target)).toThrow('check=target');
      expect(() => assertLocalDevQueryBodyEmission({ ...f.graph }, 'local')).toThrow('check=generation');
      expect(() => assertLocalDevQueryBodyEmission(f.graph, 'local')).toThrow('check=owner');
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
    });
    const owner = createLocalDevReactiveBuildOwner({ graph: f.graph, applicationEntrypoint: f.file });
    try { await owner.run(() => withPreparedLocalDevQueryBody(f.prepared, async () => {
      assertLocalDevQueryBodyEmission(f.graph, 'local');
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
    })); } finally { await owner.close(); }
  } finally { await f.close(); }
});

it('joins its preparation scope and refuses overlapping graph edits and escaped asynchronous writers', async () => {
  const f = await fixture();
  try {
    let release: () => void = () => {}, escaped: Promise<unknown> | undefined;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      escaped = waiting.then(() => localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id));
      // A detached caller enters from outside the ALS scope to exercise the
      // per-graph concurrent guard; nested preparation is covered separately.
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
    });
    release(); await expect(escaped).rejects.toThrow('check=scope-closed');
    let entered: () => void = () => {}, unblock: () => void = () => {};
    const ready = new Promise<void>(resolve => { entered = resolve; }), pending = new Promise<void>(resolve => { unblock = resolve; });
    const first = withPreparedLocalDevQueryBody(f.prepared, async () => {
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id); entered(); await pending;
    });
    await ready;
    try { await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {})).rejects.toThrow('check=busy'); }
    finally { unblock(); await first; }
    // Scope accounting is released even after a failed preparation.
    await expect(withPreparedLocalDevQueryBody(f.prepared, async () => { throw new Error('NEUTRAL_PREPARATION_FAILED'); })).rejects.toThrow('NEUTRAL_PREPARATION_FAILED');
    await withPreparedLocalDevQueryBody(f.prepared, async () => { localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id); });
  } finally { await f.close(); }
});

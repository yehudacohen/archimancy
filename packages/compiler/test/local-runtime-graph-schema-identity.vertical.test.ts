import { app, applicationGraphFor } from '@archimancy/archimancy';
import { toRuntimeSchema } from '@archimancy/sdk';
import { scope, type } from 'arktype';
import { expect, it } from 'vitest';
import { firstLocalRuntimeGraphMismatch, localRuntimeGraphFingerprint } from '../src/pipeline/local-runtime-graph-reproof.js';

function authoredGraph() {
  const application = app('neutral-recursive-graph');
  const tree = scope({ Node: { label: 'string', 'children?': 'Node[]' } }).export().Node;
  application.http('web').post('visit', '/visit', { input: toRuntimeSchema({ kind: 'arktype', ref: { kind: 'arktype', exportName: 'NeutralTree' }, arktype: tree }), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected authored graph.');
  const fingerprint = localRuntimeGraphFingerprint(graph);
  if (!fingerprint) throw new Error('Expected diagnostic fingerprint.');
  return fingerprint;
}

it('keeps a real authored graph identical after unrelated recursive-schema allocation history', () => {
  const before = authoredGraph();
  for (let index = 0; index < 12; index++) type({ [`padding${index}`]: 'string' });
  const after = authoredGraph();
  expect(after.graphDigest).toBe(before.graphDigest);
  expect(firstLocalRuntimeGraphMismatch(before, after)).toBeUndefined();
});

import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import type { ApplicationGraph } from '@archimancy/core';
import { type } from 'arktype';
import { expect, it, vi } from 'vitest';
import { type LocalRuntimeGraphMismatch, firstLocalRuntimeGraphMismatch, isLocalRuntimeGraphMismatch, localRuntimeGraphFingerprint } from '../src/pipeline/local-runtime-graph-reproof.js';
import { assertLocalRuntimeCompilerDiscoveryReproof } from '../src/pipeline/local-runtime-source-reproof.js';
import { type LocalRuntimeCompilerProcessRequest, localRuntimeCompilerBinding, LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, readLocalRuntimeCompilerProcessReply, snapshotLocalRuntimeCompilerEmissionDescriptor } from '../src/pipeline/local-runtime-compiler-process.js';

function graph(): ApplicationGraph {
  const application = app('neutral-graph-class');
  application.provide(TransactionalDatabase, Database.postgres.local());
  application.http('web').post('read', '/read', { input: type({}), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
  const value = applicationGraphFor(application.composition);
  if (!value) throw new Error('Expected neutral graph.');
  return value;
}
function fingerprint(value: ApplicationGraph) {
  const result = localRuntimeGraphFingerprint(value);
  if (!result) throw new Error('Expected bounded graph diagnostic.');
  return result;
}
const descriptor = (graphDigest: string) => ({ entrypoint: '/neutral/app.ts', compositionName: 'composition', profile: 'local', outDir: '/neutral/output',
  sourceBundleDigest: 'sha256:' + 'a'.repeat(64), graphDigest, sourcePlanDigest: 'sha256:' + 'b'.repeat(64), requirementsDigest: 'sha256:' + 'c'.repeat(64),
  expectedRuntimeSourceIdentity: 'sha256:' + 'd'.repeat(64), retainedOutputBudgetBytes: 700 * 1024 * 1024,
  configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] });

it('classifies metadata and provider config without exposing values or interpreting user callback-shaped config', () => {
  const base = graph(), before = fingerprint(base);
  expect(firstLocalRuntimeGraphMismatch(before, fingerprint(structuredClone(base)))).toBeUndefined();
  expect(firstLocalRuntimeGraphMismatch(before, fingerprint({ ...base, metadata: { ...base.metadata, annotations: { note: 'PRIVATE_VALUE' } } })))
    .toEqual({ memberKind: 'graph', pathClass: 'metadata' });
  const changed = { ...base, nodes: base.nodes.map(node => node.kind === 'provider' ? { ...node,
    config: { ...node.config, sourceLocation: { file: 'PRIVATE_PATH' }, handlerSource: 'PRIVATE_SOURCE' } } : node) };
  const result = firstLocalRuntimeGraphMismatch(before, fingerprint(changed));
  expect(result).toEqual({ memberKind: 'provider', pathClass: 'configuration' });
  expect(JSON.stringify(result)).not.toContain('PRIVATE_');
});

it('calls a pure permutation ordering only when the content hashes all agree', () => {
  const base = graph(), before = fingerprint(base);
  expect(firstLocalRuntimeGraphMismatch(before, fingerprint({ ...base, nodes: [...base.nodes].reverse() })))
    .toEqual({ memberKind: 'graph', pathClass: 'ordering' });
  expect(firstLocalRuntimeGraphMismatch(before, fingerprint({ ...base, metadata: { ...base.metadata, annotations: { changed: 'yes' } }, nodes: [...base.nodes].reverse() })))
    .toEqual({ memberKind: 'graph', pathClass: 'metadata' });
});

it('binds immutable bounded fingerprint rows to the original graph digest and rejects duplicates, unknown labels and extra fields', () => {
  const expected = fingerprint(graph()), input = descriptor(expected.graphDigest);
  const captured = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input, graphFingerprint: expected });
  expect(captured.graphFingerprint).toEqual(expected);
  expect(Object.isFrozen(captured.graphFingerprint?.rows)).toBe(true);
  expect(localRuntimeCompilerBinding({ ...input, graphFingerprint: expected })).not.toBe(localRuntimeCompilerBinding(input));
  const first = expected.rows[0];
  if (!first) throw new Error('Expected diagnostic row.');
  for (const graphFingerprint of [
    { ...expected, graphDigest: 'sha256:' + 'e'.repeat(64) },
    { ...expected, rows: [first, first] },
    { ...expected, rows: [{ ...first, memberKind: 'PRIVATE_KIND' }] },
    { ...expected, rows: [{ ...first, pathClass: 'PRIVATE_PATH' }] },
    { ...expected, rows: [{ ...first, value: 'PRIVATE_VALUE' }] },
    { ...expected, rows: Array.from({ length: 513 }, () => first) },
  ]) expect(() => snapshotLocalRuntimeCompilerEmissionDescriptor({ ...input, graphFingerprint })).toThrow('LOCAL_RUNTIME_COMPILER_INPUT_INVALID');
});

it('allows only closed class labels on the graph refusal; it never transports a fingerprint or source value', () => {
  const expected = fingerprint(graph()), input = descriptor(expected.graphDigest);
  const request: LocalRuntimeCompilerProcessRequest = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'a'.repeat(64), binding: localRuntimeCompilerBinding(input), input,
    timeBudgetMs: 1000, maximumGroupRssBytes: 1024 * 1024 };
  const reply = { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, kind: 'result', ok: false,
    code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH', graphMismatch: { memberKind: 'server', pathClass: 'source-location' } };
  expect(readLocalRuntimeCompilerProcessReply(reply, request)).toEqual(reply);
  for (const changed of [ { ...reply, code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_PLAN_MISMATCH' },
    { ...reply, graphMismatch: { ...reply.graphMismatch, digest: 'PRIVATE_DIGEST' } },
    { ...reply, graphMismatch: { memberKind: 'PRIVATE_ID', pathClass: 'source-location' } } ])
    expect(readLocalRuntimeCompilerProcessReply(changed, request)).toBeUndefined();
  const getter = vi.fn(() => 'server');
  expect(isLocalRuntimeGraphMismatch(Object.defineProperty({ pathClass: 'structure' }, 'memberKind', { enumerable: true, get: getter }))).toBe(false);
  expect(getter).not.toHaveBeenCalled();
});

it('keeps comparison precedence and the whole graph gate even if diagnostic hashes agree or the diagnostic throws', () => {
  const expected = { sourceBundleDigest: 'bundle', graphDigest: 'graph', sourcePlanDigest: 'plan' };
  const current = { ok: true, selectedPlanPresent: true, sourceBundleDigest: 'bundle', graphDigest: 'other', planDigest: 'plan' };
  const classify = vi.fn((): LocalRuntimeGraphMismatch => ({ memberKind: 'query', pathClass: 'callback-source' }));
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof({ ...current, sourceBundleDigest: 'other' }, expected, classify)).toThrow('CHILD_BUNDLE_MISMATCH');
  expect(classify).not.toHaveBeenCalled();
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof(current, expected, classify)).toThrow('memberKind=query pathClass=callback-source');
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof(current, expected, () => undefined)).toThrow('CHILD_GRAPH_MISMATCH');
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof(current, expected, () => { throw new Error('PRIVATE_ERROR'); })).toThrow('CHILD_GRAPH_MISMATCH');
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof({ ...current, graphDigest: 'graph' }, expected, classify)).not.toThrow();
});


type Gateway = Extract<ApplicationGraph['nodes'][number], { readonly kind: 'gateway' }>;
function gatewayGraph(overrides: Partial<Gateway> = {}): ApplicationGraph {
  const base = graph();
  const gateway: Gateway = {
    id: 'gateway.neutral', kind: 'gateway', name: 'neutral', stability: 'stable',
    visibility: 'public', queries: [], commands: [], subscriptions: [],
    transport: 'http-sse', authentication: 'external-provider',
    trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden',
    subscriptionLimits: { perPrincipal: 1, total: 1 },
    routes: { snapshots: '/snapshot', subscriptions: '/subscribe', streamReplay: '/replay',
      streamSubscriptions: '/stream', commandSubmission: '/command', commandProgress: '/progress' },
    resume: 'resumableInvalidation', materialization: 'generatedDeployment', ...overrides,
  };
  return { ...base, nodes: [...base.nodes, gateway] };
}

it.each(['authentication', 'identityReadiness', 'authorizationReadiness', 'commandAuthorization'])(
  'classifies the typed gateway %s callback without transporting its source, location or unresolved names', prefix => {
    const dependencies = { source: 'PRIVATE_ORIGINAL_DEPENDENCY', analysisSource: 'PRIVATE_ORIGINAL_ANALYSIS', resolveDir: '/PRIVATE/original' };
    const initial = {
      id: 'gateway.neutral',
      [prefix + 'Source']: 'PRIVATE_ORIGINAL_SOURCE',
      [prefix + 'Location']: { file: '/PRIVATE/original.ts', line: 1, column: 1 },
      [prefix + 'Dependencies']: dependencies,
      [prefix + 'Unresolved']: ['PRIVATE_ORIGINAL_UNRESOLVED'],
    };
    const before = fingerprint(gatewayGraph(initial));
    const cases = [
      { fields: { [prefix + 'Source']: 'PRIVATE_CHANGED_SOURCE' }, expected: 'callback-source' },
      { fields: { [prefix + 'Location']: { file: '/PRIVATE/changed.ts', line: 2, column: 3 } }, expected: 'source-location' },
      { fields: { [prefix + 'Dependencies']: { ...dependencies, source: 'PRIVATE_CHANGED_DEPENDENCY' } }, expected: 'callback-source' },
      { fields: { [prefix + 'Dependencies']: { ...dependencies, analysisSource: 'PRIVATE_CHANGED_ANALYSIS' } }, expected: 'callback-source' },
      { fields: { [prefix + 'Dependencies']: { ...dependencies, resolveDir: '/PRIVATE/changed' } }, expected: 'source-location' },
      { fields: { [prefix + 'Unresolved']: ['PRIVATE_CHANGED_UNRESOLVED'] }, expected: 'callback-structure' },
    ];
    for (const test of cases) {
      const mismatch = firstLocalRuntimeGraphMismatch(before, fingerprint(gatewayGraph({ ...initial, ...test.fields })));
      expect(mismatch).toEqual({ memberKind: 'gateway', pathClass: test.expected });
      expect(isLocalRuntimeGraphMismatch(mismatch)).toBe(true);
      expect(JSON.stringify(mismatch)).not.toContain('PRIVATE');
    }
  },
);

it.each(['authenticationProfile', 'identityReadinessProfile'])(
  'classifies %s default and case callbacks while keeping selector and case names private', field => {
    const callback = { source: 'PRIVATE_SOURCE', dependencies: { source: 'PRIVATE_DEPENDENCY', resolveDir: '/PRIVATE/root' },
      location: { file: '/PRIVATE/root.ts', line: 1, column: 1 }, unresolved: ['PRIVATE_NAME'] };
    const profile = { selector: 'PRIVATE_SELECTOR', cases: { PRIVATE_CASE: callback }, default: callback };
    const before = fingerprint(gatewayGraph({ id: 'gateway.neutral', [field]: profile }));
    for (const position of ['default', 'case']) {
      for (const test of [
        { value: { ...callback, source: 'PRIVATE_CHANGED_SOURCE' }, expected: 'callback-source' },
        { value: { ...callback, location: { ...callback.location, file: '/PRIVATE/changed.ts' } }, expected: 'source-location' },
        { value: { ...callback, dependencies: { ...callback.dependencies, resolveDir: '/PRIVATE/changed' } }, expected: 'source-location' },
        { value: { ...callback, unresolved: ['PRIVATE_CHANGED_NAME'] }, expected: 'callback-structure' },
      ]) {
        const changed = position === 'default' ? { ...profile, default: test.value }
          : { ...profile, cases: { PRIVATE_CASE: test.value } };
        const mismatch = firstLocalRuntimeGraphMismatch(before, fingerprint(gatewayGraph({ id: 'gateway.neutral', [field]: changed })));
        expect(mismatch).toEqual({ memberKind: 'gateway', pathClass: test.expected });
        expect(JSON.stringify(mismatch)).not.toContain('PRIVATE');
      }
    }
    expect(firstLocalRuntimeGraphMismatch(before, fingerprint(gatewayGraph({ id: 'gateway.neutral', [field]: { ...profile, selector: 'PRIVATE_OTHER' } }))))
      .toEqual({ memberKind: 'gateway', pathClass: 'callback-structure' });
    // Renaming a case also changes its callback hash paths; report the first
    // differing class in the existing fixed order, never a purported raw leaf.
    const renamed = firstLocalRuntimeGraphMismatch(before, fingerprint(gatewayGraph({ id: 'gateway.neutral', [field]: { ...profile, cases: { PRIVATE_OTHER: callback } } })));
    expect(renamed).toEqual({ memberKind: 'gateway', pathClass: 'callback-source' });
    expect(JSON.stringify(renamed)).not.toContain('PRIVATE');
  },
);

it('keeps callback-shaped provider configuration and unknown gateway fields out of the typed callback classifier', () => {
  const base = gatewayGraph(), before = fingerprint(base);
  const providerChange = { ...base, nodes: base.nodes.map(node => node.kind === 'provider' ? { ...node,
    config: { ...node.config, authenticationLocation: { file: 'PRIVATE_CONFIG' }, authenticationProfile: { source: 'PRIVATE_CONFIG' } } } : node) };
  expect(firstLocalRuntimeGraphMismatch(before, fingerprint(providerChange))).toEqual({ memberKind: 'provider', pathClass: 'configuration' });
  const unknownChange = { ...base, nodes: base.nodes.map(node => node.kind === 'gateway' ? { ...node,
    unknownCallback: { source: 'PRIVATE_SOURCE', location: { file: 'PRIVATE_LOCATION' } } } : node) };
  expect(firstLocalRuntimeGraphMismatch(before, fingerprint(unknownChange))).toEqual({ memberKind: 'gateway', pathClass: 'structure' });
});


it('keeps the whole graph refusal and existing reply codec when gateway diagnostics become more specific', () => {
  const base = gatewayGraph({ authenticationLocation: { file: '/PRIVATE/original.ts', line: 1, column: 1 } });
  const original = structuredClone(base), before = fingerprint(base);
  expect(base).toEqual(original);
  const after = fingerprint(gatewayGraph({ authenticationLocation: { file: '/PRIVATE/changed.ts', line: 1, column: 1 } }));
  const detail = firstLocalRuntimeGraphMismatch(before, after);
  expect(detail).toEqual({ memberKind: 'gateway', pathClass: 'source-location' });
  expect(after.graphDigest).not.toBe(before.graphDigest);
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof({
    ok: true, selectedPlanPresent: true, sourceBundleDigest: 'same-bundle', graphDigest: after.graphDigest, planDigest: 'same-plan',
  }, { sourceBundleDigest: 'same-bundle', graphDigest: before.graphDigest, sourcePlanDigest: 'same-plan' }, () => detail))
    .toThrow('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH: memberKind=gateway pathClass=source-location');
  const input = descriptor(before.graphDigest);
  const request: LocalRuntimeCompilerProcessRequest = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION, nonce: 'a'.repeat(64),
    binding: localRuntimeCompilerBinding(input), input, timeBudgetMs: 1000, maximumGroupRssBytes: 1024 * 1024 };
  const reply = { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, kind: 'result', ok: false,
    code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH', graphMismatch: detail };
  expect(readLocalRuntimeCompilerProcessReply(reply, request)).toEqual(reply);
  expect(readLocalRuntimeCompilerProcessReply({ ...reply, graphMismatch: { ...detail, source: 'PRIVATE_SOURCE' } }, request)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ ...reply, graphMismatch: { memberKind: 'gateway', pathClass: 'authenticationLocation' } }, request)).toBeUndefined();
  expect(JSON.stringify(reply)).not.toContain('PRIVATE');
});

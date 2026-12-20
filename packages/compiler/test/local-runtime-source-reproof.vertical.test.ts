import { expect, it } from 'vitest';
import { assertLocalRuntimeCompilerDiscoveryReproof, failLocalRuntimeSourceReproof, LOCAL_RUNTIME_SOURCE_REPROOF_CODES } from '../src/pipeline/local-runtime-source-reproof.js';
import { isLocalRuntimeCompilerRefusalCode, localRuntimeCompilerBinding, LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,
  readLocalRuntimeCompilerProcessReply, type LocalRuntimeCompilerProcessRequest } from '../src/pipeline/local-runtime-compiler-process.js';

const expected = { sourceBundleDigest: 'neutral-bundle', graphDigest: 'neutral-graph', sourcePlanDigest: 'neutral-plan' };
const current = { ok: true, selectedPlanPresent: true, sourceBundleDigest: expected.sourceBundleDigest,
  graphDigest: expected.graphDigest, planDigest: expected.sourcePlanDigest };

it('accepts equal discovered identities and does not label them source changes', () => {
  expect(() => assertLocalRuntimeCompilerDiscoveryReproof(current, expected)).not.toThrow();
});

it.each([
  { observed: { ...current, ok: false }, code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED' },
  { observed: { ...current, selectedPlanPresent: false }, code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_SELECTED_PLAN_MISSING' },
  { observed: { ...current, sourceBundleDigest: 'PRIVATE_BUNDLE_SENTINEL' }, code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_BUNDLE_MISMATCH' },
  { observed: { ...current, graphDigest: 'PRIVATE_GRAPH_SENTINEL' }, code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH' },
  { observed: { ...current, planDigest: 'PRIVATE_PLAN_SENTINEL' }, code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_PLAN_MISMATCH' },
])('names the first unequal comparison without exposing values ($code)', ({ observed, code }) => {
  let failure: unknown;
  try { assertLocalRuntimeCompilerDiscoveryReproof(observed, expected); } catch (cause) { failure = cause; }
  expect(failure).toMatchObject({ message: code, code });
  expect(JSON.stringify(failure)).not.toContain('PRIVATE_');
});

it.each(LOCAL_RUNTIME_SOURCE_REPROOF_CODES)('retains only closed %s through strict nonce-bound refusal IPC', code => {
  const hash = 'sha256:' + 'a'.repeat(64);
  const input = { entrypoint: '/neutral/app.ts', compositionName: 'composition', profile: 'local', outDir: '/neutral/output',
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash,
    expectedRuntimeSourceIdentity: hash, retainedOutputBudgetBytes: 700 * 1024 * 1024,
    configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const request: LocalRuntimeCompilerProcessRequest = { apiVersion: LOCAL_RUNTIME_COMPILER_PROTOCOL_VERSION,
    nonce: 'b'.repeat(64), binding: localRuntimeCompilerBinding(input), input, timeBudgetMs: 1000, maximumGroupRssBytes: 1024 * 1024 };
  const reply = { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, kind: 'result', ok: false, code };
  expect(() => failLocalRuntimeSourceReproof(code)).toThrow(code);
  expect(isLocalRuntimeCompilerRefusalCode(code)).toBe(true);
  expect(readLocalRuntimeCompilerProcessReply(reply, request)).toEqual(reply);
  expect(readLocalRuntimeCompilerProcessReply({ ...reply, code: 'PRIVATE_UNKNOWN_TEXT' }, request)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ ...reply, nonce: 'c'.repeat(64) }, request)).toBeUndefined();
  expect(readLocalRuntimeCompilerProcessReply({ ...reply, actualDigest: 'PRIVATE_VALUE' }, request)).toBeUndefined();
});

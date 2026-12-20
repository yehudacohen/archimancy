import { expect, it } from 'vitest';
import { applicationArtifactStateKeep, successfulApplicationArtifactState } from '../src/artifact-keep-set.js';
const a = '00000000-0000-0000-0000-000000000001', b = '00000000-0000-0000-0000-000000000002';
const base = () => ({ fqn: 'neutral::build', logicalId: 'neutral::build', resourceType: 'Archimancy.Build',
  instanceId: 'original-instance', providerVersion: 1, downstream: [], bindings: [], status: 'created', props: {}, attr: { baselineReference: a, artifactReference: b } });
it('projects actual build UUID pairs, without resolving them to paths or authority', () => {
  const kept = applicationArtifactStateKeep(base());
  expect(kept.references).toEqual([{ kind: 'build-baseline', baselineReference: a, artifactReference: b }]);
  expect(kept.coverage).toBe('mapped-artifact'); expect(Object.isFrozen(kept.references)).toBe(true);
});
it('retains the reference for every output in a Local Build record', () => {
  const c = '00000000-0000-0000-0000-000000000003';
  const original = base();
  const attr = { ...original.attr, artifacts: [{ reference: b }, { reference: c }] };
  const kept = applicationArtifactStateKeep({ ...original, attr });
  expect(kept.references).toEqual([b, c].map(artifactReference => ({ kind: 'build-baseline', baselineReference: a, artifactReference })));
  expect(kept.coverage).toBe('mapped-artifact');
  expect(applicationArtifactStateKeep({ ...original, attr: { ...attr, artifacts: [{ reference: b }, {}] } }).coverage)
    .toBe('incomplete-artifact');
});
it('registers only successful recognized artifact states and retains transitional references', () => {
  expect(successfulApplicationArtifactState(base())).toBe(true);
  const pending = { ...base(), status: 'updating' };
  expect(successfulApplicationArtifactState(pending)).toBe(false);
  expect(applicationArtifactStateKeep(pending).references).toHaveLength(1);
});
it('does not guess paths or output references from unknown resource props', () => {
  const kept = applicationArtifactStateKeep({ ...base(), resourceType: 'Other.Resource', props: { path: '/private/data' } });
  expect(kept.coverage).toBe('unmapped-resource'); expect(kept.references).toEqual([]);
});
it('keeps typed provider context and both immutable provider image identities', () => {
  const local = 'sha256:' + 'a'.repeat(64), published = 'registry.example.test/image@sha256:' + 'b'.repeat(64);
  const kept = applicationArtifactStateKeep({ ...base(), resourceType: 'Archimancy.ContainerArtifact',
    props: { context: '/neutral/generated/context', password: 'MUST_NOT_PROJECT' },
    attr: { deploymentNodeId: 'artifact.alpha', sourceDigest: 'sha256:' + 'c'.repeat(64),
      immutableReference: local, publishedImmutableReference: published, secret: 'MUST_NOT_PROJECT' } });
  expect(kept.references).toEqual([{ kind: 'local-build-context', path: '/neutral/generated/context' },
    { kind: 'container-image', reference: local }, { kind: 'container-image', reference: published }]);
  expect(kept.coverage).toBe('mapped-artifact'); expect(JSON.stringify(kept)).not.toContain('MUST_NOT_PROJECT');
});
it('deduplicates identical image references without mistaking a tag for immutable identity', () => {
  const image = 'sha256:' + 'a'.repeat(64);
  const raw = { ...base(), resourceType: 'Archimancy.ContainerArtifact', props: { context: '/neutral/context' },
    attr: { deploymentNodeId: 'artifact.alpha', sourceDigest: image, immutableReference: image, publishedImmutableReference: image } };
  expect(applicationArtifactStateKeep(raw).references).toHaveLength(2);
  expect(applicationArtifactStateKeep({ ...raw, attr: { ...raw.attr, immutableReference: 'image:latest' } }).coverage).toBe('incomplete-artifact');
});
it('leaves malformed recognized records incomplete instead of adopting arbitrary handles', () => {
  expect(applicationArtifactStateKeep({ ...base(), attr: { baselineReference: '../other', artifactReference: b } }).coverage).toBe('incomplete-artifact');
  expect(successfulApplicationArtifactState({ ...base(), attr: {} })).toBe(false);
});
it('does not invoke field getters or proxy traps', () => {
  let calls = 0; const attr = { artifactReference: b };
  Object.defineProperty(attr, 'baselineReference', { get() { calls++; throw Error('PRIVATE'); } });
  expect(applicationArtifactStateKeep({ ...base(), attr }).coverage).toBe('incomplete-artifact');
  expect(() => applicationArtifactStateKeep(new Proxy(base(), { getPrototypeOf() { calls++; throw Error('PRIVATE'); } }))).toThrow('STATE_INVALID');
  expect(calls).toBe(0);
});
it('refuses malformed resource identity rather than emitting an empty keep set', () => {
  expect(() => applicationArtifactStateKeep({ ...base(), fqn: '' })).toThrow('STATE_INVALID');
});

it('keeps the native process sourceArtifact path/digest without inferring args, cwd or process custody', () => {
  const digest = 'sha256:' + 'd'.repeat(64);
  const kept = applicationArtifactStateKeep({ ...base(), resourceType: 'Archimancy.Local.ApplicationProcess',
    props: { cwd: '/private/cwd', args: ['/private/argument'], sourceArtifact: { path: '/neutral/runtime/main.mjs', digest } } });
  expect(kept.references).toEqual([{ kind: 'runtime-source-artifact', path: '/neutral/runtime/main.mjs', digest }]);
  expect(kept.coverage).toBe('mapped-artifact'); expect(JSON.stringify(kept)).not.toContain('/private/');
});
it('represents action records as unmapped obligations instead of failing or guessing artifact outputs', () => {
  expect(applicationArtifactStateKeep({ kind: 'action', fqn: 'neutral::action', actionType: 'Other.Action', status: 'ran', output: '/private/opaque' }))
    .toMatchObject({ kind: 'action', coverage: 'unmapped-resource', references: [] });
});

it('accepts actual pinned Apply-style kindless created/updated records and explicit resource compatibility', () => {
  const actual = base();
  expect(Object.hasOwn(actual, 'kind')).toBe(false);
  for (const value of [actual, { ...actual, status: 'updated' }, { ...actual, kind: 'resource' }]) {
    expect(successfulApplicationArtifactState(value)).toBe(true);
    expect(applicationArtifactStateKeep(value).references).toHaveLength(1);
  }
});
it.each(['task', 'unknown', null, 7])('does not treat an unknown kind %s as an implicit resource', kind => {
  expect(successfulApplicationArtifactState({ ...base(), kind })).toBe(false);
  expect(() => applicationArtifactStateKeep({ ...base(), kind })).toThrow('STATE_INVALID');
});
it('keeps action records distinct even when they carry resource-like fields', () => {
  const action = { ...base(), kind: 'action', actionType: 'Other.Action', status: 'ran' };
  expect(successfulApplicationArtifactState(action)).toBe(false);
  expect(applicationArtifactStateKeep(action)).toMatchObject({ kind: 'action', coverage: 'unmapped-resource', references: [] });
});
it('requires the real common resource shape instead of using optional kind as an arbitrary object fallback', () => {
  const { providerVersion: _version, ...missingVersion } = base();
  expect(successfulApplicationArtifactState(missingVersion)).toBe(false);
  expect(() => applicationArtifactStateKeep(missingVersion)).toThrow('STATE_INVALID');
  expect(() => applicationArtifactStateKeep({ ...base(), downstream: {} })).toThrow('STATE_INVALID');
  let calls = 0; const candidate = base();
  Object.defineProperty(candidate, 'kind', { get() { calls++; throw Error('PRIVATE'); } });
  expect(() => applicationArtifactStateKeep(candidate)).toThrow('STATE_INVALID'); expect(calls).toBe(0);
});

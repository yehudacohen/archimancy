import { describe, expect, it } from 'vitest';
import { mapApplicationContainerArtifactBuildResult } from '../src/container-build-cleanup.js';

const identity = { deploymentNodeId: 'artifact.web', sourceDigest: `sha256:${'a'.repeat(64)}` };
const base = { imageUri: `registry.example/web@sha256:${'b'.repeat(64)}`,
  taggedImageUri: 'registry.example/web:v1', repository: 'registry.example/web',
  tag: 'v1', digest: `sha256:${'b'.repeat(64)}`, pushed: true, platforms: ['linux/arm64'] };
function builder() {
  // PR294 newBuilderLifecycle/observeBuilder: name -> nodeName -> Docker .Name.
  // This is a neutral Source-shaped record, not an actual builder invocation.
  const name = 'typekro-12345678-abc';
  const nodeName = `${name}0`;
  const stateVolumeName = `buildx_buildkit_${nodeName}_state`;
  return { name, nodeName, driver: 'docker-container',
    creation: 'completed', identity: 'observed', dockerContext: 'orbstack',
    daemonId: '76b94a0a-d666-4be8-a625-7f11160eea41',
    container: { id: 'c'.repeat(64), name: `/buildx_buildkit_${nodeName}`, stateVolumeName },
    stateVolume: { name: stateVolumeName, driver: 'local', scope: 'local', createdAt: '2026-07-26T14:52:51.077690197-04:00' },
    removal: 'command-succeeded' };
}
function map(cleanup: unknown) {
  // A TypeKro result carries cleanup beyond the image fields the mapper declares; the mapper reads it by descriptor.
  const built = { ...base, cleanup };
  return mapApplicationContainerArtifactBuildResult(identity, built);
}

describe('container artifact bounded build-cleanup projection', () => {
  it('preserves every old image field and absence for an older result', () => {
    const result = mapApplicationContainerArtifactBuildResult(identity, base);
    expect(result).toEqual({ ...identity, immutableReference: base.imageUri,
      taggedReference: base.taggedImageUri, repository: base.repository, tag: base.tag,
      digest: base.digest, pushed: base.pushed, platforms: base.platforms });
    expect(Object.hasOwn(result, 'buildCleanup')).toBe(false);
    expect(Object.hasOwn(map(undefined), 'buildCleanup')).toBe(false);
  });

  it('does not manufacture an absent digest for a local image', () => {
    const { digest: _digest, ...local } = base;
    expect(Object.hasOwn(mapApplicationContainerArtifactBuildResult(identity, local), 'digest')).toBe(false);
  });

  it('retains the Source-defined upstream no-builder cleanup result', () => {
    expect(map({ registrySession: 'completed', metadataFiles: 'completed' }).buildCleanup)
      .toEqual({ status: 'observed', registrySession: 'completed', metadataFiles: 'completed' });
  });

  it('retains exact builder metadata and command outcome without granting deletion', () => {
    const value = { registrySession: 'completed', metadataFiles: 'completed', builder: builder() };
    const observation = map(value).buildCleanup;
    expect(observation).toEqual({ status: 'observed', ...value });
    expect(JSON.stringify(observation)).not.toMatch(/knownAbsent|reclaimedBytes|retirementAuthority|lease/);
  });

  it('snapshots and deeply freezes the nested observation', () => {
    const value = { registrySession: 'completed', metadataFiles: 'completed', builder: builder() };
    const observation = map(value).buildCleanup;
    value.builder.container.id = 'd'.repeat(64);
    value.builder.stateVolume.name = 'changed';
    expect(observation?.status).toBe('observed');
    if (observation?.status !== 'observed') throw new Error('Expected observed fixture');
    expect(observation.builder?.container?.id).toBe('c'.repeat(64));
    expect(observation.builder?.stateVolume?.name).toBe(builder().stateVolume.name);
    expect(Object.isFrozen(observation)).toBe(true);
    expect(Object.isFrozen(observation.builder)).toBe(true);
    expect(Object.isFrozen(observation.builder?.container)).toBe(true);
    expect(Object.isFrozen(observation.builder?.stateVolume)).toBe(true);
  });

  it('keeps uncertain creation and incomplete identity as observations', () => {
    expect(map({ registrySession: 'not-returned', metadataFiles: 'uncertain',
      builder: { name: 'typekro-neutral', nodeName: 'typekro-neutral0', driver: 'docker-container',
        creation: 'uncertain', identity: 'incomplete', removal: 'not-attempted',
        removalIssue: 'creation-unconfirmed' } }).buildCleanup)
      .toMatchObject({ status: 'observed', registrySession: 'not-returned', metadataFiles: 'uncertain',
        builder: { creation: 'uncertain', identity: 'incomplete', removal: 'not-attempted' } });
  });

  it.each(['daemon-changed', 'daemon-unavailable', 'command-failed'])('preserves bounded uncertain removal %s', (removalIssue) => {
    expect(map({ registrySession: 'uncertain', metadataFiles: 'completed',
      builder: { ...builder(), removal: 'uncertain', removalIssue } }).buildCleanup)
      .toMatchObject({ status: 'observed', builder: { removal: 'uncertain', removalIssue } });
  });

  it.each([null, false, [], 'private diagnostic', { registrySession: 'completed' },
    { registrySession: 'future', metadataFiles: 'completed' },
    { registrySession: 'completed', metadataFiles: 'future' },
    { registrySession: 'completed', metadataFiles: 'completed', diagnostic: 'PRIVATE' },
  ])('holds unknown cleanup shape without changing image success %#', (value) => {
    const result = map(value);
    expect(result.immutableReference).toBe(base.imageUri);
    expect(result.buildCleanup).toEqual({ status: 'unavailable' });
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(Object.isFrozen(result.buildCleanup)).toBe(true);
  });

  it('does not invoke the upstream cleanup accessor', () => {
    let calls = 0;
    const value = Object.defineProperty({ ...base }, 'cleanup', { get() { calls += 1; throw new Error('PRIVATE'); } });
    expect(mapApplicationContainerArtifactBuildResult(identity, value).buildCleanup).toEqual({ status: 'unavailable' });
    expect(calls).toBe(0);
  });

  it('does not invoke nested getters or proxy traps', () => {
    let calls = 0;
    const getter = Object.defineProperty({ metadataFiles: 'completed' }, 'registrySession',
      { enumerable: true, get() { calls += 1; return 'completed'; } });
    expect(map(getter).buildCleanup).toEqual({ status: 'unavailable' });
    const proxy = new Proxy({}, { ownKeys() { calls += 1; throw new Error('PRIVATE'); },
      get() { calls += 1; throw new Error('PRIVATE'); } });
    expect(map(proxy).buildCleanup).toEqual({ status: 'unavailable' });
    expect(map({ registrySession: 'completed', metadataFiles: 'completed',
      builder: { ...builder(), container: proxy } }).buildCleanup).toEqual({ status: 'unavailable' });
    expect(calls).toBe(0);
  });

  it.each([
    { driver: 'remote' }, { creation: 'future' }, { identity: 'future' }, { removal: 'deleted' },
    { removalIssue: 'PRIVATE' }, { daemonId: undefined }, { container: undefined },
    { stateVolume: undefined }, { name: 'bad/name' }, { nodeName: 'a'.repeat(257) },
    { container: { ...builder().container, id: 'not-an-id' } },
    { container: { ...builder().container, stateVolumeName: 'different' } },
    { stateVolume: { ...builder().stateVolume, createdAt: 'PRIVATE' } },
    { stateVolume: { ...builder().stateVolume, secret: 'PRIVATE' } },
  ])('holds unknown or inconsistent builder metadata %#', (change) => {
    const result = map({ registrySession: 'completed', metadataFiles: 'completed', builder: { ...builder(), ...change } });
    expect(result.buildCleanup).toEqual({ status: 'unavailable' });
    expect(result.immutableReference).toBe(base.imageUri);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('holds symbol, hidden and inherited cleanup fields without copying them', () => {
    const value = { registrySession: 'completed', metadataFiles: 'completed' };
    expect(map({ ...value, [Symbol('PRIVATE')]: 'PRIVATE' }).buildCleanup).toEqual({ status: 'unavailable' });
    expect(map(Object.defineProperty({ ...value }, 'extra', { value: 'PRIVATE' })).buildCleanup).toEqual({ status: 'unavailable' });
    expect(map(Object.create(value)).buildCleanup).toEqual({ status: 'unavailable' });
  });

  it('admits null-prototype data without prototype-name fields', () => {
    const value = Object.assign(Object.create(null), { registrySession: 'completed', metadataFiles: 'completed' });
    expect(map(value).buildCleanup).toEqual({ status: 'observed', registrySession: 'completed', metadataFiles: 'completed' });
    Object.defineProperty(value, '__proto__', { value: 'PRIVATE', enumerable: true });
    expect(map(value).buildCleanup).toEqual({ status: 'unavailable' });
  });

  it('retains a supplier-shaped complete tuple with the literal Docker name', () => {
    const value = { registrySession: 'completed', metadataFiles: 'completed', builder: builder() };
    const observation = map(value).buildCleanup;
    expect(observation?.status).toBe('observed');
    if (observation?.status !== 'observed') throw new Error('Expected observed fixture');
    expect(observation.builder?.container?.name).toBe('/buildx_buildkit_typekro-12345678-abc0');
    expect(observation.builder?.container?.name).toBe(value.builder.container.name);
    expect(observation.builder?.stateVolume?.createdAt).toBe(value.builder.stateVolume.createdAt);
  });

  it('retains a supplier-shaped partial tuple after container observation and before volume observation', () => {
    const { stateVolume: _stateVolume, ...beforeVolume } = builder();
    const value = { ...beforeVolume, identity: 'incomplete' };
    const observation = map({ registrySession: 'completed', metadataFiles: 'completed', builder: value }).buildCleanup;
    expect(observation?.status).toBe('observed');
    if (observation?.status !== 'observed') throw new Error('Expected observed fixture');
    expect(observation.builder?.identity).toBe('incomplete');
    expect(observation.builder?.container?.name).toBe(value.container.name);
    expect(Object.hasOwn(observation.builder ?? {}, 'stateVolume')).toBe(false);
    expect(Object.isFrozen(observation.builder?.container)).toBe(true);
  });

  it('retains a supplier-shaped partial tuple after volume observation and a final daemon-check failure', () => {
    const value = { ...builder(), identity: 'incomplete', removal: 'uncertain', removalIssue: 'daemon-unavailable' };
    expect(map({ registrySession: 'completed', metadataFiles: 'completed', builder: value }).buildCleanup)
      .toEqual({ status: 'observed', registrySession: 'completed', metadataFiles: 'completed', builder: value });
  });

  it.each(['observed', 'incomplete'])('holds an inconsistent supplied container/volume pair even when identity is %s', (identity) => {
    const value = { ...builder(), identity, container: { ...builder().container, stateVolumeName: 'different' } };
    expect(map({ registrySession: 'completed', metadataFiles: 'completed', builder: value }).buildCleanup)
      .toEqual({ status: 'unavailable' });
  });

  it.each([
    'buildx_buildkit_typekro-12345678-abc0',
    '//buildx_buildkit_typekro-12345678-abc0',
    '/buildx_buildkit_other0',
    '/buildx_buildkit_TYPEKRO-12345678-abc0',
    '/buildx_buildkit_typekro-12345678-abc0/child',
    '/private/PRIVATE',
    'file:///private/PRIVATE',
    '/buildx_buildkit_typekro-12345678-abc0\nPRIVATE',
    '/buildx_buildkit_typekro-12345678-abc0?PRIVATE',
    '/buildx_buildkit_typekro-12345678-abc0' + 'x'.repeat(512),
    null, undefined, 42,
  ])('holds malformed, normalized or foreign container-name aliases %#', (name) => {
    const result = map({ registrySession: 'completed', metadataFiles: 'completed',
      builder: { ...builder(), container: { ...builder().container, name } } });
    expect(result.buildCleanup).toEqual({ status: 'unavailable' });
    expect(result.immutableReference).toBe(base.imageUri);
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
  });

  it('does not invoke a container-name accessor', () => {
    let calls = 0;
    const container = Object.defineProperty({ ...builder().container }, 'name',
      { enumerable: true, get() { calls += 1; throw new Error('PRIVATE'); } });
    expect(map({ registrySession: 'completed', metadataFiles: 'completed',
      builder: { ...builder(), container } }).buildCleanup).toEqual({ status: 'unavailable' });
    expect(calls).toBe(0);
  });

  it('does not coerce a proxy-valued or object-valued container name', () => {
    let calls = 0;
    const proxy = new Proxy({}, { get() { calls += 1; throw new Error('PRIVATE'); },
      ownKeys() { calls += 1; throw new Error('PRIVATE'); } });
    const object = { toString() { calls += 1; return builder().container.name; } };
    for (const name of [proxy, object]) {
      expect(map({ registrySession: 'completed', metadataFiles: 'completed',
        builder: { ...builder(), container: { ...builder().container, name } } }).buildCleanup)
        .toEqual({ status: 'unavailable' });
    }
    expect(calls).toBe(0);
  });

  it.each([
    { name: '/typekro-neutral' },
    { nodeName: '/typekro-neutral0' },
    { dockerContext: '/orbstack' },
    { daemonId: '/daemon' },
    { container: { ...builder().container, stateVolumeName: '/state' } },
    { stateVolume: { ...builder().stateVolume, driver: '/local' } },
    { stateVolume: { ...builder().stateVolume, scope: '/local' } },
  ])('does not broaden other identifier fields for the Docker name exception %#', (change) => {
    expect(map({ registrySession: 'completed', metadataFiles: 'completed',
      builder: { ...builder(), ...change } }).buildCleanup).toEqual({ status: 'unavailable' });
  });

  it('preserves a genuinely matched alternate mounted volume name without inventing a generated-name requirement', () => {
    const value = builder();
    value.container.stateVolumeName = 'neutral-mounted-state';
    value.stateVolume.name = 'neutral-mounted-state';
    expect(map({ registrySession: 'completed', metadataFiles: 'completed', builder: value }).buildCleanup)
      .toEqual({ status: 'observed', registrySession: 'completed', metadataFiles: 'completed', builder: value });
  });

  it('holds a timestamp that the actual supplier finite Date.parse check rejects', () => {
    const value = builder();
    value.stateVolume.createdAt = '2026-99-26T14:52:51Z';
    expect(map({ registrySession: 'completed', metadataFiles: 'completed', builder: value }).buildCleanup)
      .toEqual({ status: 'unavailable' });
  });
});

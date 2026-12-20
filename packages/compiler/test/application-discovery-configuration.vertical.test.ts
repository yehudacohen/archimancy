// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { expect, it } from 'vitest';
import { snapshotApplicationDiscoveryConfiguration } from '../src/pipeline/application-discovery-configuration.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { discoverApplicationGraphInWorker } from '../src/pipeline/isolated-application-discovery.js';

it('captures plain own string data once, including safe special keys, without transporting hidden fields', () => {
  let reads = 0;
  const input = { OPERATOR_ID: 'neutral', OPTIONAL: undefined };
  Object.defineProperty(input, '__proto__', { enumerable: true, value: 'literal-key' });
  Object.defineProperty(input, 'HIDDEN', { get() { reads++; throw new Error('UNEXPECTED_HIDDEN_READ'); } });
  const snapshot = snapshotApplicationDiscoveryConfiguration(input);
  input.OPERATOR_ID = 'later';
  expect(snapshot).toEqual({ OPERATOR_ID: 'neutral', OPTIONAL: undefined, ['__proto__']: 'literal-key' });
  expect(Object.getPrototypeOf(snapshot)).toBe(Object.prototype);
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.hasOwn(snapshot!, 'HIDDEN')).toBe(false);
  expect(reads).toBe(0);
  expect(snapshotApplicationDiscoveryConfiguration(undefined)).toBeUndefined();
  expect(snapshotApplicationDiscoveryConfiguration(Object.create(null))).toEqual({});
});

it.each(['null', 'array', 'prototype', 'proxy', 'getter', 'symbol', 'nonstring'])(
  'rejects %s before it can become a Worker configuration value', kind => {
    let reads = 0;
    let input: unknown;
    if (kind === 'null') input = null;
    if (kind === 'array') input = [];
    if (kind === 'prototype') input = Object.create({ OPERATOR_ID: 'inherited' });
    if (kind === 'proxy') input = new Proxy({}, { get() { reads++; return 'neutral'; },
      ownKeys() { reads++; return []; }, getPrototypeOf() { reads++; return Object.prototype; } });
    if (kind === 'getter') input = { get OPERATOR_ID() { reads++; return 'neutral'; } };
    if (kind === 'symbol') input = { [Symbol('not-a-string-reference')]: 'neutral' };
    if (kind === 'nonstring') input = { OPERATOR_ID: 1 };
    expect(() => snapshotApplicationDiscoveryConfiguration(input)).toThrow('APPLICATION_DISCOVERY_CONFIGURATION_INVALID');
    expect(reads).toBe(0);
  });

it('does not invoke a configuration toJSON hook during admission or snapshotting', () => {
  let calls = 0;
  const configuration = { OPERATOR_ID: 'neutral', toJSON() { calls++; return { OPERATOR_ID: 'different' }; } };
  expect(() => snapshotApplicationDiscoveryConfiguration(configuration)).toThrow('APPLICATION_DISCOVERY_CONFIGURATION_INVALID');
  expect(calls).toBe(0);
});

it('refuses an accessor at the public isolated entry before cloning can erase its descriptor', async () => {
  let reads = 0;
  const configuration = { get OPERATOR_ID() { reads++; return 'neutral'; } };
  const result = await discoverApplicationGraphWithExports('/neutral-not-created/application.ts', 'composition', {
    isolation: 'worker', profile: 'local', configuration,
  });
  expect(result).toMatchObject({ ok: false,
    error: { code: 'BUNDLE_INVALID', message: 'APPLICATION_DISCOVERY_CONFIGURATION_INVALID' } });
  expect(reads).toBe(0);
});

it('also closes the private Worker transport entry before creating a Worker for malformed configuration', async () => {
  let reads = 0;
  const configuration = { get OPERATOR_ID() { reads++; return 'neutral'; } };
  const result = await discoverApplicationGraphInWorker('/neutral-not-created/application.ts', 'composition', {
    profile: 'local', configuration,
  });
  expect(result).toMatchObject({ ok: false, error: { code: 'BUNDLE_INVALID',
    message: 'Isolated application discovery failed: APPLICATION_DISCOVERY_CONFIGURATION_INVALID' } });
  expect(reads).toBe(0);
});

// The compiler Source is unchanged from the already built Worker. This tracked,
// type-checked fixture uses the maintained qualified injection API.
it('uses the same captured values for real Worker discovery and the parent selected-profile reproof', async () => {
  const entrypoint = new URL('./fixtures/discovery-configuration-snapshot.ts', import.meta.url).pathname;
  const configuration = { OPERATOR_ID: 'neutral-before', OPERATOR_ISSUER: 'https://identity.example.test', OPERATOR_SUBJECT: 'neutral-subject' };
  const pending = discoverApplicationGraphWithExports(entrypoint, 'composition', {
    profile: 'local', isolation: 'worker', configuration, timeoutMs: 30_000,
  });
  configuration.OPERATOR_ID = 'neutral-after';
  const result = await pending;
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error('NEUTRAL_CONFIGURATION_WORKER_REFUSED');
  const node = result.value.graph.nodes.find(node => node.kind === 'authorityManifest');
  if (node?.kind !== 'authorityManifest') throw new Error('NEUTRAL_AUTHORITY_MISSING');
  expect(node.manifest.roleBootstraps?.[0]?.identity.id).toBe('neutral-before');
  expect(node.manifest.grants).toEqual([]);
}, 45_000);

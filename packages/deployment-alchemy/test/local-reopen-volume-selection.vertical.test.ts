import { expect, it } from 'vitest';
import { applicationLocalReopenVolume } from '../src/local-postgres-fenced-execution.js';

const volume = (name: string, deletion?: 'retain' | 'delete') => ({ context: 'local-daemon', name, token: `token-${name}`, ...(deletion ? { deletion } : {}) });
const owners = {
  // One container per volume: a single-container store and each service of a multi-service identity stack.
  owned: [
    { container: { context: 'local-daemon', name: 'store' }, volume: volume('store-data') },
    { container: { context: 'local-daemon', name: 'identity-people' }, volume: volume('identity-people-data') },
    { container: { context: 'local-daemon', name: 'identity-tokens' }, volume: volume('identity-tokens-data', 'delete') },
  ],
  // Several containers on one volume.
  shared: [{ volume: volume('engine-data'), containers: [{ name: 'engine-db' }, { name: 'engine-api' }] }],
  resources: [{ context: 'local-daemon', containerName: 'database', volumeName: 'database-data' }],
  claims: [volume('database-data')],
};

it('selects the retained volume of every owned, shared and database container a reopened Local start mounts', () => {
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'store' }, owners)?.name).toBe('store-data');
  // Each service of a stack with one volume per service reopens its own retained volume, by container or by volume.
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'identity-people' }, owners)?.name).toBe('identity-people-data');
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'identity-people-data' }, owners)?.name).toBe('identity-people-data');
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'identity-tokens' }, owners)).toMatchObject({ name: 'identity-tokens-data', deletion: 'delete' });
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'engine-api' }, owners)?.name).toBe('engine-data');
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'database' }, owners)?.name).toBe('database-data');
});

it('selects nothing for a container no owner declares or one in another context', () => {
  expect(applicationLocalReopenVolume({ context: 'local-daemon', name: 'unknown' }, owners)).toBeUndefined();
  expect(applicationLocalReopenVolume({ context: 'other-daemon', name: 'identity-people' }, owners)).toBeUndefined();
});

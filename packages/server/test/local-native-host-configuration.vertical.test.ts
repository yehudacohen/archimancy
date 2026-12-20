import { applicationLocalHostDockerContextKey, applicationLocalHostFixedCapacityEventLogsKey } from '@archimancy/deployment-compiler';
import { expect, test } from 'vitest';
import { localNativeHostConfiguration, resolveLocalNativeDockerContext } from '../src/local-native-host-configuration.js';
import type { LocalNativeSelectionIdentity } from '../src/local-native-operation-authority.js';

const cli = (name: string | undefined) => async () => name;
test('supplies the recorded context and fixed-capacity event logs of a retained environment', async () => {
  // typecast: only the recorded context and event log backings are read.
  const recorded = { members: [{ physical: { dockerContext: 'orbstack' } }], managedEventLogs: [
    { implementationId: 'neutral-events-b', physical: { fixedCapacityBacking: { kind: 'orbstack-disk-image' } } },
    { implementationId: 'neutral-events-plain', physical: {} },
    { implementationId: 'neutral-events-a', physical: { fixedCapacityBacking: { kind: 'orbstack-disk-image' } } },
  ] } as unknown as LocalNativeSelectionIdentity;
  expect(await localNativeHostConfiguration({ recorded, environment: { DOCKER_CONTEXT: 'neutral-env' }, current: cli('neutral-cli') }))
    .toEqual({ [applicationLocalHostDockerContextKey]: 'orbstack',
      [applicationLocalHostFixedCapacityEventLogsKey]: JSON.stringify(['neutral-events-a', 'neutral-events-b']) });
  expect(await localNativeHostConfiguration({ environment: {}, current: cli('neutral-cli') }))
    .toEqual({ [applicationLocalHostDockerContextKey]: 'neutral-cli' });
});

test('keeps the context a retained environment was created with, whatever the host now selects', async () => {
  expect(await resolveLocalNativeDockerContext({ recorded: 'neutral-recorded', environment: { DOCKER_CONTEXT: 'neutral-env' },
    current: cli('neutral-cli') })).toBe('neutral-recorded');
});

test('gives a new environment DOCKER_CONTEXT, then the Docker CLI current context, then default', async () => {
  expect(await resolveLocalNativeDockerContext({ environment: { DOCKER_CONTEXT: 'neutral-env' }, current: cli('neutral-cli') }))
    .toBe('neutral-env');
  expect(await resolveLocalNativeDockerContext({ environment: {}, current: cli('neutral-cli') })).toBe('neutral-cli');
  expect(await resolveLocalNativeDockerContext({ environment: {}, current: cli(undefined) })).toBe('default');
  expect(await resolveLocalNativeDockerContext({ environment: { DOCKER_CONTEXT: '' }, current: cli('not a context name') }))
    .toBe('default');
});

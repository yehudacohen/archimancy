import { expect, it } from 'vitest';
import { generatedContainerEnvironment, secretKeyRefEnv } from '../src/generated-container-environment.js';

const secret = (optional?: boolean) => secretKeyRefEnv('NEUTRAL_TOKEN', 'neutral-secret', 'token', optional);

it('builds Kubernetes secretKeyRef environment entries preserving optional only when supplied', () => {
  expect(secretKeyRefEnv('DATABASE_URL', 'db-secret', 'url')).toEqual({
    name: 'DATABASE_URL',
    valueFrom: { secretKeyRef: { name: 'db-secret', key: 'url' } },
  });
  expect(secretKeyRefEnv('DATABASE_URL', 'db-secret', 'url', false)).toEqual({
    name: 'DATABASE_URL',
    valueFrom: { secretKeyRef: { name: 'db-secret', key: 'url', optional: false } },
  });
  expect(secretKeyRefEnv('OPTIONAL_TOKEN', 'opt-secret', 'token', true)).toEqual({
    name: 'OPTIONAL_TOKEN',
    valueFrom: { secretKeyRef: { name: 'opt-secret', key: 'token', optional: true } },
  });
});

it('emits a variable two contributors both bind once, at its first position', () => {
  const environment = generatedContainerEnvironment('Generated neutral workload', [
    ['the workload runtime', [{ name: 'NEUTRAL_PROFILE', value: 'selected' }, { name: 'NEUTRAL_PORT', value: '8080' }, secret()]],
    ['its private providers', [{ name: 'NEUTRAL_PROFILE', value: 'selected' }, secret(false), { name: 'NEUTRAL_EXTRA', value: 'x' }]],
  ]);
  expect(environment.map(({ name }) => name)).toEqual(['NEUTRAL_PROFILE', 'NEUTRAL_PORT', 'NEUTRAL_TOKEN', 'NEUTRAL_EXTRA']);
  expect(environment.filter(({ name }) => name === 'NEUTRAL_PROFILE')).toEqual([{ name: 'NEUTRAL_PROFILE', value: 'selected' }]);
});

it('refuses one name bound two ways and names both contributors, never last-wins', () => {
  expect(() => generatedContainerEnvironment('Generated neutral workload', [
    ['the workload runtime', [{ name: 'NEUTRAL_PROFILE', value: '${schema.spec.profile}' }]],
    ['its private providers', [{ name: 'NEUTRAL_PROFILE', value: 'selected' }]],
  ])).toThrow('GENERATED_CONTAINER_ENVIRONMENT_CONFLICT: Generated neutral workload receives NEUTRAL_PROFILE from the workload runtime and its private providers with different bindings.');
  expect(() => generatedContainerEnvironment('Generated neutral workload', [
    ['the workload runtime', [secret(), secret(true)]],
  ])).toThrow('from the workload runtime and the workload runtime');
  expect(() => generatedContainerEnvironment('Generated neutral workload', [['the workload runtime', [{ value: 'x' }]]]))
    .toThrow('GENERATED_CONTAINER_ENVIRONMENT_INVALID');
});

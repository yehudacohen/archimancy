import { localSeaweedFsImage } from '@archimancy/deployment-contract';
import { expect, it, vi } from 'vitest';
import { app, ObjectStorage } from '../../archimancy/src/index.js';
import { applicationLocalObjectStorageContributor,
  compileApplicationImplementationExecutionRequirements } from '../../deployment-compiler/src/implementation-contributions.js';
import { assertLocalObjectStorageReady } from '../src/local-s3-physical-readiness.js';

function contribution() {
  const application = app('neutral-s3-physical-failure');
  application.profile('local', profile => profile.provide(ObjectStorage, ObjectStorage.s3({
    bucket: 'neutral-objects', region: 'us-east-1', forcePathStyle: true,
    ownership: 'direct-provisioned', credentialsSecret: {
      apiVersion: 'v1', kind: 'Secret', name: 'neutral-credentials', namespace: 'neutral-system',
    }, provisioning: { kind: 'local-s3', enabled: true },
  })));
  const plan = application.implementationPlan('local');
  const implementation = plan.implementations[0];
  if (!implementation) throw new Error('Missing selected object storage');
  const requirements = compileApplicationImplementationExecutionRequirements(plan, [
    applicationLocalObjectStorageContributor([{ implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest, context: 'neutral-daemon',
      image: localSeaweedFsImage, containerName: 'neutral-s3', volumeName: 'neutral-s3-data',
      port: 28333, artifactDirectory: '/private/neutral/s3' }]),
  ]);
  const result = requirements.artifact.contributions[0]?.contribution;
  if (!result) throw new Error('Missing selected physical contribution');
  return result;
}

const identity = { containerId: 'a'.repeat(64), volumeClaimToken: 'b'.repeat(64), containerClaimToken: 'c'.repeat(64) };

// typecast: Closed failure variants preserve the fixture discriminator.
it.each(['command', 'json'] as const)('sanitizes physical %s failures after checking authority', async kind => {
  const marker = 'private-inspect-marker';
  const command = vi.fn(async () => {
    if (kind === 'command') throw Object.assign(new Error(marker), { stderr: marker });
    return marker;
  });
  const error = await assertLocalObjectStorageReady({ contribution: contribution(), ...identity,
    command, assertCurrent: async () => {},
  }).then(() => undefined, cause => cause);
  expect(error?.message).toBe('LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED');
  expect(error).not.toHaveProperty('cause');
  expect(error).not.toHaveProperty('stderr');
  expect(error?.stack).not.toContain(marker);
  expect(command).toHaveBeenCalledTimes(1);
});

it.each([undefined, null, false, 0, ''])('preserves falsy authority loss after Docker observation: %j', async sentinel => {
  let lost = false;
  const command = vi.fn(async () => { lost = true; return 'private-inspect-marker'; });
  const result = await assertLocalObjectStorageReady({ contribution: contribution(), ...identity,
    command, assertCurrent: async () => { if (lost) throw sentinel; },
  }).then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false);
  expect(result.cause).toBe(sentinel);
  expect(command).toHaveBeenCalledTimes(1);
});

it.each([undefined, null, false, 0, ''])('does not call Docker without current authority: %j', async sentinel => {
  const command = vi.fn(async () => 'unused');
  const result = await assertLocalObjectStorageReady({ contribution: contribution(), ...identity,
    command, assertCurrent: async () => { throw sentinel; },
  }).then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false);
  expect(result.cause).toBe(sentinel);
  expect(command).not.toHaveBeenCalled();
});

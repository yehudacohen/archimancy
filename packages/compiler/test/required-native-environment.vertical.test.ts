import { expect, it } from 'vitest';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { validateApplicationRuntimeArtifact } from '@archimancy/deployment-contract';

it('emits and records the same selected reader, deduplicates and freezes its snapshot', () => {
  const reads = createApplicationRequiredNativeEnvironment();
  expect(reads.read('NEUTRAL_ENDPOINT')).toBe('requiredEnv("NEUTRAL_ENDPOINT")');
  reads.read('NEUTRAL_AUTHORITY'); reads.read('NEUTRAL_ENDPOINT');
  const manifest = reads.manifest();
  expect(manifest.environmentNames).toEqual(['NEUTRAL_AUTHORITY', 'NEUTRAL_ENDPOINT']);
  expect(Object.isFrozen(manifest)).toBe(true); expect(Object.isFrozen(manifest.environmentNames)).toBe(true);
  reads.read('NEUTRAL_NEW_SLOT'); expect(manifest.environmentNames).not.toContain('NEUTRAL_NEW_SLOT');
  expect(() => reads.read('NEUTRAL\nINVALID')).toThrow('NAME_INVALID');
});

it('does not register an unselected optional fallback and rejects malformed or duplicate metadata', () => {
  const reads = createApplicationRequiredNativeEnvironment(); reads.read('PORT');
  const artifact = { nodeId: 'neutral.receiver', name: 'neutral', role: 'http' as const, source: '/neutral/runtime.mjs',
    digest: `sha256:${'a'.repeat(64)}` as const, requiredNativeEnvironment: reads.manifest() };
  expect(artifact.requiredNativeEnvironment.environmentNames).not.toContain('ARCHIMANCY_INSTALLATION_SPEC');
  expect(validateApplicationRuntimeArtifact(artifact)).toEqual([]);
  for (const environmentNames of [['PORT', 'PORT'], ['NEUTRAL\nINVALID']]) {
    expect(validateApplicationRuntimeArtifact({ ...artifact, requiredNativeEnvironment: { ...reads.manifest(), environmentNames } }))
      .toContain('required native environment must contain unique bounded registered reader names');
  }
});

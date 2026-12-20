import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';

/** Registers a reader at its owning emitter, after target/contract branch selection. */
export function createApplicationRequiredNativeEnvironment() {
  const names = new Set<string>();
  return Object.freeze({
    read(environmentName: string): string {
      if (environmentName.length > 256 || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(environmentName)) {
        throw new Error('COMPILER_REQUIRED_NATIVE_ENVIRONMENT_NAME_INVALID');
      }
      names.add(environmentName);
      return `requiredEnv(${JSON.stringify(environmentName)})`;
    },
    manifest(): NonNullable<ApplicationRuntimeArtifact['requiredNativeEnvironment']> {
      return Object.freeze({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1',
        coverage: 'compiler-registered-readers', environmentNames: Object.freeze([...names].sort()) });
    },
  });
}

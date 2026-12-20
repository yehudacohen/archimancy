import { AsyncLocalStorage } from 'node:async_hooks';
import type { Result } from '@archimancy/core';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import type { DeclaredLocalWebArtifactRoot } from '../application-host/index.js';
import type { DiscoveredApplicationGraph } from './index.js';
import type { LocalRuntimeCompilerEmissionDescriptor, LocalRuntimeCompilerEmissionResult } from './local-runtime-compiler-process.js';
import type { LocalRuntimeGenerationAllocation } from './local-runtime-generation-directory.js';
import type { LocalRuntimeOutputReuseLifetime } from './local-runtime-output-reuse.js';

/** The fixed child's discovery reply and output reservation belong to one
 * watched edit. Only the private issuer wrapper installs this scope. */
interface PreparedDiscovery {
  readonly previous: ApplicationLocalRuntimeWorkloadContract;
  readonly owner: LocalRuntimeOutputReuseLifetime;
  readonly allocation: LocalRuntimeGenerationAllocation;
  matches(entrypoint: string, compositionName: string | undefined, profile: string | undefined,
    configuration: Readonly<Record<string, string | undefined>> | undefined): boolean;
  discover(declaredWebArtifactRoot?: DeclaredLocalWebArtifactRoot): Promise<Result<DiscoveredApplicationGraph>>;
  canEmit(sourceBundleDigest: string): boolean;
  emit(input: LocalRuntimeCompilerEmissionDescriptor): Promise<LocalRuntimeCompilerEmissionResult>;
  close(): Promise<void>;
}
const scope = new AsyncLocalStorage<PreparedDiscovery>();

export function withLocalRuntimePreparedDiscoveryScope<T>(value: PreparedDiscovery, run: () => Promise<T>): Promise<T> {
  return scope.run(value, run);
}

export function currentLocalRuntimePreparedDiscovery(): PreparedDiscovery | undefined {
  return scope.getStore();
}

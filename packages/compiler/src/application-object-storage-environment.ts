import { readApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { applicationGraphStringValue } from './application-installation-values.js';

export { applicationObjectStorageEnvironment } from '@archimancy/deployment-compiler';

/** The plan owns the bucket and workload credentials for this exact Kubernetes provider. */
export function applicationEksObjectStorageBinding(config: Readonly<Record<string, unknown>>, namespace: string) {
  // @environment runtime ARCHIMANCY_PLATFORM_BINDINGS: set by `archimancy deploy` while it compiles the profile.
  const bindings = readApplicationEksProductBindings(process.env.ARCHIMANCY_PLATFORM_BINDINGS);
  const storage = bindings?.objects;
  if (!storage || bindings?.namespace !== namespace) return undefined;
  return config.kind === 's3' && config.ownership === 'external' && config.credentialsSecret === undefined
    && config.endpoint === undefined && config.provisioning === undefined
    && applicationGraphStringValue(config.bucket) === storage.bucket
    && applicationGraphStringValue(config.region) === storage.region
    && applicationGraphStringValue(config.prefix) === storage.prefix ? storage : undefined;
}

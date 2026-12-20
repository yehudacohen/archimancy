/** @internal Shared identity between ML authoring bindings and generated runtimes. */
export function applicationMLRuntimeEnvironmentName(providerNodeId: string): string {
  return `ARCHIMANCY_ML_${providerNodeId.replace(/[^A-Za-z0-9]+/gu, '_').toUpperCase()}`;
}

/** @internal Secret-backed environment variable name for a qualified ML provider credential. */
export function applicationMLRuntimeSecretEnvironmentName(providerNodeId: string, secretKey = 'API_KEY'): string {
  return `${applicationMLRuntimeEnvironmentName(providerNodeId)}_${secretKey.replace(/[^A-Za-z0-9]+/gu, '_').toUpperCase()}`;
}

/** @internal Mirrors the framework's qualified MLModel graph identity. */
export function applicationMLProviderNodeId(id: string): string {
  return `provider.mlmodel.v1alpha1.${id.toLowerCase().replace(/[^a-z0-9.-]+/gu, '-').replace(/^-+|-+$/gu, '')}`;
}

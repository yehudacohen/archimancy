import type { ApplicationReactiveDatabaseRuntimeContract } from '@archimancy/core';
import type { ApplicationDatabaseBinding } from './application-builder.js';
import { isApplicationProviderSelection, isProviderOwnedPostgresProvider } from './application-providers.js';
import { applicationProviderGraphNodeId, kubernetesNameSegment } from './application-identifiers.js';
import { applicationTypeKroSerializedValue } from './application-typekro-values.js';
import { applicationDatabaseModelAccessPolicies } from './trusted-context-runtime.js';

/** @internal One connection provenance path for query and stream declarations. */
export function applicationReactiveDatabaseRuntime(binding: ApplicationDatabaseBinding): ApplicationReactiveDatabaseRuntimeContract {
  const provider = binding.provider;
  const name = kubernetesNameSegment(binding.name);
  const modelAccess = applicationDatabaseModelAccessPolicies(binding)
    .map((policy) => ({
      context: policy.context.name,
      contextSchema: policy.context.contract.jsonSchema,
      setting: policy.setting,
      column: policy.column,
    }))
    .sort((left, right) =>
      left.setting.localeCompare(right.setting)
      || left.context.localeCompare(right.context)
      || left.column.localeCompare(right.column));
  const common = {
    name: binding.name,
    providerNodeId: applicationProviderGraphNodeId('TransactionalDatabase', binding.qualification),
    connectionEnvName: `ARCHIMANCY_DATABASE_${name.replace(/[^A-Z0-9_a-z]+/g, '_').toUpperCase()}_URL`,
    ...(binding.access ? { access: {
      context: binding.access.context.name, contextSchema: binding.access.context.contract.jsonSchema,
      setting: binding.access.setting, column: binding.access.column, default: binding.access.default,
    } } : {}),
    ...(modelAccess.length > 0 ? { modelAccess } : {}),
  };
  if (isApplicationProviderSelection(provider) || isProviderOwnedPostgresProvider(provider)) return {
    ...common, connectionKind: 'provider',
    providerNodeId: applicationProviderGraphNodeId('TransactionalDatabase', binding.qualification),
  };
  const clusterName = provider.clusterName ?? provider.name ?? `${name}-db`;
  const secret = provider.connectionSecret ?? {
    apiVersion: 'v1', kind: 'Secret', name: `${clusterName}-app`,
    ...(provider.namespace ? { namespace: provider.namespace } : {}),
  };
  return {
    ...common,
    secretName: applicationTypeKroSerializedValue(secret.name ?? `${clusterName}-app`),
    secretKey: applicationTypeKroSerializedValue(provider.connectionSecretKey ?? 'uri'),
    ...(secret.namespace ?? provider.namespace ? { secretNamespace: applicationTypeKroSerializedValue(secret.namespace ?? provider.namespace) } : {}),
  };
}

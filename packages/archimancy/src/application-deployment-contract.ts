import type { kubernetesApplicationInstallationTransport } from '@archimancy/runtime-kubernetes';
import type { typeKro as TypeKroAdapter } from '@archimancy/typekro-adapter';
import type { Cel as TypeKroCel, externalRef as TypeKroExternalRef, singleton as TypeKroSingleton } from 'typekro';
import type * as TypeKroCertManager from 'typekro/cert-manager';
import type * as TypeKroClickHouse from 'typekro/clickhouse';
import type * as TypeKroCnpg from 'typekro/cnpg';
import type * as TypeKroGatewayApi from 'typekro/gateway-api';
import type * as TypeKroKubernetes from 'typekro/kubernetes';
import type * as TypeKroValkey from 'typekro/valkey';

/**
 * What an application's declarations emit for its deployment target: the
 * resource factories, graph expressions and composition the builder writes
 * into. The default `@archimancy/archimancy/deployment-emission` export provides
 * the TypeKro and Kubernetes implementation with zero top-level side effects so
 * runtime bundles tree-shake it out completely. A build that selects the
 * `archimancy-satellite` export condition resolves throwing stubs with no
 * deployment imports.
 */
export interface ApplicationDeploymentEmission {
  readonly Cel: Pick<typeof TypeKroCel, 'expr' | 'default'>;
  readonly externalRef: typeof TypeKroExternalRef;
  readonly singleton: typeof TypeKroSingleton;
  readonly composition: Pick<typeof TypeKroAdapter, 'kubernetesComposition'>;
  readonly kubernetes: Pick<typeof TypeKroKubernetes,
    'clusterRole' | 'clusterRoleBinding' | 'configMap' | 'cronJob' | 'deployment' | 'ingress' | 'job'
    | 'networkPolicy' | 'role' | 'roleBinding' | 'secret' | 'service' | 'serviceAccount'>;
  readonly cnpg: Pick<typeof TypeKroCnpg, 'cluster' | 'scheduledBackup'>;
  readonly valkey: Pick<typeof TypeKroValkey, 'valkey'>;
  readonly certManager: Pick<typeof TypeKroCertManager, 'certificate'>;
  readonly gatewayApi: Pick<typeof TypeKroGatewayApi, 'httpRoute'>;
  readonly clickhouse: Pick<typeof TypeKroClickHouse,
    'clickHouseInstallation' | 'clickhouseHelmRepositoryBootstrap' | 'clickhouseOperatorBootstrap'
    | 'DEFAULT_CLICKHOUSE_REPO_NAME' | 'DEFAULT_CLICKHOUSE_REPO_URL'>;
  /** Loads the default installation transport for `installation.connect(...)` without an injected one. */
  readonly installationTransport: () => Promise<typeof kubernetesApplicationInstallationTransport>;
}

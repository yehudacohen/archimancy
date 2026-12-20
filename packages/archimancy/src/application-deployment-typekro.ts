import { typeKro } from '@archimancy/typekro-adapter';
import { Cel, externalRef, singleton } from 'typekro';
import { certificate } from 'typekro/cert-manager';
import { clickHouseInstallation, clickhouseHelmRepositoryBootstrap, clickhouseOperatorBootstrap, DEFAULT_CLICKHOUSE_REPO_NAME, DEFAULT_CLICKHOUSE_REPO_URL } from 'typekro/clickhouse';
import { cluster, scheduledBackup } from 'typekro/cnpg';
import { httpRoute } from 'typekro/gateway-api';
import { clusterRole, clusterRoleBinding, configMap, cronJob, deployment, ingress, job, networkPolicy, role, roleBinding, secret, service, serviceAccount } from 'typekro/kubernetes';
import { valkey } from 'typekro/valkey';
import type { ApplicationDeploymentEmission } from './application-deployment-contract.js';

export {
  Cel,
  certificate,
  cluster,
  clusterRole,
  clusterRoleBinding,
  configMap,
  cronJob,
  deployment,
  externalRef,
  httpRoute,
  ingress,
  job,
  networkPolicy,
  role,
  roleBinding,
  scheduledBackup,
  secret,
  service,
  serviceAccount,
  typeKro,
  valkey,
};

/** Pure lazy accessor for the TypeKro and Kubernetes deployment emission (zero top-level side effects). */
export function applicationDeploymentEmission(): ApplicationDeploymentEmission {
  return {
    Cel,
    externalRef,
    singleton,
    composition: typeKro,
    kubernetes: { clusterRole, clusterRoleBinding, configMap, cronJob, deployment, ingress, job, networkPolicy, role, roleBinding, secret, service, serviceAccount },
    cnpg: { cluster, scheduledBackup },
    valkey: { valkey },
    certManager: { certificate },
    gatewayApi: { httpRoute },
    clickhouse: { clickHouseInstallation, clickhouseHelmRepositoryBootstrap, clickhouseOperatorBootstrap, DEFAULT_CLICKHOUSE_REPO_NAME, DEFAULT_CLICKHOUSE_REPO_URL },
    async installationTransport() {
      // static-import-exception: the Kubernetes SDK adapter loads only for an explicit default installation connection.
      return (await import('@archimancy/runtime-kubernetes')).kubernetesApplicationInstallationTransport;
    },
  };
}

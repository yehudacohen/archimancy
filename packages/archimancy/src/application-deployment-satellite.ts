import type { ApplicationDeploymentEmission } from './application-deployment-contract.js';

function noDeploymentEmission(): never {
  throw new Error(
    'This declaration emits deployment resources, but no deployment emission is installed. '
      + 'Import the application from @archimancy/archimancy without the archimancy-runtime or archimancy-satellite export condition.',
  );
}

/** Under the `archimancy-runtime` or `archimancy-satellite` export condition, no TypeKro/Kubernetes code is imported. */
export function applicationDeploymentEmission(): ApplicationDeploymentEmission {
  return noDeploymentEmission();
}

export const Cel: ApplicationDeploymentEmission['Cel'] = {
  get expr() { return noDeploymentEmission(); },
  get default() { return noDeploymentEmission(); },
};

export const typeKro: ApplicationDeploymentEmission['composition'] = {
  get kubernetesComposition() { return noDeploymentEmission(); },
};

export const externalRef: ApplicationDeploymentEmission['externalRef'] = () => noDeploymentEmission();

type Kubernetes = ApplicationDeploymentEmission['kubernetes'];
export const clusterRole: Kubernetes['clusterRole'] = () => noDeploymentEmission();
export const clusterRoleBinding: Kubernetes['clusterRoleBinding'] = () => noDeploymentEmission();
export const configMap: Kubernetes['configMap'] = () => noDeploymentEmission();
export const cronJob: Kubernetes['cronJob'] = () => noDeploymentEmission();
export const deployment: Kubernetes['deployment'] = () => noDeploymentEmission();
export const ingress: Kubernetes['ingress'] = () => noDeploymentEmission();
export const job: Kubernetes['job'] = () => noDeploymentEmission();
export const networkPolicy: Kubernetes['networkPolicy'] = () => noDeploymentEmission();
export const role: Kubernetes['role'] = () => noDeploymentEmission();
export const roleBinding: Kubernetes['roleBinding'] = () => noDeploymentEmission();
export const secret: Kubernetes['secret'] = () => noDeploymentEmission();
export const service: Kubernetes['service'] = () => noDeploymentEmission();
export const serviceAccount: Kubernetes['serviceAccount'] = () => noDeploymentEmission();

export const cluster: ApplicationDeploymentEmission['cnpg']['cluster'] = () => noDeploymentEmission();
export const scheduledBackup: ApplicationDeploymentEmission['cnpg']['scheduledBackup'] = () => noDeploymentEmission();
export const valkey: ApplicationDeploymentEmission['valkey']['valkey'] = () => noDeploymentEmission();
export const certificate: ApplicationDeploymentEmission['certManager']['certificate'] = () => noDeploymentEmission();
export const httpRoute: ApplicationDeploymentEmission['gatewayApi']['httpRoute'] = () => noDeploymentEmission();

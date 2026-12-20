// The four registries a Kubernetes profile can publish workload images to. A profile binds one of them with
// profile.provide(ContainerRegistry, ...); see src/application.ts in Deploy to Kubernetes.
import { AWS, ContainerRegistry, secret } from '@archimancy/archimancy';

// OrbStack's local image store: no push, for an OrbStack Kubernetes cluster only.
export const local = ContainerRegistry.local();

// Any OCI registry. You create both Secrets; the pull Secret lives in the workload namespace.
export const oci = ContainerRegistry.oci({
  endpoint: ContainerRegistry.origin('https://registry.example.com'),
  repositoryPrefix: 'support-inbox',
  pushCredentials: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'registry-push',
    namespace: 'support-inbox',
    dockerConfigJsonKey: '.dockerconfigjson',
  },
  pullSecret: { apiVersion: 'v1', kind: 'Secret', name: 'registry-pull', namespace: 'support-inbox' },
});

// Harbor, managed: Archimancy creates the project, a push and a pull robot account, and their Secrets.
export const harbor = ContainerRegistry.harbor({
  endpoint: ContainerRegistry.origin('https://harbor.example.com'),
  project: 'support-inbox',
  management: {
    adminCredentials: {
      apiVersion: 'v1',
      kind: 'Secret',
      name: 'harbor-admin',
      namespace: 'harbor-system',
      username: 'admin',
      passwordKey: 'HARBOR_ADMIN_PASSWORD',
    },
    secretNamespace: 'support-inbox',
    immutableTags: { tagPattern: 'sha-*' },
    retention: { keepMostRecent: 20 },
  },
});

// Amazon ECR in one account and region, with the credential source deploy pushes with.
export const ecr = ContainerRegistry.ecr({
  account: AWS.account({ accountId: '123456789012', region: 'us-east-1', credentials: secret.env('AWS_CREDENTIALS') }),
  repositoryPrefix: 'support-inbox',
});

import type { ApplicationAwsPlatformOutputs } from '@archimancy/deployment-contract';
import {
  createApplicationKubernetesServiceReadyPodReader,
  openApplicationKubernetesLoopbackPortForward,
} from '@archimancy/deployment-provider-kubernetes';
import type { ApplicationPostgresServerAuthority } from './postgres-retained-migration-psql.js';

export type ApplicationEksProductPostgresService = Pick<ApplicationAwsPlatformOutputs['services']['postgres'], 'namespace' | 'service' | 'port' | 'caCertificate'>;

export function applicationEksProductPostgresConnection(
  kubeConfig: Parameters<typeof createApplicationKubernetesServiceReadyPodReader>[0],
  target: ApplicationEksProductPostgresService,
) {
  const readPod = createApplicationKubernetesServiceReadyPodReader(kubeConfig, target);
  let forward: Awaited<ReturnType<typeof openApplicationKubernetesLoopbackPortForward>> | undefined;
  let selectedPod: string | undefined;

  return {
    async connect(connection: string): Promise<string> {
      const address = new URL(connection);
      const hostname = `${target.service}.${target.namespace}.svc.cluster.local`;
      if (address.hostname !== hostname || Number(address.port || '5432') !== target.port) {
        throw new Error('PRODUCT_POSTGRES_SERVICE_MISMATCH: the selected connection does not target the published database service.');
      }
      // The shared server is reached only over verified TLS, never downgraded.
      if (!['require', 'verify-ca', 'verify-full'].includes(address.searchParams.get('sslmode') ?? '')) {
        throw new Error('PRODUCT_POSTGRES_TLS_REQUIRED: the selected connection must require TLS to the shared database service.');
      }
      const pod = await readPod();
      if (!pod) {
        throw new Error('PRODUCT_POSTGRES_PRIMARY_UNAVAILABLE: expected one ready Pod for the published read-write service.');
      }
      if (selectedPod !== undefined && selectedPod !== pod) {
        throw new Error('PRODUCT_POSTGRES_PRIMARY_CHANGED: repeat the migration against the current database primary.');
      }
      forward ??= await openApplicationKubernetesLoopbackPortForward({
        kubeConfig, namespace: target.namespace, pod, port: target.port,
      });
      selectedPod = pod;
      address.hostname = '127.0.0.1';
      address.port = String(forward.port);
      return address.toString();
    },
    /** The server CA the platform publishes (public certificate only) and the service name its certificate carries. */
    async serverAuthority(): Promise<ApplicationPostgresServerAuthority> {
      if (!target.caCertificate) {
        throw new Error('PRODUCT_POSTGRES_CA_UNPUBLISHED: the platform publishes no services.postgres.caCertificate; redeploy the platform.');
      }
      return Object.freeze({ certificateAuthority: target.caCertificate, serverName: `${target.service}.${target.namespace}.svc` });
    },
    async close() { await forward?.close(); },
  };
}

const k8sDnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

/** Match a same-namespace Kubernetes Service hostname (`<svc>.<ns>[.svc[.cluster.local]]`). */
export function kubernetesInClusterPostgresServiceName(hostname: string, namespace: string): string | undefined {
  const normalized = hostname.toLowerCase().replace(/\.$/u, '');
  const ns = namespace.toLowerCase();
  for (const suffix of [`.${ns}.svc.cluster.local`, `.${ns}.svc`, `.${ns}`]) {
    if (!normalized.endsWith(suffix)) continue;
    const service = normalized.slice(0, -suffix.length);
    if (k8sDnsLabel.test(service)) return service;
  }
  return undefined;
}

/**
 * Forward same-namespace in-cluster PostgreSQL Service URIs (such as CNPG
 * `<cluster>-rw.<namespace>:5432`) over a loopback Kubernetes port-forward when
 * the migration or catalog-activation host runs outside the cluster.
 */
export function applicationKubernetesInClusterPostgresConnection(
  kubeConfig: Parameters<typeof createApplicationKubernetesServiceReadyPodReader>[0],
  namespace: string,
) {
  let forward: Awaited<ReturnType<typeof openApplicationKubernetesLoopbackPortForward>> | undefined;
  let selectedTarget: { readonly service: string; readonly port: number; readonly pod: string } | undefined;

  return {
    async connect(connection: string): Promise<string> {
      const address = new URL(connection);
      const service = kubernetesInClusterPostgresServiceName(address.hostname, namespace);
      if (!service) return connection;
      const port = Number(address.port || '5432');
      const readPod = createApplicationKubernetesServiceReadyPodReader(kubeConfig, { namespace, service, port });
      const pod = await readPod();
      if (!pod) {
        throw new Error(`KUBERNETES_POSTGRES_PRIMARY_UNAVAILABLE: expected one ready Pod for Service ${namespace}/${service}:${port}.`);
      }
      if (selectedTarget && (selectedTarget.service !== service || selectedTarget.port !== port || selectedTarget.pod !== pod)) {
        throw new Error('KUBERNETES_POSTGRES_PRIMARY_CHANGED: repeat the migration against the current database primary.');
      }
      forward ??= await openApplicationKubernetesLoopbackPortForward({
        kubeConfig, namespace, pod, port,
      });
      selectedTarget = { service, port, pod };
      address.hostname = '127.0.0.1';
      address.port = String(forward.port);
      return address.toString();
    },
    async serverAuthority(): Promise<ApplicationPostgresServerAuthority | undefined> {
      return undefined;
    },
    async close() { await forward?.close(); },
  };
}

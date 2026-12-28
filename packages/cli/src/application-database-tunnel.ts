import { openApplicationKubernetesLoopbackPortForward } from '@archimancy/deployment-provider-kubernetes';
import * as kubernetes from '@kubernetes/client-node';
import { makeKubernetesApiClient } from './kubernetes-api-client.js';

export interface ApplicationAuthorityDatabaseConnection {
  readonly clusterName: string;
  readonly database: string;
  readonly secretKey: string;
  readonly secretName: string;
  readonly secretNamespace: string;
  /** Namespace containing the CNPG cluster pods when different from `secretNamespace`. */
  readonly clusterNamespace?: string;
}

export interface DiscoverCnpgDatabaseConnectionOptions {
  readonly context: string;
  readonly namespace: string;
  readonly clusterNamespace?: string;
  readonly secretName?: string;
  readonly secretKey?: string;
}

export interface OpenApplicationDatabaseTunnelOptions {
  /**
   * When true, fail closed if no pod is explicitly labeled as the CNPG primary
   * (`cnpg.io/instanceRole=primary` or `role=primary`) instead of falling back
   * to an arbitrary running pod (which could be a read-only standby).
   */
  readonly requirePrimary?: boolean;
}

function parseDatabaseSecretUrl(
  encoded: string,
  namespace: string,
  secretName: string,
  secretKey: string,
): URL {
  try {
    return new URL(Buffer.from(encoded, 'base64').toString('utf8'));
  } catch {
    throw new Error(
      `Invalid database connection URI in Secret ${namespace}/${secretName} key ${secretKey}.`,
    );
  }
}

function isKubernetesNotFound(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const code = Reflect.get(error, 'code');
  const statusCode = Reflect.get(error, 'statusCode');
  const body = Reflect.get(error, 'body');
  const bodyCode = body && typeof body === 'object' ? Reflect.get(body, 'code') : undefined;
  return code === 404 || statusCode === 404 || bodyCode === 404;
}

async function readDatabaseSecret(
  core: Pick<kubernetes.CoreV1Api, 'readNamespacedSecret'>,
  namespace: string,
  secretName: string,
) {
  try {
    return await core.readNamespacedSecret({ name: secretName, namespace });
  } catch (error) {
    if (isKubernetesNotFound(error)) {
      throw new Error(
        `Application database Secret ${namespace}/${secretName} was not found. Pass --database-secret <name> if the application database URI uses a different Secret name.`,
      );
    }
    throw error;
  }
}

/**
 * Discovers a single running CloudNativePG cluster in `clusterNamespace`
 * (defaulting to `namespace`) and reads its connection Secret from `namespace`
 * (`<cluster>-app` by default, or explicit `secretName`).
 */
export async function discoverCnpgDatabaseConnection(
  options: DiscoverCnpgDatabaseConnectionOptions,
): Promise<ApplicationAuthorityDatabaseConnection> {
  const { context, namespace } = options;
  const clusterNamespace = options.clusterNamespace?.trim() || namespace;
  const kubeConfig = new kubernetes.KubeConfig();
  kubeConfig.loadFromDefault();
  kubeConfig.setCurrentContext(context);
  const core = makeKubernetesApiClient(kubeConfig, kubernetes.CoreV1Api);
  const pods = await core.listNamespacedPod({
    namespace: clusterNamespace,
    labelSelector: 'cnpg.io/cluster',
  });
  const clusters = [...new Set(
    pods.items
      .filter((pod) => pod.status?.phase === 'Running')
      .map((pod) => pod.metadata?.labels?.['cnpg.io/cluster'])
      .filter((name): name is string => typeof name === 'string' && name.length > 0),
  )].sort();
  if (clusters.length !== 1) {
    throw new Error(
      clusters.length === 0
        ? `No running CloudNativePG cluster found in namespace ${clusterNamespace}.`
        : `Multiple CloudNativePG clusters found in namespace ${clusterNamespace} (${clusters.join(', ')}); pass --database-url or export DATABASE_URL explicitly.`,
    );
  }
  const clusterName = clusters[0];
  if (!clusterName) {
    throw new Error(`No running CloudNativePG cluster found in namespace ${clusterNamespace}.`);
  }
  const secretName = options.secretName?.trim() || `${clusterName}-app`;
  const secretKey = options.secretKey?.trim() || 'uri';
  const secret = await readDatabaseSecret(core, namespace, secretName);
  const encoded = secret.data?.[secretKey];
  if (!encoded) {
    throw new Error(`Application database Secret ${namespace}/${secretName} has no ${secretKey} entry.`);
  }
  const parsed = parseDatabaseSecretUrl(encoded, namespace, secretName, secretKey);
  const database = parsed.pathname.replace(/^\//u, '');
  if (!database) {
    throw new Error(`Application database Secret ${namespace}/${secretName} ${secretKey} has no database name.`);
  }
  return {
    clusterName,
    database,
    secretKey,
    secretName,
    secretNamespace: namespace,
    clusterNamespace,
  };
}

/**
 * Opens a loopback port-forward tunnel to a CloudNativePG pod in
 * `connection.clusterNamespace` (defaulting to `connection.secretNamespace`)
 * and rewrites the Secret's PostgreSQL URI to target the local loopback port.
 */
export async function openApplicationDatabaseTunnel(
  context: string,
  connection: ApplicationAuthorityDatabaseConnection,
  options: OpenApplicationDatabaseTunnelOptions = {},
): Promise<{ readonly url: string; close(): Promise<void> }> {
  const clusterNamespace = connection.clusterNamespace?.trim() || connection.secretNamespace;
  const kubeConfig = new kubernetes.KubeConfig();
  kubeConfig.loadFromDefault();
  kubeConfig.setCurrentContext(context);
  const core = makeKubernetesApiClient(kubeConfig, kubernetes.CoreV1Api);
  const [secret, pods] = await Promise.all([
    readDatabaseSecret(core, connection.secretNamespace, connection.secretName),
    core.listNamespacedPod({
      namespace: clusterNamespace,
      labelSelector: `cnpg.io/cluster=${connection.clusterName}`,
    }),
  ]);
  const encoded = secret.data?.[connection.secretKey];
  if (!encoded) {
    throw new Error(
      `Application database Secret ${connection.secretNamespace}/${connection.secretName} has no ${connection.secretKey} entry.`,
    );
  }
  const sourceUrl = parseDatabaseSecretUrl(
    encoded,
    connection.secretNamespace,
    connection.secretName,
    connection.secretKey,
  );
  const primaryPod = pods.items.find((candidate) =>
    candidate.status?.phase === 'Running'
    && (candidate.metadata?.labels?.['cnpg.io/instanceRole'] === 'primary'
      || candidate.metadata?.labels?.['role'] === 'primary'));
  const pod = options.requirePrimary
    ? primaryPod
    : (primaryPod ?? pods.items.find((candidate) => candidate.status?.phase === 'Running'));
  const podName = pod?.metadata?.name;
  if (!podName) {
    throw new Error(
      options.requirePrimary
        ? `Application database cluster ${clusterNamespace}/${connection.clusterName} has no running primary pod.`
        : `Application database cluster ${clusterNamespace}/${connection.clusterName} has no running pod for receipt publication.`,
    );
  }
  const forward = await openApplicationKubernetesLoopbackPortForward({
    kubeConfig,
    namespace: clusterNamespace,
    pod: podName,
    port: Number(sourceUrl.port || '5432'),
  });
  sourceUrl.hostname = '127.0.0.1';
  sourceUrl.port = String(forward.port);
  sourceUrl.pathname = `/${connection.database}`;
  return { url: sourceUrl.toString(), close: forward.close };
}

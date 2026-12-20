import { createHash } from 'node:crypto';
import { CoreV1Api, KubeConfig } from '@kubernetes/client-node';

export interface ApplicationKubernetesSelectedSecretConnectionObservation {
  readonly uid: string;
  readonly resourceVersion: string;
  readonly value: string;
}

export interface ApplicationKubernetesSelectedSecretConnection {
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
  assertCurrent(): Promise<void>;
  read(): Promise<ApplicationKubernetesSelectedSecretConnectionObservation>;
}

const issued = new WeakSet<ApplicationKubernetesSelectedSecretConnection>();

/**
 * Operation-host capability for one exact selected Secret value. It owns no
 * lifecycle and never serializes the value or Kubernetes authentication.
 */
export function createApplicationKubernetesSelectedSecretConnection(options: {
  readonly kubeConfig: KubeConfig;
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
}): ApplicationKubernetesSelectedSecretConnection {
  const kubeConfig = options.kubeConfig;
  const namespace = options.namespace;
  const name = options.name;
  const key = options.key;
  if (!(kubeConfig instanceof KubeConfig)) {
    throw new Error('KUBERNETES_SELECTED_SECRET_CONNECTION_INVALID');
  }
  for (const value of [namespace, name, key]) {
    if (!value.trim() || /[\0\r\n]/u.test(value)) {
      throw new Error('KUBERNETES_SELECTED_SECRET_CONNECTION_INVALID');
    }
  }
  const binding = connectionBinding(kubeConfig);
  const client = kubeConfig.makeApiClient(CoreV1Api);
  let capability: ApplicationKubernetesSelectedSecretConnection;
  const assertCurrent = async () => {
    if (!issued.has(capability) || connectionBinding(kubeConfig) !== binding) {
      throw new Error('KUBERNETES_SELECTED_SECRET_CONNECTION_CHANGED');
    }
  };
  capability = Object.freeze({
    namespace,
    name,
    key,
    assertCurrent,
    async read() {
      await assertCurrent();
      let secret: Awaited<ReturnType<typeof client.readNamespacedSecret>>;
      try {
        secret = await client.readNamespacedSecret({
          namespace,
          name,
        });
      } catch (cause) {
        throw new Error(`KUBERNETES_SELECTED_SECRET_CONNECTION_UNAVAILABLE:${statusCode(cause) ?? 'unknown'}`);
      }
      await assertCurrent();
      const uid = secret.metadata?.uid;
      const resourceVersion = secret.metadata?.resourceVersion;
      const encoded = secret.data?.[key];
      if (!uid || !resourceVersion || typeof encoded !== 'string' || !encoded) {
        throw new Error('KUBERNETES_SELECTED_SECRET_CONNECTION_INVALID');
      }
      return Object.freeze({
        uid,
        resourceVersion,
        value: Buffer.from(encoded, 'base64').toString('utf8'),
      });
    },
  });
  issued.add(capability);
  return capability;
}

function connectionBinding(config: KubeConfig): string {
  const context = config.getContextObject(config.getCurrentContext());
  const cluster = config.getCurrentCluster();
  const user = config.getCurrentUser();
  return createHash('sha256').update(JSON.stringify({
    currentContext: config.getCurrentContext(),
    context,
    cluster,
    user,
  })).digest('hex');
}

function statusCode(cause: unknown): number | undefined {
  if (!cause || typeof cause !== 'object') return undefined;
  const direct = Reflect.get(cause, 'statusCode') ?? Reflect.get(cause, 'code');
  if (typeof direct === 'number') return direct;
  const body = Reflect.get(cause, 'body');
  if (body && typeof body === 'object' && typeof Reflect.get(body, 'code') === 'number') {
    return Reflect.get(body, 'code');
  }
  const response = Reflect.get(cause, 'response');
  return response && typeof response === 'object' && typeof Reflect.get(response, 'statusCode') === 'number'
    ? Reflect.get(response, 'statusCode') : undefined;
}

import { KubeConfig } from '@kubernetes/client-node';
import { expect, it, vi } from 'vitest';
import { createApplicationKubernetesSelectedSecretConnection } from '../src/selected-secret-connection.js';

it('binds one exact Secret value to the current operation-host Kubernetes connection', async () => {
  const config = new KubeConfig();
  config.loadFromOptions({
    clusters: [{ name: 'cluster', server: 'https://cluster.example.test' }],
    users: [{ name: 'user', token: 'credential-one' }],
    contexts: [{ name: 'context', cluster: 'cluster', user: 'user' }],
    currentContext: 'context',
  });
  const read = vi.fn(async () => ({
    metadata: { uid: 'secret-uid', resourceVersion: '8' },
    data: { uri: Buffer.from('postgres://app:password@database:5432/app').toString('base64') },
  }));
  // typecast: provide only the read-only Core API method exercised by this fixture.
  vi.spyOn(config, 'makeApiClient').mockReturnValue({ readNamespacedSecret: read } as never);
  const selected = createApplicationKubernetesSelectedSecretConnection({
    kubeConfig: config,
    namespace: 'application-system',
    name: 'primary-app',
    key: 'uri',
  });
  await expect(selected.read()).resolves.toEqual({
    uid: 'secret-uid',
    resourceVersion: '8',
    value: 'postgres://app:password@database:5432/app',
  });
  expect(read).toHaveBeenCalledWith({ namespace: 'application-system', name: 'primary-app' });
  config.users[0] = { name: 'user', token: 'credential-two' };
  await expect(selected.assertCurrent()).rejects.toThrow('KUBERNETES_SELECTED_SECRET_CONNECTION_CHANGED');
});

it('captures the selected Secret identity once and ignores mutable option aliases', async () => {
  const config = new KubeConfig();
  config.loadFromOptions({
    clusters: [{ name: 'cluster', server: 'https://cluster.example.test', skipTLSVerify: true }],
    users: [{ name: 'user', token: 'credential-one' }],
    contexts: [{ name: 'context', user: 'user', cluster: 'cluster' }],
    currentContext: 'context',
  });
  const read = vi.fn(async ({ namespace, name }: { namespace: string; name: string }) => ({
    metadata: { uid: `uid:${namespace}/${name}`, resourceVersion: '9' },
    data: { uri: Buffer.from('postgres://app:password@database:5432/app').toString('base64') },
  }));
  // typecast: provide only the read-only Core API method exercised by this fixture.
  vi.spyOn(config, 'makeApiClient').mockReturnValue({ readNamespacedSecret: read } as never);
  const mutable = { kubeConfig: config, namespace: 'selected-system', name: 'selected-a', key: 'uri' };
  const selected = createApplicationKubernetesSelectedSecretConnection(mutable);
  mutable.namespace = 'foreign-system';
  mutable.name = 'foreign-b';
  mutable.key = 'foreign-key';
  await expect(selected.read()).resolves.toMatchObject({ uid: 'uid:selected-system/selected-a' });
  expect(read).toHaveBeenCalledWith({ namespace: 'selected-system', name: 'selected-a' });
  expect(selected).toMatchObject({ namespace: 'selected-system', name: 'selected-a', key: 'uri' });
});

it('evaluates selected Secret option getters exactly once before issuing the capability', async () => {
  const config = new KubeConfig();
  config.loadFromOptions({
    clusters: [{ name: 'cluster', server: 'https://cluster.example.test', skipTLSVerify: true }],
    users: [{ name: 'user', token: 'credential-one' }],
    contexts: [{ name: 'context', user: 'user', cluster: 'cluster' }],
    currentContext: 'context',
  });
  const foreignConfig = new KubeConfig();
  const read = vi.fn(async ({ namespace, name }: { namespace: string; name: string }) => ({
    metadata: { uid: `uid:${namespace}/${name}`, resourceVersion: '10' },
    data: { uri: Buffer.from('postgres://app:password@database:5432/app').toString('base64') },
  }));
  // typecast: provide only the read-only Core API method exercised by this fixture.
  vi.spyOn(config, 'makeApiClient').mockReturnValue({ readNamespacedSecret: read } as never);
  const reads = { kubeConfig: 0, namespace: 0, name: 0, key: 0 };
  const options = {
    get kubeConfig() { reads.kubeConfig++; return reads.kubeConfig === 1 ? config : foreignConfig; },
    get namespace() { reads.namespace++; return reads.namespace === 1 ? 'selected-system' : 'foreign-system'; },
    get name() { reads.name++; return reads.name === 1 ? 'selected-a' : 'foreign-b'; },
    get key() { reads.key++; return reads.key === 1 ? 'uri' : 'foreign-key'; },
  };
  const selected = createApplicationKubernetesSelectedSecretConnection(options);
  await expect(selected.read()).resolves.toMatchObject({ uid: 'uid:selected-system/selected-a' });
  expect(read).toHaveBeenCalledWith({ namespace: 'selected-system', name: 'selected-a' });
  expect(reads).toEqual({ kubeConfig: 1, namespace: 1, name: 1, key: 1 });
});

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => {
  const podListCalls: { readonly namespace: string; readonly labelSelector?: string }[] = [];
  const secretReadCalls: { readonly name: string; readonly namespace: string }[] = [];
  const portForwardCalls: { readonly namespace: string; readonly pod: string; readonly port: number }[] = [];
  return {
    podListCalls,
    secretReadCalls,
    portForwardCalls,
    podsByNamespace: new Map<string, readonly Record<string, unknown>[]>(),
    secretsByKey: new Map<string, Readonly<Record<string, string>>>(),
    secretErrorByKey: new Map<string, Error & { code?: number }>(),
  };
});

vi.mock('@kubernetes/client-node', () => ({
  KubeConfig: class {
    loadFromDefault() {}
    setCurrentContext() {}
  },
  CoreV1Api: class {},
}));

vi.mock('../src/kubernetes-api-client.js', () => ({
  makeKubernetesApiClient: () => ({
    listNamespacedPod: async (args: { readonly namespace: string; readonly labelSelector?: string }) => {
      state.podListCalls.push(args);
      return { items: state.podsByNamespace.get(args.namespace) ?? [] };
    },
    readNamespacedSecret: async (args: { readonly name: string; readonly namespace: string }) => {
      state.secretReadCalls.push(args);
      const key = `${args.namespace}/${args.name}`;
      const error = state.secretErrorByKey.get(key);
      if (error) throw error;
      return { data: state.secretsByKey.get(key) };
    },
  }),
}));

vi.mock('@archimancy/deployment-provider-kubernetes', () => ({
  openApplicationKubernetesLoopbackPortForward: async (args: {
    readonly namespace: string;
    readonly pod: string;
    readonly port: number;
  }) => {
    state.portForwardCalls.push({ namespace: args.namespace, pod: args.pod, port: args.port });
    return { port: 54321, close: async () => {} };
  },
}));

import {
  discoverCnpgDatabaseConnection,
  openApplicationDatabaseTunnel,
} from '../src/application-database-tunnel.js';

function base64(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64');
}

describe('CNPG database tunnel discovery', () => {
  beforeEach(() => {
    state.podListCalls.length = 0;
    state.secretReadCalls.length = 0;
    state.portForwardCalls.length = 0;
    state.podsByNamespace.clear();
    state.secretsByKey.clear();
    state.secretErrorByKey.clear();
  });

  it('defaults clusterNamespace to namespace for single-namespace discovery and tunneling', async () => {
    state.podsByNamespace.set('app-prod', [
      {
        metadata: {
          name: 'shared-pg-2',
          labels: { 'cnpg.io/cluster': 'shared-pg', 'cnpg.io/instanceRole': 'replica' },
        },
        status: { phase: 'Running' },
      },
      {
        metadata: {
          name: 'shared-pg-1',
          labels: { 'cnpg.io/cluster': 'shared-pg', 'cnpg.io/instanceRole': 'primary' },
        },
        status: { phase: 'Running' },
      },
    ]);
    state.secretsByKey.set('app-prod/shared-pg-app', {
      uri: base64('postgres://appuser:secret@shared-pg-rw:5432/orders'),
    });

    const connection = await discoverCnpgDatabaseConnection({
      context: 'test-ctx',
      namespace: 'app-prod',
    });
    expect(connection).toEqual({
      clusterName: 'shared-pg',
      database: 'orders',
      secretKey: 'uri',
      secretName: 'shared-pg-app',
      secretNamespace: 'app-prod',
      clusterNamespace: 'app-prod',
    });

    const tunnel = await openApplicationDatabaseTunnel('test-ctx', connection, { requirePrimary: true });
    expect(tunnel.url).toBe('postgres://appuser:secret@127.0.0.1:54321/orders');
    expect(state.podListCalls).toEqual([
      { namespace: 'app-prod', labelSelector: 'cnpg.io/cluster' },
      { namespace: 'app-prod', labelSelector: 'cnpg.io/cluster=shared-pg' },
    ]);
    expect(state.secretReadCalls).toEqual([
      { name: 'shared-pg-app', namespace: 'app-prod' },
      { name: 'shared-pg-app', namespace: 'app-prod' },
    ]);
    expect(state.portForwardCalls).toEqual([
      { namespace: 'app-prod', pod: 'shared-pg-1', port: 5432 },
    ]);
  });

  it('discovers the primary pod in clusterNamespace while reading the Secret from namespace', async () => {
    state.podsByNamespace.set('db-shared', [
      {
        metadata: {
          name: 'platform-pg-2',
          labels: { 'cnpg.io/cluster': 'platform-pg', 'cnpg.io/instanceRole': 'replica' },
        },
        status: { phase: 'Running' },
      },
      {
        metadata: {
          name: 'platform-pg-1',
          labels: { 'cnpg.io/cluster': 'platform-pg', 'cnpg.io/instanceRole': 'primary' },
        },
        status: { phase: 'Running' },
      },
    ]);
    state.secretsByKey.set('app-prod/app-db-secret', {
      uri: base64('postgres://appuser:secret@platform-pg-rw.db-shared:5432/app_prod_main'),
    });

    const connection = await discoverCnpgDatabaseConnection({
      context: 'test-ctx',
      namespace: 'app-prod',
      clusterNamespace: 'db-shared',
      secretName: 'app-db-secret',
    });
    expect(connection).toEqual({
      clusterName: 'platform-pg',
      database: 'app_prod_main',
      secretKey: 'uri',
      secretName: 'app-db-secret',
      secretNamespace: 'app-prod',
      clusterNamespace: 'db-shared',
    });

    const tunnel = await openApplicationDatabaseTunnel('test-ctx', connection, { requirePrimary: true });
    expect(tunnel.url).toBe('postgres://appuser:secret@127.0.0.1:54321/app_prod_main');
    expect(state.secretReadCalls).toEqual([
      { name: 'app-db-secret', namespace: 'app-prod' },
      { name: 'app-db-secret', namespace: 'app-prod' },
    ]);
    expect(state.portForwardCalls).toEqual([
      { namespace: 'db-shared', pod: 'platform-pg-1', port: 5432 },
    ]);
  });

  it('fails closed reporting clusterNamespace when requirePrimary finds only standby pods', async () => {
    state.podsByNamespace.set('db-shared', [
      {
        metadata: {
          name: 'platform-pg-2',
          labels: { 'cnpg.io/cluster': 'platform-pg', 'cnpg.io/instanceRole': 'replica' },
        },
        status: { phase: 'Running' },
      },
    ]);
    state.secretsByKey.set('app-prod/platform-pg-app', {
      uri: base64('postgres://appuser:secret@platform-pg-rw.db-shared:5432/app_prod_main'),
    });

    await expect(
      openApplicationDatabaseTunnel(
        'test-ctx',
        {
          clusterName: 'platform-pg',
          database: 'app_prod_main',
          secretKey: 'uri',
          secretName: 'platform-pg-app',
          secretNamespace: 'app-prod',
          clusterNamespace: 'db-shared',
        },
        { requirePrimary: true },
      ),
    ).rejects.toThrow(/db-shared\/platform-pg has no running primary pod/u);
  });

  it('surfaces an actionable --database-secret hint when the database Secret returns 404', async () => {
    state.podsByNamespace.set('db-shared', [
      {
        metadata: {
          name: 'platform-pg-1',
          labels: { 'cnpg.io/cluster': 'platform-pg', 'cnpg.io/instanceRole': 'primary' },
        },
        status: { phase: 'Running' },
      },
    ]);
    const notFound: Error & { code?: number } = new Error('secrets "platform-pg-app" not found');
    notFound.code = 404;
    state.secretErrorByKey.set('app-prod/platform-pg-app', notFound);

    await expect(
      discoverCnpgDatabaseConnection({
        context: 'test-ctx',
        namespace: 'app-prod',
        clusterNamespace: 'db-shared',
      }),
    ).rejects.toThrow(/app-prod\/platform-pg-app was not found.*--database-secret/u);

    await expect(
      openApplicationDatabaseTunnel(
        'test-ctx',
        {
          clusterName: 'platform-pg',
          database: 'app_prod_main',
          secretKey: 'uri',
          secretName: 'platform-pg-app',
          secretNamespace: 'app-prod',
          clusterNamespace: 'db-shared',
        },
        { requirePrimary: true },
      ),
    ).rejects.toThrow(/app-prod\/platform-pg-app was not found.*--database-secret/u);
  });
});

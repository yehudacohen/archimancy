import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { createServer as createTlsServer } from 'node:https';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { KubeConfig, KubernetesObjectApi } from '@kubernetes/client-node';
import { describe, expect, it, vi } from 'vitest';
import {
  type ApplicationExternalControllerProps,
  isKubernetesNotFound,
  observeApplicationExternalController,
} from '../src/external-controller.js';

import { makeKubernetesApiClient } from '../src/kubernetes-api-client.js';

const props: ApplicationExternalControllerProps = {
  deploymentNodeId: 'external.actor-runtime.celld-operator',
  context: 'selected-cluster',
  crd: { name: 'celldfleets.celld.archimancy.io', uid: 'retained-crd-uid' },
  controller: {
    namespace: 'archimancy-celld-system', name: 'archimancy-celld-operator', uid: 'retained-controller-uid',
    image: `registry.example.test:32080/celld/operator@sha256:${'a'.repeat(64)}`,
    replicas: 2, serviceAccountName: 'archimancy-celld-operator',
  },
};

const crd = { metadata: { uid: props.crd.uid }, status: { conditions: [{ type: 'Established', status: 'True' }] } };
const controller = { metadata: { uid: props.controller.uid }, status: { readyReplicas: 2 } };

describe('external Kubernetes controller Alchemy observation', () => {
  it('reads only the selected CRD and Deployment and retains their exact UIDs', async () => {
    const readResource = vi.fn(async (_context: string, resource: { readonly kind: string }) =>
      resource.kind === 'CustomResourceDefinition' ? crd : controller);
    const output = await observeApplicationExternalController(props, {
      readResource,
      crdReadiness: value => ({ ready: value === crd, reason: 'CrdReady', message: 'ready' }),
      controllerReadiness: (value, expected) => ({ ready: value === controller && expected.image === props.controller.image,
        reason: 'ControllerReady', message: 'ready' }),
    });
    expect(output).toEqual({ deploymentNodeId: props.deploymentNodeId, crdUid: props.crd.uid,
      controllerUid: props.controller.uid, ready: true });
    expect(readResource.mock.calls).toEqual([
      [props.context, { apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', name: props.crd.name }, expect.any(AbortSignal)],
      [props.context, { apiVersion: 'apps/v1', kind: 'Deployment', namespace: props.controller.namespace, name: props.controller.name }, expect.any(AbortSignal)],
    ]);
  });

  it('fails closed on changed physical identity or unready selected dependencies', async () => {
    const readResource = vi.fn(async (_context: string, resource: { readonly kind: string }) =>
      resource.kind === 'CustomResourceDefinition' ? crd : controller);
    const ready = { ready: true, reason: 'Ready', message: 'ready' };
    await expect(observeApplicationExternalController({ ...props, crd: { ...props.crd, uid: 'other' } }, {
      readResource, crdReadiness: () => ready, controllerReadiness: () => ready,
    })).rejects.toThrow(/changed CRD or Deployment UID/u);
    await expect(observeApplicationExternalController(props, {
      readResource, crdReadiness: () => ({ ready: false, reason: 'SchemaMismatch', message: 'drift' }),
      controllerReadiness: () => ready,
    })).rejects.toThrow(/CRD is not ready: SchemaMismatch/u);
    await expect(observeApplicationExternalController(props, {
      readResource, crdReadiness: () => ready,
      controllerReadiness: () => ({ ready: false, reason: 'ControllerStale', message: 'old generation' }),
    })).rejects.toThrow(/Deployment is not ready: ControllerStale/u);
  });

  it('requires a declared physical identity before any cluster read', async () => {
    const readResource = vi.fn(async () => crd);
    await expect(observeApplicationExternalController({ ...props, controller: { ...props.controller, uid: '' } }, {
      readResource, crdReadiness: () => ({ ready: true, reason: 'Ready', message: 'ready' }),
      controllerReadiness: () => ({ ready: true, reason: 'Ready', message: 'ready' }),
    })).rejects.toThrow(/controller.uid must be explicit/u);
    expect(readResource).not.toHaveBeenCalled();
  });

  it('requires the selected operation-host connection instead of loading ambient kubeconfig', async () => {
    const ready = { ready: true };
    await expect(observeApplicationExternalController(props, {
      crdReadiness: () => ready, controllerReadiness: () => ready,
    })).rejects.toThrow(/requires the selected operation-host KubeConfig/u);

    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: 'other', server: 'https://other.example.test' }],
      users: [{ name: 'other-user', token: 'test-only' }],
      contexts: [{ name: 'other', cluster: 'other', user: 'other-user' }],
      currentContext: 'other',
    });
    await expect(observeApplicationExternalController(props, {
      kubeConfig, crdReadiness: () => ready, controllerReadiness: () => ready,
    })).rejects.toThrow(/requires the selected operation-host KubeConfig for context selected-cluster/u);
  });
  it('bounds stalled reads and aborts both prerequisites without reporting readiness', async () => {
    const signals: AbortSignal[] = [];
    const readResource = vi.fn((_context: string, _resource: unknown, signal: AbortSignal) => {
      signals.push(signal);
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    await expect(observeApplicationExternalController(props, {
      readResource, observationTimeoutMs: 20,
      crdReadiness: () => ({ ready: true }), controllerReadiness: () => ({ ready: true }),
    })).rejects.toThrow(/timeout/iu);
    expect(readResource).toHaveBeenCalledTimes(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });

  it('propagates operation cancellation to both reads and rejects invalid budgets before reading', async () => {
    const controller = new AbortController();
    const signals: AbortSignal[] = [];
    const readResource = vi.fn((_context: string, _resource: unknown, signal: AbortSignal) => {
      signals.push(signal);
      if (signals.length === 2) queueMicrotask(() => controller.abort());
      return new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    });
    const options = { readResource, crdReadiness: () => ({ ready: true }), controllerReadiness: () => ({ ready: true }) };
    await expect(observeApplicationExternalController(props, options, controller.signal)).rejects.toThrow();
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
    readResource.mockClear();
    await expect(observeApplicationExternalController(props, { ...options, observationTimeoutMs: Infinity })).rejects.toThrow(/positive and finite/u);
    expect(readResource).not.toHaveBeenCalled();
  });

  it('cancels the sibling read when one prerequisite fails', async () => {
    const signals: AbortSignal[] = [];
    const readResource = vi.fn((_context: string, resource: { readonly kind: string }, signal: AbortSignal) => {
      signals.push(signal);
      if (resource.kind === 'CustomResourceDefinition') return Promise.reject(new Error('Denied read'));
      return new Promise<never>((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    await expect(observeApplicationExternalController(props, {
      readResource, crdReadiness: () => ({ ready: true }), controllerReadiness: () => ({ ready: true }),
    })).rejects.toThrow(/Denied read/u);
    expect(signals).toHaveLength(2);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });

  it.each(['deadline', 'cancellation'] as const)('closes both default Kubernetes transport sockets on %s', async mode => {
    const operation = new AbortController();
    const closed: Promise<unknown>[] = [];
    const methods: string[] = [];
    const server = createServer(request => {
      methods.push(request.method ?? '');
      closed.push(once(request.socket, 'close'));
      if (mode === 'cancellation' && closed.length === 2) operation.abort();
      // Deliberately leave both read-only discovery responses pending.
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected dynamic loopback port.');
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: props.context, server: `http://127.0.0.1:${address.port}`, skipTLSVerify: true }],
      users: [{ name: 'test-user', token: 'test-only' }],
      contexts: [{ name: props.context, cluster: props.context, user: 'test-user' }], currentContext: props.context,
    });
    try {
      await expect(observeApplicationExternalController(props, {
        kubeConfig, observationTimeoutMs: mode === 'deadline' ? 150 : 2_000,
        crdReadiness: () => ({ ready: true }), controllerReadiness: () => ({ ready: true }),
      }, operation.signal)).rejects.toThrow();
      await Promise.all(closed);
      expect(methods).toEqual(['GET', 'GET']);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('retains the unbounded client proxy route and rejects bounded observations before any connection', async () => {
    const targetPorts: (number | undefined)[] = [];
    const forwardedPorts: (number | undefined)[] = [];
    const tunnels: string[] = [];
    const sockets = new Set<{ destroy(): unknown }>();
    const target = createServer((request, response) => {
      targetPorts.push(request.socket.remotePort);
      const path = request.url ?? '';
      const body = path === '/apis/apps/v1'
        ? { apiVersion: 'v1', kind: 'APIResourceList', groupVersion: 'apps/v1', resources: [{ name: 'deployments', namespaced: true, kind: 'Deployment', verbs: ['get'] }] }
        : path === '/apis/apiextensions.k8s.io/v1'
          ? { apiVersion: 'v1', kind: 'APIResourceList', groupVersion: 'apiextensions.k8s.io/v1', resources: [{ name: 'customresourcedefinitions', namespaced: false, kind: 'CustomResourceDefinition', verbs: ['get'] }] }
          : path.includes('/deployments/') ? { ...controller, apiVersion: 'apps/v1', kind: 'Deployment' }
            : { ...crd, apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition' };
      expect(request.method).toBe('GET');
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(body));
    });
    // client-node 2 (undici) forwards plain-HTTP targets in absolute form; the Node transport tunnels with CONNECT.
    const proxy = createServer((request, response) => {
      const url = new URL(request.url ?? '');
      tunnels.push(url.host);
      const outgoing = httpRequest({ hostname: url.hostname, port: url.port, path: `${url.pathname}${url.search}`, method: request.method, headers: request.headers, agent: false }, (incoming) => {
        response.writeHead(incoming.statusCode ?? 502, incoming.headers); incoming.pipe(response);
      });
      outgoing.on('socket', socket => socket.once('connect', () => forwardedPorts.push(socket.localPort)));
      outgoing.on('error', () => { response.writeHead(502); response.end(); });
      request.pipe(outgoing);
    });
    target.listen(0, '127.0.0.1'); proxy.listen(0, '127.0.0.1');
    await Promise.all([once(target, 'listening'), once(proxy, 'listening')]);
    const targetAddress = target.address(); const proxyAddress = proxy.address();
    if (!targetAddress || typeof targetAddress === 'string' || !proxyAddress || typeof proxyAddress === 'string') throw new Error('Expected dynamic loopback ports.');
    proxy.on('connect', (request, socket, head) => {
      tunnels.push(request.url ?? ''); sockets.add(socket);
      const forwarded = connect(targetAddress.port, '127.0.0.1'); sockets.add(forwarded);
      forwarded.on('error', () => socket.destroy()); socket.on('error', () => forwarded.destroy());
      forwarded.once('connect', () => {
        forwardedPorts.push(forwarded.localPort);
        socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) forwarded.write(head);
        socket.pipe(forwarded); forwarded.pipe(socket);
      });
    });
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: props.context, server: `http://127.0.0.1:${targetAddress.port}`, skipTLSVerify: true, proxyUrl: `http://127.0.0.1:${proxyAddress.port}` }],
      users: [{ name: 'test-user', token: 'test-only' }],
      contexts: [{ name: props.context, cluster: props.context, user: 'test-user' }], currentContext: props.context,
    });
    try {
      await expect(observeApplicationExternalController(props, {
        kubeConfig, observationTimeoutMs: 60,
        crdReadiness: () => ({ ready: true }), controllerReadiness: () => ({ ready: true }),
      })).rejects.toThrow(/do not support kubeconfig proxyUrl/u);
      expect(tunnels).toEqual([]);
      expect(targetPorts).toEqual([]);
      expect(() => makeKubernetesApiClient(kubeConfig, KubernetesObjectApi, { signal: new AbortController().signal }))
        .toThrow(/do not support kubeconfig proxyUrl/u);
      expect(() => makeKubernetesApiClient(kubeConfig, KubernetesObjectApi, { timeoutMs: 60 }))
        .toThrow(/do not support kubeconfig proxyUrl/u);
      const client = makeKubernetesApiClient(kubeConfig, KubernetesObjectApi);
      await Promise.all([
        client.read({ apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', metadata: { name: props.crd.name } }),
        client.read({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: props.controller.name, namespace: props.controller.namespace } }),
      ]);
      expect(targetPorts).toHaveLength(4);
      expect(targetPorts.every(port => port !== undefined && forwardedPorts.includes(port))).toBe(true);
      expect(tunnels).toHaveLength(4);
      expect(tunnels.every(authority => authority === `127.0.0.1:${targetAddress.port}`)).toBe(true);
    } finally {
      for (const socket of sockets) socket.destroy();
      target.closeAllConnections(); proxy.closeAllConnections();
      await Promise.all([target, proxy].map(server => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))));
    }
  });

  it('sends a bounded request with the kubeconfig CA and bearer token over HTTPS', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'archimancy-kube-transport-'));
    const keyPath = join(directory, 'key.pem');
    const certificatePath = join(directory, 'cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certificatePath,
      '-days', '1', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1'], { stdio: 'ignore' });
    const authorizations: (string | undefined)[] = [];
    const server = createTlsServer({ key: readFileSync(keyPath), cert: readFileSync(certificatePath) }, (request, response) => {
      authorizations.push(request.headers.authorization);
      const body = request.url === '/apis/apiextensions.k8s.io/v1'
        ? { apiVersion: 'v1', kind: 'APIResourceList', groupVersion: 'apiextensions.k8s.io/v1', resources: [{ name: 'customresourcedefinitions', namespaced: false, kind: 'CustomResourceDefinition', verbs: ['get'] }] }
        : { ...crd, apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition' };
      response.writeHead(200, { 'content-type': 'application/json' }); response.end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected dynamic loopback port.');
    const kubeConfig = new KubeConfig();
    kubeConfig.loadFromOptions({
      clusters: [{ name: props.context, server: `https://127.0.0.1:${address.port}`, caData: readFileSync(certificatePath).toString('base64') }],
      users: [{ name: 'test-user', token: 'test-only' }],
      contexts: [{ name: props.context, cluster: props.context, user: 'test-user' }], currentContext: props.context,
    });
    try {
      const client = makeKubernetesApiClient(kubeConfig, KubernetesObjectApi, { timeoutMs: 5_000 });
      const read = await client.read({ apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', metadata: { name: props.crd.name } });
      expect(read.metadata?.uid).toBe(props.crd.uid);
      expect(authorizations.length).toBeGreaterThan(0);
      expect(authorizations.every(value => value === 'Bearer test-only')).toBe(true);
      // Without the kubeconfig CA the same server is refused.
      const untrusted = new KubeConfig();
      untrusted.loadFromOptions({ ...kubeConfig, clusters: [{ name: props.context, server: `https://127.0.0.1:${address.port}` }],
        users: [{ name: 'test-user', token: 'test-only' }], contexts: [{ name: props.context, cluster: props.context, user: 'test-user' }], currentContext: props.context });
      await expect(makeKubernetesApiClient(untrusted, KubernetesObjectApi, { timeoutMs: 5_000 })
        .read({ apiVersion: 'apiextensions.k8s.io/v1', kind: 'CustomResourceDefinition', metadata: { name: props.crd.name } })).rejects.toThrow();
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      rmSync(directory, { recursive: true, force: true });
    }
  });

});

describe('Kubernetes absence classification', () => {
  it('treats only an API-server 404 as proof of absence', () => {
    expect(isKubernetesNotFound({ statusCode: 404 })).toBe(true);
    expect(isKubernetesNotFound({ response: { statusCode: 404 } })).toBe(true);
    expect(isKubernetesNotFound({ body: { code: 404 } })).toBe(true);
    expect(isKubernetesNotFound(new Error('HTTP-Code: 404 Message: Unknown API Status Code!'))).toBe(true);
    expect(isKubernetesNotFound({ statusCode: 403 })).toBe(false);
    expect(isKubernetesNotFound(new Error('connect ETIMEDOUT'))).toBe(false);
    expect(isKubernetesNotFound(undefined)).toBe(false);
  });
});

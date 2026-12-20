import { createServer } from 'node:http';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localRivetEngineImage } from '@archimancy/deployment-contract';
import { applicationLocalRivetEngineContributor } from '@archimancy/deployment-compiler';
import { afterEach, describe, expect, it } from 'vitest';
import { createApplicationLocalRivetEngineArtifacts } from '../src/local-rivet-engine-artifacts.js';
import { assertLocalRivetEngineReady } from '../src/local-rivet-engine-readiness.js';
import { applicationLocalRivetEngineResourceProps } from '../src/local-rivet-engine-resources.js';

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true });
});

async function startMockEngine(handler: (method: string, url: string, authorization: string | undefined, body: string) => number) {
  const requests: { readonly method: string; readonly url: string; readonly authorization: string | undefined; readonly body: string }[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', chunk => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const authorization = req.headers.authorization;
      requests.push({ method: req.method ?? '', url: req.url ?? '', authorization, body });
      res.statusCode = handler(req.method ?? '', req.url ?? '', authorization, body);
      res.end();
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected loopback TCP port.');
  return {
    port: address.port,
    endpoint: `http://127.0.0.1:${address.port}`,
    requests,
    close: () => new Promise<void>(resolve => server.close(() => resolve())),
  };
}

describe('Local Rivet engine readiness across multiple pools', () => {
  it('extracts multi-pool readiness props and configures every pool with drain_on_version_upgrade', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-rivet-ready-')));
    directories.push(parent);
    await chmod(parent, 0o700);
    const artifactDirectory = join(parent, 'engine');
    const mock = await startMockEngine((method, url) => (method === 'GET' && url === '/health') || method === 'PUT' ? 200 : 404);
    try {
      const capability = await createApplicationLocalRivetEngineArtifacts(artifactDirectory, mock.port, async () => undefined);
      const configurationDigest = `sha256:${'a'.repeat(64)}`;
      const implementation = {
        id: 'actors',
        lifecycle: 'application',
        readiness: 'archimancy.actor.rivet.readiness/v1alpha1',
        runtimeAdapter: '@archimancy/runtime-rivet/actor-runtime',
        configuration: { kind: 'rivet-actors', namespace: 'default', pool: 'actors' },
        identity: { configurationDigest },
      };
      const contributor = applicationLocalRivetEngineContributor([{
        implementationId: 'actors',
        configurationDigest,
        context: 'orbstack',
        image: localRivetEngineImage,
        containerName: 'archimancy-actors-1',
        volumeName: 'archimancy-actors-1-data',
        port: mock.port,
        artifactDirectory,
        additionalPools: ['events'],
      }]);
      // typecast: minimal implementation fixture exercising local Rivet engine resource prop extraction.
      const contribution = contributor.contribute(implementation as never, []);

      const props = applicationLocalRivetEngineResourceProps(contribution);
      expect(props.pool).toBe('actors');
      expect(props.pools).toEqual(['actors', 'events']);

      await assertLocalRivetEngineReady({
        endpoint: props.endpoint,
        port: props.port,
        namespace: props.namespace,
        pool: props.pool,
        pools: props.pools,
        artifactDirectory: props.artifactDirectory,
      }, async () => undefined, true);

      expect(mock.requests).toEqual([
        { method: 'GET', url: '/health', authorization: undefined, body: '' },
        { method: 'PUT', url: '/pools/actors?namespace=default', authorization: `Bearer ${capability.token()}`, body: '{"drain_on_version_upgrade":true}' },
        { method: 'PUT', url: '/pools/events?namespace=default', authorization: `Bearer ${capability.token()}`, body: '{"drain_on_version_upgrade":true}' },
      ]);
    } finally {
      await mock.close();
    }
  });

  it('uses read-only pool probes during steady-state checks and configures missing pools on 404', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-rivet-probe-')));
    directories.push(parent);
    await chmod(parent, 0o700);
    const artifactDirectory = join(parent, 'engine');
    const configured = new Set<string>(['actors']);
    const mock = await startMockEngine((method, url) => {
      if (method === 'GET' && url === '/health') return 200;
      const match = /^\/pools\/([^?]+)\?namespace=default$/u.exec(url);
      if (!match?.[1]) return 404;
      if (method === 'GET') return configured.has(match[1]) ? 200 : 404;
      if (method === 'PUT') { configured.add(match[1]); return 200; }
      return 404;
    });
    try {
      const capability = await createApplicationLocalRivetEngineArtifacts(artifactDirectory, mock.port, async () => undefined);
      await assertLocalRivetEngineReady({
        endpoint: mock.endpoint,
        port: mock.port,
        namespace: 'default',
        pool: 'actors',
        pools: ['actors', 'events'],
        artifactDirectory,
      }, async () => undefined, false);

      expect(mock.requests).toEqual([
        { method: 'GET', url: '/health', authorization: undefined, body: '' },
        { method: 'GET', url: '/pools/actors?namespace=default', authorization: `Bearer ${capability.token()}`, body: '' },
        { method: 'GET', url: '/pools/events?namespace=default', authorization: `Bearer ${capability.token()}`, body: '' },
        { method: 'PUT', url: '/pools/events?namespace=default', authorization: `Bearer ${capability.token()}`, body: '{"drain_on_version_upgrade":true}' },
      ]);
    } finally {
      await mock.close();
    }
  });

  it('creates a non-default namespace before configuring its pools, as the Kubernetes control plane does', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-rivet-namespace-')));
    directories.push(parent);
    await chmod(parent, 0o700);
    const artifactDirectory = join(parent, 'engine');
    const namespaces = new Set<string>(['default']);
    const mock = await startMockEngine((method, url, _authorization, body) => {
      if (method === 'GET' && url === '/health') return 200;
      // typecast: mock Rivet namespace creation request body is JSON `{ name: string }`.
      if (method === 'POST' && url === '/namespaces') { namespaces.add((JSON.parse(body) as { name: string }).name); return 200; }
      const match = /^\/pools\/[^?]+\?namespace=([a-z0-9-]+)$/u.exec(url);
      // The engine refuses a pool in a namespace it does not have.
      return method === 'PUT' && match?.[1] && namespaces.has(match[1]) ? 200 : 404;
    });
    try {
      const capability = await createApplicationLocalRivetEngineArtifacts(artifactDirectory, mock.port, async () => undefined);
      await assertLocalRivetEngineReady({
        endpoint: mock.endpoint, port: mock.port, namespace: 'neutral-system', pool: 'actors', pools: ['actors', 'workflows'], artifactDirectory,
      }, async () => undefined, true);
      expect(mock.requests).toEqual([
        { method: 'GET', url: '/health', authorization: undefined, body: '' },
        { method: 'POST', url: '/namespaces', authorization: `Bearer ${capability.token()}`, body: '{"name":"neutral-system"}' },
        { method: 'PUT', url: '/pools/actors?namespace=neutral-system', authorization: `Bearer ${capability.token()}`, body: '{"drain_on_version_upgrade":true}' },
        { method: 'PUT', url: '/pools/workflows?namespace=neutral-system', authorization: `Bearer ${capability.token()}`, body: '{"drain_on_version_upgrade":true}' },
      ]);
    } finally {
      await mock.close();
    }
  });

  it('reports unready when an additional pool fails configuration', async () => {
    const parent = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-rivet-ready-fail-')));
    directories.push(parent);
    await chmod(parent, 0o700);
    const artifactDirectory = join(parent, 'engine');
    const mock = await startMockEngine((method, url) => {
      if (method === 'GET' && url === '/health') return 200;
      if (method === 'PUT' && url === '/pools/actors?namespace=default') return 200;
      return 503;
    });
    try {
      await createApplicationLocalRivetEngineArtifacts(artifactDirectory, mock.port, async () => undefined);
      await expect(assertLocalRivetEngineReady({
        endpoint: mock.endpoint,
        port: mock.port,
        namespace: 'default',
        pool: 'actors',
        pools: ['actors', 'events'],
        artifactDirectory,
      }, async () => undefined)).rejects.toThrow('LOCAL_RIVET_ENGINE_UNREADY');
    } finally {
      await mock.close();
    }
  }, 15_000);
});

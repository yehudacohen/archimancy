import { EventEmitter } from 'node:events';
import type { RequestOptions } from 'node:https';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { generatedApplicationAggregateSource } from '../src/application-generated-runtime-sources.js';

const serviceAccountRoot = '/var/run/secrets/kubernetes.io/serviceaccount';
const firstCa = Buffer.from('neutral-cluster-ca-one');
const secondCa = Buffer.from('neutral-cluster-ca-two');

interface KubernetesRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: object;
  readonly contentType?: string;
  readonly stream?: boolean;
}

class InertResponse extends EventEmitter {
  readonly statusCode = 200;

  setEncoding(): this {
    return this;
  }
}

function aggregateRequest(options: {
  readonly ca?: readonly Buffer[];
  readonly caFailure?: Error;
  readonly transportFailure?: Error;
} = {}) {
  const source = generatedApplicationAggregateSource({
    name: 'neutral-count',
    source: { apiVersion: 'v1', kind: 'ConfigMap', plural: 'configmaps', scope: 'Namespaced' },
    sourceOptions: {},
    target: { apiVersion: 'example.test/v1', kind: 'Count', plural: 'counts', scope: 'Namespaced' },
    targetName: 'neutral',
    initial: { count: 0 },
    reduceSource: '(state) => state',
    statusSource: '(state) => state',
    flushEveryMs: 1000,
    maxEvents: 10,
  });
  const start = source.indexOf('async function kubernetesRequest(options) {');
  const end = source.indexOf('\nfunction logError(', start);
  if (start < 0 || end <= start) throw new Error('Generated Kubernetes request function is unavailable.');
  // Exercise the actual emitted request body, without its watch-loop startup,
  // imports, real filesystem, environment, timers, TLS connection or cluster.
  const calls: RequestOptions[] = [];
  const reads: string[] = [];
  const writes: string[] = [];
  const response = new InertResponse();
  let caRead = 0;
  const request: (input: KubernetesRequest) => Promise<unknown> = runInNewContext(
    `(${source.slice(start, end)})`,
    {
      process: { env: { KUBERNETES_SERVICE_HOST: '10.0.0.1', KUBERNETES_SERVICE_PORT: '6443' } },
      async readFile(path: string) {
        reads.push(path);
        if (path === `${serviceAccountRoot}/ca.crt`) {
          if (options.caFailure) throw options.caFailure;
          const ca = options.ca ?? [firstCa];
          const value = ca[caRead++];
          if (value === undefined) throw new Error('Unexpected CA read.');
          return value;
        }
        if (path === `${serviceAccountRoot}/token`) return ' neutral-token\n';
        if (path === `${serviceAccountRoot}/namespace`) return ' neutral-namespace\n';
        throw new Error('Unexpected filesystem input.');
      },
      httpsRequest(input: RequestOptions, accept: (value: InertResponse) => void) {
        calls.push(input);
        const transportResponse = calls.length === 1 ? response : new InertResponse();
        const transport = Object.assign(new EventEmitter(), {
          write(body: string) {
            writes.push(body);
          },
          end() {
            queueMicrotask(() => {
              if (options.transportFailure) {
                transport.emit('error', options.transportFailure);
                return;
              }
              accept(transportResponse);
              transportResponse.emit('data', '{"items":[]}');
              transportResponse.emit('end');
            });
          },
        });
        return transport;
      },
    },
    { timeout: 1000 },
  );
  return { request, calls, reads, writes, response };
}

describe('generated aggregate Kubernetes TLS transport', () => {
  it('uses the mounted cluster CA and default hostname verification for a JSON read', async () => {
    const fixture = aggregateRequest();
    await expect(fixture.request({ method: 'GET', path: '/api/v1/namespaces/__NAMESPACE__/configmaps' }))
      .resolves.toEqual({ items: [] });
    expect(fixture.calls).toHaveLength(1);
    expect(fixture.calls[0]).toMatchObject({
      method: 'GET',
      host: '10.0.0.1',
      port: '6443',
      path: '/api/v1/namespaces/neutral-namespace/configmaps',
      ca: firstCa,
      rejectUnauthorized: true,
      headers: { authorization: 'Bearer neutral-token', accept: 'application/json' },
    });
    expect(fixture.calls[0]).not.toHaveProperty('checkServerIdentity');
    expect(fixture.reads).toEqual([
      `${serviceAccountRoot}/ca.crt`,
      `${serviceAccountRoot}/token`,
      `${serviceAccountRoot}/namespace`,
    ]);
  });

  it('keeps the same verified transport for status writes', async () => {
    const fixture = aggregateRequest();
    await fixture.request({
      method: 'PATCH',
      path: '/apis/example.test/v1/namespaces/neutral/counts/neutral/status',
      body: { status: { count: 2 } },
      contentType: 'application/merge-patch+json',
    });
    expect(fixture.calls[0]).toMatchObject({
      ca: firstCa,
      rejectUnauthorized: true,
      headers: { 'content-type': 'application/merge-patch+json' },
    });
    expect(fixture.writes).toEqual(['{"status":{"count":2}}']);
  });

  it('keeps verification enabled when handing a watch response to the stream reader', async () => {
    const fixture = aggregateRequest();
    await expect(fixture.request({ method: 'GET', path: '/api/v1/configmaps?watch=true', stream: true }))
      .resolves.toBe(fixture.response);
    expect(fixture.calls[0]).toMatchObject({ ca: firstCa, rejectUnauthorized: true });
  });

  it.each(['missing', 'unreadable'])('refuses a %s CA before opening the transport', async (reason) => {
    const failure = new Error(`neutral CA ${reason}`);
    const fixture = aggregateRequest({ caFailure: failure });
    await expect(fixture.request({ method: 'GET', path: '/api/v1/configmaps' })).rejects.toBe(failure);
    expect(fixture.calls).toEqual([]);
    expect(fixture.reads).toEqual([`${serviceAccountRoot}/ca.crt`]);
  });

  it('refuses an empty CA without falling back to system trust', async () => {
    const fixture = aggregateRequest({ ca: [Buffer.alloc(0)] });
    await expect(fixture.request({ method: 'GET', path: '/api/v1/configmaps' }))
      .rejects.toThrow('Kubernetes service-account CA bundle is empty.');
    expect(fixture.calls).toEqual([]);
    expect(fixture.reads).toEqual([`${serviceAccountRoot}/ca.crt`]);
  });

  it('propagates certificate-verification failure without an insecure retry', async () => {
    const failure = new Error('neutral certificate verification refused');
    const fixture = aggregateRequest({ transportFailure: failure });
    await expect(fixture.request({ method: 'GET', path: '/api/v1/configmaps' })).rejects.toBe(failure);
    expect(fixture.calls).toHaveLength(1);
    expect(fixture.calls[0]).toMatchObject({ ca: firstCa, rejectUnauthorized: true });
  });

  it('rereads the mounted CA for each request so rotations do not reuse stale trust', async () => {
    const fixture = aggregateRequest({ ca: [firstCa, secondCa] });
    await fixture.request({ method: 'GET', path: '/api/v1/configmaps' });
    await fixture.request({ method: 'GET', path: '/api/v1/configmaps' });
    expect(fixture.calls).toHaveLength(2);
    expect(fixture.calls.map((call) => call.ca)).toEqual([firstCa, secondCa]);
    expect(fixture.calls.every((call) => call.rejectUnauthorized === true)).toBe(true);
  });
});

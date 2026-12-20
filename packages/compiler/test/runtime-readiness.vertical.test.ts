import { expect, it } from 'vitest';
import { typeKroRuntimeReadinessReference } from '../src/pipeline/runtime-readiness.js';

function deployment(probe: unknown, ports: unknown = [{ name: 'http', containerPort: 8080 }]) {
  return { kind: 'Deployment', spec: { template: { spec: { containers: [{ ports, readinessProbe: probe }] } } } };
}

it('preserves numeric and named ports from the generated readiness probe', () => {
  expect(typeKroRuntimeReadinessReference([deployment({ httpGet: { path: '/ready', port: 'http' } })]))
    .toEqual({ readiness: { path: '/ready', port: 8080 } });
  expect(typeKroRuntimeReadinessReference([deployment({ httpGet: { path: '/healthz', port: 9001 } })]))
    .toEqual({ readiness: { path: '/healthz', port: 9001 } });
});

it('does not invent readiness for missing, non-HTTP or ambiguous probes', () => {
  for (const resources of [[], [deployment({ tcpSocket: { port: 8080 } })],
    [deployment({ httpGet: { path: '/ready', port: 'absent' } })],
    [deployment({ httpGet: { path: '/ready', port: 8080, scheme: 'HTTPS' } })],
    [deployment({ httpGet: { path: '/ready', port: 8080, httpHeaders: [{ name: 'Authorization', value: 'inert' }] } })],
    [deployment({ httpGet: { path: '/ready', port: 8080 } }), deployment({ httpGet: { path: '/other', port: 8081 } })]]) {
    expect(typeKroRuntimeReadinessReference(resources)).toEqual({});
  }
});

it('refuses invalid ports and cross-origin or templated probe paths', () => {
  for (const port of [0, 65536, 1.5, 'missing']) {
    expect(typeKroRuntimeReadinessReference([deployment({ httpGet: { path: '/ready', port } })])).toEqual({});
  }
  for (const path of ['//foreign/ready', 'http://foreign/ready', '/ready?token=private', '/ready\n', '/${schema.spec.path}']) {
    expect(typeKroRuntimeReadinessReference([deployment({ httpGet: { path, port: 8080 } })])).toEqual({});
  }
});

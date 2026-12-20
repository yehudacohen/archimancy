import { expect, it } from 'vitest';
import { generatedLivenessWithStartupProbe, generatedStartupProbe, generatedStartupProbeBudget } from '../src/startup-probe.js';

it.each([
  ['http', { httpGet: { path: '/live', port: 'http' }, periodSeconds: 10, timeoutSeconds: 2, failureThreshold: 3, initialDelaySeconds: 5 }],
  ['exec', { exec: { command: ['test', '-f', '/tmp/ready'] }, periodSeconds: 20, failureThreshold: 3 }],
  ['tcp', { tcpSocket: { port: 's3' }, periodSeconds: 10 }],
] as const)('derives a five-minute startup probe from the %s liveness handler', (_kind, liveness) => {
  const startup = generatedStartupProbe(liveness);
  expect(startup).toMatchObject({ periodSeconds: 5, failureThreshold: 60 });
  expect(Number(startup.periodSeconds) * Number(startup.failureThreshold)).toBe(300);
  expect(Object.keys(startup).filter((key) => ['httpGet', 'exec', 'tcpSocket'].includes(key)))
    .toEqual(Object.keys(liveness).filter((key) => ['httpGet', 'exec', 'tcpSocket'].includes(key)));
  expect(startup).not.toHaveProperty('initialDelaySeconds');
  expect(generatedStartupProbeBudget).toEqual({ periodSeconds: 5, failureThreshold: 60 });
});

it('keeps liveness untouched and carries the probe timeout', () => {
  const liveness = { httpGet: { path: '/live', port: 'http' }, periodSeconds: 10, timeoutSeconds: 2 };
  const probes = generatedLivenessWithStartupProbe(liveness);
  expect(probes.livenessProbe).toBe(liveness);
  expect(probes.startupProbe).toMatchObject({ timeoutSeconds: 2 });
});

it('refuses a liveness probe with no handler', () => {
  expect(() => generatedStartupProbe({ periodSeconds: 10 })).toThrow('startup probe needs a liveness probe');
});

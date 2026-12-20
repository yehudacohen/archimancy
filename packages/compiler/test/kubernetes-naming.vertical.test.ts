import { expect, it } from 'vitest';
import { kubernetesDnsLabelName, kubernetesName, kubernetesSubdomainName } from '../src/kubernetes-naming.js';
import {
  generatedAbortableSleepSource,
  generatedRequiredEnvSource,
  generatedRequiredEnvSourceFor,
  generatedRequiredIntegerEnvSource,
  generatedShutdownSource,
} from '../src/generated-worker-prelude.js';

it('normalizes DNS labels with camelCase splitting and stable hash truncation above 63 characters', () => {
  expect(kubernetesDnsLabelName('NeutralAgentWorker.v1')).toBe('neutral-agent-worker-v1');
  const longName = `NeutralLongWorkloadName${'Segment'.repeat(12)}`;
  const truncated = kubernetesDnsLabelName(longName);
  expect(truncated.length).toBeLessThanOrEqual(63);
  expect(truncated).toMatch(/^[a-z0-9-]+-[a-f0-9]{10}$/u);
  expect(kubernetesDnsLabelName(`${longName}B`)).not.toBe(truncated);
  expect(kubernetesDnsLabelName('NeutralLongWorkloadName'.repeat(4), { hashLength: 8 })).toMatch(/-[a-f0-9]{8}$/u);
  expect(kubernetesDnsLabelName('---', { fallback: 'app' })).toBe('app');
  expect(() => kubernetesDnsLabelName('---', { emptyMessage: value => `Empty name ${value}` })).toThrow('Empty name ---');
});

it('normalizes DNS subdomains and simple names while honoring fallback and dot rules', () => {
  expect(kubernetesSubdomainName('NeutralWorker.v1')).toBe('neutral-worker.v1');
  expect(kubernetesSubdomainName('___', { fallback: 'processor' })).toBe('processor');
  expect(kubernetesName('Neutral_Service_01', { fallback: 'application' })).toBe('neutral-service-01');
  expect(kubernetesName(`${'a'.repeat(62)}-tail`)).toBe('a'.repeat(62));
  expect(() => kubernetesName('!!!')).toThrow('Kubernetes resource name "!!!" is invalid.');
});

it('emits valid generated worker prelude helper snippets', () => {
  expect(generatedRequiredEnvSource).toContain('function requiredEnv(name)');
  expect(generatedRequiredEnvSourceFor('workflow runtime environment variable')).toContain(
    'Missing required workflow runtime environment variable ',
  );
  expect(generatedRequiredIntegerEnvSource('range')).toContain('RangeError');
  expect(generatedRequiredIntegerEnvSource('sentence')).toContain('must be an integer between');
  expect(generatedAbortableSleepSource).toContain('function abortableSleep(ms, signal)');
  const shutdown = generatedShutdownSource('await server.close();');
  expect(shutdown).toContain('async function shutdown()');
  expect(shutdown).toContain('ready = false;');
  expect(shutdown).toContain("process.once('SIGTERM'");
  expect(
    generatedShutdownSource('await close();', {
      flagName: 'closing',
      setNotReady: false,
      registerSignals: false,
    }),
  ).toContain('if (closing) return; closing = true;');
  expect(
    generatedShutdownSource('await close();', { onSignalError: 'logAndExitCode' }),
  ).toContain('process.exitCode = 1');
});

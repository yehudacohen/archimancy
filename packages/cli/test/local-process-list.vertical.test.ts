import { applicationLocalProcessManifestApiVersion, type ApplicationLocalProcessManifest, type ApplicationLocalProcessManifestProcess } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { formatLocalProcessList } from '../src/local-process-list.js';

const process = (nodeId: string, kind: ApplicationLocalProcessManifestProcess['kind'], group: string, units: readonly string[] = [group]):
  ApplicationLocalProcessManifestProcess => ({ nodeId, kind, group, units, pid: 4242, workload: { name: `${group}-workload`, role: 'http' } });

it('lists each process a Ready Local run spawned by kind and logical name', () => {
  const manifest: ApplicationLocalProcessManifest = {
    apiVersion: applicationLocalProcessManifestApiVersion, application: 'neutral-app', profile: 'local', sequence: 1, layout: true,
    processes: [
      process('runtime:http:server.api', 'http', 'api'),
      process('runtime:processor:processor.main-commands', 'command-processor', 'main-commands'),
      process('runtime:reactive:group.billing', 'stream-processor', 'billing', ['invoice-issued', 'payment-settled']),
    ],
  };
  expect(formatLocalProcessList(manifest)).toEqual([
    'Processes (3):',
    '  http               api',
    '  command-processor  main-commands',
    '  stream-processor   billing  hosts invoice-issued, payment-settled',
  ]);
});

it('prints nothing when the run has no processes', () => {
  expect(formatLocalProcessList({ processes: [] })).toEqual([]);
});

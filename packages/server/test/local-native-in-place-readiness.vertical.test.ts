import { expect, it } from 'vitest';
import { localUpdatedProcesses } from '../src/local-native-execution-dispatch.js';

const processes = [
  { nodeId: 'gateway.web', pid: 4242, healthUrl: 'http://127.0.0.1:4014/ready', configurationDigest: 'original-query' },
  { nodeId: 'gateway.sibling', pid: 4343, healthUrl: 'http://127.0.0.1:4015/ready', configurationDigest: 'original-route' },
  { nodeId: 'gateway.metrics', pid: 4444, healthUrl: 'http://127.0.0.1:4016/ready', configurationDigest: 'original-metrics' },
];

it('checks changed process identities and in-place content while retaining sibling readiness', () => {
  const [web, sibling, metrics] = processes;
  if (!web || !sibling || !metrics) throw new Error('Missing fixture process');
  const edited = { ...web, configurationDigest: 'updated-query' };
  const replaced = { ...metrics, pid: 4545 };
  expect(localUpdatedProcesses(processes, [replaced, sibling, edited])).toEqual([replaced, edited]);
  expect(localUpdatedProcesses(processes, [sibling, web])).toEqual([]);
});

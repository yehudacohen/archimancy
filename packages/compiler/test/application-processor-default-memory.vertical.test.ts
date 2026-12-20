import { describe, expect, it } from 'vitest';
import {
  defaultApplicationProcessorDeployment,
  normalizeApplicationProcessorOptions,
} from '../../archimancy/src/application-processor-policy.js';
import { nodeHeapCeilingMiB, withNodeHeapCeiling } from '../src/application-workload-resources.js';

describe('default application processor memory budget', () => {
  it('provides 512Mi request / 1024Mi limit and derives a 768Mi V8 heap ceiling out of the box', () => {
    expect(defaultApplicationProcessorDeployment.resources).toEqual({
      requests: { cpu: '15m', memory: '512Mi' },
      limits: { cpu: '1', memory: '1024Mi' },
    });

    const normalized = normalizeApplicationProcessorOptions('Model Record command update');
    expect(normalized.deployment.resources).toEqual({
      requests: { cpu: '15m', memory: '512Mi' },
      limits: { cpu: '1', memory: '1024Mi' },
    });

    expect(nodeHeapCeilingMiB(normalized.deployment.resources.limits.memory)).toBe(768);
    expect(withNodeHeapCeiling([], normalized.deployment.resources)).toEqual([
      { name: 'NODE_OPTIONS', value: '--max-old-space-size=768' },
    ]);
  });

  it('still lets workingSetMiB and explicit resources override the default processor memory budget', () => {
    const sized = normalizeApplicationProcessorOptions('Model Record command heavy', {
      group: 'heavy-commands',
      workingSetMiB: 768,
    });
    expect(sized.deployment.resources).toEqual({
      requests: { cpu: '15m', memory: '768Mi' },
      limits: { cpu: '1', memory: '1536Mi' },
    });
    expect(withNodeHeapCeiling([], sized.deployment.resources)).toEqual([
      { name: 'NODE_OPTIONS', value: '--max-old-space-size=1152' },
    ]);

    const explicit = normalizeApplicationProcessorOptions('Model Record command compact', {
      group: 'compact-commands',
      resources: { requests: { memory: '128Mi' }, limits: { memory: '512Mi' } },
    });
    expect(explicit.deployment.resources).toEqual({
      requests: { cpu: '15m', memory: '128Mi' },
      limits: { cpu: '1', memory: '512Mi' },
    });
    expect(withNodeHeapCeiling([], explicit.deployment.resources)).toEqual([
      { name: 'NODE_OPTIONS', value: '--max-old-space-size=384' },
    ]);
  });
});

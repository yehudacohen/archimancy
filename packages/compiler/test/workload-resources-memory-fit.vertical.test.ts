import { describe, expect, test } from 'vitest';
import {
  generatedLightweightWorkerResources,
  generatedStreamProcessorGroupResources,
  minimumConsolidatedProcessMemoryLimitMiB,
  minimumConsolidatedProcessMemoryRequestMiB,
  parseMemoryQuantityBytes,
} from '../src/application-workload-resources.js';

describe('Consolidated stream processor group memory-fit sizing and validation', () => {
  test('scales default requests and limits from isolate member count and rejects undersized explicit limits', () => {
    // Single-member falls back to standard baseline.
    expect(minimumConsolidatedProcessMemoryLimitMiB(1)).toBe(0);
    expect(minimumConsolidatedProcessMemoryRequestMiB(1)).toBe(0);
    expect(generatedStreamProcessorGroupResources(1)).toEqual({
      requests: { cpu: '25m', memory: '256Mi' },
      limits: { cpu: '1', memory: '512Mi' },
    });

    // Lightweight generated workers (MCP servers, search/projection workers) request 128Mi while keeping 512Mi limits.
    expect(generatedLightweightWorkerResources()).toEqual({
      requests: { cpu: '25m', memory: '128Mi' },
      limits: { cpu: '1', memory: '512Mi' },
    });

    // 2 isolates -> floor limit 704Mi, 256Mi req / 768Mi limit.
    expect(minimumConsolidatedProcessMemoryLimitMiB(2)).toBe(704);
    const two = generatedStreamProcessorGroupResources(2);
    expect(two.requests.memory).toBe('256Mi');
    const twoLimit = two.limits.memory;
    expect(twoLimit).toBeDefined();
    expect(twoLimit).toBe('768Mi');
    expect(parseMemoryQuantityBytes(twoLimit ?? '0Mi')).toBeGreaterThanOrEqual(704 * 1024 ** 2);

    // 3 isolates -> floor limit 928Mi, 256Mi req / 1024Mi limit (limits unchanged, zero OOM risk).
    expect(minimumConsolidatedProcessMemoryLimitMiB(3)).toBe(928);
    const three = generatedStreamProcessorGroupResources(3);
    expect(three.requests.memory).toBe('256Mi');
    expect(three.limits.memory).toBe('1024Mi');

    // 4 isolates -> floor limit 1152Mi (catches 1024Mi OOMKill!), 320Mi req / 1280Mi limit.
    expect(minimumConsolidatedProcessMemoryLimitMiB(4)).toBe(1152);
    const four = generatedStreamProcessorGroupResources(4);
    expect(four.requests.memory).toBe('320Mi');
    expect(four.limits.memory).toBe('1280Mi');

    // 10 isolates -> floor limit 2496Mi, 608Mi req / 2816Mi limit.
    expect(minimumConsolidatedProcessMemoryLimitMiB(10)).toBe(2496);
    const ten = generatedStreamProcessorGroupResources(10);
    expect(ten.requests.memory).toBe('608Mi');
    expect(ten.limits.memory).toBe('2816Mi');

    // Explicit compliant override is honored.
    const explicitOk = generatedStreamProcessorGroupResources(
      4,
      { resources: { requests: { memory: '640Mi' }, limits: { memory: '1536Mi' } } },
      'neutral-group',
    );
    expect(explicitOk.limits.memory).toBe('1536Mi');
    expect(explicitOk.requests.memory).toBe('640Mi');

    // Under-requested inherited default (e.g. 128Mi request on a 4-isolate group whose request
    // floor is 320Mi) is raised to the isolate request floor so the scheduler never overcommits.
    const inheritedLowRequest = generatedStreamProcessorGroupResources(
      4,
      { resources: { requests: { memory: '128Mi' }, limits: { memory: '1280Mi' } } },
      'neutral-group',
    );
    expect(inheritedLowRequest.requests.memory).toBe('320Mi');
    expect(inheritedLowRequest.limits.memory).toBe('1280Mi');

    // Explicit undersized override (4 isolates in 1024Mi) fails closed with CONSOLIDATED_WORKLOAD_MEMORY_UNDERSIZED.
    expect(() =>
      generatedStreamProcessorGroupResources(
        4,
        { resources: { limits: { memory: '1024Mi' } } },
        'neutral-group',
      ),
    ).toThrow(/CONSOLIDATED_WORKLOAD_MEMORY_UNDERSIZED.*neutral-group.*4 worker isolates.*1152Mi/u);

    // Independent memoryRequestMiB lowers requests while preserving working-set limit and rejecting > limit.
    const lowered = generatedStreamProcessorGroupResources(
      4,
      { workingSetMiB: 1024, memoryRequestMiB: 384 },
      'neutral-group',
    );
    expect(lowered.requests.memory).toBe('384Mi');
    expect(lowered.limits.memory).toBe('2048Mi');

    // Explicit request below the isolate request floor is honored when limits stay at or above the floor.
    const belowFloorByField = generatedStreamProcessorGroupResources(
      4,
      { memoryRequestMiB: 192 },
      'neutral-group',
    );
    expect(belowFloorByField.requests.memory).toBe('192Mi');
    expect(belowFloorByField.limits.memory).toBe('1280Mi');

    const belowFloorByOptIn = generatedStreamProcessorGroupResources(
      4,
      { resources: { requests: { memory: '192Mi' } }, allowRequestBelowFloor: true },
      'neutral-group',
    );
    expect(belowFloorByOptIn.requests.memory).toBe('192Mi');
    expect(belowFloorByOptIn.limits.memory).toBe('1280Mi');

    expect(() =>
      generatedStreamProcessorGroupResources(
        4,
        { memoryRequestMiB: 1400 },
        'neutral-group',
      ),
    ).toThrow(/WORKLOAD_MEMORY_REQUEST_EXCEEDS_LIMIT/u);
  });
});

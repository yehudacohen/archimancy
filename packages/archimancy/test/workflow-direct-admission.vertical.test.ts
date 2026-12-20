import { app, setApplicationWorkflowRuntimeFactory } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { describe, expect, it } from 'vitest';

describe('classified workflow direct invocation', () => {
  // typecast: Enumerate only the two workflow forms accepted by the authoring API.
  it.each(['orchestration', 'single-step'] as const)('refuses a raw provider fallback for %s entry points', async form => {
    const application = app(`direct-admission-${form}`);
    const contract = { input: type({ id: 'string' }), output: type({ accepted: 'boolean' }) };
    const begin = form === 'single-step'
      ? application.workflow('resource.begin.v1', contract, { retries: 1 }, async () => ({ accepted: true }))
      : application.workflow('resource.begin.v1', contract, async () => ({ accepted: true }));
    application.role('publisher').can(begin);
    let providerLoads = 0;
    const restore = setApplicationWorkflowRuntimeFactory(async () => {
      providerLoads += 1;
      throw new Error('Raw provider must never be loaded.');
    });
    try {
      await expect(begin({ id: 'one' })).rejects.toThrow('WORKFLOW_MANAGED_ADMISSION_REQUIRED');
      await expect(begin.run({ id: 'one' })).rejects.toThrow('WORKFLOW_MANAGED_ADMISSION_REQUIRED');
      await expect(begin.start({ id: 'one' }, { idempotencyKey: 'one' })).rejects.toThrow('WORKFLOW_MANAGED_ADMISSION_REQUIRED');
      await expect(begin.schedule({ id: 'one' }, new Date('2030-01-01'))).rejects.toThrow('WORKFLOW_MANAGED_ADMISSION_REQUIRED');
      await expect(begin.reconcile({ id: 'schedule-one', revision: '1', expression: '* * * * *', enabled: true, input: { id: 'one' } })).rejects.toThrow('WORKFLOW_MANAGED_ADMISSION_REQUIRED');
      expect(providerLoads).toBe(0);
    } finally {
      restore();
    }
  });
});

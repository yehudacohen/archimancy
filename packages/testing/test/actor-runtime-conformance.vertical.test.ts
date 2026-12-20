import { type ApplicationActorRuntimeSnapshot, createDeterministicApplicationActorRuntime } from '@archimancy/archimancy/actor-runtime';
import { inspectApplicationActorRuntimeConformance } from '@archimancy/testing/actor-runtime';
import { describe, expect, it } from 'vitest';

describe('ActorRuntime conformance on the default runtime', () => {
  it('passes the provider-neutral suite, skipping only the multi-worker check', async () => {
    // The durable authority survives worker restarts as the persisted snapshot.
    let snapshot: ApplicationActorRuntimeSnapshot | undefined;
    const report = await inspectApplicationActorRuntimeConformance({
      name: 'deterministic-local',
      async startWorker() {
        const runtime = createDeterministicApplicationActorRuntime({
          ...(snapshot ? { snapshot } : {}),
          persist: (next) => { snapshot = next; },
        });
        return {
          runtime,
          async fireDueAlarms(at) { await runtime.tick(at); },
          async stop() {},
        };
      },
    });
    expect(report.checks.filter((check) => !check.passed)).toEqual([]);
    expect(report.checks.map(({ id, skipped }) => [id, skipped ?? false])).toEqual([
      ['serialized-turns', false],
      ['receipts-and-idempotency', false],
      ['alarms-fire-cancel-reschedule', false],
      ['durable-restart-and-sleep', false],
      ['lost-worker-takeover', true],
    ]);
  }, 60_000);
});

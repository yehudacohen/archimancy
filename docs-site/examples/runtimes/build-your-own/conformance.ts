// Runs the ActorRuntime conformance suite against an actor runtime and prints each check.
// Swap createDeterministicApplicationActorRuntime for the runtime your provider builds.
import { type ApplicationActorRuntimeSnapshot, createDeterministicApplicationActorRuntime } from '@archimancy/archimancy/actor-runtime';
import { inspectApplicationActorRuntimeConformance } from '@archimancy/testing/actor-runtime';

// The durable state that must survive a worker restart.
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

for (const check of report.checks) {
  console.log(`${check.skipped ? 'skip' : check.passed ? 'pass' : 'FAIL'}  ${check.id}`);
}
process.exitCode = report.ok ? 0 : 1;

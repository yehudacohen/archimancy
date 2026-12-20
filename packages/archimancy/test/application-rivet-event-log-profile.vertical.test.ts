import { ActorRuntime, app, EventLog } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';

describe('EventLog.rivet profile inputs', () => {
  it('runs its streams on the engine of the selected ActorRuntime.rivet, in a pool of their own', () => {
    const actors = ActorRuntime.rivet();
    const events = EventLog.rivet({ actorRuntime: actors, stream: 'ORDERS' });
    expect({ ...events }).toEqual({ kind: 'rivet-event-log', stream: 'ORDERS', pool: 'events', retentionSeconds: 604_800 });
    const application = app('rivet-event-log-profile');
    application.profile('local', (profile) => {
      profile.provide(ActorRuntime, actors);
      profile.provide(EventLog, events);
    });
    const plan = application.implementationPlan('local');
    const eventLog = plan.implementations.find((implementation) => implementation.identity.capability.interface === 'EventLog@v1alpha1');
    const engine = plan.implementations.find((implementation) => implementation.identity.capability.interface === 'ActorRuntime@v1alpha1');
    expect(eventLog).toMatchObject({ identity: { provider: { package: '@archimancy/archimancy', export: 'EventLog.rivet' } },
      lifecycle: 'application', runtimeAdapter: '@archimancy/runtime-rivet/event-log' });
    // Owns no infrastructure: the engine belongs to the actor runtime.
    expect(eventLog?.deploymentContributor).toBeUndefined();
    expect(plan.dependencies.filter((edge) => edge.consumer === eventLog?.id))
      .toEqual([expect.objectContaining({ slot: 'actor-runtime', dependency: engine?.id })]);
  });

  it('refuses a pool shared with the actor runtime and invalid stream settings', () => {
    const actors = ActorRuntime.rivet({ pool: 'workers' });
    expect(() => EventLog.rivet({ actorRuntime: actors, pool: 'workers' })).toThrow(/must differ from the actor runtime's pool/u);
    expect(() => EventLog.rivet({ stream: 'orders stream' })).toThrow(/stream/u);
    expect(() => EventLog.rivet({ pool: 'Events' })).toThrow(/pool/u);
    expect(() => EventLog.rivet({ retentionSeconds: 30 })).toThrow(/retentionSeconds/u);
  });
});

import { ActorRuntime, app } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';

const token = { secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'apps' }, key: 'token' } as const;

describe('ActorRuntime.rivet profile inputs', () => {
  it('takes the Rivet control-plane composition outputs: node endpoint, token Secret, namespace and pool', () => {
    const selected = ActorRuntime.rivet({ endpoint: 'http://rivet.apps.svc.cluster.local:6420', token, pool: 'workers' });
    expect({ ...selected }).toEqual({ kind: 'rivet-actors', endpoint: 'http://rivet.apps.svc.cluster.local:6420', token, namespace: 'default', pool: 'workers' });
    const application = app('rivet-actor-profile');
    application.profile('cluster', (profile) => { profile.provide(ActorRuntime, selected); });
    const plan = application.implementationPlan('cluster');
    expect(plan.implementations.find((implementation) => implementation.identity.capability.interface === 'ActorRuntime@v1alpha1')?.identity.provider)
      .toMatchObject({ package: '@archimancy/archimancy', export: 'ActorRuntime.rivet' });
  });

  it('owns its engine when no endpoint is given', () => {
    const owned = ActorRuntime.rivet();
    expect({ ...owned }).toEqual({ kind: 'rivet-actors', namespace: 'default', pool: 'default' });
    const application = app('rivet-actor-owned');
    application.profile('local', (profile) => { profile.provide(ActorRuntime, owned); });
    const selected = application.implementationPlan('local').implementations.find((implementation) => implementation.identity.capability.interface === 'ActorRuntime@v1alpha1');
    expect(selected).toMatchObject({ lifecycle: 'application', deploymentContributor: '@archimancy/deployment-compiler/providers/rivet-engine' });
    expect(() => ActorRuntime.rivet({ token })).toThrow(/owns its engine/u);
  });

  it('accepts a loopback local engine and refuses unsafe connections', () => {
    expect(ActorRuntime.rivet({ endpoint: 'http://127.0.0.1:6420' })).toBeTruthy();
    expect(ActorRuntime.rivet({ endpoint: 'https://rivet.example.test', token })).toBeTruthy();
    expect(() => ActorRuntime.rivet({ endpoint: 'http://rivet.example.test', token })).toThrow(/HTTPS endpoint/u);
    expect(() => ActorRuntime.rivet({ endpoint: 'https://rivet.example.test' })).toThrow(/token Secret/u);
    expect(() => ActorRuntime.rivet({ endpoint: 'https://user:secret@rivet.example.test', token })).toThrow(/credentials/u);
    expect(() => ActorRuntime.rivet({ endpoint: 'https://rivet.example.test', token: { secret: token.secret, key: ' ' } })).toThrow(/non-empty key/u);
    expect(() => ActorRuntime.rivet({ endpoint: 'http://127.0.0.1:6420', pool: 'Workers' })).toThrow(/pool/u);
  });
});

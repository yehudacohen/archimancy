import { sealProcessEndpoint, type ProcessTemplate } from '@archimancy/runtime/process-actor-runtime';
import { describe, expect, it } from 'vitest';
import {
  agentSubstrateControlVersion,
  type AgentSubstrateControl,
  bindAgentSubstrateV1Control,
  createAgentSubstrateProcessActorRuntime,
  type SubstrateActor,
  substrateTlsEgress,
} from '../src/index.js';

describe('Substrate process binding', () => {
  it('attaches the default egress policy to the Control actor before resuming it', async () => {
    const ref = { atespace: 'fixture', name: 'renderer' };
    const metadata = { ...ref, uid: '11111111-2222-4333-8444-555555555555', version: '1' };
    const record = { epoch: 1, owner: '1'.repeat(64), lineage: '2'.repeat(64), policyDigest: '3'.repeat(64) };
    const policy = substrateTlsEgress(['source.test:443']);
    const steps: string[] = [];
    const object = { metadata, status: { state: 'ACTOR_STATE_SUSPENDED' } };
    const control = bindAgentSubstrateV1Control({
      atespace: ref.atespace,
      client: {
        async getActor() { return object; },
        async createActor(input) {
          expect(input.actor).toEqual({ metadata: ref, actorTemplate: { atespace: 'fixture', name: 'pinned-renderer' } });
          steps.push('created');
          return object;
        },
        async createActorEgressPolicy(input) {
          expect(input).toEqual({ actor: ref, egressPolicy: { metadata: { atespace: 'fixture', name: 'default' }, rules: policy } });
          steps.push('policy');
        },
        async resumeActor(input) {
          expect(input).toEqual({ actor: ref });
          steps.push('resumed');
        },
        async deleteActor(input) {
          expect(input).toEqual({ actor: ref, options: { uid: metadata.uid, version: metadata.version } });
          steps.push('deleted');
        },
      },
      custody: {
        async read() { return record; },
        async register(actor, uid, saved) {
          expect([actor, uid, saved]).toEqual([ref, metadata.uid, record]);
          steps.push('registered');
        },
        async remove() { steps.push('released'); },
      },
      ingress: async () => sealProcessEndpoint('https://renderer.test', {}),
    });
    const actor = await control.create({ name: ref.name, template: 'pinned-renderer', rules: policy, ...record });
    expect(await control.get(ref.name)).toEqual(actor);
    await control.resume(actor);
    await control.delete(actor);
    expect(steps).toEqual(['created', 'registered', 'policy', 'resumed', 'deleted', 'released']);
  });

  it('grants each exact host and port independently', () => {
    expect(substrateTlsEgress(['source.test:443', 'assets.test:8443'])).toEqual([
      { tlsPassthrough: { hostnames: ['source.test'], ports: { numbers: [443] } } },
      { tlsPassthrough: { hostnames: ['assets.test'], ports: { numbers: [8443] } } },
    ]);
    for (const host of ['*.test:443', 'source.test', 'source.test:0', '127.0.0.1:443']) {
      expect(() => substrateTlsEgress([host])).toThrow(/EGRESS_UNENFORCEABLE/u);
    }
  });

  it('registers policy before resume and never releases a newer physical epoch', async () => {
    const effects: string[] = [];
    let current: SubstrateActor | undefined;
    const control: AgentSubstrateControl = {
      version: agentSubstrateControlVersion,
      async get() { return current; },
      async create({ name, lineage, owner, epoch, rules, policyDigest }) {
        expect(rules).toEqual(substrateTlsEgress(['source.test:443']));
        effects.push('registered');
        current = { name, lineage, owner, epoch, policyDigest, uid: String(epoch), version: '1', phase: 'suspended' };
        return current;
      },
      async resume(actor) {
        expect(current).toEqual(actor);
        effects.push('resumed');
        current = { ...actor, version: '2', phase: 'running' };
      },
      async delete(actor) {
        expect(current).toEqual(actor);
        effects.push('released');
        current = undefined;
      },
      async endpoint() { return sealProcessEndpoint('https://renderer.test', {}); },
    };
    const template: ProcessTemplate = { name: 'renderer', command: ['renderer'], ports: { http: { protocol: 'http' } } };
    const select = () => createAgentSubstrateProcessActorRuntime({
      identity: 'fixture', isolation: 'gvisor', control, templates: [{ template, registration: 'renderer-v1' }],
    });
    const request = (epoch: number) => ({
      actor: { id: 'render', key: 'request', epoch, fence: String(epoch) }, template,
      egress: { kind: 'allow' as const, hosts: ['source.test:443'] },
    });
    const first = select();
    const previous = await first.ensure(request(1));
    const restarted = select();
    await expect(restarted.ensure({ ...request(1), egress: { kind: 'allow', hosts: [] } })).rejects.toThrow(/FENCE_CONFLICT/u);
    const currentHandle = await restarted.ensure(request(2));
    await expect(first.release(previous, 'destroy')).rejects.toThrow(/HANDLE_STALE/u);
    expect(await restarted.observe(currentHandle)).toEqual({ phase: 'running', epoch: 2 });
    await restarted.close();
    expect(effects).toEqual(['registered', 'resumed', 'released', 'registered', 'resumed', 'released']);
  });
});

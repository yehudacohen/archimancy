import type { ApplicationObjectStorageRuntime } from '@archimancy/archimancy';
import { ProcessActorRuntimeError, type SealedEndpoint } from '@archimancy/runtime/process-actor-runtime';
import { agentSubstrateControlVersion, type AgentSubstrateControl, type SubstrateActor, type SubstrateTlsRule } from './index.js';

interface ActorRef { readonly atespace: string; readonly name: string }
interface ActorObject {
  readonly metadata: ActorRef & { readonly uid: string; readonly version: string };
  readonly status: { readonly state: string };
}

/** Promisified client for the selected `substrate.ateapi.v1.Control` service. */
export interface AgentSubstrateV1Client {
  getActor(request: { readonly actor: ActorRef }): Promise<ActorObject>;
  createActor(request: { readonly actor: { readonly metadata: ActorRef; readonly actorTemplate: ActorRef } }): Promise<ActorObject>;
  createActorEgressPolicy(request: { readonly actor: ActorRef; readonly egressPolicy: {
    readonly metadata: ActorRef; readonly rules: readonly SubstrateTlsRule[];
  } }): Promise<unknown>;
  resumeActor(request: { readonly actor: ActorRef }): Promise<unknown>;
  deleteActor(request: { readonly actor: ActorRef; readonly options: { readonly uid: string; readonly version: string } }): Promise<unknown>;
}

type Custody = Pick<SubstrateActor, 'lineage' | 'owner' | 'epoch' | 'policyDigest'>;

/** The v1 API has no ownership labels. Retain only physical identity and fencing metadata. */
export interface AgentSubstrateCustody {
  read(actor: ActorRef, uid: string): Promise<Custody | undefined>;
  register(actor: ActorRef, uid: string, custody: Custody): Promise<void>;
  remove(actor: ActorRef, uid: string): Promise<void>;
}

const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const phases = new Map<string, SubstrateActor['phase']>([
  ['ACTOR_STATE_SUSPENDED', 'suspended'], ['ACTOR_STATE_RESUMING', 'resuming'], ['ACTOR_STATE_RUNNING', 'running'],
]);

/** Records a physical UID in the selected private object store. Each UID has its own key. */
export function objectStorageSubstrateCustody(objects: Pick<ApplicationObjectStorageRuntime, 'put' | 'get' | 'delete'>): AgentSubstrateCustody {
  function key(actor: ActorRef, uid: string) {
    if (!dnsLabel.test(actor.atespace) || !dnsLabel.test(actor.name) || !/^[0-9a-f-]{36}$/u.test(uid)) {
      throw new Error('Invalid physical actor identity.');
    }
    return `agent-substrate/custody/v1/${actor.atespace}/${actor.name}/${uid}`;
  }
  return {
    async read(actor, uid) {
      const bytes = await objects.get(key(actor, uid));
      if (!bytes) return undefined;
      const record: unknown = bytes.length <= 512 ? JSON.parse(Buffer.from(bytes).toString('utf8')) : null;
      if (!record || typeof record !== 'object') throw new Error('Invalid Substrate custody record.');
      const lineage = Reflect.get(record, 'lineage');
      const owner = Reflect.get(record, 'owner');
      const epoch = Reflect.get(record, 'epoch');
      const policyDigest = Reflect.get(record, 'policyDigest');
      if (typeof lineage !== 'string' || !/^[0-9a-f]{64}$/u.test(lineage) || typeof owner !== 'string'
        || !/^[0-9a-f]{64}$/u.test(owner) || typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1
        || typeof policyDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(policyDigest)) {
        throw new Error('Invalid Substrate custody record.');
      }
      return { lineage, owner, epoch, policyDigest };
    },
    async register(actor, uid, record) {
      await objects.put({ key: key(actor, uid), body: JSON.stringify(record), contentType: 'application/json', ifAbsent: true });
    },
    remove: (actor, uid) => objects.delete(key(actor, uid)),
  };
}

/** Selects one atespace, one already authenticated Control client and the private router. */
export function bindAgentSubstrateV1Control(options: {
  readonly atespace: string;
  readonly client: AgentSubstrateV1Client;
  readonly custody: AgentSubstrateCustody;
  readonly ingress: (actor: ActorRef, port: string) => Promise<SealedEndpoint>;
}): AgentSubstrateControl {
  const { atespace, client, custody, ingress } = options;
  if (!dnsLabel.test(atespace)) throw new Error('Substrate requires a concrete atespace.');
  const actorRef = (name: string): ActorRef => {
    if (!dnsLabel.test(name)) throw new Error('Substrate actor names must be DNS labels.');
    return { atespace, name };
  };

  function description(object: ActorObject, expected: ActorRef, record: Custody): SubstrateActor {
    const { metadata } = object;
    if (metadata.name !== expected.name || metadata.atespace !== expected.atespace || !metadata.uid || !/^[1-9][0-9]*$/u.test(metadata.version)) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_FENCE_CONFLICT', 'Control returned another actor identity.');
    }
    return { name: metadata.name, uid: metadata.uid, version: metadata.version,
      phase: phases.get(object.status.state) ?? 'lost', ...record };
  }

  async function observe(name: string): Promise<SubstrateActor | undefined> {
    const actor = actorRef(name);
    const object = await client.getActor({ actor }).catch((cause: unknown) => {
      // gRPC NOT_FOUND is the only result that establishes absence.
      if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 5) return undefined;
      throw cause;
    });
    if (!object) return undefined;
    const record = await custody.read(actor, object.metadata.uid);
    if (!record) throw new ProcessActorRuntimeError('PROCESS_ACTOR_FENCE_CONFLICT', 'The live Substrate actor has no ownership record for its UID.');
    return description(object, actor, record);
  }

  return {
    version: agentSubstrateControlVersion,
    get: observe,
    async create(input) {
      const actor = actorRef(input.name);
      const object = await client.createActor({ actor: { metadata: actor, actorTemplate: actorRef(input.template) } });
      const record = { lineage: input.lineage, owner: input.owner, epoch: input.epoch, policyDigest: input.policyDigest };
      const created = description(object, actor, record);
      if (created.phase !== 'suspended') throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', 'A new actor must be suspended.');
      await custody.register(actor, created.uid, record);
      // v1.0.0 stores this child separately. Do not open ingress or resume without it.
      await client.createActorEgressPolicy({ actor, egressPolicy: { metadata: { atespace, name: 'default' }, rules: input.rules } });
      return created;
    },
    async resume(actor) { await client.resumeActor({ actor: actorRef(actor.name) }); },
    async delete(actor) {
      const reference = actorRef(actor.name);
      await client.deleteActor({ actor: reference, options: { uid: actor.uid, version: actor.version } });
      await custody.remove(reference, actor.uid);
    },
    endpoint: (actor, port) => ingress(actorRef(actor.name), port),
  };
}

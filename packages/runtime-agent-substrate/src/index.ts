import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import {
  type ApplicationProcessActorRuntime,
  type ProcessActorEnsureRequest,
  type ProcessActorIdentity,
  ProcessActorRuntimeError,
  type ProcessHandle,
  type ProcessTemplate,
  type SealedEndpoint,
  validateProcessActorIdentity,
} from '@archimancy/runtime/process-actor-runtime';

export { bindAgentSubstrateV1Control, objectStorageSubstrateCustody } from './control.js';
export type { AgentSubstrateCustody, AgentSubstrateV1Client } from './control.js';

export const agentSubstrateControlVersion = '1.0.0';

export interface SubstrateActor {
  readonly name: string;
  readonly uid: string;
  readonly version: string;
  readonly lineage: string;
  readonly owner: string;
  readonly epoch: number;
  readonly policyDigest: string;
  readonly phase: 'suspended' | 'resuming' | 'running' | 'lost';
}

export interface SubstrateTlsRule {
  readonly tlsPassthrough: {
    readonly hostnames: readonly [string];
    readonly ports: { readonly numbers: readonly [number] };
  };
}

/** A scoped client for one atespace and the selected v1.0.0 routing authority. */
export interface AgentSubstrateControl {
  readonly version: typeof agentSubstrateControlVersion;
  get(name: string): Promise<SubstrateActor | undefined>;
  /** Registers a suspended actor with its initial egress policy before any resume. */
  create(input: {
    readonly name: string;
    readonly lineage: string;
    readonly owner: string;
    readonly epoch: number;
    readonly template: string;
    readonly rules: readonly SubstrateTlsRule[];
    readonly policyDigest: string;
  }): Promise<SubstrateActor>;
  resume(actor: SubstrateActor): Promise<void>;
  /** Deletes only the UID and version that were observed. */
  delete(actor: SubstrateActor): Promise<void>;
  endpoint(actor: SubstrateActor, port: string): Promise<SealedEndpoint>;
}

export interface SubstrateProcessTemplateBinding {
  readonly template: ProcessTemplate;
  /** Immutable actor-template registration in the same atespace. */
  readonly registration: string;
}

export function substrateTlsEgress(hosts: readonly string[]): readonly SubstrateTlsRule[] {
  const authorities = new Set(hosts);
  if (authorities.size > 64) throw new ProcessActorRuntimeError('PROCESS_ACTOR_EGRESS_UNENFORCEABLE', 'Too many destinations.');
  return [...authorities].map(authority => {
    const match = /^([a-z0-9.-]+):([1-9][0-9]{0,4})$/u.exec(authority);
    const hostname = match?.[1];
    const port = Number(match?.[2]);
    if (!hostname || hostname.endsWith('.') || isIP(hostname) !== 0 || URL.parse(`https://${hostname}`)?.hostname !== hostname
      || hostname.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(label)) || port > 65_535) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_EGRESS_UNENFORCEABLE', 'Substrate requires exact DNS hostnames and ports.');
    }
    return { tlsPassthrough: { hostnames: [hostname], ports: { numbers: [port] } } };
  });
}

/** Binds fenced logical ownership to the selected atespace's immutable process templates. */
export function createAgentSubstrateProcessActorRuntime(options: {
  readonly identity: string;
  readonly isolation: 'gvisor' | 'microvm';
  readonly control: AgentSubstrateControl;
  readonly templates: readonly SubstrateProcessTemplateBinding[];
}): ApplicationProcessActorRuntime {
  const { control, identity } = options;
  if (!identity || control.version !== agentSubstrateControlVersion) throw new Error('A pinned Substrate control binding is required.');
  const templates = new Map(options.templates.map(binding => [binding.template.name, binding]));
  if (!templates.size || templates.size !== options.templates.length) throw new Error('Substrate needs uniquely named registered templates.');
  const owned = new Map<string, ProcessHandle>();
  const locks = new Map<string, Promise<unknown>>();
  let closed = false;
  const lineageFor = (actor: ProcessActorIdentity) => digest([identity, actor.id, actor.key]);
  const nameFor = (actor: ProcessActorIdentity) => `a8s-${lineageFor(actor).slice(0, 40)}`;
  const ownerFor = (actor: ProcessActorIdentity) => digest([identity, actor.id, actor.key, actor.epoch, actor.fence]);

  function serialize<T>(name: string, run: () => Promise<T>): Promise<T> {
    const operation = (locks.get(name) ?? Promise.resolve()).then(run, run);
    locks.set(name, operation);
    const done = () => { if (locks.get(name) === operation) locks.delete(name); };
    void operation.then(done, done);
    return operation;
  }

  function assertOwner(actor: SubstrateActor, handle: ProcessHandle): void {
    if (handle.runtime !== identity || actor.epoch !== handle.actor.epoch || actor.owner !== ownerFor(handle.actor)) {
      throw new ProcessActorRuntimeError('PROCESS_ACTOR_HANDLE_STALE', 'The Substrate actor has another owner or epoch.');
    }
  }

  async function release(handle: ProcessHandle): Promise<void> {
    if (handle.runtime !== identity) throw new ProcessActorRuntimeError('PROCESS_ACTOR_HANDLE_STALE', 'The process handle belongs to another binding.');
    const name = nameFor(handle.actor);
    return serialize(name, async () => {
      const current = await control.get(name);
      if (current) {
        assertOwner(current, handle);
        await control.delete(current);
      }
      owned.delete(name);
    });
  }

  return {
    provider: identity,
    kind: 'agent-substrate',
    capabilities: { isolation: options.isolation, egressEnforced: true, snapshots: [], secretInjection: [] },
    async ensure(request: ProcessActorEnsureRequest) {
      validateProcessActorIdentity(request.actor);
      if (closed) throw new ProcessActorRuntimeError('PROCESS_ACTOR_CLOSED', 'The Substrate binding is closed.');
      const binding = templates.get(request.template.name);
      if (!binding || !isDeepStrictEqual(binding.template, request.template)) {
        throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'The process template has no exact Substrate registration.');
      }
      if (request.egress.kind !== 'allow') throw new ProcessActorRuntimeError('PROCESS_ACTOR_EGRESS_UNENFORCEABLE', 'A Substrate actor requires explicit egress.');
      if (request.secrets?.length) throw new ProcessActorRuntimeError('PROCESS_ACTOR_SECRET_UNSUPPORTED', 'This binding has no credential provider.');
      if (request.restore) throw new ProcessActorRuntimeError('PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED', 'This binding does not restore opaque process snapshots.');
      const authorities = [...new Set(request.egress.hosts)].sort();
      const rules = substrateTlsEgress(authorities);
      const policyDigest = digest([binding.registration, ...authorities]);
      const actor = { ...request.actor };
      const name = nameFor(actor);
      const lineage = lineageFor(actor);
      const owner = ownerFor(actor);
      return serialize(name, async () => {
        if (closed) throw new ProcessActorRuntimeError('PROCESS_ACTOR_CLOSED', 'The Substrate binding is closed.');
        const current = await control.get(name);
        if (current && current.lineage !== lineage) throw new ProcessActorRuntimeError('PROCESS_ACTOR_FENCE_CONFLICT', 'The Substrate actor has another owner.');
        if (current && current.epoch >= actor.epoch) {
          if (current.epoch !== actor.epoch || current.owner !== owner || current.phase !== 'running') {
            throw new ProcessActorRuntimeError('PROCESS_ACTOR_EPOCH_STALE', 'This Substrate actor requires an admitted newer epoch.');
          }
          if (current.policyDigest !== policyDigest) {
            throw new ProcessActorRuntimeError('PROCESS_ACTOR_FENCE_CONFLICT', 'The current Substrate epoch has a different template or egress policy.');
          }
        } else {
          if (current) await control.delete(current);
          const created = await control.create({ name, lineage, owner, epoch: actor.epoch, template: binding.registration, rules, policyDigest });
          if (created.name !== name || created.lineage !== lineage || created.owner !== owner || created.epoch !== actor.epoch
            || created.policyDigest !== policyDigest || created.phase !== 'suspended') {
            throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', 'The Substrate actor did not register with its egress fence.');
          }
          try {
            await control.resume(created);
            const ready = await control.get(name);
            if (ready?.uid !== created.uid || ready.owner !== owner || ready.phase !== 'running') {
              throw new ProcessActorRuntimeError('PROCESS_ACTOR_START_FAILED', 'The Substrate actor did not reach Running.');
            }
          } catch (error) {
            const failed = await control.get(name);
            if (failed?.uid === created.uid && failed.owner === owner) await control.delete(failed);
            throw error;
          }
        }
        const handle = { apiVersion: 'archimancy.processHandle/v1alpha1' as const, runtime: identity, actor,
          template: request.template.name, startedAt: new Date().toISOString() };
        owned.set(name, handle);
        return handle;
      });
    },
    async endpoint(handle, port) {
      if (!templates.get(handle.template)?.template.ports?.[port]) throw new ProcessActorRuntimeError('PROCESS_ACTOR_PORT_UNKNOWN', 'The Substrate template has no such port.');
      const name = nameFor(handle.actor);
      return serialize(name, async () => {
        const actor = await control.get(name);
        if (actor?.phase !== 'running') throw new ProcessActorRuntimeError('PROCESS_ACTOR_NOT_RUNNING', 'The Substrate actor is not running.');
        assertOwner(actor, handle);
        return control.endpoint(actor, port);
      });
    },
    async exec() { throw new ProcessActorRuntimeError('PROCESS_ACTOR_TEMPLATE_INVALID', 'Substrate Control does not expose process exec.'); },
    async suspend() { throw new ProcessActorRuntimeError('PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED', 'A snapshot policy has not been qualified for this binding.'); },
    async release(handle, disposition) {
      if (disposition !== 'destroy') throw new ProcessActorRuntimeError('PROCESS_ACTOR_SNAPSHOT_UNSUPPORTED', 'A snapshot policy has not been qualified for this binding.');
      await release(handle);
    },
    async observe(handle) {
      const current = await control.get(nameFor(handle.actor));
      if (!current || current.owner !== ownerFor(handle.actor)) return { phase: 'absent', epoch: current?.epoch ?? handle.actor.epoch };
      return { phase: current.phase === 'resuming' ? 'starting' : current.phase, epoch: current.epoch };
    },
    async close() {
      closed = true;
      await Promise.allSettled(locks.values());
      await Promise.all([...owned.values()].map(release));
    },
  };
}

function digest(parts: readonly (string | number)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

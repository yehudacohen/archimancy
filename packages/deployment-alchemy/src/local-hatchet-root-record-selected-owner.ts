import { bindLocalHatchetRootRecordOwner } from './local-hatchet-root-record-owner.js';
import { readApplicationLocalHatchetOperationalRootRecords } from './local-hatchet-physical-readiness.js';

type PhysicalInput = Parameters<typeof readApplicationLocalHatchetOperationalRootRecords>[0];
type Selection = Pick<PhysicalInput, 'contribution' | 'implementation' | 'allocation' | 'images' | 'networkClaimToken'
  | 'volumeClaimToken' | 'databaseContainerClaimToken' | 'containerClaimToken' | 'reopen'>;
interface Snapshot {
  readonly generation: number;
  readonly complete: boolean;
  readonly retained: PhysicalInput['retained'];
  readonly credential: PhysicalInput['credential'];
}
interface Input {
  readonly bindings: readonly Readonly<{ bindingId: string; selected: Selection }>[];
  readonly snapshot: (implementationId: string) => Snapshot | undefined;
  readonly isActive: () => boolean;
  readonly assertCurrent: () => Promise<void>;
  readonly signal: AbortSignal;
  readonly command?: PhysicalInput['command'];
}

/** @internal Source-only CP1 qualification seam, not selected by DEV/admission.
 * The existing native owner binds its exact handle and selected public inputs.
 * A read cannot cross an apply generation, retained identity or credential
 * change, including one occurring after SQL/pool retirement. No idle grant. */
export function bindSelectedLocalHatchetRootRecordOwner(handle: object, input: Input) {
  const bindings = new Map(input.bindings.map(value => [value.bindingId, structuredClone(value.selected)]));
  if (bindings.size !== input.bindings.length) throw new Error('LOCAL_HATCHET_ROOT_RECORD_BINDING_INVALID');
  const { snapshot, isActive, assertCurrent, signal, command } = input;
  return bindLocalHatchetRootRecordOwner(handle, async (request, cancellation) => {
    const selected = bindings.get(request.bindingId);
    if (!selected) throw new Error('LOCAL_HATCHET_ROOT_RECORD_BINDING_UNAVAILABLE');
    const implementationId = selected.implementation.id, observed = snapshot(implementationId);
    if (!observed) throw new Error('LOCAL_HATCHET_ROOT_RECORD_BINDING_UNAVAILABLE');
    const generation = observed.generation, retained = observed.retained, credential = observed.credential;
    const authorityLost = AbortSignal.any([signal, cancellation]);
    const check = () => {
      authorityLost.throwIfAborted();
      if (!isActive()) throw new Error('LOCAL_APPLICATION_RUNTIME_RETIRED');
      const current = snapshot(implementationId);
      if (!Number.isSafeInteger(generation) || generation < 1 || !current?.complete || current.generation !== generation
        || current.retained !== retained || current.credential !== credential) throw new Error('LOCAL_HATCHET_ROOT_RECORD_GENERATION_CHANGED');
    };
    const current = async () => { check(); await assertCurrent(); check(); };
    await current();
    const read = async (runIds: readonly string[]) => {
      await current();
      const observation = await readApplicationLocalHatchetOperationalRootRecords({ ...selected, retained, credential,
        assertCurrent: current, authorityLost, ...(command ? { command } : {}) }, runIds);
      await current(); return observation;
    };
    if (request.scope !== 'candidate-root-records') {
      const observation = await readApplicationLocalHatchetOperationalRootRecords({ ...selected, retained, credential,
        assertCurrent: current, authorityLost, ...(command ? { command } : {}) }, request.runIds);
      await current(); return observation;
    }
    // One accepted owner operation, no concurrent pool fanout/queue. The SAME
    // captured generation/retained/credential identity fences every batch and
    // the aggregate. Each physical read retires its own pool before continuing.
    // These separate SQL snapshots do not establish complete history or idle.
    const entries: Awaited<ReturnType<typeof read>>['entries'][number][] = [];
    for (let offset=0; offset<request.runIds.length; offset+=128) {
      const observation = await read(request.runIds.slice(offset,offset+128));
      entries.push(...observation.entries);
    }
    await current();
    return Object.freeze({ kind:'root-record-observation' as const, sourceConsistency:'operational-root-records-only' as const,
      entries:Object.freeze(entries) });
  });
}

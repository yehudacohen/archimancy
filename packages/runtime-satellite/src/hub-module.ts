// typecast-file-boundary: framework models are declared once here over the fixed hub schema; operation handlers read their own participants by name.
import { event, module, type } from '@archimancy/archimancy';
import type { EventDefinition } from '@archimancy/archimancy/dsl';
import {
  satelliteEnrollments,
  satelliteHubSchema,
  satelliteInstalls,
  satelliteQuarantineDecisions,
  satelliteQuarantinedEvents,
  satelliteRelayReceipts,
  satelliteRevocations,
} from './hub-schema.js';

/** Emitted when a reviewer voids a quarantined event, so domain code can react (design 3.6.2). */
export const SatelliteRelayVoided = event('archimancy.satellite-relay-voided.v1', {
  payload: type({ install: 'string', envelopeId: 'string', contract: 'string', contractVersion: 'string' }),
});

/** The relay operation's declared refusals (design 3.6.2). */
export const satelliteRelayRefusals = ['relay_event_not_granted', 'relay_payload_too_large', 'relay_payload_invalid'] as const;
export type SatelliteRelayRefusal = (typeof satelliteRelayRefusals)[number];
/** Operation rejection codes are kebab-case; the wire keeps the design's snake-case refusal codes. */
const rejectionOf = (refusal: string) => refusal.replaceAll('_', '-');

/**
 * Raised inside `relay` when the event's id is already in the quarantine
 * lane. It rolls back with no receipt; the route answers by digest.
 */
export class SatelliteRelayAlreadyQuarantined extends Error {
  readonly code = 'SATELLITE_RELAY_ALREADY_QUARANTINED';
  constructor(readonly id: string) {
    super(`SATELLITE_RELAY_ALREADY_QUARANTINED: ${id} is already in the quarantine lane.`);
    this.name = 'SatelliteRelayAlreadyQuarantined';
  }
}

/**
 * Raised inside `relay` when the install is no longer active: a revocation
 * landed after admission. No receipt; the route answers `retry` and the next
 * batch takes the quarantine lane.
 */
export class SatelliteRelayInstallInactive extends Error {
  readonly code = 'SATELLITE_RELAY_INSTALL_INACTIVE';
  constructor(readonly install: string) {
    super(`SATELLITE_RELAY_INSTALL_INACTIVE: install ${install} is not active.`);
    this.name = 'SatelliteRelayInstallInactive';
  }
}

/** Raised by `decide-quarantined` when nothing is quarantined under the id. No decision is recorded. */
export class SatelliteQuarantinedEventMissing extends Error {
  readonly code = 'SATELLITE_QUARANTINED_EVENT_MISSING';
  constructor(readonly id: string) {
    super(`SATELLITE_QUARANTINED_EVENT_MISSING: no quarantined event ${id}.`);
    this.name = 'SatelliteQuarantinedEventMissing';
  }
}

/** The framework models the generated relay and decision operations are declared on. */
export interface SatelliteHubModels {
  readonly SatelliteInstall: ReturnType<typeof declareModels>['SatelliteInstall'];
  readonly SatelliteRelayReceipt: ReturnType<typeof declareModels>['SatelliteRelayReceipt'];
  readonly SatelliteQuarantinedEvent: ReturnType<typeof declareModels>['SatelliteQuarantinedEvent'];
  readonly SatelliteQuarantineDecision: ReturnType<typeof declareModels>['SatelliteQuarantineDecision'];
}

/**
 * Declares `relay` and `decide-quarantined` on the framework models. The hub
 * build generates it, because each operation emits every relayable contract
 * through its own identifier, as every operation must.
 */
export type SatelliteHubGeneratedOperations<TRelay, TDecide> = (models: SatelliteHubModels) => { readonly relay: TRelay; readonly decideQuarantined: TDecide };

export const satelliteRelayRecordId = (install: string, envelopeId: string) => `${install}:${envelopeId}`;

interface ParticipantReader {
  get(ref: { readonly id: string }, options?: { readonly forEdit?: boolean }): Promise<{ readonly spec: Record<string, unknown> } | undefined>;
  delete(ref: { readonly id: string }): Promise<void>;
}

interface OperationContext {
  target(key: string): Promise<{ readonly value?: Record<string, unknown>; update(patch: object): void }>;
  reject(code: string): never;
  emit(event: EventDefinition<object>, payload: object, options?: { readonly partitionKey?: string }): void;
  readonly models: Readonly<Record<string, ParticipantReader>>;
}

function participant(context: OperationContext, name: string): ParticipantReader {
  const reader = context.models[name];
  if (!reader) throw new Error(`SATELLITE_HUB_PARTICIPANT_MISSING: ${name} is not a participant of this operation.`);
  return reader;
}


/**
 * The hub side of satellites as one application module: the framework models
 * of design 3.6.2 and the operations that write them. The generated hub
 * releases module includes it once, with every live release's relayable
 * contracts.
 *
 * - `enroll` and `revoke` are the install's lifecycle: the device flow's
 *   approval enrolls through the install registry (`hub-installs.ts`).
 * - `relay` applies one event under the install row's lock: it refuses an id
 *   already in the quarantine lane, records a route refusal as a rejected
 *   receipt without the payload, refuses an inactive install with no receipt,
 *   and otherwise re-emits the payload on partition `<install>` under the
 *   admitted context, which is the install's.
 * - `decide-quarantined` accepts or voids a quarantined event once; the route
 *   calls it under the install's recorded context.
 */
/** Keyed by install, not tenant (see `hub-schema.ts`): global even on a row-level-secured hub database. */
function declareModels(application: Parameters<Parameters<typeof module>[2]>[0]) {
  return {
    SatelliteInstall: application.model(satelliteInstalls, { name: 'SatelliteInstall', access: 'global' }),
    SatelliteEnrollment: application.model(satelliteEnrollments, { name: 'SatelliteEnrollment', access: 'global' }),
    SatelliteRevocation: application.model(satelliteRevocations, { name: 'SatelliteRevocation', access: 'global' }),
    SatelliteRelayReceipt: application.model(satelliteRelayReceipts, { name: 'SatelliteRelayReceipt', access: 'global' }),
    SatelliteQuarantinedEvent: application.model(satelliteQuarantinedEvents, { name: 'SatelliteQuarantinedEvent', access: 'global' }),
    SatelliteQuarantineDecision: application.model(satelliteQuarantineDecisions, { name: 'SatelliteQuarantineDecision', access: 'global' }),
  };
}

export function satelliteHubModule<TRelay, TDecide>(operations: SatelliteHubGeneratedOperations<TRelay, TDecide>) {
  return module('archimancy-satellite-hub', { schema: satelliteHubSchema }, (application) => {
    const { SatelliteInstall, SatelliteEnrollment, SatelliteRevocation, SatelliteRelayReceipt, SatelliteQuarantinedEvent, SatelliteQuarantineDecision } = declareModels(application);

    const enroll = SatelliteInstall.operation('enroll', {
      input: type({
        install: 'string > 0', satellite: 'string > 0', release: 'string > 0', labels: 'object', timeZone: 'string > 0',
        operator: 'object', trustedContext: 'object', keyThumbprint: 'string > 0', key: 'object', approvedBy: 'string > 0', '+': 'reject',
      }),
      record: SatelliteEnrollment,
      rejections: ['install-exists'],
    }, async (request, context) => {
      const operation = context as unknown as OperationContext;
      const install = await operation.target(request.install);
      // An install id is enrolled once; its key never changes.
      if (install.value) operation.reject('install-exists');
      install.update({
        satellite: request.satellite, state: 'active', revokedAt: null, release: request.release, labels: request.labels,
        timeZone: request.timeZone, operator: request.operator, trustedContext: request.trustedContext,
        keyThumbprint: request.keyThumbprint, key: request.key, approvedBy: request.approvedBy,
      });
      return { outcome: 'enrolled' };
    });

    const revoke = SatelliteInstall.operation('revoke', {
      input: type({ install: 'string > 0', '+': 'reject' }),
      record: SatelliteRevocation,
    }, async (request, context) => {
      const operation = context as unknown as OperationContext & { readonly now: string };
      const install = await operation.target(request.install);
      if (!install.value) throw new Error(`SATELLITE_INSTALL_UNKNOWN: install ${request.install} is not enrolled.`);
      install.update({ state: 'revoked', revokedAt: operation.now });
      return { outcome: 'revoked' };
    });

    const { relay, decideQuarantined } = operations({ SatelliteInstall, SatelliteRelayReceipt, SatelliteQuarantinedEvent, SatelliteQuarantineDecision });

    return {
      SatelliteInstall, SatelliteEnrollment, SatelliteRevocation, SatelliteRelayReceipt, SatelliteQuarantinedEvent, SatelliteQuarantineDecision,
      enroll, revoke, relay, decideQuarantined,
    };
  });
}


/** The generated `relay` operation's input. */
export const satelliteRelayInput = type({
  install: 'string > 0', envelopeId: 'string > 0', contract: 'string > 0', contractVersion: 'string > 0',
  payloadDigest: 'string > 0', 'payload?': 'object', 'refusal?': 'string', '+': 'reject',
});
/** The generated `relay` operation's declared rejections. */
export const satelliteRelayRejections = satelliteRelayRefusals.map(rejectionOf);

/** The generated `decide-quarantined` operation's input and rejections. */
export const satelliteDecisionInput = type({ install: 'string > 0', envelopeId: 'string > 0', decision: "'accept' | 'void'", '+': 'reject' });
export const satelliteDecisionRejections = ['quarantine-already-relayed'] as const;

/** Raised when a relayed contract has no case in the generated operation: the hub build is older than the event. */
export class SatelliteRelayContractUnknown extends Error {
  readonly code = 'SATELLITE_RELAY_CONTRACT_UNKNOWN';
  constructor(readonly contract: string) {
    super(`SATELLITE_RELAY_CONTRACT_UNKNOWN: ${contract} is not relayable on this hub.`);
    this.name = 'SatelliteRelayContractUnknown';
  }
}

type RelayRequest = typeof satelliteRelayInput.infer;

/**
 * Steps 1-4 of the generated `relay` handler (design 3.6.2): open the install
 * row (its lock), refuse an id already in the quarantine lane, turn a route
 * refusal into a rejected receipt, and refuse an inactive install with no
 * receipt. Returns what step 5 re-emits: the contract id, the payload and the
 * install's partition.
 */
export async function openSatelliteRelay(request: RelayRequest, context: unknown): Promise<{ readonly contract: string; readonly payload: object; readonly partitionKey: string }> {
  const operation = context as OperationContext;
  const install = await operation.target(request.install);
  const id = satelliteRelayRecordId(request.install, request.envelopeId);
  if (await participant(operation, 'SatelliteQuarantinedEvent').get({ id })
    || await participant(operation, 'SatelliteQuarantineDecision').get({ id })) {
    throw new SatelliteRelayAlreadyQuarantined(id);
  }
  if (request.refusal) operation.reject(rejectionOf(request.refusal));
  if (install.value?.state !== 'active') throw new SatelliteRelayInstallInactive(request.install);
  if (!request.payload) throw new Error('SATELLITE_RELAY_PAYLOAD_REQUIRED: an accepted event carries its payload.');
  return { contract: `${request.contract}.${request.contractVersion}`, payload: request.payload, partitionKey: request.install };
}

type DecisionRequest = typeof satelliteDecisionInput.infer;

/**
 * The generated `decide-quarantined` handler's guard: open the install row,
 * refuse an event already accepted through the normal lane (so it's never
 * emitted twice), read the quarantined row and delete it. The handler then
 * emits the stored payload (accept) or `SatelliteRelayVoided` (void).
 */
export async function openSatelliteDecision(request: DecisionRequest, context: unknown): Promise<{
  readonly contract: string; readonly payload: object; readonly partitionKey: string;
  readonly voided: { readonly install: string; readonly envelopeId: string; readonly contract: string; readonly contractVersion: string }; readonly record: { readonly outcome: 'accepted' | 'voided'; readonly payloadDigest: string };
}> {
  const operation = context as OperationContext;
  await operation.target(request.install);
  const id = satelliteRelayRecordId(request.install, request.envelopeId);
  if (await participant(operation, 'SatelliteRelayReceipt').get({ id })) operation.reject('quarantine-already-relayed');
  const quarantined = participant(operation, 'SatelliteQuarantinedEvent');
  const held = (await quarantined.get({ id }, { forEdit: true }))?.spec;
  if (!held) throw new SatelliteQuarantinedEventMissing(id);
  await quarantined.delete({ id });
  const contract = String(held.contract);
  const contractVersion = String(held.contractVersion);
  return {
    contract: `${contract}.${contractVersion}`, payload: held.payload as object, partitionKey: request.install,
    voided: { install: request.install, envelopeId: request.envelopeId, contract, contractVersion },
    record: { outcome: request.decision === 'accept' ? 'accepted' : 'voided', payloadDigest: String(held.payloadDigest) },
  };
}

export type SatelliteHubModule = ReturnType<typeof satelliteHubModule>;

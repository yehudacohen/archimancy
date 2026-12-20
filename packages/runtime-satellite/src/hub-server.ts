// typecast-file-boundary: request bodies are parsed from JSON and shape-checked with ArkType before use; selection catalogs are framework metadata.
import { type ApplicationSatelliteMe, type ApplicationSatelliteRelease, applicationGraphFor, applicationSatelliteSourceOf, bindApplicationSatelliteEnrollments, DurableCommandRejectedError } from '@archimancy/archimancy';
import type { EventDefinition } from '@archimancy/archimancy/dsl';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { getApplicationOperationContract } from '@archimancy/client';
import { type ApplicationAdmittedPrincipal, ApplicationQueryBudgetExceededError, applicationQueryBudgetExceededResponse, type JsonValue } from '@archimancy/core';
import { type } from '@archimancy/archimancy';
import {
  type SatelliteDelivery,
  SatelliteDeliveryError,
  SatelliteDeliveryStore,
  type SatelliteHubMirror,
  type SatelliteHubSubscription,
  type SatelliteSubscriptionVariant,
} from './hub-delivery.js';
import { SatelliteQuarantinedEventMissing, satelliteRelayRecordId } from './hub-module.js';
import {
  parseSatelliteRelayBatch,
  relaySatelliteBatch,
  type SatelliteHubInstall,
  satelliteHubInstall,
  type SatelliteHubPrincipalAdmitter,
  SatelliteRelayRequestError,
} from './hub-relay.js';
import { satelliteHubFrameworkActor } from './hub-installs.js';
import type { SatelliteEnrollments } from './install-enrollment.js';
import type { SatelliteInstallAdmission, VerifyInstallRequest } from './install-request.js';
import { satelliteNextNonceHeader } from './install-signature.js';
import { executeModelOperation, isModelOperationInputConflict } from './kernel.js';
import type { SatelliteRelayResponse } from './tether.js';

export {
  openSatelliteDecision, openSatelliteRelay, satelliteDecisionInput, satelliteDecisionRejections, type SatelliteHubModels, satelliteHubModule,
  SatelliteRelayContractUnknown, satelliteRelayInput, satelliteRelayRejections, SatelliteRelayVoided,
} from './hub-module.js';
export { satelliteHubSchema } from './hub-schema.js';
export type { SatelliteDelivery, SatelliteHubMirror, SatelliteHubSubscription, SatellitePulledEvent, SatelliteSubscriptionVariant } from './hub-delivery.js';
export type { SatelliteHubInstall, SatelliteHubPrincipalAdmitter } from './hub-relay.js';
export {
  createSatelliteHubInstallRegistry, SatelliteInstallExists, satelliteHubFrameworkActor, satelliteHubGrantFor, satelliteHubScopeKeys,
  type SatelliteHubInstallRegistryOptions, satelliteReleaseGrant,
} from './hub-installs.js';
export {
  createPostgresOAuthDeviceAuthorizationStore,
  satelliteDeviceAuthorizationPostgresSchemaStatements,
} from './hub-device-store.js';
export {
  createSatelliteHubWorker,
  type SatelliteHubWorker,
  type SatelliteHubWorkerOptions,
} from './hub-worker.js';
export { importSatellitePrivateKey } from './install-certificate.js';

/** The value the generated hub releases module exports as `satelliteHub`. */
export interface SatelliteHubOperations {
  readonly enroll: object;
  readonly revoke: object;
  readonly relay: object;
  readonly decideQuarantined: object;
}

/** A hub event selection as `forSatellites(...)` declared it. */
interface SatelliteSelection {
  readonly catalog?: {
    readonly sources: readonly {
      readonly name: string;
      readonly version: string;
    }[];
  };
}

export interface SatelliteHubServerOptions {
  /** The hub's database: the same one its models and catalog streams use. */
  readonly sql: ApplicationPostgresSql;
  /** The hub application (`application.composition` is read). */
  readonly application: { readonly composition: object };
  /** The generated `satelliteHub` export. */
  readonly hub: SatelliteHubOperations;
  /** The generated `satelliteReleases` export: every live release. */
  readonly releases: readonly ApplicationSatelliteRelease[];
  /** The hub members module, for the selections satellites pull. */
  readonly members: Readonly<Record<string, unknown>>;
  /** The contracts satellites may relay (the hub module's `relayable`). */
  readonly relayable: readonly EventDefinition<object>[];
  /** Pulled predicates per subscription id and release (G13); absent means no predicate. */
  readonly predicates?: Readonly<Record<string, Readonly<Record<string, NonNullable<SatelliteSubscriptionVariant['predicate']>>>>>;
  /** Optional stream read authorization hooks per subscription id, evaluated with a derived principal holding the operator's role (G13). */
  readonly authorizeStreamRead?: Readonly<Record<string, NonNullable<SatelliteHubSubscription['authorize']>>>;
  /** The install admission (design 3.6.1): `createSatelliteInstallVerifier`, or the test verifier in unit tests. */
  readonly verifyInstallRequest: VerifyInstallRequest;
  /**
   * The hub's enrollments (`createSatelliteEnrollments` over
   * `createSatelliteHubInstallRegistry`). With them the server serves the
   * device-flow, nonce and renewal routes, and every admitted response
   * carries the install's next nonce.
   */
  readonly enrollments?: SatelliteEnrollments;
  /** Admits the framework actors, as the hub's operation authority admits any principal. */
  readonly admitPrincipal: SatelliteHubPrincipalAdmitter;
  /**
   * Runs the hub's query members a satellite calls: the generated hub worker's in-process query gateway. Without it
   * a call to a query member is refused with `satellite_hub_query_unsupported`.
   */
  readonly queries?: SatelliteHubQueryRunner;
  /** The hub's context digest secret: envelope ids of relayed events are the hub's own. */
  readonly digestSecret: string;
  readonly basePath?: string;
  readonly now?: () => Date;
  readonly maxBodyBytes?: number;
  readonly maxPayloadBytes?: number;
  readonly quarantineCap?: number;
  readonly batchLeaseMs?: number;
  readonly shedding?: () => boolean;
  /** Per subscription id: lease length, retry policy and the expiry cap. */
  readonly subscriptionPolicy?: Readonly<Record<string, Pick<SatelliteHubSubscription, 'leaseMs' | 'retry' | 'maxExpiries'>>>;
}

export interface SatelliteHubServer {
  /** Serves the satellite routes; any other path answers `undefined`, so the hub's own routes keep its identity provider. */
  fetch(request: Request): Promise<Response | undefined>;
  /** Revokes an install for a hub subject; its requests reach only the quarantine lane from then on. */
  revoke(install: string, actor: SatelliteHubActor): Promise<void>;
  /** Reviews a quarantined event. The caller has checked the reviewer's hub role (decision 11). A second decision replays the first. */
  decideQuarantined(request: { readonly install: string; readonly envelopeId: string; readonly decision: 'accept' | 'void' }, reviewer: SatelliteHubActor): Promise<'accepted' | 'voided' | 'duplicate'>;
  /** Deletes settled delivery rows every live install's cursor has passed. */
  pruneDeliveries(): Promise<number>;
  readonly subscriptions: readonly SatelliteHubSubscription[];
  readonly mirrors: readonly SatelliteHubMirror[];
  /** Unbinds `application.satellite(name).enrollments`. */
  close(): void;
}

/**
 * Runs one snapshot of a hub query member for an install: the caller is the install's admitted principal, with its
 * generated release role, and the install's trusted context. The query's own authorization, schemas and budgets
 * apply; its typed refusals (`ApplicationQueryAuthorizationError`, `ApplicationQueryBudgetExceededError`, a
 * `SCHEMA_INVALID` input) answer the call.
 */
export interface SatelliteHubQueryRunner {
  snapshot(member: string, caller: { readonly principal: ApplicationAdmittedPrincipal; readonly trustedContext: Readonly<Record<string, JsonValue>> }, input: unknown): Promise<unknown>;
}

/** The hub subject a framework route acts for: receipts attribute to it, and it grants nothing. */
export interface SatelliteHubActor {
  readonly id: string;
}

const deviceSchema = type({ key: { kty: "'OKP'", crv: "'Ed25519'", x: 'string > 0', '+': 'reject' }, '+': 'reject' });
const tokenSchema = type({ deviceCode: 'string > 0', '+': 'reject' });
const renewSchema = type({ 'release?': 'string > 0', '+': 'reject' });
const callSchema = type({ member: 'string > 0', input: 'object', 'principal?': { id: 'string > 0' }, '+': 'reject' });
const pullSchema = type({ subscription: 'string > 0', 'max?': 'number.integer > 0', '+': 'reject' });
const mirrorSchema = type({ mirror: 'string > 0', 'max?': 'number.integer > 0', '+': 'reject' });
const settleSchema = type({
  subscription: 'string > 0',
  results: type({ deliveryId: 'string > 0', epoch: 'number.integer > 0', outcome: "'acknowledged' | 'failed' | 'heartbeat'", 'error?': 'string', '+': 'reject' }).array().atMostLength(100),
  '+': 'reject',
});

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

function failure(status: number, error: string, message?: string): Response {
  return json(status, { error, ...(message ? { message } : {}) });
}

/**
 * Reads a request body up to `maxBytes`, stopping (and cancelling the
 * stream) as soon as it passes the cap, whatever `content-length` claimed.
 * `undefined` means too large.
 */
export async function readSatelliteRequestBody(request: Request, maxBytes: number): Promise<Uint8Array | undefined> {
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/**
 * Wraps one compiled `where(...)` predicate in the generated hub module (G13).
 * The satellite's source type-checked it against the hub source's event type;
 * this is its JavaScript, run after scope, and only a `true` result delivers.
 */
// biome-ignore lint/suspicious/noExplicitAny: the predicate's types were checked in the satellite source; the hub copy is compiled JavaScript.
export function satelliteHubPredicate(predicate: (event: any, scope: { readonly me: ApplicationSatelliteMe }) => unknown): NonNullable<SatelliteSubscriptionVariant['predicate']> {
  return (event, scope) => predicate(event, scope) === true;
}

/**
 * Builds one satellite subscription per pulled id from the live releases and
 * the hub's selections. A pull's authority is the hub's `forSatellites(...)`
 * exposure, the release's grant (checked against the install's claims) and
 * scope at the source; a catalog source's own stream refuses every direct
 * principal read, so it isn't consulted.
 */
export function satelliteHubSubscriptions(options: Pick<SatelliteHubServerOptions, 'releases' | 'members' | 'predicates' | 'authorizeStreamRead' | 'subscriptionPolicy'>): readonly SatelliteHubSubscription[] {
  const byId = new Map<string, { satellite: string; variants: Record<string, SatelliteSubscriptionVariant>; scopeKeys: Record<string, { workspace?: string; site?: string }>; scope: SatelliteHubSubscription['scope'] }>();
  for (const release of options.releases) {
    for (const entry of release.grant) {
      if (entry.use !== 'pull') continue;
      const selection = options.members[entry.member] as SatelliteSelection | undefined;
      const source = selection ? applicationSatelliteSourceOf(selection as object) : undefined;
      const sources = selection?.catalog?.sources ?? [];
      if (!selection || !source || sources.length === 0) {
        throw new Error(`SATELLITE_SOURCE_UNDECLARED: hub member ${entry.member} pulled by ${release.satellite}@${release.release} isn't a selection declared forSatellites.`);
      }
      const contracts = sources.map(item => ({ name: item.name, version: item.version }));
      for (const id of entry.target as readonly string[]) {
        const current = byId.get(id) ?? { satellite: release.satellite, variants: {}, scopeKeys: {}, scope: { kind: source.scope, ...(source.fields ? { fields: source.fields } : {}) } };
        const predicate = options.predicates?.[id]?.[release.release];
        current.variants[release.release] = Object.freeze({ contracts, ...(predicate ? { predicate } : {}) });
        current.scopeKeys[release.release] = { ...(release.scope.workspace ? { workspace: release.scope.workspace } : {}), ...(release.scope.site ? { site: release.scope.site } : {}) };
        byId.set(id, current);
      }
    }
  }
  return [...byId].map(([id, entry]) => Object.freeze({
    id, satellite: entry.satellite, variants: Object.freeze(entry.variants), scope: entry.scope, scopeKeys: Object.freeze(entry.scopeKeys),
    ...(options.authorizeStreamRead?.[id] ? { authorize: options.authorizeStreamRead[id] } : {}),
    ...options.subscriptionPolicy?.[id],
  }));
}

/** Builds one hub mirror definition per mirrored `forSatellites` source across live releases (design 3.4, G14). */
export function satelliteHubMirrors(options: Pick<SatelliteHubServerOptions, 'releases' | 'members' | 'authorizeStreamRead'>): readonly SatelliteHubMirror[] {
  const byId = new Map<string, { satellite: string; variants: Record<string, Pick<SatelliteSubscriptionVariant, 'contracts'>>; scopeKeys: Record<string, { workspace?: string; site?: string }>; scope: SatelliteHubMirror['scope'] }>();
  for (const release of options.releases) {
    for (const entry of release.grant) {
      if (entry.use !== 'mirror') continue;
      const selection = options.members[entry.member] as SatelliteSelection | undefined;
      const source = selection ? applicationSatelliteSourceOf(selection as object) : undefined;
      const sources = selection?.catalog?.sources ?? [];
      if (!selection || !source || sources.length === 0) {
        throw new Error(`SATELLITE_SOURCE_UNDECLARED: hub member ${entry.member} mirrored by ${release.satellite}@${release.release} isn't a selection declared forSatellites.`);
      }
      const contracts = sources.map(item => ({ name: item.name, version: item.version }));
      const id = String(entry.target);
      const current = byId.get(id) ?? { satellite: release.satellite, variants: {}, scopeKeys: {}, scope: { kind: source.scope, ...(source.fields ? { fields: source.fields } : {}) } };
      current.variants[release.release] = Object.freeze({ contracts });
      current.scopeKeys[release.release] = { ...(release.scope.workspace ? { workspace: release.scope.workspace } : {}), ...(release.scope.site ? { site: release.scope.site } : {}) };
      byId.set(id, current);
    }
  }
  return [...byId].map(([id, entry]) => Object.freeze({
    id, satellite: entry.satellite, variants: Object.freeze(entry.variants), scope: entry.scope, scopeKeys: Object.freeze(entry.scopeKeys),
    ...(options.authorizeStreamRead?.[id] ? { authorize: options.authorizeStreamRead[id] } : {}),
  }));
}

/**
 * The hub's satellite server (design 3.6.1–3.6.3): relay, call, pull and
 * acknowledge, under `POST <basePath>/<satellite>/<route>`, and with
 * enrollments the installer's `enrollments/device` and `enrollments/token`,
 * `nonces` and `renew`. Every signed request is admitted by
 * `verifyInstallRequest` alone; nothing the request body says sets the
 * install, its scope or its grant.
 */
export function createSatelliteHubServer(options: SatelliteHubServerOptions): SatelliteHubServer {
  const now = options.now ?? (() => new Date());
  const basePath = (options.basePath ?? '/satellites').replace(/\/+$/u, '');
  const maxBodyBytes = options.maxBodyBytes ?? 1_048_576;
  const relayable = new Map(options.relayable.map(contract => [`${contract.name}\0${contract.version}`, contract] as const));
  const subscriptions = satelliteHubSubscriptions(options);
  const subscriptionsById = new Map(subscriptions.map(subscription => [subscription.id, subscription]));
  const mirrors = satelliteHubMirrors(options);
  const mirrorsById = new Map(mirrors.map(mirror => [mirror.id, mirror]));
  const knownReleases = new Set(options.releases.map(release => `${release.satellite}@${release.release}`));
  const generatedRoles = new Map(options.releases.map(release => [`${release.satellite}@${release.release}`, release.generatedRole] as const));
  const deliveries = new SatelliteDeliveryStore(options.sql, now);
  const relayRoute = {
    sql: options.sql, composition: options.application.composition, relayOperation: options.hub.relay, relayable,
    digestSecret: options.digestSecret, admitPrincipal: options.admitPrincipal, now,
    maxPayloadBytes: options.maxPayloadBytes ?? 65_536, quarantineCap: options.quarantineCap ?? 1_000, batchLeaseMs: options.batchLeaseMs ?? 30_000,
    ...(options.shedding ? { shedding: options.shedding } : {}),
  };

  const frameworkActor = (id: string, role: string, causal: string, trustedContext: Readonly<Record<string, JsonValue>>) =>
    satelliteHubFrameworkActor(options.admitPrincipal, id, role, causal, trustedContext);
  const enrollments = options.enrollments;
  // `application.satellite(name).enrollments` in the hub's own routes reaches these enrollments.
  const applicationName = applicationGraphFor(options.application.composition)?.metadata.name;
  if (enrollments && !applicationName) throw new Error('The satellite hub server needs the hub application composition to bind its enrollments.');
  const unbindEnrollments = enrollments && applicationName
    ? bindApplicationSatelliteEnrollments(applicationName, {
      approve: (satellite, input) => enrollments.approve({ ...input, satellite }),
      deny: (satellite, input) => enrollments.deny({ ...input, satellite }),
    })
    : () => undefined;
  const signedRoutes = new Set(['relay', 'call', 'pull', 'acknowledge', 'mirror', ...(enrollments ? ['nonces', 'renew'] : [])]);

  const route = async (request: Request): Promise<Response | undefined> => {
    const url = new URL(request.url);
    if (!url.pathname.startsWith(`${basePath}/`)) return undefined;
    const [satellite, ...segments] = url.pathname.slice(basePath.length + 1).split('/');
    const name = segments.join('/');
    const enrollment = enrollments && (name === 'enrollments/device' || name === 'enrollments/token');
    if (!satellite || (!signedRoutes.has(name) && !enrollment)) return failure(404, 'satellite_route_unknown');
    if (request.method !== 'POST') return failure(405, 'method_not_allowed');
    const declared = Number(request.headers.get('content-length') ?? '0');
    if (declared > maxBodyBytes) return failure(413, 'request_body_too_large');
    const body = await readSatelliteRequestBody(request, maxBodyBytes);
    if (!body) return failure(413, 'request_body_too_large');
    let input: unknown;
    try {
      input = body.byteLength === 0 ? {} : JSON.parse(new TextDecoder().decode(body));
    } catch {
      return failure(400, 'invalid_json');
    }
    // The installer's device flow (RFC 8628): unauthenticated, bound to the installer's key.
    if (enrollment) {
      if (name === 'enrollments/device') {
        const device = deviceSchema(input);
        if (device instanceof type.errors) return failure(400, 'satellite_enrollment_invalid', device.summary);
        return json(200, await enrollments.requestDevice({ satellite, key: device.key }));
      }
      const token = tokenSchema(input);
      if (token instanceof type.errors) return failure(400, 'satellite_enrollment_invalid', token.summary);
      return json(200, await enrollments.poll({ deviceCode: token.deviceCode }));
    }
    const verified = await options.verifyInstallRequest({
      method: request.method, path: `${url.pathname}${url.search}`, headers: Object.fromEntries(request.headers), body,
    }, { nonce: name === 'nonces' ? 'absent' : 'required' });
    if (!verified.ok) return failure(verified.status, verified.code, verified.message);
    if (verified.satellite !== satellite) return failure(403, 'satellite_route_mismatch', `install ${verified.install} belongs to satellite ${verified.satellite}.`);
    const answer = await admitted(name, verified, input);
    // The install's next nonce rides on every admitted answer, so a steady satellite never calls the nonce route.
    if (enrollments && name !== 'nonces') {
      const [next] = await enrollments.issueNonces(verified, 1);
      if (next) answer.headers.set(satelliteNextNonceHeader, next.nonce);
    }
    return answer;
  };

  const admitted = async (name: string, verified: SatelliteInstallAdmission, input: unknown): Promise<Response> => {
    if (name === 'nonces' && enrollments) return json(200, { nonces: await enrollments.issueNonces(verified) });
    // Renewal takes an expired certificate in the quarantine lane; the install and its operator's role decide (B3).
    if (name === 'renew' && enrollments) {
      const renewal = renewSchema(input);
      if (renewal instanceof type.errors) return failure(400, 'satellite_renewal_invalid', renewal.summary);
      const renewed = await enrollments.renew(verified, renewal.release ? { release: renewal.release } : {});
      return renewed.ok ? json(200, { certificate: renewed.certificate }) : failure(403, `satellite_renewal_${renewed.reason}`);
    }
    const install = satelliteHubInstall(verified);
    if (name === 'relay') {
      const batch = parseSatelliteRelayBatch(input);
      const response: SatelliteRelayResponse = await relaySatelliteBatch(relayRoute, install, batch);
      return json(200, response);
    }
    // Pulls and acknowledgements: active installs on a release the hub still serves.
    if (install.lane !== 'active') return failure(403, 'satellite_install_revoked');
    if (!knownReleases.has(`${install.satellite}@${install.release}`)) {
      return failure(409, 'satellite_release_unsupported', `this hub doesn't serve release ${install.release} of ${install.satellite}; update the install.`);
    }
    if (name === 'call') return call(install, input);
    if (name === 'pull') {
      const pull = pullSchema(input);
      if (pull instanceof type.errors) return failure(400, 'satellite_pull_invalid', pull.summary);
      const subscription = granted(install, pull.subscription);
      const result = await deliveries.pull(subscription, install, pull.max ?? 100);
      return json(200, { deliveries: result.deliveries satisfies readonly SatelliteDelivery[], ...(result.gap ? { gap: result.gap } : {}) });
    }
    if (name === 'mirror') {
      const mirrorReq = mirrorSchema(input);
      if (mirrorReq instanceof type.errors) return failure(400, 'satellite_mirror_invalid', mirrorReq.summary);
      const mirrorDef = grantedMirror(install, mirrorReq.mirror);
      const result = await deliveries.mirror(mirrorDef, install, mirrorReq.max ?? 100);
      return json(200, { events: result.events, cursor: result.cursor, ...(result.gap ? { gap: result.gap } : {}) });
    }
    const settle = settleSchema(input);
    if (settle instanceof type.errors) return failure(400, 'satellite_acknowledge_invalid', settle.summary);
    const subscription = granted(install, settle.subscription);
    const results = [];
    for (const item of settle.results) {
      results.push({ deliveryId: item.deliveryId, result: await deliveries.settle(subscription, install, item.deliveryId, item.epoch, item.outcome, item.error) });
    }
    return json(200, { results });
  };

  /**
   * `context.hub.Member(input)` (design 3.2.1): one hub member, run as the install under its certificate's trusted
   * context, with the release's generated role. The grant names the members it may call. A model operation is
   * keyed by its record identity (`input.id`), so a resent call replays its receipt, and a declared rejection
   * answers as an outcome. A query member runs one snapshot through the hub's query runner: a read replays nothing.
   */
  const call = async (install: SatelliteHubInstall, input: unknown): Promise<Response> => {
    const request = callSchema(input);
    if (request instanceof type.errors) return failure(400, 'satellite_call_invalid', request.summary);
    if (!install.grant.call.includes(request.member)) return failure(403, 'satellite_call_not_granted', `install ${install.id} may not call ${request.member}.`);
    const handle = options.members[request.member];
    const contract = handle ? getApplicationOperationContract(handle) : undefined;
    if (!handle || !contract) return failure(404, 'satellite_call_member_unknown', `the hub has no member ${request.member}.`);
    const query = contract.transport === 'query';
    if (query && !options.queries) return failure(422, 'satellite_hub_query_unsupported', `${request.member} is a query, and this hub serves no queries to satellites.`);
    if (!query && contract.transport !== 'command') return failure(422, 'satellite_call_member_unsupported', `${request.member} is a ${contract.transport}; a satellite calls hub model operations and queries.`);
    const id = Reflect.get(request.input, 'id');
    if (!query && (typeof id !== 'string' || !id.trim())) return failure(400, 'satellite_call_invalid', `a call to ${request.member} needs its record identity (input.id).`);
    const role = generatedRoles.get(`${install.satellite}@${install.release}`);
    if (!role) return failure(403, 'satellite_call_not_granted', `release ${install.release} of ${install.satellite} calls nothing on this hub.`);
    const principal = await options.admitPrincipal({
      id: `satellite-install:${install.id}`, kind: 'service', roles: [role],
      authenticationMethod: 'archimancy-satellite-install', attributes: { install: install.id },
      causalPrincipalId: request.principal ? `local:${install.id}:${request.principal.id}` : `satellite-install:${install.id}`,
    }, install.trustedContext);
    try {
      if (query && options.queries) {
        return json(200, { result: await options.queries.snapshot(request.member, { principal, trustedContext: install.trustedContext }, request.input) ?? null });
      }
      const result = await executeModelOperation(options.sql, {
        composition: options.application.composition, operation: handle, input: request.input, principal,
        deliveryId: `call:${install.id}:${request.member}:${String(id)}`, trustedContext: install.trustedContext, digestSecret: options.digestSecret,
      });
      const output = result && typeof result === 'object' ? Reflect.get(result, 'output') : undefined;
      return json(200, { result: output ?? result ?? null });
    } catch (error) {
      const code = error instanceof Error ? Reflect.get(error, 'code') : undefined;
      if (code === 'SCHEMA_INVALID') return failure(400, 'satellite_call_invalid', error instanceof Error ? error.message : undefined);
      if (code === 'ARCHIMANCY_QUERY_FORBIDDEN') return failure(403, 'satellite_call_forbidden', `${request.member} refused install ${install.id}.`);
      if (error instanceof ApplicationQueryBudgetExceededError) {
        const refused = applicationQueryBudgetExceededResponse(error);
        return new Response(JSON.stringify(refused.body), { status: refused.status, headers: { ...refused.headers, 'content-type': 'application/json', 'cache-control': 'no-store' } });
      }
      if (isModelOperationInputConflict(error)) return failure(409, 'satellite_call_conflict', `${request.member} ${String(id)} was already called with a different input.`);
      throw error;
    }
  };

  const granted = (install: SatelliteHubInstall, id: string): SatelliteHubSubscription => {
    const subscription = subscriptionsById.get(id);
    if (!subscription || subscription.satellite !== install.satellite || !install.grant.pull.includes(id)) {
      throw new SatelliteDeliveryError(403, 'satellite_subscription_not_granted', `install ${install.id} may not pull ${id}.`);
    }
    return subscription;
  };

  const grantedMirror = (install: SatelliteHubInstall, id: string): SatelliteHubMirror => {
    const mirror = mirrorsById.get(id);
    if (!mirror || mirror.satellite !== install.satellite || !(install.grant.mirror ?? []).includes(id)) {
      throw new SatelliteDeliveryError(403, 'satellite_mirror_not_granted', `install ${install.id} may not mirror ${id}.`);
    }
    return mirror;
  };

  const server: SatelliteHubServer = {
    subscriptions,
    mirrors,
    close: unbindEnrollments,
    async fetch(request: Request) {
      try {
        return await route(request);
      } catch (error) {
        if (error instanceof SatelliteRelayRequestError || error instanceof SatelliteDeliveryError) return failure(error.status, error.code, error.message);
        throw error;
      }
    },
    async revoke(install: string, actor: SatelliteHubActor) {
      const trustedContext = Object.freeze({ install });
      await executeModelOperation(options.sql, {
        composition: options.application.composition, operation: options.hub.revoke,
        input: { id: `revocation:${install}`, install },
        principal: await frameworkActor('satellite-revocation', 'satellite-revocation', actor.id, trustedContext),
        deliveryId: `revocation:${install}`, trustedContext, digestSecret: options.digestSecret,
      });
    },
    async decideQuarantined(request, reviewer) {
      const id = satelliteRelayRecordId(request.install, request.envelopeId);
      const [held] = await options.sql.unsafe(`SELECT trusted_context FROM archimancy_satellite_quarantined_events WHERE id = $1
        UNION ALL SELECT i.trusted_context FROM archimancy_satellite_installs i WHERE i.id = $2 LIMIT 1`, [id, request.install]);
      if (!held) throw new SatelliteQuarantinedEventMissing(id);
      // Accepting re-emits under the install's recorded context, not the reviewer's (G12).
      const recorded = (typeof held.trusted_context === 'string' ? JSON.parse(held.trusted_context) : held.trusted_context) as Record<string, JsonValue>;
      try {
        await executeModelOperation(options.sql, {
          composition: options.application.composition, operation: options.hub.decideQuarantined,
          input: { id, install: request.install, envelopeId: request.envelopeId, decision: request.decision },
          principal: await frameworkActor(`satellite-review:${request.install}`, 'satellite-review', reviewer.id, recorded),
          deliveryId: id, trustedContext: recorded, digestSecret: options.digestSecret,
        });
      } catch (error) {
        if (error instanceof DurableCommandRejectedError) return 'duplicate';
        // A second, different decision answers with the first.
        if (!isModelOperationInputConflict(error)) throw error;
      }
      // A refused decision completes with a rejected receipt (the event already has a receipt): it's a duplicate.
      const [decided] = await options.sql.unsafe('SELECT outcome FROM archimancy_satellite_quarantine_decisions WHERE id = $1', [id]);
      if (decided?.outcome === 'rejected') return 'duplicate';
      return decided?.outcome === 'voided' ? 'voided' : 'accepted';
    },
    pruneDeliveries: async () => {
      let pruned = 0;
      for (const subscription of subscriptions) pruned += await deliveries.prune(subscription);
      return pruned;
    },
  };
  return Object.freeze(server);
}

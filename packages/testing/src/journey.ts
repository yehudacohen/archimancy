// typecast-file-boundary: Journey decoding validates callback outputs, evidence, and versioned result records before restoring generic application types.

import { JourneyOperationLifetime, type JourneyOperationDeadline, type JourneyOperationStage } from './journey-execution-lifetime.js';

import type {
  ApplicationCommandClient,
  ApplicationCommandHandle,
  ApplicationCommandIdentity,
  ApplicationCommandState,
  ApplicationQueryClient,
} from '@archimancy/client';
import {
  applicationCommandIdentity,
  applicationCommandIdentityVersion,
  isApplicationCommandClient,
  isApplicationCommandHandle,
  isApplicationQueryClient,
} from '@archimancy/client';
import type {
  ApplicationIdentityReference,
  JsonObject,
} from '@archimancy/core';

export const journeyDefinitionVersion = 'archimancy.journeyDefinition/v1alpha1' as const;
export const journeyResultVersion = 'archimancy.journeyResult/v1alpha1' as const;
/**
 * A versioned capability, rather than a provider-specific HTTP detail.  A
 * journey must explicitly ask for it so the runner can block before it creates
 * a fixture or begins a provider run.
 */
export const journeyIdentityPublicHttpTransportRequirement = 'JourneyIdentityPublicHttpTransport.v1' as const;
export const journeyIdentityPublicHttpTransportVersion = 'archimancy.journeyIdentityPublicHttpTransport/v1alpha1' as const;

export type JourneyMode = 'local' | 'deployed' | 'browser';
export type JourneyRequirement =
  | 'identity-fixtures'
  | 'application-events'
  | 'application-commands'
  | 'application-queries'
  | 'provider-lifecycle'
  | 'provider-lifecycle-phased'
  | 'authority-explanations'
  | 'application-plan'
  | 'browser'
  | 'browser-native-select'
  | 'browser-application-actions'
  | typeof journeyIdentityPublicHttpTransportRequirement;

export interface JourneyDependencyReference {
  readonly kind: 'model' | 'operation' | 'event' | 'job' | 'workflow' | 'provider' | 'page' | 'broad';
  readonly id: string;
  readonly reason: string;
}

export interface JourneyDefinitionOptions {
  readonly modes?: readonly JourneyMode[];
  readonly requirements?: readonly JourneyRequirement[];
  /** Explicit only when closure discovery cannot prove a dynamic dependency. */
  readonly dependencies?: readonly JourneyDependencyReference[];
  /** Application-owned data or capability fixtures that the execution adapter must admit before the handler runs. */
  readonly fixtures?: readonly JourneyApplicationFixtureRequirement[];
  readonly timeoutMs?: number;
}

export interface JourneyDefinition {
  readonly apiVersion: typeof journeyDefinitionVersion;
  readonly kind: 'Journey';
  readonly id: string;
  readonly options: Readonly<Required<Pick<JourneyDefinitionOptions, 'modes' | 'requirements' | 'dependencies' | 'fixtures'>> & Pick<JourneyDefinitionOptions, 'timeoutMs'>>;
  readonly handler: JourneyHandler;
}

export type JourneyHandler = (context: JourneyContext) => Promise<void> | void;

export type JourneyRoleReference = string | { readonly id: string };

export interface JourneyIdentityFixtureRequest {
  readonly roles?: readonly JourneyRoleReference[];
  readonly traits?: JsonObject;
  readonly label?: string;
}

export interface JourneyIdentityFixture {
  readonly id: string;
  readonly runId: string;
  readonly identity: ApplicationIdentityReference;
  readonly principalId: string;
}

/**
 * Public request metadata only. Authentication material is deliberately not
 * representable here: the fixture-bound client owns it and does not expose it
 * to journey code, diagnostics, or result evidence.
 */
export interface JourneyIdentityPublicHttpRequest {
  readonly path: string;
  readonly method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: JsonObject;
}

export interface JourneyIdentityPublicHttpResponse {
  readonly status: number;
  readonly body?: JsonObject;
}

/** An opaque, authenticated public client bound to exactly one run fixture. */
export interface JourneyIdentityPublicHttpClient {
  readonly apiVersion: typeof journeyIdentityPublicHttpTransportVersion;
  request(request: JourneyIdentityPublicHttpRequest): Promise<JourneyIdentityPublicHttpResponse>;
}

/**
 * Provider-side bridge for public HTTP only. It receives a fixture identity,
 * never an application host token, and can revoke that fixture independently
 * while leaving the run isolation lease intact.
 */
export interface JourneyIdentityPublicHttpTransport {
  clientForIdentity(
    identity: JourneyIdentityFixture,
    run: JourneyRunEnvironment,
    options: JourneyRunOptions,
    signal: AbortSignal,
  ): Promise<JourneyIdentityPublicHttpClient>;
  revokeIdentity(
    identity: JourneyIdentityFixture,
    run: JourneyRunEnvironment,
    options: JourneyRunOptions,
    signal: AbortSignal,
  ): Promise<void>;
}

export interface JourneyEventWaitOptions {
  readonly timeoutMs?: number;
  readonly description?: string;
}

export interface JourneyAuthorityExpectation {
  readonly operationId: string;
  readonly target: JsonObject;
}

export interface JourneyAuthorityDecision {
  readonly allowed: boolean;
  readonly explanation: string;
  readonly receipt?: string;
}

export interface JourneyOwnedResourceDescription {
  readonly id: string;
  readonly kind: string;
  readonly scope: string;
  readonly summary: string;
  readonly remediation?: string;
}

export interface JourneyCleanupContract<T> {
  readonly cleanup: (resource: T, context: JourneyCleanupContext) => Promise<void> | void;
  readonly verifyAbsent: (resource: T, context: JourneyCleanupContext) => Promise<boolean> | boolean;
  readonly dependsOn?: readonly unknown[];
  readonly timeoutMs?: number;
  readonly maximumAttempts?: number;
}

export interface JourneyCleanupContext {
  readonly runId: string;
  readonly leaseId: string;
  readonly signal: AbortSignal;
}

export interface JourneyIsolationLease {
  readonly id: string;
  readonly scope: string;
  readonly expiresAt: string;
  readonly orphanPolicy: 'retain-with-remediation' | 'fail';
}

/** Provider-neutral, application-authored fixture intent. Providers interpret only fixture kinds they own. */
export interface JourneyApplicationFixtureRequirement {
  readonly id: string;
  readonly kind: string;
  readonly version: string;
  /** Exact application/provider owner expected to admit this fixture. */
  readonly owner?: string;
  readonly parameters?: JsonObject;
}

export interface JourneyFixtureLeaseEvidence {
  readonly id: string;
  readonly scope: string;
  readonly expiresAt: string;
}

export type JourneyFixtureAdmission = JourneyFixtureAdmissionAccepted | JourneyFixtureAdmissionRejected;

export interface JourneyFixtureAdmissionAccepted {
  readonly status: 'admitted';
  readonly requirementId: string;
  readonly fixtureIdentity: string;
  readonly owner: string;
  readonly lease: JourneyFixtureLeaseEvidence;
  readonly evidence?: readonly JourneyEvidenceReference[];
}

export interface JourneyFixtureAdmissionRejected {
  readonly status: 'rejected';
  readonly requirementId: string;
  readonly owner: string;
  readonly reason: string;
}

export interface JourneyRunOptions {
  readonly application: string;
  readonly mode: JourneyMode;
  readonly runId: string;
  readonly fixtureSeed: string;
  readonly sourceRevision: string;
  readonly sourceDigest: string;
  readonly profile?: string;
  readonly deploymentId?: string;
  readonly planDigest?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface JourneyEvidenceReference {
  readonly kind: string;
  readonly reference: string;
  readonly digest?: string;
}

export interface JourneyRunEnvironment {
  readonly isolation: JourneyIsolationLease;
  readonly providerReceipts: readonly JourneyEvidenceReference[];
  readonly physicalResourceReceipts: readonly JourneyEvidenceReference[];
  readonly evidence: readonly JourneyEvidenceReference[];
}

/** Exact application/provider identity whose lifecycle must be supervised. */
export interface JourneyLifecycleResourceReference {
  readonly id: string;
  readonly kind: string;
  readonly scope: string;
}

export interface JourneyLifecycleAbsenceRequest extends JourneyLifecycleResourceReference {}

export interface JourneyLifecycleRequest {
  readonly provider: string;
  readonly processor: string;
  readonly resource: JourneyLifecycleResourceReference;
  readonly event: {
    readonly contract: string;
    readonly subjectId: string;
    readonly commandId: string;
    readonly idempotencyKey: string;
    readonly revision: number;
  };
  readonly delivery: {
    readonly stream: string;
    readonly consumer: string;
  };
  readonly absence: readonly JourneyLifecycleAbsenceRequest[];
}

/** Provider-produced, run-bound attestation; callers cannot construct authority from it. */
export interface JourneyLifecycleAttestation {
  readonly apiVersion: 'archimancy.lifecycleAttestation/v1alpha1';
  readonly runId: string;
  readonly isolationLeaseId: string;
  readonly provider: string;
  readonly processor: string;
  readonly resource: JourneyLifecycleResourceReference;
  readonly event: JourneyLifecycleRequest['event'];
  readonly delivery: JourneyLifecycleRequest['delivery'] & {
    readonly sequence: number;
    readonly cursor: string;
    readonly acknowledged: true;
  };
  readonly restart: {
    readonly stopped: true;
    readonly restarted: true;
    readonly beforeCursor: string;
    readonly afterCursor: string;
    readonly replayed: false;
    readonly duplicateCount: 0;
  };
  readonly absence: readonly (JourneyLifecycleAbsenceRequest & { readonly absent: true })[];
  readonly providerReceipts: readonly JourneyEvidenceReference[];
  readonly physicalResourceReceipts: readonly JourneyEvidenceReference[];
}

/** Delivery/recovery is attested while the provider-owned resources remain live. */
export type JourneyLifecycleDeliveryRequest = Omit<JourneyLifecycleRequest, 'absence'>;

export interface JourneyLifecycleDeliveryAttestation extends Omit<JourneyLifecycleAttestation, 'apiVersion' | 'absence'> {
  readonly apiVersion: 'archimancy.lifecyclePhase/v1alpha1';
  readonly phase: 'delivery';
}

/** Teardown is permitted only for the exact delivery proof returned by this run's context. */
export interface JourneyLifecycleTeardownRequest {
  readonly delivery: JourneyLifecycleDeliveryAttestation;
  readonly absence: readonly JourneyLifecycleAbsenceRequest[];
}

export interface JourneyLifecycleTeardownAttestation {
  readonly apiVersion: 'archimancy.lifecyclePhase/v1alpha1';
  readonly phase: 'teardown';
  readonly runId: string;
  readonly isolationLeaseId: string;
  readonly provider: string;
  readonly processor: string;
  readonly resource: JourneyLifecycleResourceReference;
  readonly event: JourneyLifecycleRequest['event'];
  readonly delivery: JourneyLifecycleDeliveryAttestation['delivery'];
  /** Successful ordinary generated application query between delivery and teardown. */
  readonly readbackQuery: string;
  readonly absence: readonly (JourneyLifecycleAbsenceRequest & { readonly absent: true })[];
  readonly providerReceipts: readonly JourneyEvidenceReference[];
  readonly physicalResourceReceipts: readonly JourneyEvidenceReference[];
}

export type JourneyLifecyclePhaseReceipt = JourneyLifecycleDeliveryAttestation | JourneyLifecycleTeardownAttestation;

export interface JourneyExecutionAdapter {
  readonly mode: JourneyMode;
  readonly boundary: 'public-admission';
  supports(requirement: JourneyRequirement): boolean;
  begin(definition: JourneyDefinition, options: JourneyRunOptions): Promise<JourneyRunEnvironment>;
  admitFixtures?(
    requirements: readonly JourneyApplicationFixtureRequirement[],
    run: JourneyRunEnvironment,
    options: JourneyRunOptions,
    signal: AbortSignal,
  ): Promise<readonly JourneyFixtureAdmission[]>;
  createIdentity?(
    request: JourneyIdentityFixtureRequest,
    run: JourneyRunEnvironment,
    options: JourneyRunOptions,
    signal: AbortSignal,
  ): Promise<JourneyIdentityFixture>;
  /** Optional until a journey declares JourneyIdentityPublicHttpTransport.v1. */
  readonly identityPublicHttp?: JourneyIdentityPublicHttpTransport;
  runAs<T>(
    identity: JourneyIdentityFixture,
    closure: () => Promise<T> | T,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<T>;
  waitForEvent?<TEvent>(
    selection: unknown,
    predicate: (event: TEvent) => boolean,
    options: JourneyEventWaitOptions,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<TEvent>;
  /** Supervises one provider-owned processor restart and attests exact scoped cleanup. */
  attestLifecycle?(
    request: JourneyLifecycleRequest,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<JourneyLifecycleAttestation>;
  attestLifecycleDelivery?(
    request: JourneyLifecycleDeliveryRequest,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<JourneyLifecycleDeliveryAttestation>;
  attestLifecycleTeardown?(
    request: JourneyLifecycleTeardownRequest,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<JourneyLifecycleTeardownAttestation>;
  checkAuthority?(
    identity: JourneyIdentityFixture,
    expectation: JourneyAuthorityExpectation,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<JourneyAuthorityDecision>;
  /** Submits through the generated application command client; adapters never mint authority or receipts. */
  submitCommand?<TInput, TOutput>(
    request: JourneyCommandRequest<TInput>,
    run: JourneyRunEnvironment,
    options: JourneyRunOptions,
    signal: AbortSignal,
  ): Promise<ApplicationCommandHandle<TOutput>>;
  /** Reconciles through the owning generated command client, including after rehydration. */
  reconcileCommand?<TOutput>(
    handle: ApplicationCommandHandle<TOutput>,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<ApplicationCommandState<TOutput>>;
  /** Reads authoritative application state through the generated query/client contract. */
  readApplicationState?<TInput, TValue>(
    query: string,
    input: TInput,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<TValue>;
  readApplicationPlan?(run: JourneyRunEnvironment, signal: AbortSignal): Promise<unknown>;
  browser?: JourneyBrowserAdapter;
  describeOwnedResource(resource: unknown, run: JourneyRunEnvironment): JourneyOwnedResourceDescription;
  verifyCleanupAuthority(
    resource: JourneyOwnedResourceDescription,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<boolean>;
  finish?(
    result: JourneyResultDraft,
    run: JourneyRunEnvironment,
    signal: AbortSignal,
  ): Promise<readonly JourneyEvidenceReference[]>;
}

export interface JourneyCommandRequest<TInput = unknown> {
  readonly command: string;
  readonly input: TInput;
  readonly commandId?: string;
  readonly idempotencyKey?: string;
  readonly expectedRevision?: string;
}

export type JourneyBrowserTarget =
  | { readonly by: 'role'; readonly role: string; readonly name?: string }
  | { readonly by: 'label' | 'text' | 'testId' | 'placeholder'; readonly value: string };

/** Provider-neutral browser surface used by source-owned product journeys. */
export interface JourneyBrowserAdapter {
  goto(path: string, run: JourneyRunEnvironment, signal: AbortSignal): Promise<void>;
  click(target: JourneyBrowserTarget, run: JourneyRunEnvironment, signal: AbortSignal): Promise<void>;
  fill(target: JourneyBrowserTarget, value: string, run: JourneyRunEnvironment, signal: AbortSignal): Promise<void>;
  select?(target: JourneyBrowserTarget, option: JourneyBrowserOption, run: JourneyRunEnvironment, signal: AbortSignal): Promise<JourneyBrowserSelectedOption>;
  /** Performs one visible mutation and returns only its JSON-safe client command identity. */
  action?(target: JourneyBrowserTarget, run: JourneyRunEnvironment, signal: AbortSignal): Promise<ApplicationCommandIdentity>;
  /** Resolves the original client-owned handle without submitting the action again. */
  rehydrateAction?<TOutput>(identity: ApplicationCommandIdentity, run: JourneyRunEnvironment, signal: AbortSignal): Promise<ApplicationCommandHandle<TOutput>>;
  visible(target: JourneyBrowserTarget, run: JourneyRunEnvironment, signal: AbortSignal): Promise<boolean>;
  text(target: JourneyBrowserTarget, run: JourneyRunEnvironment, signal: AbortSignal): Promise<string>;
  accessibility?(run: JourneyRunEnvironment, signal: AbortSignal): Promise<readonly JourneyBrowserAccessibilityFinding[]>;
}

export type JourneyBrowserOption =
  | { readonly by: 'value'; readonly value: string }
  | { readonly by: 'text'; readonly value: string };

export interface JourneyBrowserSelectedOption {
  readonly value: string;
  readonly text: string;
}

export interface JourneyBrowserAccessibilityFinding {
  readonly rule: string;
  readonly impact: 'minor' | 'moderate' | 'serious' | 'critical';
  readonly target: string;
  readonly summary: string;
}

export interface JourneyBrowserContext {
  goto(path: string): Promise<void>;
  click(target: JourneyBrowserTarget): Promise<void>;
  fill(target: JourneyBrowserTarget, value: string): Promise<void>;
  /** Selects a native option and verifies the adapter-observed selected value or visible text. */
  select(target: JourneyBrowserTarget, option: JourneyBrowserOption): Promise<JourneyBrowserSelectedOption>;
  /** Performs one visible application mutation and resolves its original public command handle. */
  action<TOutput = unknown>(target: JourneyBrowserTarget): Promise<ApplicationCommandHandle<TOutput>>;
  expectVisible(target: JourneyBrowserTarget, description?: string): Promise<void>;
  expectText(target: JourneyBrowserTarget, expected: string | RegExp, description?: string): Promise<void>;
  expectAccessible(options?: { readonly maximumImpact?: JourneyBrowserAccessibilityFinding['impact'] }): Promise<void>;
}

export interface JourneyAssertion<T> {
  toEqual(expected: T): Promise<void>;
  toMatch(expected: JourneyDeepPartial<T>): Promise<void>;
  toSatisfy(predicate: (value: T) => boolean, description?: string): Promise<void>;
  toReject(predicate?: (error: unknown) => boolean, description?: string): Promise<void>;
}

export type JourneyDeepPartial<T> = T extends readonly (infer U)[]
  ? readonly JourneyDeepPartial<U>[]
  : T extends object
    ? { readonly [K in keyof T]?: JourneyDeepPartial<T[K]> }
    : T;

export interface JourneyAuthorityAssertion {
  toAllow(): Promise<JourneyAuthorityDecision>;
  toDeny(): Promise<JourneyAuthorityDecision>;
}

export interface JourneyContext {
  readonly runId: string;
  readonly fixtureSeed: string;
  readonly mode: JourneyMode;
  /** Returns one exact admitted fixture after declared-ID, owner, and active-run lease checks. */
  fixture(requirementId: string, owner: string): JourneyFixtureAdmissionAccepted;
  identity(request?: JourneyIdentityFixtureRequest): Promise<JourneyIdentityFixture>;
  /** Returns a fixture-bound public HTTP client with no readable credential surface. */
  publicHttp(identity: JourneyIdentityFixture): Promise<JourneyIdentityPublicHttpClient>;
  /** Revokes only this fixture's public HTTP authority; the run lease remains valid. */
  revokeIdentity(identity: JourneyIdentityFixture): Promise<void>;
  as<T>(identity: JourneyIdentityFixture, closure: () => Promise<T> | T): Promise<T>;
  expect<T>(actual: Promise<T> | T): JourneyAssertion<T>;
  expectEvent<TEvent>(
    selection: unknown,
    predicate: (event: TEvent) => boolean,
    options?: JourneyEventWaitOptions,
  ): Promise<TEvent>;
  /** Supervises a provider-owned restart and validates the resulting attestation against this run. */
  attestLifecycle(request: JourneyLifecycleRequest): Promise<JourneyLifecycleAttestation>;
  /** Phase 1: exact live delivery acknowledgement, durable cursor, and restart without replay/duplicates. */
  attestLifecycleDelivery(request: JourneyLifecycleDeliveryRequest): Promise<JourneyLifecycleDeliveryAttestation>;
  /** Phase 2: after ordinary application readback, prove exact scoped physical teardown. */
  attestLifecycleTeardown(request: JourneyLifecycleTeardownRequest): Promise<JourneyLifecycleTeardownAttestation>;
  expectAuthority(identity: JourneyIdentityFixture, expectation: JourneyAuthorityExpectation): JourneyAuthorityAssertion;
  /** Submits one generated command through the adapter's public application client. */
  submitCommand<TInput, TOutput = unknown>(request: JourneyCommandRequest<TInput>): Promise<ApplicationCommandHandle<TOutput>>;
  /** Refreshes a generated command handle by its retained operation/idempotency identity. */
  reconcileCommand<TOutput>(handle: ApplicationCommandHandle<TOutput>): Promise<ApplicationCommandState<TOutput>>;
  /** Reads durable application state through the same generated query contract used by the application. */
  readApplicationState<TInput, TValue = unknown>(query: string, input: TInput): Promise<TValue>;
  expectPlan(predicate: (plan: unknown) => boolean, description?: string): Promise<void>;
  browser(): JourneyBrowserContext;
  /** Refreshes one previously submitted command handle by its retained identity without submitting again. */
  reconcileAction<TOutput>(handle: ApplicationCommandHandle<TOutput>): Promise<ApplicationCommandState<TOutput>>;
  step<T>(name: string, closure: () => Promise<T> | T): Promise<T>;
  owns<T>(resource: T, contract: JourneyCleanupContract<T>): T;
}

export interface JourneyStepResult {
  readonly id: string;
  readonly name: string;
  readonly status: 'passed' | 'failed';
  readonly startedAt: string;
  readonly completedAt: string;
}

export interface JourneyAssertionResult {
  readonly id: string;
  readonly kind: 'result' | 'event' | 'authority' | 'plan';
  readonly description: string;
  readonly status: 'passed' | 'failed' | 'blocked';
}

export interface JourneyCleanupResult {
  readonly resource: JourneyOwnedResourceDescription;
  readonly status: 'removed' | 'alreadyAbsent' | 'failed' | 'blocked';
  readonly attempts: number;
  readonly diagnostic?: string;
}

export interface JourneyDiagnostic {
  readonly code:
    | 'JOURNEY_FIXTURE_UNAVAILABLE'
    | 'JOURNEY_AUTHORITY_SETUP_FAILED'
    | 'JOURNEY_DEPENDENCY_UNRESOLVED'
    | 'JOURNEY_ASSERTION_TIMEOUT'
    | 'JOURNEY_ASSERTION_FAILED'
    | 'JOURNEY_ADAPTER_FAILED'
    | 'JOURNEY_CLEANUP_INCOMPLETE'
    | 'JOURNEY_PROVIDER_INCOMPATIBLE'
    | 'JOURNEY_EVIDENCE_REDACTION_FAILED';
  readonly message: string;
  readonly source?: string;
}

/** A process-local JavaScript settlement observation, NEVER resource absence,
 * lease release or adapter-internal/background-work custody. */
export interface JourneyExecutionObservation {
  readonly state: 'pending' | 'joined';
  readonly pendingOperations: number;
}

export interface JourneyResultDraft {
  readonly apiVersion: typeof journeyResultVersion;
  readonly journeyId: string;
  readonly runId: string;
  readonly mode: JourneyMode;
  readonly fixtureSeed: string;
  readonly source: { readonly revision: string; readonly digest: string };
  readonly deployment?: { readonly id?: string; readonly profile?: string; readonly planDigest?: string };
  readonly dependencies: readonly JourneyDependencyReference[];
  readonly fixtures: readonly JourneyFixtureAdmission[];
  readonly actions: readonly JourneyActionResult[];
  readonly steps: readonly JourneyStepResult[];
  readonly assertions: readonly JourneyAssertionResult[];
  readonly lifecycleAttestations: readonly JourneyLifecycleAttestation[];
  /** Ordered, immutable phase receipts. Legacy monolithic attestations remain separate. */
  readonly lifecyclePhases: readonly JourneyLifecyclePhaseReceipt[];
  readonly cleanup: readonly JourneyCleanupResult[];
  readonly providerReceipts: readonly JourneyEvidenceReference[];
  readonly physicalResourceReceipts: readonly JourneyEvidenceReference[];
  readonly evidence: readonly JourneyEvidenceReference[];
  readonly diagnostics: readonly JourneyDiagnostic[];
  readonly status: 'passed' | 'failed' | 'blocked' | 'cleanupFailed';
  /** Additive v0.9 observation. A persisted/copy result cannot be used to join. */
  readonly execution?: JourneyExecutionObservation;
}

export interface JourneyCommandResult {
  readonly kind: 'application-command';
  readonly command: string;
  readonly commandId: string;
  /** @deprecated Use commandId. Retained for v0.9 result compatibility. */
  readonly actionId: string;
  readonly idempotencyKey: string;
  readonly durableResult: ApplicationCommandState['durableResult'];
  readonly reconciliation: NonNullable<ApplicationCommandState['reconciliation']>;
}

/** v0.9 serialized action record retained for compatibility. */
/** @deprecated Use JourneyCommandResult for canonical command identity. */
export interface JourneyActionResult {
  readonly kind: 'application-command';
  readonly command: string;
  readonly actionId: string;
  readonly idempotencyKey: string;
  readonly durableResult: ApplicationCommandState['durableResult'];
  readonly reconciliation: NonNullable<ApplicationCommandState['reconciliation']>;
}

export type JourneyResult = JourneyResultDraft;

const journeyCompletions = new WeakMap<JourneyResult, Promise<JourneyResult>>();
/** Join only the exact result issued by this process. Repeated calls observe the
 * SAME running completion; they never retry the journey or cleanup. This may
 * remain pending forever for noncooperative JavaScript. A joined failed cleanup
 * is still failed cleanup, not permission to release any provider/resource. */
export function joinJourney(result: JourneyResult): Promise<JourneyResult> {
  const completion = journeyCompletions.get(result);
  return completion ?? Promise.reject(new TypeError('Journey completion requires the exact process-issued result.'));
}

const issuedJourneyErrors = new WeakMap<object, JourneyDiagnostic>();
const withheldThrownValue = 'Journey operation failed; unsafe thrown diagnostic DATA was withheld.';

export class JourneyExecutionError extends Error {
  constructor(
    readonly code: JourneyDiagnostic['code'],
    message: string,
    readonly source?: string,
  ) {
    super(message);
    this.name = 'JourneyExecutionError';
    if (!isJourneyDiagnosticCode(code)) throw new TypeError('JourneyExecutionError requires a registered journey diagnostic code.');
    // Capture constructor DATA once; later accessors/proxies must not become
    // a second failure path while the runner is retaining owned cleanup.
    issuedJourneyErrors.set(this, Object.freeze({
      code,
      message: typeof message === 'string' ? message : withheldThrownValue,
      ...(typeof source === 'string' ? { source } : {}),
    }));
  }
}

export function journey(
  id: string,
  handler: JourneyHandler,
  options: JourneyDefinitionOptions = {},
): JourneyDefinition {
  validateJourneyId(id);
  if (typeof handler !== 'function') throw new TypeError(`Journey ${id} requires a handler.`);
  const modes = unique(options.modes ?? ['local', 'deployed']);
  const requirements = unique(options.requirements ?? []);
  if (requirements.includes(journeyIdentityPublicHttpTransportRequirement) && !requirements.includes('identity-fixtures')) {
    throw new TypeError(`Journey ${id} requires identity-fixtures when it declares ${journeyIdentityPublicHttpTransportRequirement}.`);
  }
  const dependencies = [...(options.dependencies ?? [])].map((dependency) => {
    requireText(dependency.id, 'journey dependency ID');
    requireText(dependency.reason, 'journey dependency reason');
    return Object.freeze({ ...dependency });
  });
  const fixtures = uniqueFixtureRequirements(
    [...(options.fixtures ?? [])].map((fixture) => normalizeFixtureRequirement(fixture)),
  );
  if (modes.length === 0) throw new TypeError(`Journey ${id} must support at least one execution mode.`);
  if (options.timeoutMs !== undefined) requirePositiveInteger(options.timeoutMs, `Journey ${id} timeoutMs`);
  return Object.freeze({
    apiVersion: journeyDefinitionVersion,
    kind: 'Journey',
    id,
    options: Object.freeze({
      modes: Object.freeze(modes),
      requirements: Object.freeze(requirements),
      dependencies: Object.freeze(dependencies),
      fixtures: Object.freeze(fixtures),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    }),
    handler,
  });
}

export function defineJourneyAdapter<T extends JourneyExecutionAdapter>(adapter: T): T {
  if (adapter.boundary !== 'public-admission') {
    throw new TypeError('Journey adapters must traverse the public admission boundary.');
  }
  return Object.freeze(adapter);
}

export type LocalJourneyAdapterOptions = Omit<JourneyExecutionAdapter, 'mode' | 'boundary'>;

/** Defines a local journey adapter while preserving the production admission boundary. */
export function localJourneyAdapter(options: LocalJourneyAdapterOptions): JourneyExecutionAdapter {
  return defineJourneyAdapter({
    ...options,
    mode: 'local',
    boundary: 'public-admission',
  });
}

export interface ApplicationClientJourneyAdapterOptions {
  readonly commandClient?: ApplicationCommandClient;
  readonly queryClient: ApplicationQueryClient;
}

/**
 * Binds the generated application clients to a maintained journey adapter.
 * The wrapped adapter remains responsible for admission, identity, isolation,
 * cleanup, and evidence; command/query semantics always cross the public
 * application-client boundary.
 */
export function applicationClientJourneyAdapter(
  adapter: JourneyExecutionAdapter,
  clients: ApplicationClientJourneyAdapterOptions,
): JourneyExecutionAdapter {
  if (adapter.boundary !== 'public-admission') {
    throw new TypeError('Application-client journey adapters require the public admission boundary.');
  }
  if ((clients.commandClient !== undefined && !isApplicationCommandClient(clients.commandClient)) || !isApplicationQueryClient(clients.queryClient)) {
    throw new TypeError('Application-client journey adapters require a generated ApplicationQueryClient and, when supplied, an ApplicationCommandClient.');
  }
  const commandClient = clients.commandClient;
  return defineJourneyAdapter({
    ...adapter,
    supports: (requirement) => adapter.supports(requirement),
    ...(commandClient === undefined ? {} : { submitCommand: <TInput, TOutput>(request: JourneyCommandRequest<TInput>, _run: JourneyRunEnvironment, _options: JourneyRunOptions, signal: AbortSignal): Promise<ApplicationCommandHandle<TOutput>> => commandClient.submit<TInput, TOutput>(
      request.command,
      request.input,
      {
        ...(request.commandId !== undefined ? { commandId: request.commandId } : {}),
        ...(request.idempotencyKey !== undefined ? { idempotencyKey: request.idempotencyKey } : {}),
        ...(request.expectedRevision !== undefined ? { expectedRevision: request.expectedRevision } : {}),
        ...(signal !== undefined ? { signal } : {}),
      },
    ),
    reconcileCommand: async <TOutput>(handle: ApplicationCommandHandle<TOutput>, _run: JourneyRunEnvironment, signal: AbortSignal): Promise<ApplicationCommandState<TOutput>> => {
      const identity = applicationCommandIdentity(handle);
      const ownedHandle = commandClient.rehydrate<TOutput>(identity);
      await ownedHandle.refresh();
      if (signal.aborted) throw signal.reason ?? new Error('Journey command reconciliation was aborted.');
      return ownedHandle.getSnapshot();
    } }),
    readApplicationState: async <TInput, TValue>(query: string, input: TInput, _run: JourneyRunEnvironment, signal: AbortSignal): Promise<TValue> => {
      const state = clients.queryClient.query<TInput, TValue>(query, input);
      await state.refresh();
      if (signal.aborted) throw signal.reason ?? new Error('Journey application query was aborted.');
      const snapshot = state.getSnapshot();
      if (snapshot.phase !== 'ready') throw snapshot.error ?? new Error(`Application query ${query} did not produce a ready snapshot.`);
      if (!('value' in snapshot)) throw new Error(`Application query ${query} reported ready without a value.`);
      return snapshot.value;
    },
  });
}

function browserTargetDescription(target: JourneyBrowserTarget): string {
  return target.by === 'role'
    ? `${target.role}${target.name ? ` named ${target.name}` : ''}`
    : `${target.by} ${target.value}`;
}

export async function runJourney(
  definition: JourneyDefinition,
  adapter: JourneyExecutionAdapter,
  requestedOptions: JourneyRunOptions,
): Promise<JourneyResult> {
  validateRunOptions(definition, adapter, requestedOptions);
  // Validate and capture safe identity DATA before any adapter effect. This
  // closed fallback must remain issuable even if a later projection is unsafe.
  const safeBase = resultDraft(definition, requestedOptions, undefined, {
    steps: [], assertions: [], fixtures: [], actions: [], lifecycleAttestations: [], lifecyclePhases: [],
    cleanup: [], diagnostics: [], evidence: [], status: 'failed',
  }, { state: 'pending', pendingOperations: 0 });
  assertPublicJourneyResult(safeBase);
  const timeoutMs = requestedOptions.timeoutMs ?? definition.options.timeoutMs ?? 30_000;
  const linked = linkedAbortController(requestedOptions.signal), controller = linked.controller;
  // Reuse the existing typed options.signal for setup cancellation too.
  const options: JourneyRunOptions = Object.freeze({ ...requestedOptions, signal: controller.signal });
  const diagnostics: JourneyDiagnostic[] = [], steps: JourneyStepResult[] = [], assertions: JourneyAssertionResult[] = [];
  const actions: JourneyActionResult[] = [], lifecycleAttestations: JourneyLifecycleAttestation[] = [], lifecyclePhases: JourneyLifecyclePhaseReceipt[] = [];
  let environment: JourneyRunEnvironment | undefined, environmentValidated = false;
  let fixtures: readonly JourneyFixtureAdmission[] = [], cleanup: readonly JourneyCleanupResult[] = [];
  let adapterEvidence: readonly JourneyEvidenceReference[] = [], context: JourneyContextRuntime | undefined;
  let handlerFailed = false, cleanupFailed = false, blocked = false, finishFailed = false, handlerStarted = false;
  let wake: () => void = () => {};
  const deadline = new Promise<void>(resolve => { wake = resolve; });
  const record = (error: unknown, cleanupError = false) => {
    const diagnostic = diagnosticFromError(error, definition.id);
    const value = cleanupError ? { ...diagnostic, code: 'JOURNEY_CLEANUP_INCOMPLETE' as const } : diagnostic;
    if (!diagnostics.some(row => row.code === value.code && row.message === value.message && row.source === value.source)) diagnostics.push(value);
  };
  const timedOut = (stage: JourneyOperationStage, failure: Error) => {
    if (stage === 'cleanup') cleanupFailed = true;
    else if (stage === 'finalization') finishFailed = true;
    else handlerFailed = true;
    record(failure, stage === 'cleanup');
    wake();
  };
  const lifetime = new JourneyOperationLifetime(timedOut);
  const failure = (description: string) => timeoutError(controller.signal.reason, description, timeoutMs);
  const applicationDeadline = (description: string): JourneyOperationDeadline => ({
    timeoutMs, failure: () => failure(description), abort: () => controller.abort(failure(description)),
  });
  const onAbort = () => timedOut('application', failure(`Journey ${definition.id}`));
  controller.signal.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => controller.abort(failure(`Journey ${definition.id}`)), timeoutMs);

  const snapshot = (state: JourneyExecutionObservation['state']): JourneyResult => {
    const redactionFailed = diagnostics.some(row => row.code === 'JOURNEY_EVIDENCE_REDACTION_FAILED');
    const status: JourneyResult['status'] = cleanupFailed || cleanup.some(row => row.status === 'failed' || row.status === 'blocked')
      ? 'cleanupFailed' : blocked ? 'blocked'
        : handlerFailed || finishFailed || redactionFailed || assertions.some(row => row.status === 'failed') ? 'failed' : 'passed';
    const execution = Object.freeze({ state, pendingOperations: lifetime.pendingOperations });
    try {
      const values = {
        steps: [...steps, ...(state === 'pending' ? context?.pendingStepObservations() ?? [] : [])], assertions, fixtures, actions,
        cleanup: state === 'pending' ? context?.cleanupObservations() ?? cleanup : cleanup,
        diagnostics, evidence: [...(environmentValidated ? environment?.evidence ?? [] : []), ...adapterEvidence],
        lifecycleAttestations: redactionFailed ? [] : lifecycleAttestations,
        lifecyclePhases: redactionFailed ? [] : lifecyclePhases, status,
      };
      const result = resultDraft(definition, options, environmentValidated ? environment : undefined, values, execution);
      assertPublicJourneyResult(result);
      return Object.freeze(result);
    } catch {
      // Never lose the nominal completion handle to unsafe late evidence, step
      // names, getters or actions. Drop EVERY dynamic projection, keep failure
      // sticky, and continue the same owning cleanup/finalization completion.
      handlerFailed = true;
      const failed: JourneyResult = { ...safeBase, execution, status: status === 'cleanupFailed' ? 'cleanupFailed' : 'failed', diagnostics: [{
        code: 'JOURNEY_EVIDENCE_REDACTION_FAILED', message: 'Journey evidence projection was withheld because it was not safe public DATA.',
        source: safeBase.journeyId,
      }, ...(status === 'cleanupFailed' ? [{ code: 'JOURNEY_CLEANUP_INCOMPLETE' as const,
        message: 'Owned fixture cleanup remains incomplete; withheld evidence is not resource absence.', source: safeBase.journeyId,
      }] : [])] };
      return Object.freeze(failed);
    }
  };
  const execute = async (): Promise<JourneyResult> => {
    try {
      const unsupported = definition.options.requirements.filter(requirement =>
        !adapter.supports(requirement)
        || (requirement === 'application-commands' && (!adapter.submitCommand || !adapter.readApplicationState))
        || (requirement === 'application-queries' && !adapter.readApplicationState)
        || (requirement === 'provider-lifecycle' && !adapter.attestLifecycle)
        || (requirement === 'provider-lifecycle-phased' && (!adapter.attestLifecycleDelivery || !adapter.attestLifecycleTeardown || !adapter.readApplicationState))
        || (requirement === 'browser-native-select' && !adapter.browser?.select)
        || (requirement === 'browser-application-actions' && (!adapter.browser?.action || !adapter.browser.rehydrateAction))
        || (requirement === journeyIdentityPublicHttpTransportRequirement
          && (!adapter.identityPublicHttp?.clientForIdentity || !adapter.identityPublicHttp.revokeIdentity)));
      if (unsupported.length) {
        blocked = true;
        diagnostics.push({ code: 'JOURNEY_PROVIDER_INCOMPATIBLE', source: definition.id,
          message: `Journey ${definition.id} requires unsupported ${unsupported.join(', ')} in ${options.mode} mode.` });
      } else {
        environment = await lifetime.dispatch('application', controller.signal, () => adapter.begin(definition, options), applicationDeadline(`Journey ${definition.id} setup`));
        validateEnvironment(environment, options); environmentValidated = true;
        const currentEnvironment = environment;
        fixtures = await lifetime.dispatch('application', controller.signal,
          () => admitJourneyFixtures(definition, adapter, currentEnvironment, options, controller.signal, timeoutMs), applicationDeadline(`Journey ${definition.id} fixture admission`));
        const rejected = fixtures.filter((fixture): fixture is JourneyFixtureAdmissionRejected => fixture.status === 'rejected');
        if (rejected.length) {
          blocked = true;
          diagnostics.push(...rejected.map(fixture => ({ code: 'JOURNEY_FIXTURE_UNAVAILABLE' as const,
            message: `Journey fixture ${fixture.requirementId} was rejected by ${fixture.owner}: ${fixture.reason}`, source: fixture.requirementId })));
        } else {
          context = new JourneyContextRuntime(definition, adapter, environment, options, controller.signal, fixtures,
            steps, assertions, actions, lifecycleAttestations, lifecyclePhases, lifetime);
          const issued = bindJourneyContext(context, lifetime, controller.signal, () => applicationDeadline(`Journey ${definition.id}`));
          handlerStarted = true;
          await issued.step('journey', () => definition.handler(issued));
        }
      }
    } catch (error) {
      if ((!handlerStarted && isBlockedJourneyError(error)) || isContextFixtureRefusal(error)) blocked = true; else handlerFailed = true;
      record(error);
    } finally {
      // No cleanup snapshot or parent-owner close may race original work.
      await lifetime.drainApplication();
      clearTimeout(timer); linked.dispose(); controller.signal.removeEventListener('abort', onAbort);
    }
    if (context) {
      if (context.hasPendingLifecycleDelivery()) {
        handlerFailed = true;
        diagnostics.push({ code: 'JOURNEY_CLEANUP_INCOMPLETE', message: `Journey ${definition.id} did not attest teardown after live provider delivery and ordinary application readback.`, source: definition.id });
      }
      try { cleanup = await context.cleanup(); }
      catch (error) { cleanupFailed = true; record(error, true); }
      if (cleanup.some(row => row.status === 'failed' || row.status === 'blocked')) {
        cleanupFailed = true;
        diagnostics.push({ code: 'JOURNEY_CLEANUP_INCOMPLETE', message: `Journey ${definition.id} left owned fixtures requiring remediation.`, source: definition.id });
      }
    }
    // Finalization gets its own cooperative signal AFTER real application drain.
    // Its timeout is a pending observation too, never an abandoned finish call.
    if (environmentValidated && environment && adapter.finish) {
      const finalization = new AbortController();
      const finish = adapter.finish, currentEnvironment = environment;
      try {
        adapterEvidence = await lifetime.dispatch('finalization', finalization.signal,
          () => finish.call(adapter, snapshot('pending'), currentEnvironment, finalization.signal),
          { timeoutMs, failure: () => timeoutError(finalization.signal.reason, `Journey ${definition.id} evidence finalization`, timeoutMs),
            abort: () => finalization.abort(new Error('Journey finalization deadline.')) });
      } catch (error) { finishFailed = true; record(error); }
    }
    await lifetime.finish();
    return snapshot('joined');
  };
  const completion = execute();
  // Observe completion even when the bounded snapshot wins or its caller leaves.
  void completion.catch(() => undefined);
  const result = await Promise.race([completion, deadline.then(() => snapshot('pending'))]);
  journeyCompletions.set(result, completion);
  void completion.then(final => { journeyCompletions.set(final, completion); }, () => undefined);
  return result;
}


/** Every escaped public callback enters the SAME owning operation set. Tracking
 * the full runtime method includes its post-await validation and bookkeeping. */
function bindJourneyContext(runtime: JourneyContextRuntime, lifetime: JourneyOperationLifetime,
  signal: AbortSignal, deadline: () => JourneyOperationDeadline): JourneyContext {
  const active = () => {
    lifetime.assertApplicationOpen();
    if (signal.aborted) throw deadline().failure();
  };
  const call = <T>(use: () => Promise<T> | T): Promise<T> => {
    try { return lifetime.dispatch('application', signal, use, deadline()); }
    catch (error) {
      const rejected = Promise.reject<T>(error); void rejected.catch(() => undefined); return rejected;
    }
  };
  const predicate = <T, V>(use: (value: T) => V) => (value: T): V => { active(); return use(value); };
  const context: JourneyContext = {
    get runId() { return runtime.runId; },
    get fixtureSeed() { return runtime.fixtureSeed; },
    get mode() { return runtime.mode; },
    fixture: (id, owner) => { active(); return runtime.fixture(id, owner); },
    identity: request => call(() => runtime.identity(request)),
    publicHttp: identity => call(async () => {
      const client = await runtime.publicHttp(identity);
      return Object.freeze({ apiVersion: client.apiVersion,
        request: (request: JourneyIdentityPublicHttpRequest) => call(() => client.request(request)) });
    }),
    revokeIdentity: identity => call(() => runtime.revokeIdentity(identity)),
    as: <T>(identity: JourneyIdentityFixture, use: () => Promise<T> | T) => call(() => runtime.as(identity, () => call(use))),
    expect: <T>(actual: Promise<T> | T): JourneyAssertion<T> => {
      const value = lifetime.observe(Promise.resolve(actual));
      const assertion = runtime.expect<T>(value);
      const bound: JourneyAssertion<T> = {
        toEqual: expected => call(() => assertion.toEqual(expected)),
        toMatch: expected => call(() => assertion.toMatch(expected)),
        toSatisfy: (test, description) => call(() => assertion.toSatisfy(predicate(test), description)),
        toReject: (test, description) => call(() => assertion.toReject(test === undefined ? undefined : predicate(test), description)),
      };
      return Object.freeze(bound);
    },
    expectEvent: <TEvent>(selection: unknown, test: (event: TEvent) => boolean, options?: JourneyEventWaitOptions) =>
      call(() => runtime.expectEvent(selection, predicate(test), options)),
    attestLifecycle: request => call(() => runtime.attestLifecycle(request)),
    attestLifecycleDelivery: request => call(() => runtime.attestLifecycleDelivery(request)),
    attestLifecycleTeardown: request => call(() => runtime.attestLifecycleTeardown(request)),
    expectAuthority: (identity, expectation) => {
      active(); const assertion = runtime.expectAuthority(identity, expectation);
      const bound: JourneyAuthorityAssertion = {
        toAllow: () => call(() => assertion.toAllow()), toDeny: () => call(() => assertion.toDeny()),
      };
      return Object.freeze(bound);
    },
    submitCommand: <TInput, TOutput = unknown>(request: JourneyCommandRequest<TInput>) => call(() => runtime.submitCommand<TInput, TOutput>(request)),
    reconcileCommand: <TOutput>(handle: ApplicationCommandHandle<TOutput>) => call(() => runtime.reconcileCommand(handle)),
    reconcileAction: <TOutput>(handle: ApplicationCommandHandle<TOutput>) => call(() => runtime.reconcileAction(handle)),
    readApplicationState: <TInput, TValue = unknown>(query: string, input: TInput) => call(() => runtime.readApplicationState<TInput, TValue>(query, input)),
    expectPlan: (test, description) => call(() => runtime.expectPlan(predicate(test), description)),
    browser: () => {
      active(); const browser = runtime.browser();
      const bound: JourneyBrowserContext = {
        goto: path => call(() => browser.goto(path)), click: target => call(() => browser.click(target)),
        fill: (target, value) => call(() => browser.fill(target, value)), select: (target, option) => call(() => browser.select(target, option)),
        action: <TOutput>(target: JourneyBrowserTarget) => call(() => browser.action<TOutput>(target)),
        expectVisible: (target, description) => call(() => browser.expectVisible(target, description)),
        expectText: (target, expected, description) => call(() => browser.expectText(target, expected, description)),
        expectAccessible: options => call(() => browser.expectAccessible(options)),
      };
      return Object.freeze(bound);
    },
    step: <T>(name: string, use: () => Promise<T> | T) => call(() => runtime.step(name, () => call(use))),
    owns: <T>(resource: T, contract: JourneyCleanupContract<T>): T => {
      // Already-running work may register its created resource during drain.
      // drainApplication seals synchronously before the cleanup snapshot.
      lifetime.assertApplicationOpen(); return runtime.owns(resource, contract);
    },
  };
  return Object.freeze(context);
}

interface OwnedFixture {
  readonly resource: unknown;
  readonly description: JourneyOwnedResourceDescription;
  readonly contract: JourneyCleanupContract<unknown>;
  readonly dependencies: readonly string[];
  readonly registration: number;
}

class JourneyContextRuntime implements JourneyContext {
  readonly #owned = new Map<string, OwnedFixture>();
  /**
   * Same-run claims are not admission. Only the sealed object issued by this
   * context after adapter fixture creation can cross an identity-bound API.
   */
  readonly #issuedIdentities = new WeakMap<JourneyIdentityFixture, JourneyIdentityFixture>();
  #pendingLifecycleDelivery: JourneyLifecycleDeliveryAttestation | undefined;
  #lifecycleReadbackQuery: string | undefined;
  #assertionIndex = 0;
  #stepIndex = 0;
  readonly #activeSteps = new Map<string, { readonly id: string; readonly name: string; readonly startedAt: string }>();
  readonly #cleanupResults: JourneyCleanupResult[] = [];
  #activeCleanup: { readonly resource: JourneyOwnedResourceDescription; readonly attempts: number } | undefined;

  constructor(
    readonly definition: JourneyDefinition,
    readonly adapter: JourneyExecutionAdapter,
    readonly environment: JourneyRunEnvironment,
    readonly options: JourneyRunOptions,
    readonly signal: AbortSignal,
    readonly fixtures: readonly JourneyFixtureAdmission[],
    readonly steps: JourneyStepResult[],
    readonly assertions: JourneyAssertionResult[],
    readonly actions: JourneyActionResult[],
    readonly lifecycleAttestations: JourneyLifecycleAttestation[],
    readonly lifecyclePhases: JourneyLifecyclePhaseReceipt[],
    readonly lifetime: JourneyOperationLifetime,
  ) {}

  get runId(): string { return this.options.runId; }
  get fixtureSeed(): string { return this.options.fixtureSeed; }
  get mode(): JourneyMode { return this.options.mode; }

  fixture(requirementId: string, owner: string): JourneyFixtureAdmissionAccepted {
    requireText(requirementId, 'journey fixture requirement ID');
    requireText(owner, 'journey fixture owner');
    const declared = this.definition.options.fixtures.some((requirement) => requirement.id === requirementId);
    const admission = this.fixtures.find((candidate) => candidate.requirementId === requirementId);
    if (!declared || !admission || admission.status !== 'admitted') {
      throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', `Journey fixture ${requirementId} is not an admitted declaration for this run.`, requirementId);
    }
    if (admission.owner !== owner) {
      throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', `Journey fixture ${requirementId} is owned by ${admission.owner}, not ${owner}.`, requirementId);
    }
    if (admission.lease.scope !== this.environment.isolation.scope || Date.parse(admission.lease.expiresAt) <= Date.now()) {
      throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', `Journey fixture ${requirementId} is outside the active run lease.`, requirementId);
    }
    return admission;
  }

  async identity(request: JourneyIdentityFixtureRequest = {}): Promise<JourneyIdentityFixture> {
    let adapterFixture: JourneyIdentityFixture;
    try {
      ensureRequirement(this.adapter, 'identity-fixtures');
      const createIdentity = requireAdapterMethod(this.adapter.createIdentity, 'identity-fixtures');
      adapterFixture = await createIdentity(normalizeIdentityRequest(request), this.environment, this.options, this.signal);
    } catch (error) {
      // The adapter cannot issue the identity this journey needs: the run is
      // blocked, as it is for a fixture refused before the handler started.
      markContextFixtureRefusal(error);
      throw error;
    }
    const fixture = sealJourneyIdentityFixture(
      adapterFixture,
      this.runId,
      this.definition.id,
    );
    this.#issuedIdentities.set(fixture, adapterFixture);
    return fixture;
  }

  async publicHttp(identity: JourneyIdentityFixture): Promise<JourneyIdentityPublicHttpClient> {
    const adapterIdentity = this.requireIssuedIdentity(identity);
    ensureRequirement(this.adapter, journeyIdentityPublicHttpTransportRequirement);
    const transport = this.adapter.identityPublicHttp;
    if (!transport?.clientForIdentity) {
      throw new JourneyExecutionError(
        'JOURNEY_PROVIDER_INCOMPATIBLE',
        `Journey adapter declares ${journeyIdentityPublicHttpTransportRequirement} support without implementing it.`,
        this.definition.id,
      );
    }
    const client = await transport.clientForIdentity(adapterIdentity, this.environment, this.options, this.signal);
    if (!client || client.apiVersion !== journeyIdentityPublicHttpTransportVersion || typeof client.request !== 'function') {
      throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Journey public HTTP transport returned an invalid fixture-bound client.', this.definition.id);
    }
    return Object.freeze({
      apiVersion: journeyIdentityPublicHttpTransportVersion,
      request: async (request: JourneyIdentityPublicHttpRequest): Promise<JourneyIdentityPublicHttpResponse> => {
        const publicRequest = normalizePublicHttpRequest(request);
        const response = await client.request(publicRequest);
        return freezePublicHttpResponse(response);
      },
    });
  }

  async revokeIdentity(identity: JourneyIdentityFixture): Promise<void> {
    const adapterIdentity = this.requireIssuedIdentity(identity);
    ensureRequirement(this.adapter, journeyIdentityPublicHttpTransportRequirement);
    const transport = this.adapter.identityPublicHttp;
    if (!transport?.revokeIdentity) {
      throw new JourneyExecutionError(
        'JOURNEY_PROVIDER_INCOMPATIBLE',
        `Journey adapter declares ${journeyIdentityPublicHttpTransportRequirement} support without implementing revocation.`,
        this.definition.id,
      );
    }
    await transport.revokeIdentity(adapterIdentity, this.environment, this.options, this.signal);
  }

  async as<T>(identity: JourneyIdentityFixture, closure: () => Promise<T> | T): Promise<T> {
    return this.adapter.runAs(this.requireIssuedIdentity(identity), closure, this.environment, this.signal);
  }

  private requireIssuedIdentity(identity: JourneyIdentityFixture): JourneyIdentityFixture {
    if (!identity || typeof identity !== 'object') {
      throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', 'Journey identity must be a context-issued fixture.', this.definition.id);
    }
    if (identity.runId !== this.runId) {
      throw new JourneyExecutionError('JOURNEY_AUTHORITY_SETUP_FAILED', `Identity ${identity.id} belongs to another journey run.`, this.definition.id);
    }
    const adapterIdentity = this.#issuedIdentities.get(identity);
    if (!adapterIdentity) {
      throw new JourneyExecutionError(
        'JOURNEY_FIXTURE_UNAVAILABLE',
        `Identity ${identity.id} is not the exact context-issued fixture for this journey run.`,
        this.definition.id,
      );
    }
    return adapterIdentity;
  }

  async submitCommand<TInput, TOutput = unknown>(request: JourneyCommandRequest<TInput>): Promise<ApplicationCommandHandle<TOutput>> {
    ensureRequirement(this.adapter, 'application-commands');
    requireText(request.command, 'journey command');
    const submitCommand = requireAdapterMethod(this.adapter.submitCommand, 'application-commands');
    const handle = await submitCommand<TInput, TOutput>(
      Object.freeze({ ...request }),
      this.environment,
      this.options,
      this.signal,
    );
    if (!isApplicationCommandHandle(handle)) {
      throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', `Journey command ${request.command} did not return a client-owned application command handle.`, this.definition.id);
    }
    const identity = applicationCommandIdentity(handle);
    if (identity.command !== request.command) {
      throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', `Journey command ${request.command} returned another command identity.`, this.definition.id);
    }
    return handle;
  }

  async readApplicationState<TInput, TValue = unknown>(query: string, input: TInput): Promise<TValue> {
    const requirement = this.adapter.supports('application-queries') ? 'application-queries' : 'application-commands';
    ensureRequirement(this.adapter, requirement);
    requireText(query, 'journey application query');
    const readApplicationState = requireAdapterMethod(this.adapter.readApplicationState, requirement);
    const value = await readApplicationState<TInput, TValue>(query, input, this.environment, this.signal);
    if (this.#pendingLifecycleDelivery) this.#lifecycleReadbackQuery = query;
    return value;
  }

  expect<T>(actual: Promise<T> | T): JourneyAssertion<T> {
    const value = Promise.resolve(actual);
    return {
      toEqual: (expected) => {
        let actual: unknown;
        return this.assertResult('equals expected value', async () => { actual = await value; return deepEqual(actual, expected); },
          () => `expected ${showObserved(expected)}, actual ${showObserved(actual)}`);
      },
      toMatch: (expected) => {
        let actual: unknown;
        return this.assertResult('matches expected shape', async () => { actual = await value; return deepMatch(actual, expected); },
          () => `expected shape ${showObserved(expected)}, actual ${showObserved(actual)}`);
      },
      toSatisfy: (predicate, description = 'satisfies predicate') => {
        let actual: T | undefined;
        return this.assertResult(description, async () => { actual = await value; return predicate(actual); }, () => `actual ${showObserved(actual)}`);
      },
      toReject: async (predicate, description = 'rejects as expected') => {
        await this.assertResult(description, async () => {
          try {
            await value;
            return false;
          } catch (error) {
            return predicate ? predicate(error) : true;
          }
        });
      },
    };
  }

  async expectEvent<TEvent>(
    selection: unknown,
    predicate: (event: TEvent) => boolean,
    options: JourneyEventWaitOptions = {},
  ): Promise<TEvent> {
    ensureRequirement(this.adapter, 'application-events');
    const id = this.nextAssertionId();
    const description = options.description ?? 'observes expected application event';
    try {
      const waitForEvent = requireAdapterMethod(this.adapter.waitForEvent, 'application-events');
      const event = await waitForEvent(selection, predicate, options, this.environment, this.signal);
      if (!predicate(event)) {
        this.assertions.push({ id, kind: 'event', description, status: 'failed' });
        throw this.assertionFailed(description, `the event ${showObserved(event)} did not satisfy the predicate`);
      }
      this.assertions.push({ id, kind: 'event', description, status: 'passed' });
      return event;
    } catch (error) {
      if (!this.assertions.some(entry => entry.id === id)) this.assertions.push({ id, kind: 'event', description, status: 'failed' });
      throw error;
    }
  }

  async attestLifecycle(request: JourneyLifecycleRequest): Promise<JourneyLifecycleAttestation> {
    ensureRequirement(this.adapter, 'provider-lifecycle');
    if (this.definition.options.requirements.includes('provider-lifecycle-phased') || this.#pendingLifecycleDelivery) {
      throw new JourneyExecutionError('JOURNEY_PROVIDER_INCOMPATIBLE', 'Monolithic lifecycle attestation cannot qualify a two-phase provider journey.', this.definition.id);
    }
    const attestLifecycle = requireAdapterMethod(this.adapter.attestLifecycle, 'provider-lifecycle');
    validateLifecycleRequest(request, this.environment, this.options);
    const attestation = await attestLifecycle(request, this.environment, this.signal);
    validateLifecycleAttestation(attestation, request, this.environment, this.options);
    this.lifecycleAttestations.push(deepFreezeLifecycleAttestation(attestation));
    return attestation;
  }

  hasPendingLifecycleDelivery(): boolean { return this.#pendingLifecycleDelivery !== undefined; }

  async attestLifecycleDelivery(request: JourneyLifecycleDeliveryRequest): Promise<JourneyLifecycleDeliveryAttestation> {
    ensureRequirement(this.adapter, 'provider-lifecycle-phased');
    if (this.#pendingLifecycleDelivery) {
      throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Lifecycle delivery cannot precede teardown of the prior delivery.', this.definition.id);
    }
    const attest = requireAdapterMethod(this.adapter.attestLifecycleDelivery, 'provider-lifecycle-phased');
    validateLifecycleDeliveryRequest(request, this.environment, this.options);
    const receipt = await attest(request, this.environment, this.signal);
    validateLifecycleDeliveryAttestation(receipt, request, this.environment, this.options);
    const frozen = deepFreezeLifecyclePhase(receipt) as JourneyLifecycleDeliveryAttestation;
    this.#pendingLifecycleDelivery = frozen;
    this.#lifecycleReadbackQuery = undefined;
    this.lifecyclePhases.push(frozen);
    return frozen;
  }

  async attestLifecycleTeardown(request: JourneyLifecycleTeardownRequest): Promise<JourneyLifecycleTeardownAttestation> {
    ensureRequirement(this.adapter, 'provider-lifecycle-phased');
    if (!this.#pendingLifecycleDelivery || request?.delivery !== this.#pendingLifecycleDelivery) {
      throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Lifecycle teardown requires the exact delivery proof from this run before provider teardown.', this.definition.id);
    }
    if (!this.#lifecycleReadbackQuery) {
      throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Lifecycle teardown requires successful ordinary application query readback after delivery.', this.definition.id);
    }
    validateLifecycleAbsence(request.absence, this.environment);
    const attest = requireAdapterMethod(this.adapter.attestLifecycleTeardown, 'provider-lifecycle-phased');
    const receipt = await attest(request, this.environment, this.signal);
    validateLifecycleTeardownAttestation(receipt, request, this.#lifecycleReadbackQuery, this.environment, this.options);
    const frozen = deepFreezeLifecyclePhase(receipt) as JourneyLifecycleTeardownAttestation;
    this.lifecyclePhases.push(frozen);
    this.#pendingLifecycleDelivery = undefined;
    this.#lifecycleReadbackQuery = undefined;
    return frozen;
  }

  expectAuthority(identity: JourneyIdentityFixture, expectation: JourneyAuthorityExpectation): JourneyAuthorityAssertion {
    const check = async (allowed: boolean): Promise<JourneyAuthorityDecision> => {
      ensureRequirement(this.adapter, 'authority-explanations');
      const id = this.nextAssertionId();
      const description = `${allowed ? 'allows' : 'denies'} ${expectation.operationId}`;
      const checkAuthority = requireAdapterMethod(this.adapter.checkAuthority, 'authority-explanations');
      const decision = await checkAuthority(identity, expectation, this.environment, this.signal);
      const status = decision.allowed === allowed ? 'passed' : 'failed';
      this.assertions.push({ id, kind: 'authority', description, status });
      if (status === 'failed') throw new JourneyExecutionError('JOURNEY_AUTHORITY_SETUP_FAILED', `Authority unexpectedly ${decision.allowed ? 'allowed' : 'denied'} ${expectation.operationId}.`, this.definition.id);
      return decision;
    };
    return { toAllow: () => check(true), toDeny: () => check(false) };
  }

  async expectPlan(predicate: (plan: unknown) => boolean, description = 'application plan satisfies expectation'): Promise<void> {
    ensureRequirement(this.adapter, 'application-plan');
    const id = this.nextAssertionId();
    const readApplicationPlan = requireAdapterMethod(this.adapter.readApplicationPlan, 'application-plan');
    const plan = await readApplicationPlan(this.environment, this.signal);
    const status = predicate(plan) ? 'passed' : 'failed';
    this.assertions.push({ id, kind: 'plan', description, status });
    if (status === 'failed') throw this.assertionFailed(description, `the application plan ${showObserved(plan)} did not satisfy the expectation`);
  }

  /** The assertion failure of the active step: its own code, the step, and what was expected or observed. */
  assertionFailed(description: string, detail?: string): JourneyExecutionError {
    const step = [...this.#activeSteps.values()].at(-1)?.name;
    return new JourneyExecutionError(
      'JOURNEY_ASSERTION_FAILED',
      `Journey assertion failed${step === undefined ? '' : ` in step "${step}"`}: ${description}${detail === undefined ? '' : `; ${detail}`}.`,
      this.definition.id,
    );
  }

  browser(): JourneyBrowserContext {
    ensureRequirement(this.adapter, 'browser');
    const browser = this.adapter.browser;
    if (!browser) {
      throw new JourneyExecutionError(
        'JOURNEY_PROVIDER_INCOMPATIBLE',
        `Journey ${this.definition.id} requires a browser adapter.`,
        this.definition.id,
      );
    }
    const assertion = async (description: string, predicate: () => Promise<boolean>) => {
      const id = this.nextAssertionId();
      try {
        const passed = await predicate();
        this.assertions.push({ id, kind: 'result', description, status: passed ? 'passed' : 'failed' });
        if (!passed) throw this.assertionFailed(description);
      } catch (error) {
        if (!this.assertions.some(entry => entry.id === id)) {
          this.assertions.push({ id, kind: 'result', description, status: 'failed' });
        }
        throw error;
      }
    };
    const context: JourneyBrowserContext = Object.freeze({
      goto: (path: string) => browser.goto(path, this.environment, this.signal),
      click: (target: JourneyBrowserTarget) => browser.click(target, this.environment, this.signal),
      fill: (target: JourneyBrowserTarget, value: string) => browser.fill(target, value, this.environment, this.signal),
      select: async (target: JourneyBrowserTarget, option: JourneyBrowserOption) => {
        if (!browser.select) {
          throw new JourneyExecutionError(
            'JOURNEY_PROVIDER_INCOMPATIBLE',
            `Browser adapter cannot select a native option for ${browserTargetDescription(target)}.`,
            this.definition.id,
          );
        }
        requireText(option.value, 'browser option selection');
        const selected = await browser.select(target, option, this.environment, this.signal);
        requireText(selected.value, 'selected browser option value');
        requireText(selected.text, 'selected browser option text');
        const matches = option.by === 'value'
          ? selected.value === option.value
          : selected.text === option.value;
        if (!matches) {
          throw new JourneyExecutionError(
            'JOURNEY_DEPENDENCY_UNRESOLVED',
            `Browser adapter selected value ${JSON.stringify(selected.value)} with text ${JSON.stringify(selected.text)} instead of requested ${option.by} ${JSON.stringify(option.value)}.`,
            this.definition.id,
          );
        }
        return Object.freeze({ ...selected });
      },
      action: async <TOutput>(target: JourneyBrowserTarget) => {
        if (!this.definition.options.requirements.includes('browser-application-actions')) {
          throw new JourneyExecutionError(
            'JOURNEY_PROVIDER_INCOMPATIBLE',
            `Journey ${this.definition.id} did not declare browser-application-actions.`,
            this.definition.id,
          );
        }
        ensureRequirement(this.adapter, 'browser-application-actions');
        if (!browser.action || !browser.rehydrateAction) {
          throw new JourneyExecutionError(
            'JOURNEY_PROVIDER_INCOMPATIBLE',
            `Browser adapter cannot resolve an application action for ${browserTargetDescription(target)}.`,
            this.definition.id,
          );
        }
        const identity = freezeApplicationCommandIdentity(await browser.action(target, this.environment, this.signal));
        this.lifetime.assertApplicationOpen();
        if (this.signal.aborted) throw timeoutError(this.signal.reason, 'Browser action rehydration', this.options.timeoutMs ?? this.definition.options.timeoutMs ?? 30_000);
        const handle = await browser.rehydrateAction<TOutput>(identity, this.environment, this.signal);
        if (!isApplicationCommandHandle(handle)) {
          throw new JourneyExecutionError(
            'JOURNEY_DEPENDENCY_UNRESOLVED',
            `Browser action ${identity.commandId} did not resolve a client-owned application command handle.`,
            this.definition.id,
          );
        }
        const resolved = applicationCommandIdentity(handle);
        if (!sameApplicationCommandIdentity(identity, resolved)) {
          throw new JourneyExecutionError(
            'JOURNEY_DEPENDENCY_UNRESOLVED',
            `Browser action ${identity.commandId} resolved another application command identity.`,
            this.definition.id,
          );
        }
        return handle;
      },
      expectVisible: (target: JourneyBrowserTarget, description = `browser target ${browserTargetDescription(target)} is visible`) =>
        assertion(description, () => browser.visible(target, this.environment, this.signal)),
      expectText: (target: JourneyBrowserTarget, expected: string | RegExp, description = `browser target ${browserTargetDescription(target)} has expected text`) =>
        assertion(description, async () => {
          const actual = await browser.text(target, this.environment, this.signal);
          return typeof expected === 'string' ? actual.includes(expected) : expected.test(actual);
        }),
      expectAccessible: async ({ maximumImpact = 'moderate' }: { readonly maximumImpact?: JourneyBrowserAccessibilityFinding['impact'] } = {}) => {
        if (!browser.accessibility) {
          throw new JourneyExecutionError('JOURNEY_PROVIDER_INCOMPATIBLE', 'Browser adapter does not provide accessibility evidence.', this.definition.id);
        }
        const impacts = ['minor', 'moderate', 'serious', 'critical'] as const;
        const maximum = impacts.indexOf(maximumImpact);
        await assertion(`browser has no accessibility findings above ${maximumImpact}`, async () =>
          (await browser.accessibility?.(this.environment, this.signal) ?? [])
            .every(finding => impacts.indexOf(finding.impact) <= maximum));
      },
    });
    return context;
  }

  async reconcileAction<TOutput>(handle: ApplicationCommandHandle<TOutput>): Promise<ApplicationCommandState<TOutput>> {
    return this.reconcileCommand(handle);
  }

  async reconcileCommand<TOutput>(handle: ApplicationCommandHandle<TOutput>): Promise<ApplicationCommandState<TOutput>> {
    if (!isApplicationCommandHandle(handle)) {
      throw new JourneyExecutionError(
        'JOURNEY_DEPENDENCY_UNRESOLVED',
        'Journey command reconciliation requires a client-owned application command handle.',
        this.definition.id,
      );
    }
    const identity = applicationCommandIdentity(handle);
    const actionId = identity.commandId;
    const idempotencyKey = identity.idempotencyKey;
    const state = this.adapter.reconcileCommand
      ? await this.adapter.reconcileCommand(handle, this.environment, this.signal)
      : await (async () => { await handle.refresh(); return handle.getSnapshot(); })();
    if (state.command !== identity.command || state.commandId !== actionId || handle.commandId !== actionId || handle.idempotencyKey !== idempotencyKey) {
      throw new JourneyExecutionError(
        'JOURNEY_DEPENDENCY_UNRESOLVED',
        `Journey command ${actionId} changed identity while reconciling.`,
        this.definition.id,
      );
    }
    requireText(state.command, 'journey command');
    this.actions.push(Object.freeze({
      kind: 'application-command',
      command: state.command,
      actionId,
      idempotencyKey,
      durableResult: state.durableResult,
      reconciliation: state.reconciliation ?? 'notObserved',
    }));
    return state;
  }

  async step<T>(name: string, closure: () => Promise<T> | T): Promise<T> {
    requireText(name, 'journey step name');
    const id = `step:${++this.#stepIndex}`, startedAt = new Date().toISOString();
    const timeoutMs = this.options.timeoutMs ?? this.definition.options.timeoutMs ?? 30_000;
    this.#activeSteps.set(id, { id, name, startedAt });
    try {
      if (this.signal.aborted) throw timeoutError(this.signal.reason, `Journey step ${name}`, timeoutMs);
      const result = await Promise.resolve().then(() => {
        if (this.signal.aborted) throw timeoutError(this.signal.reason, `Journey step ${name}`, timeoutMs);
        return closure();
      });
      if (this.signal.aborted) throw timeoutError(this.signal.reason, `Journey step ${name}`, timeoutMs);
      this.steps.push({ id, name, status: 'passed', startedAt, completedAt: new Date().toISOString() });
      return result;
    } catch (error) {
      this.steps.push({ id, name, status: 'failed', startedAt, completedAt: new Date().toISOString() });
      throw error;
    } finally { this.#activeSteps.delete(id); }
  }

  pendingStepObservations(): readonly JourneyStepResult[] {
    return [...this.#activeSteps.values()].map(step => ({ ...step, status: 'failed', completedAt: new Date().toISOString() }));
  }

  owns<T>(resource: T, contract: JourneyCleanupContract<T>): T {
    this.lifetime.assertApplicationOpen();
    const description = this.adapter.describeOwnedResource(resource, this.environment);
    requireText(description.id, 'owned fixture ID');
    if (description.scope !== this.environment.isolation.scope) {
      throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', `Fixture ${description.id} is outside isolation scope ${this.environment.isolation.scope}.`, this.definition.id);
    }
    if (this.#owned.has(description.id)) {
      throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', `Fixture ${description.id} is registered more than once.`, this.definition.id);
    }
    const dependencies = (contract.dependsOn ?? []).map((dependency) => this.adapter.describeOwnedResource(dependency, this.environment).id);
    this.#owned.set(description.id, {
      resource,
      description,
      contract: eraseCleanupContract(resource, contract),
      dependencies,
      registration: this.#owned.size,
    });
    return resource;
  }

  async cleanup(): Promise<readonly JourneyCleanupResult[]> {
    const ordered = cleanupOrder(this.#owned);
    const blocked = new Set<string>();
    const results = this.#cleanupResults;
    for (const fixture of ordered) {
      if (blocked.has(fixture.description.id)) {
        results.push({
          resource: fixture.description,
          status: 'blocked',
          attempts: 0,
          diagnostic: 'A dependent fixture could not be removed; dependency cleanup was withheld.',
        });
        blockDependencies(fixture.description.id, this.#owned, blocked);
        continue;
      }
      this.#activeCleanup = { resource: fixture.description, attempts: 0 };
      let result: JourneyCleanupResult;
      try {
        result = await cleanupFixture(fixture, this.adapter, this.environment, this.options, this.lifetime, attempts => {
          this.#activeCleanup = { resource: fixture.description, attempts };
        });
      } finally { this.#activeCleanup = undefined; }
      results.push(result);
      if (result.status === 'failed' || result.status === 'blocked') {
        blockDependencies(fixture.description.id, this.#owned, blocked);
      }
    }
    return results;
  }

  cleanupObservations(): readonly JourneyCleanupResult[] {
    return [...this.#cleanupResults, ...(this.#activeCleanup ? [{
      ...this.#activeCleanup, status: 'failed' as const,
      diagnostic: 'Original cleanup is still pending; resource absence is not established.',
    }] : [])];
  }

  async assertResult(description: string, assertion: () => Promise<boolean>, observed?: () => string): Promise<void> {
    const id = this.nextAssertionId();
    try {
      const matches = await assertion();
      this.assertions.push({ id, kind: 'result', description, status: matches ? 'passed' : 'failed' });
      if (!matches) throw this.assertionFailed(description, observed?.());
    } catch (error) {
      if (!this.assertions.some((entry) => entry.id === id)) {
        this.assertions.push({ id, kind: 'result', description, status: 'failed' });
      }
      throw error;
    }
  }

  nextAssertionId(): string { return `assertion:${++this.#assertionIndex}`; }
}

async function cleanupFixture(
  fixture: OwnedFixture,
  adapter: JourneyExecutionAdapter,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
  lifetime: JourneyOperationLifetime,
  observeAttempt: (attempt: number) => void,
): Promise<JourneyCleanupResult> {
  const maximumAttempts = fixture.contract.maximumAttempts ?? 3, timeoutMs = fixture.contract.timeoutMs ?? 10_000;
  requirePositiveInteger(maximumAttempts, `Fixture ${fixture.description.id} maximumAttempts`);
  requirePositiveInteger(timeoutMs, `Fixture ${fixture.description.id} timeoutMs`);
  let diagnostic: string | undefined;
  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    observeAttempt(attempt);
    const controller = new AbortController();
    const failure = () => timeoutError(controller.signal.reason, `Cleanup for ${fixture.description.id}`, timeoutMs);
    const timer = setTimeout(() => {
      const error = failure(); controller.abort(error); lifetime.deadlineObserved('cleanup', error);
    }, timeoutMs);
    const context: JourneyCleanupContext = { runId: options.runId, leaseId: environment.isolation.id, signal: controller.signal };
    const use = async <T>(callback: () => Promise<T> | T): Promise<T> => {
      const value = await lifetime.dispatch('cleanup', controller.signal, callback,
        { timeoutMs, failure, abort: () => controller.abort(failure()) });
      // A timeout remains failure even if the original callback settles late.
      // It has REALLY settled before this loop can retry or release a dependency.
      if (controller.signal.aborted) throw failure();
      return value;
    };
    try {
      if (!(await use(() => adapter.verifyCleanupAuthority(fixture.description, environment, controller.signal)))) {
        return { resource: fixture.description, status: 'blocked', attempts: attempt, diagnostic: 'Cleanup lease does not authorize this resource identity.' };
      }
      if (await use(() => fixture.contract.verifyAbsent(fixture.resource, context))) {
        return { resource: fixture.description, status: 'alreadyAbsent', attempts: attempt };
      }
      await use(() => fixture.contract.cleanup(fixture.resource, context));
      if (await use(() => fixture.contract.verifyAbsent(fixture.resource, context))) {
        return { resource: fixture.description, status: 'removed', attempts: attempt };
      }
      diagnostic = 'Cleanup completed without proving resource absence.';
    } catch (error) { diagnostic = errorMessage(error); }
    finally { clearTimeout(timer); }
  }
  return { resource: fixture.description, status: 'failed', attempts: maximumAttempts, ...(diagnostic ? { diagnostic } : {}) };
}

function cleanupOrder(owned: ReadonlyMap<string, OwnedFixture>): readonly OwnedFixture[] {
  const incoming = new Map([...owned.keys()].map((id) => [id, 0]));
  for (const fixture of owned.values()) {
    for (const dependency of fixture.dependencies) {
      if (!owned.has(dependency)) {
        throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', `Fixture ${fixture.description.id} depends on unregistered fixture ${dependency}.`);
      }
      incoming.set(dependency, (incoming.get(dependency) ?? 0) + 1);
    }
  }
  const ready = [...owned.values()]
    .filter(({ description }) => incoming.get(description.id) === 0)
    .sort((left, right) => right.registration - left.registration);
  const output: OwnedFixture[] = [];
  while (ready.length > 0) {
    const fixture = ready.shift();
    if (!fixture) break;
    output.push(fixture);
    for (const dependency of fixture.dependencies) {
      const next = (incoming.get(dependency) ?? 0) - 1;
      incoming.set(dependency, next);
      if (next === 0) {
        const candidate = owned.get(dependency);
        if (candidate) {
          ready.push(candidate);
          ready.sort((left, right) => right.registration - left.registration);
        }
      }
    }
  }
  if (output.length !== owned.size) {
    throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', 'Owned fixture cleanup dependencies contain a cycle.');
  }
  return output;
}

function blockDependencies(id: string, owned: ReadonlyMap<string, OwnedFixture>, blocked: Set<string>): void {
  for (const dependency of owned.get(id)?.dependencies ?? []) {
    if (blocked.has(dependency)) continue;
    blocked.add(dependency);
    blockDependencies(dependency, owned, blocked);
  }
}

function validateLifecycleRequest(
  request: JourneyLifecycleRequest,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
): void {
  validateLifecycleDeliveryRequest(request, environment, options);
  validateLifecycleAbsence(request.absence, environment);
}

function validateLifecycleDeliveryRequest(
  request: JourneyLifecycleDeliveryRequest,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
): void {
  if (!request || typeof request !== 'object') throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Lifecycle attestation request must be an object.');
  requireText(request.provider, 'lifecycle provider');
  requireText(request.processor, 'lifecycle processor');
  requireText(request.resource.id, 'lifecycle resource ID');
  requireText(request.resource.kind, 'lifecycle resource kind');
  if (request.resource.scope !== environment.isolation.scope) {
    throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', 'Lifecycle resource is outside the active journey isolation scope.');
  }
  requireText(request.event.contract, 'lifecycle event contract');
  requireText(request.event.subjectId, 'lifecycle event subject ID');
  requireText(request.event.commandId, 'lifecycle event command ID');
  requireText(request.event.idempotencyKey, 'lifecycle event idempotency key');
  requirePositiveInteger(request.event.revision, 'lifecycle event revision');
  requireText(request.delivery.stream, 'lifecycle delivery stream');
  requireText(request.delivery.consumer, 'lifecycle delivery consumer');
  if (request.delivery.consumer.includes(options.runId) === false) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Lifecycle consumer identity is not bound to the active journey run.');
  }
}

function validateLifecycleAbsence(
  absence: readonly JourneyLifecycleAbsenceRequest[],
  environment: JourneyRunEnvironment,
): void {
  if (!Array.isArray(absence) || absence.length === 0) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Lifecycle attestation must name at least one scoped resource whose absence is required.');
  }
  const identities = new Set<string>();
  for (const resource of absence) {
    requireText(resource.id, 'lifecycle absence resource ID');
    requireText(resource.kind, 'lifecycle absence resource kind');
    if (resource.scope !== environment.isolation.scope) {
      throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', 'Lifecycle absence resource is outside the active journey isolation scope.');
    }
    const identity = `${resource.kind}:${resource.id}`;
    if (identities.has(identity)) throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', `Lifecycle absence resource ${identity} was named more than once.`);
    identities.add(identity);
  }
}

function validateLifecycleAttestation(
  value: JourneyLifecycleAttestation,
  request: JourneyLifecycleRequest,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
): void {
  if (!value || typeof value !== 'object' || value.apiVersion !== 'archimancy.lifecycleAttestation/v1alpha1') {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle adapter returned no versioned attestation.');
  }
  validateLifecycleDeliveryFields(value, request, environment, options);
  validateLifecycleAbsenceAttestation(value.absence, request.absence, environment);
  normalizeLifecycleEvidence(value.providerReceipts, 'lifecycle provider receipts');
  normalizeLifecycleEvidence(value.physicalResourceReceipts, 'lifecycle physical resource receipts');
}

function validateLifecycleDeliveryFields(
  value: Omit<JourneyLifecycleAttestation, 'apiVersion' | 'absence' | 'providerReceipts' | 'physicalResourceReceipts'>,
  request: JourneyLifecycleDeliveryRequest,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
): void {
  if (value.runId !== options.runId || value.isolationLeaseId !== environment.isolation.id) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle attestation is bound to another run or isolation lease.');
  }
  if (value.provider !== request.provider || value.processor !== request.processor) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle attestation names another provider or processor.');
  }
  if (!sameLifecycleResource(value.resource, request.resource)) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle attestation names another resource.');
  }
  if (value.event.contract !== request.event.contract
    || value.event.subjectId !== request.event.subjectId
    || value.event.commandId !== request.event.commandId
    || value.event.idempotencyKey !== request.event.idempotencyKey
    || value.event.revision !== request.event.revision) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle attestation causation does not match the requested command event.');
  }
  if (value.delivery.stream !== request.delivery.stream || value.delivery.consumer !== request.delivery.consumer
    || !Number.isSafeInteger(value.delivery.sequence) || value.delivery.sequence < 1
    || !value.delivery.cursor.trim() || value.delivery.acknowledged !== true) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle attestation lacks exact durable delivery acknowledgement.');
  }
  if (value.restart.stopped !== true || value.restart.restarted !== true
    || !value.restart.beforeCursor.trim() || !value.restart.afterCursor.trim()
    || value.restart.beforeCursor === value.restart.afterCursor
    || value.restart.replayed !== false || value.restart.duplicateCount !== 0) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider lifecycle attestation lacks a clean processor restart/cursor recovery.');
  }
}

function validateLifecycleAbsenceAttestation(
  observed: readonly (JourneyLifecycleAbsenceRequest & { readonly absent: true })[],
  absence: readonly JourneyLifecycleAbsenceRequest[],
  environment: JourneyRunEnvironment,
): void {
  if (!Array.isArray(observed) || observed.length !== absence.length) {
    throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', 'Provider lifecycle attestation does not prove every requested resource absence.');
  }
  const expectedAbsence = new Set(absence.map(resource => `${resource.kind}:${resource.id}:${resource.scope}`));
  const observedAbsence = new Set<string>();
  for (const resource of observed) {
    requireText(resource.id, 'attested absence resource ID');
    requireText(resource.kind, 'attested absence resource kind');
    if (resource.absent !== true || resource.scope !== environment.isolation.scope) {
      throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', 'Provider lifecycle attestation contains an unscoped or unproven absence record.');
    }
    const identity = `${resource.kind}:${resource.id}:${resource.scope}`;
    if (!expectedAbsence.has(identity) || observedAbsence.has(identity)) {
      throw new JourneyExecutionError('JOURNEY_CLEANUP_INCOMPLETE', 'Provider lifecycle attestation contains an unexpected or duplicate absence identity.');
    }
    observedAbsence.add(identity);
  }
}

function validateLifecycleDeliveryAttestation(
  value: JourneyLifecycleDeliveryAttestation,
  request: JourneyLifecycleDeliveryRequest,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
): void {
  if (!value || value.apiVersion !== 'archimancy.lifecyclePhase/v1alpha1' || value.phase !== 'delivery'
    || Object.prototype.hasOwnProperty.call(value, 'absence')) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Live delivery must not claim physical resource absence.');
  }
  validateLifecycleDeliveryFields(value, request, environment, options);
  normalizeLifecycleEvidence(value.providerReceipts, 'lifecycle delivery provider receipts');
  normalizeLifecycleEvidence(value.physicalResourceReceipts, 'lifecycle delivery physical receipts');
}

function validateLifecycleTeardownAttestation(
  value: JourneyLifecycleTeardownAttestation,
  request: JourneyLifecycleTeardownRequest,
  readbackQuery: string,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
): void {
  const delivery = request.delivery;
  if (!value || value.apiVersion !== 'archimancy.lifecyclePhase/v1alpha1' || value.phase !== 'teardown') {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider teardown returned no versioned phase proof.');
  }
  if (value.runId !== options.runId || value.isolationLeaseId !== environment.isolation.id
    || value.provider !== delivery.provider || value.processor !== delivery.processor
    || !sameLifecycleResource(value.resource, delivery.resource)
    || !sameLifecycleEvent(value.event, delivery.event)
    || !sameLifecycleDeliveredCursor(value.delivery, delivery.delivery)
    || value.readbackQuery !== readbackQuery) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Provider teardown does not bind exact delivery, run/lease, or ordinary readback operation.');
  }
  validateLifecycleAbsenceAttestation(value.absence, request.absence, environment);
  normalizeLifecycleEvidence(value.providerReceipts, 'lifecycle teardown provider receipts');
  normalizeLifecycleEvidence(value.physicalResourceReceipts, 'lifecycle teardown physical receipts');
}

function sameLifecycleEvent(left: JourneyLifecycleRequest['event'], right: JourneyLifecycleRequest['event']): boolean {
  return left.contract === right.contract && left.subjectId === right.subjectId
    && left.commandId === right.commandId && left.idempotencyKey === right.idempotencyKey
    && left.revision === right.revision;
}

function sameLifecycleDeliveredCursor(left: JourneyLifecycleDeliveryAttestation['delivery'], right: JourneyLifecycleDeliveryAttestation['delivery']): boolean {
  return left.stream === right.stream && left.consumer === right.consumer && left.sequence === right.sequence
    && left.cursor === right.cursor && left.acknowledged === true && right.acknowledged === true;
}

function sameLifecycleResource(left: JourneyLifecycleResourceReference, right: JourneyLifecycleResourceReference): boolean {
  return left.id === right.id && left.kind === right.kind && left.scope === right.scope;
}

function normalizeLifecycleEvidence(
  evidence: readonly JourneyEvidenceReference[],
  label: string,
): readonly JourneyEvidenceReference[] {
  if (!Array.isArray(evidence) || evidence.length === 0) {
    throw new JourneyExecutionError('JOURNEY_EVIDENCE_REDACTION_FAILED', `${label} must contain source-grounded public references.`);
  }
  return Object.freeze(evidence.map((reference) => normalizeFixtureEvidenceReference(reference, label)));
}

function deepFreezeLifecycleAttestation(value: JourneyLifecycleAttestation): JourneyLifecycleAttestation {
  const absence = Object.freeze(value.absence.map((resource) => Object.freeze({ ...resource })));
  const providerReceipts = normalizeLifecycleEvidence(value.providerReceipts, 'lifecycle provider receipts');
  const physicalResourceReceipts = normalizeLifecycleEvidence(value.physicalResourceReceipts, 'lifecycle physical resource receipts');
  return Object.freeze({
    ...value,
    resource: Object.freeze({ ...value.resource }),
    event: Object.freeze({ ...value.event }),
    delivery: Object.freeze({ ...value.delivery }),
    restart: Object.freeze({ ...value.restart }),
    absence,
    providerReceipts,
    physicalResourceReceipts,
  });
}

function deepFreezeLifecyclePhase(value: JourneyLifecyclePhaseReceipt): JourneyLifecyclePhaseReceipt {
  if (value.phase === 'delivery') {
    return Object.freeze({
      ...value, resource: Object.freeze({ ...value.resource }), event: Object.freeze({ ...value.event }),
      delivery: Object.freeze({ ...value.delivery }), restart: Object.freeze({ ...value.restart }),
      providerReceipts: normalizeLifecycleEvidence(value.providerReceipts, 'lifecycle phase provider receipts'),
      physicalResourceReceipts: normalizeLifecycleEvidence(value.physicalResourceReceipts, 'lifecycle phase physical receipts'),
    });
  }
  return Object.freeze({
    ...value, resource: Object.freeze({ ...value.resource }), event: Object.freeze({ ...value.event }),
    delivery: Object.freeze({ ...value.delivery }),
    absence: Object.freeze(value.absence.map(resource => Object.freeze({ ...resource }))),
    providerReceipts: normalizeLifecycleEvidence(value.providerReceipts, 'lifecycle phase provider receipts'),
    physicalResourceReceipts: normalizeLifecycleEvidence(value.physicalResourceReceipts, 'lifecycle phase physical receipts'),
  });
}

function resultDraft(
  definition: JourneyDefinition,
  options: JourneyRunOptions,
  environment: JourneyRunEnvironment | undefined,
  values: Pick<JourneyResultDraft, 'steps' | 'assertions' | 'fixtures' | 'actions' | 'lifecycleAttestations' | 'lifecyclePhases' | 'cleanup' | 'diagnostics' | 'evidence' | 'status'>,
  execution: JourneyExecutionObservation,
): JourneyResultDraft {
  return {
    apiVersion: journeyResultVersion,
    execution,
    journeyId: definition.id,
    runId: options.runId,
    mode: options.mode,
    fixtureSeed: options.fixtureSeed,
    source: { revision: options.sourceRevision, digest: options.sourceDigest },
    ...(
      options.deploymentId || options.profile || options.planDigest
        ? { deployment: {
            ...(options.deploymentId ? { id: options.deploymentId } : {}),
            ...(options.profile ? { profile: options.profile } : {}),
            ...(options.planDigest ? { planDigest: options.planDigest } : {}),
          } }
        : {}
    ),
    dependencies: definition.options.dependencies.map((dependency) => ({ ...dependency })),
    fixtures: Object.freeze([...values.fixtures]),
    actions: Object.freeze(values.actions.map((action) => Object.freeze({ ...action }))),
    steps: values.steps.map((step) => ({ ...step })),
    assertions: values.assertions.map((assertion) => ({ ...assertion })),
    lifecycleAttestations: values.lifecycleAttestations.map((attestation) => deepFreezeLifecycleAttestation(attestation)),
    lifecyclePhases: Object.freeze(values.lifecyclePhases.map((receipt) => deepFreezeLifecyclePhase(receipt))),
    cleanup: values.cleanup.map((entry) => ({
      ...entry,
      resource: { ...entry.resource },
    })),
    diagnostics: values.diagnostics.map((diagnostic) => ({ ...diagnostic })),
    evidence: values.evidence.map((reference) => ({ ...reference })),
    status: values.status,
    providerReceipts: (environment?.providerReceipts ?? []).map((reference) => ({ ...reference })),
    physicalResourceReceipts: (environment?.physicalResourceReceipts ?? []).map((reference) => ({ ...reference })),
  };
}

async function admitJourneyFixtures(
  definition: JourneyDefinition,
  adapter: JourneyExecutionAdapter,
  environment: JourneyRunEnvironment,
  options: JourneyRunOptions,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<readonly JourneyFixtureAdmission[]> {
  const requirements = definition.options.fixtures;
  if (requirements.length === 0) return Object.freeze([]);
  if (!adapter.admitFixtures) {
    return Object.freeze(requirements.map((requirement) => Object.freeze({
      status: 'rejected' as const,
      requirementId: requirement.id,
      owner: `${adapter.mode}-journey-adapter`,
      reason: 'adapter does not implement application fixture admission',
    })));
  }
  if (signal.aborted) throw timeoutError(signal.reason, `Journey ${definition.id} fixture admission`, timeoutMs);
  const admissions = await adapter.admitFixtures(requirements, environment, options, signal);
  if (!Array.isArray(admissions)) {
    throw new JourneyExecutionError(
      'JOURNEY_FIXTURE_UNAVAILABLE',
      'Fixture adapter must return one admission for every declared requirement.',
      definition.id,
    );
  }
  const expected = new Set(requirements.map(({ id }) => id));
  const requirementsById = new Map(requirements.map((requirement) => [requirement.id, requirement]));
  const observed = new Set<string>();
  const normalized = new Map<string, JourneyFixtureAdmission>();
  for (const admission of admissions) {
    const requirementId = requireFixtureText(
      admission?.requirementId,
      'Fixture admission requirement ID',
    );
    if (!expected.has(requirementId)) {
      throw new JourneyExecutionError(
        'JOURNEY_FIXTURE_UNAVAILABLE',
        `Fixture adapter returned undeclared requirement ${requirementId}.`,
        requirementId,
      );
    }
    if (observed.has(requirementId)) {
      throw new JourneyExecutionError(
        'JOURNEY_FIXTURE_UNAVAILABLE',
        `Fixture adapter returned requirement ${requirementId} more than once.`,
        requirementId,
      );
    }
    observed.add(requirementId);
    const owner = requireFixtureText(admission.owner, `Fixture ${requirementId} owner`, requirementId);
    const requirement = requirementsById.get(requirementId);
    if (requirement?.owner && admission.owner !== requirement.owner) {
      throw new JourneyExecutionError(
        'JOURNEY_FIXTURE_UNAVAILABLE',
        `Fixture ${requirementId} was admitted by ${admission.owner}, not declared owner ${requirement.owner}.`,
        requirementId,
      );
    }
    if (admission.status === 'rejected') {
      const reason = requireFixtureText(admission.reason, `Fixture ${requirementId} rejection reason`, requirementId);
      normalized.set(requirementId, Object.freeze({
        status: 'rejected',
        requirementId,
        owner,
        reason,
      }));
    } else if (admission.status === 'admitted') {
      const fixtureIdentity = requireFixtureText(admission.fixtureIdentity, `Fixture ${requirementId} identity`, requirementId);
      if (!admission.lease || typeof admission.lease !== 'object') {
        throw new JourneyExecutionError(
          'JOURNEY_FIXTURE_UNAVAILABLE',
          `Fixture ${requirementId} omits its lease evidence.`,
          requirementId,
        );
      }
      requireFixtureText(admission.lease.id, `Fixture ${requirementId} lease ID`, requirementId);
      if (admission.lease.scope !== environment.isolation.scope) {
        throw new JourneyExecutionError(
          'JOURNEY_FIXTURE_UNAVAILABLE',
          `Fixture ${requirementId} lease is outside isolation scope ${environment.isolation.scope}.`,
          requirementId,
        );
      }
      const fixtureExpiry = Date.parse(admission.lease.expiresAt);
      if (!Number.isFinite(fixtureExpiry) || fixtureExpiry <= Date.now() || fixtureExpiry > Date.parse(environment.isolation.expiresAt)) {
        throw new JourneyExecutionError(
          'JOURNEY_FIXTURE_UNAVAILABLE',
          `Fixture ${requirementId} lease is invalid for the active journey lease.`,
          requirementId,
        );
      }
      const evidence = normalizeFixtureEvidence(admission.evidence, requirementId);
      normalized.set(requirementId, Object.freeze({
        status: 'admitted',
        requirementId,
        fixtureIdentity,
        owner,
        lease: Object.freeze({
          id: admission.lease.id,
          scope: admission.lease.scope,
          expiresAt: admission.lease.expiresAt,
        }),
        ...(evidence ? { evidence } : {}),
      }));
    } else {
      throw new JourneyExecutionError(
        'JOURNEY_FIXTURE_UNAVAILABLE',
        `Fixture ${requirementId} returned an invalid admission status.`,
        requirementId,
      );
    }
  }
  const missing = requirements.filter(({ id }) => !observed.has(id));
  if (missing.length > 0) {
    throw new JourneyExecutionError(
      'JOURNEY_FIXTURE_UNAVAILABLE',
      `Fixture adapter omitted admission for ${missing.map(({ id }) => id).join(', ')}.`,
      missing[0]?.id,
    );
  }
  return Object.freeze(requirements.map(({ id }) => {
    const admission = normalized.get(id);
    if (!admission) {
      throw new JourneyExecutionError(
        'JOURNEY_FIXTURE_UNAVAILABLE',
        `Fixture adapter omitted admission for ${id}.`,
        id,
      );
    }
    return admission;
  }));
}

function normalizeFixtureRequirement(requirement: JourneyApplicationFixtureRequirement): JourneyApplicationFixtureRequirement {
  validateJourneyId(requirement.id);
  requireText(requirement.kind, `fixture ${requirement.id} kind`);
  if (requirement.owner !== undefined) requireText(requirement.owner, `fixture ${requirement.id} owner`);
  if (!/^v[1-9][0-9]*$/u.test(requirement.version)) {
    throw new TypeError(`Fixture ${requirement.id} version must be a stable version such as v1.`);
  }
  if (requirement.parameters !== undefined) assertJsonValue(requirement.parameters, `fixture ${requirement.id} parameters`);
  return Object.freeze({
    id: requirement.id,
    kind: requirement.kind,
    version: requirement.version,
    ...(requirement.owner ? { owner: requirement.owner } : {}),
    ...(requirement.parameters ? { parameters: Object.freeze({ ...requirement.parameters }) } : {}),
  });
}

function normalizeFixtureEvidence(
  evidence: readonly JourneyEvidenceReference[] | undefined,
  requirementId: string,
): readonly JourneyEvidenceReference[] | undefined {
  if (evidence === undefined) return undefined;
  if (!Array.isArray(evidence)) throw unsafeFixtureEvidence(requirementId);
  return Object.freeze(evidence.map((reference) => normalizeFixtureEvidenceReference(reference, requirementId)));
}

function normalizeFixtureEvidenceReference(
  reference: JourneyEvidenceReference,
  requirementId: string,
): JourneyEvidenceReference {
  if (!reference || typeof reference !== 'object' || Array.isArray(reference)) {
    throw unsafeFixtureEvidence(requirementId);
  }
  const prototype = Object.getPrototypeOf(reference);
  if (prototype !== Object.prototype && prototype !== null) throw unsafeFixtureEvidence(requirementId);
  const descriptors = Object.getOwnPropertyDescriptors(reference);
  const keys = Reflect.ownKeys(descriptors);
  if (keys.some((key) => typeof key !== 'string' || !['kind', 'reference', 'digest'].includes(key))) {
    throw unsafeFixtureEvidence(requirementId);
  }
  if (!dataStringDescriptor(descriptors.kind) || !dataStringDescriptor(descriptors.reference)) {
    throw unsafeFixtureEvidence(requirementId);
  }
  if (descriptors.digest !== undefined && !dataStringDescriptor(descriptors.digest)) {
    throw unsafeFixtureEvidence(requirementId);
  }
  const kind = requireSafeEvidenceText(descriptors.kind.value, requirementId);
  const publicReference = requireSafeEvidenceText(descriptors.reference.value, requirementId);
  const digest = descriptors.digest ? requireSafeEvidenceText(descriptors.digest.value, requirementId) : undefined;
  return Object.freeze({ kind, reference: publicReference, ...(digest ? { digest } : {}) });
}

function dataStringDescriptor(descriptor: PropertyDescriptor | undefined): descriptor is PropertyDescriptor & { value: string } {
  return descriptor !== undefined && 'value' in descriptor && typeof descriptor.value === 'string';
}

function requireSafeEvidenceText(value: string, requirementId: string): string {
  if (!value.trim() || redactDiagnostic(value) !== value) throw unsafeFixtureEvidence(requirementId);
  return value;
}

function unsafeFixtureEvidence(requirementId: string): JourneyExecutionError {
  return new JourneyExecutionError(
    'JOURNEY_EVIDENCE_REDACTION_FAILED',
    `Fixture ${requirementId} contains unsafe public evidence.`,
    requirementId,
  );
}

function freezeApplicationCommandIdentity(identity: ApplicationCommandIdentity): ApplicationCommandIdentity {
  if (!identity || typeof identity !== 'object' || identity.apiVersion !== applicationCommandIdentityVersion) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Browser action returned an unsupported application command identity.');
  }
  return Object.freeze({
    apiVersion: identity.apiVersion,
    command: requireText(identity.command, 'browser action command'),
    commandId: requireText(identity.commandId, 'browser action command ID'),
    idempotencyKey: requireText(identity.idempotencyKey, 'browser action idempotency key'),
  });
}

function sameApplicationCommandIdentity(left: ApplicationCommandIdentity, right: ApplicationCommandIdentity): boolean {
  return left.apiVersion === right.apiVersion
    && left.command === right.command
    && left.commandId === right.commandId
    && left.idempotencyKey === right.idempotencyKey;
}

function validateRunOptions(definition: JourneyDefinition, adapter: JourneyExecutionAdapter, options: JourneyRunOptions): void {
  if (adapter.boundary !== 'public-admission') throw new TypeError('Journey adapter does not traverse the public admission boundary.');
  if (adapter.mode !== options.mode) throw new TypeError(`Journey adapter mode ${adapter.mode} does not match requested ${options.mode}.`);
  if (!definition.options.modes.includes(options.mode)) throw new TypeError(`Journey ${definition.id} does not support ${options.mode} mode.`);
  for (const [label, value] of [
    ['application', options.application],
    ['run ID', options.runId],
    ['fixture seed', options.fixtureSeed],
    ['source revision', options.sourceRevision],
  ] as const) requireText(value, `journey ${label}`);
  requireDigest(options.sourceDigest, 'journey source digest');
  if (options.planDigest !== undefined) requireDigest(options.planDigest, 'journey plan digest');
  if (options.timeoutMs !== undefined) requirePositiveInteger(options.timeoutMs, 'journey timeoutMs');
}

/** Refusals context.identity() raised because the adapter cannot issue an identity; a handler cannot forge one. */
const contextFixtureRefusals = new WeakSet<object>();
function markContextFixtureRefusal(error: unknown): void {
  if (isBlockedJourneyError(error) && error !== null && typeof error === 'object') contextFixtureRefusals.add(error);
}
function isContextFixtureRefusal(error: unknown): boolean {
  return error !== null && typeof error === 'object' && contextFixtureRefusals.has(error);
}

function isBlockedJourneyError(error: unknown): boolean {
  const code = issuedJourneyDiagnostic(error)?.code;
  return code === 'JOURNEY_PROVIDER_INCOMPATIBLE' || code === 'JOURNEY_FIXTURE_UNAVAILABLE';
}

function validateEnvironment(environment: JourneyRunEnvironment, options: JourneyRunOptions): void {
  requireText(environment.isolation.id, 'journey isolation lease ID');
  requireText(environment.isolation.scope, 'journey isolation scope');
  if (Date.parse(environment.isolation.expiresAt) <= Date.now()) {
    throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', `Journey isolation lease ${environment.isolation.id} is expired.`);
  }
  if (!environment.isolation.scope.includes(options.runId)) {
    throw new JourneyExecutionError('JOURNEY_FIXTURE_UNAVAILABLE', `Journey isolation scope is not bound to run ${options.runId}.`);
  }
}

function normalizeIdentityRequest(request: JourneyIdentityFixtureRequest): JourneyIdentityFixtureRequest {
  return {
    ...(request.roles ? { roles: request.roles.map((role) => typeof role === 'string' ? role : role.id) } : {}),
    ...(request.traits ? { traits: request.traits } : {}),
    ...(request.label ? { label: request.label } : {}),
  };
}

/**
 * Drops adapter-owned object identity and extra fields before handing an
 * identity to journey code. The returned frozen record is registered by the
 * context, so equal claims, copied records, or a same-run forged record cannot
 * become authority for `as`, public HTTP, or revocation.
 */
function sealJourneyIdentityFixture(
  fixture: JourneyIdentityFixture,
  runId: string,
  source: string,
): JourneyIdentityFixture {
  if (!fixture || typeof fixture !== 'object' || !fixture.identity || typeof fixture.identity !== 'object') {
    throw new JourneyExecutionError('JOURNEY_AUTHORITY_SETUP_FAILED', 'Identity adapter did not return a fixture object.', source);
  }
  if (fixture.runId !== runId) {
    throw new JourneyExecutionError('JOURNEY_AUTHORITY_SETUP_FAILED', 'Identity fixture is not bound to the active journey run.', source);
  }
  const identity = fixture.identity;
  if (typeof identity.kind !== 'string') {
    throw new JourneyExecutionError('JOURNEY_AUTHORITY_SETUP_FAILED', 'Identity fixture has no valid identity kind.', source);
  }
  return Object.freeze({
    id: requireFixtureText(fixture.id, 'journey identity fixture ID', source),
    runId: requireFixtureText(fixture.runId, 'journey identity fixture run ID', source),
    principalId: requireFixtureText(fixture.principalId, 'journey identity fixture principal ID', source),
    identity: Object.freeze({
      id: requireFixtureText(identity.id, 'journey identity reference ID', source),
      kind: identity.kind,
      issuer: requireFixtureText(identity.issuer, 'journey identity issuer', source),
      subject: requireFixtureText(identity.subject, 'journey identity subject', source),
    }),
  });
}

function normalizePublicHttpRequest(request: JourneyIdentityPublicHttpRequest): JourneyIdentityPublicHttpRequest {
  if (!request || typeof request !== 'object') throw new TypeError('Journey public HTTP request must be an object.');
  const path = requireText(request.path, 'journey public HTTP path');
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new TypeError('Journey public HTTP path must be an absolute application path, not a host or URL.');
  }
  const method = request.method ?? 'GET';
  const headers = request.headers
    ? Object.fromEntries(Object.entries(request.headers).map(([name, value]) => {
      requireText(name, 'journey public HTTP header name');
      requireText(value, `journey public HTTP header ${name}`);
      if (['authorization', 'cookie', 'host', 'set-cookie'].includes(name.toLowerCase())) {
        throw new TypeError(`Journey public HTTP request cannot set ${name}; fixture authentication is opaque.`);
      }
      return [name, value];
    }))
    : undefined;
  if (request.body !== undefined) assertJsonValue(request.body, 'journey public HTTP body');
  return Object.freeze({
    path,
    ...(request.method !== undefined ? { method } : {}),
    ...(headers ? { headers: Object.freeze(headers) } : {}),
    ...(request.body !== undefined ? { body: request.body } : {}),
  });
}

function freezePublicHttpResponse(response: JourneyIdentityPublicHttpResponse): JourneyIdentityPublicHttpResponse {
  if (!response || typeof response !== 'object' || !Number.isSafeInteger(response.status) || response.status < 100 || response.status > 599) {
    throw new JourneyExecutionError('JOURNEY_DEPENDENCY_UNRESOLVED', 'Journey public HTTP transport returned an invalid response.');
  }
  if (response.body !== undefined) assertJsonValue(response.body, 'journey public HTTP response body');
  return Object.freeze({
    status: response.status,
    ...(response.body !== undefined ? { body: response.body } : {}),
  });
}

function ensureRequirement(adapter: JourneyExecutionAdapter, requirement: JourneyRequirement): void {
  if (!adapter.supports(requirement)) {
    throw new JourneyExecutionError('JOURNEY_PROVIDER_INCOMPATIBLE', `Journey adapter does not support ${requirement}.`);
  }
}

function requireAdapterMethod<T>(method: T | undefined, requirement: JourneyRequirement): T {
  if (!method) {
    throw new JourneyExecutionError(
      'JOURNEY_PROVIDER_INCOMPATIBLE',
      `Journey adapter declares ${requirement} support without implementing it.`,
    );
  }
  return method;
}

function eraseCleanupContract<T>(
  registered: T,
  contract: JourneyCleanupContract<T>,
): JourneyCleanupContract<unknown> {
  return {
    cleanup: (_resource, context) => contract.cleanup(registered, context),
    verifyAbsent: (_resource, context) => contract.verifyAbsent(registered, context),
    ...(contract.dependsOn ? { dependsOn: contract.dependsOn } : {}),
    ...(contract.timeoutMs !== undefined ? { timeoutMs: contract.timeoutMs } : {}),
    ...(contract.maximumAttempts !== undefined ? { maximumAttempts: contract.maximumAttempts } : {}),
  };
}

function linkedAbortController(parent?: AbortSignal): { readonly controller: AbortController; dispose(): void } {
  const controller = new AbortController();
  const abort = () => controller.abort(parent?.reason);
  if (parent?.aborted) abort(); else parent?.addEventListener('abort', abort, { once: true });
  return { controller, dispose() { parent?.removeEventListener('abort', abort); } };
}

function issuedJourneyDiagnostic(error: unknown): JourneyDiagnostic | undefined {
  return error !== null && (typeof error === 'object' || typeof error === 'function')
    ? issuedJourneyErrors.get(error) : undefined;
}

function isIssuedJourneyError(error: unknown): error is JourneyExecutionError {
  return issuedJourneyDiagnostic(error) !== undefined;
}

function isJourneyDiagnosticCode(value: unknown): value is JourneyDiagnostic['code'] {
  return value === 'JOURNEY_FIXTURE_UNAVAILABLE' || value === 'JOURNEY_AUTHORITY_SETUP_FAILED'
    || value === 'JOURNEY_DEPENDENCY_UNRESOLVED' || value === 'JOURNEY_ASSERTION_TIMEOUT'
    || value === 'JOURNEY_ASSERTION_FAILED' || value === 'JOURNEY_ADAPTER_FAILED'
    || value === 'JOURNEY_CLEANUP_INCOMPLETE' || value === 'JOURNEY_PROVIDER_INCOMPATIBLE'
    || value === 'JOURNEY_EVIDENCE_REDACTION_FAILED';
}

function diagnosticFromError(error: unknown, source: string): JourneyDiagnostic {
  const issued = issuedJourneyDiagnostic(error);
  return issued
    ? { code: issued.code, message: redactDiagnostic(issued.message), source: issued.source ?? source }
    : adapterDiagnostic(error, source);
}

/** An error the journey runner did not issue came from an adapter, a provider or the journey's own code. It keeps
 * its own registered journey code when it carries one, otherwise it is JOURNEY_ADAPTER_FAILED with the thrown
 * error's own code and message. */
function adapterDiagnostic(error: unknown, source: string): JourneyDiagnostic {
  const own = thrownErrorCode(error);
  const message = errorMessage(error);
  if (own !== undefined && isJourneyDiagnosticCode(own)) return { code: own, message, source };
  return { code: 'JOURNEY_ADAPTER_FAILED', message: own === undefined ? message : redactDiagnostic(`[${own}] ${message}`), source };
}

function thrownErrorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== 'object') return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(error, 'code');
    return descriptor && 'value' in descriptor && typeof descriptor.value === 'string' && descriptor.value.length > 0
      ? descriptor.value : undefined;
  } catch { return undefined; }
}

function showObserved(value: unknown): string {
  try {
    const text = JSON.stringify(value, (_key, entry) => typeof entry === 'bigint' ? `${entry}n` : entry);
    return text === undefined ? String(value) : text.length > 400 ? `${text.slice(0, 400)}...` : text;
  } catch { return '[unserializable]'; }
}

function deepMatch(actual: unknown, expected: unknown): boolean {
  if (Object.is(actual, expected)) return true;
  if (Array.isArray(expected)) {
    return Array.isArray(actual)
      && expected.length === actual.length
      && expected.every((entry, index) => deepMatch(actual[index], entry));
  }
  if (expected && typeof expected === 'object') {
    if (!actual || typeof actual !== 'object') return false;
    return Object.entries(expected).every(([key, value]) => deepMatch(Reflect.get(actual, key), value));
  }
  return false;
}

function deepEqual(actual: unknown, expected: unknown): boolean {
  if (Object.is(actual, expected)) return true;
  if (Array.isArray(actual) || Array.isArray(expected)) {
    return Array.isArray(actual)
      && Array.isArray(expected)
      && actual.length === expected.length
      && expected.every((entry, index) => deepEqual(actual[index], entry));
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    const actualKeys = Object.keys(actual).sort();
    const expectedKeys = Object.keys(expected).sort();
    return actualKeys.length === expectedKeys.length
      && actualKeys.every((key, index) => key === expectedKeys[index])
      && expectedKeys.every((key) => deepEqual(Reflect.get(actual, key), Reflect.get(expected, key)));
  }
  return false;
}


function timeoutError(reason: unknown, description: string, timeoutMs: number): JourneyExecutionError {
  return isIssuedJourneyError(reason)
    ? reason
    : new JourneyExecutionError(
        'JOURNEY_ASSERTION_TIMEOUT',
        `${description} exceeded its ${timeoutMs}ms deadline.`,
      );
}

function unique<T extends string>(values: readonly T[]): T[] {
  if (new Set(values).size !== values.length) throw new TypeError('Journey options cannot contain duplicate values.');
  return [...values];
}

function uniqueFixtureRequirements(
  requirements: readonly JourneyApplicationFixtureRequirement[],
): JourneyApplicationFixtureRequirement[] {
  const ids = requirements.map(({ id }) => id);
  if (new Set(ids).size !== ids.length) {
    throw new TypeError('Journey fixture requirements cannot contain duplicate IDs.');
  }
  return [...requirements];
}

function validateJourneyId(id: string): void {
  if (!/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*\.v[1-9][0-9]*$/u.test(id)) {
    throw new TypeError(`Journey ID ${JSON.stringify(id)} must be a stable lower-case versioned identity such as post.publish.v1.`);
  }
}

function requireText(value: string, label: string): string {
  if (!value.trim()) throw new TypeError(`${label} must be non-empty.`);
  return value;
}

function requireFixtureText(value: unknown, label: string, source?: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new JourneyExecutionError(
      'JOURNEY_FIXTURE_UNAVAILABLE',
      `${label} must be non-empty.`,
      source,
    );
  }
  return value;
}

function requirePositiveInteger(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 1) throw new TypeError(`${label} must be a positive safe integer.`);
}

function requireDigest(value: string, label: string): void {
  if (!/^sha256:[a-f0-9]{64}$/u.test(value)) throw new TypeError(`${label} must be a full sha256 digest.`);
}

function errorMessage(error: unknown): string {
  const issued = issuedJourneyDiagnostic(error);
  if (issued) return redactDiagnostic(issued.message);
  if (typeof error === 'string') return redactDiagnostic(error);
  if (error === null) return 'null';
  if (typeof error !== 'object' && typeof error !== 'function') return String(error);
  try {
    // Ordinary Error messages are own DATA. Never invoke a message getter,
    // toString, Symbol.toPrimitive, or inspect a thrown object's prototype.
    const message = Object.getOwnPropertyDescriptor(error, 'message');
    if (message && 'value' in message && typeof message.value === 'string') return redactDiagnostic(message.value);
  } catch {
    // Revoked/hostile reflective proxies are unsafe diagnostic DATA too.
  }
  return withheldThrownValue;
}

function assertJsonValue(value: unknown, label: string): void {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError(`${label} must contain only finite JSON numbers.`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      assertJsonValue(entry, `${label}[${index}]`);
    });
    return;
  }
  if (value && typeof value === 'object') {
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) throw new TypeError(`${label}.${key} cannot be undefined.`);
      assertJsonValue(entry, `${label}.${key}`);
    }
    return;
  }
  throw new TypeError(`${label} must contain only JSON values.`);
}

function redactDiagnostic(message: string): string {
  return message
    .replace(/\b(authorization|cookie|password|secret|token|credential|private[-_ ]?key)\s*[:=]\s*[^\s,;]+/giu, '$1=[REDACTED]')
    .replace(/\bBearer\s+[^\s,;]+/giu, 'Bearer [REDACTED]')
    .replace(/\b(?:sk-[A-Za-z0-9_-]+|AKIA[A-Z0-9]{8,})\b/gu, '[REDACTED]')
    .slice(0, 2_048);
}

function assertPublicJourneyResult(result: JourneyResult): void {
  visit(result, '$');
  function visit(value: unknown, path: string): void {
    if (typeof value === 'string') {
      if (/password|secret|token|credential|private.?key|authorization/i.test(path)) {
        throw new JourneyExecutionError('JOURNEY_EVIDENCE_REDACTION_FAILED', `Journey result contains sensitive field ${path}.`);
      }
      if (/^(?:Bearer\s+|sk-[A-Za-z0-9]|AKIA[A-Z0-9])/u.test(value)) {
        throw new JourneyExecutionError('JOURNEY_EVIDENCE_REDACTION_FAILED', `Journey result contains a credential-shaped value at ${path}.`);
      }
      return;
    }
    if (value === null || typeof value === 'number' || typeof value === 'boolean' || value === undefined) return;
    if (Array.isArray(value)) {
      value.forEach((entry, index) => {
        visit(entry, `${path}[${index}]`);
      });
      return;
    }
    if (typeof value === 'object') {
      Object.entries(value).forEach(([key, entry]) => {
        visit(entry, `${path}.${key}`);
      });
      return;
    }
    throw new JourneyExecutionError('JOURNEY_EVIDENCE_REDACTION_FAILED', `Journey result contains non-JSON value at ${path}.`);
  }
}

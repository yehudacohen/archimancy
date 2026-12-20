// typecast-file-boundary: Alchemy, compiler artifacts, and the NATS client expose
// independently generic state; this module validates them at one effect boundary.

import {
  type DiscoveredApplicationGraph,
  isIssuedApplicationImplementationExecutionFromDiscovery,
  issueApplicationImplementationExecutionFromDiscoveredApplication,
} from '@archimancy/compiler';
import type {
  ApplicationImplementationPlanNode,
  ApplicationResourceRef,
} from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationDeploymentContribution } from '@archimancy/deployment-compiler';
import {
  type ApplicationImplementationExecutionRequirements,
  type ApplicationSelectedImplementationExecution,
  isIssuedApplicationImplementationExecutionRequirements,
  isIssuedSelectedApplicationImplementationExecution,
} from '@archimancy/deployment-compiler/implementation-contributions';
import {
  digestApplicationDeploymentValue,
  applicationJetStreamDeploymentPlan,
  applicationJetStreamDeploymentOwnershipId,
  applicationJetStreamSubjectPrefixIsValid,
} from '@archimancy/deployment-contract';
import {
  JetStreamApiCodes,
  JetStreamApiError,
  type JetStreamManager,
  jetstreamManager,
  RetentionPolicy,
  StorageType,
  type StreamInfo,
} from '@nats-io/jetstream';
import { registerApplicationFailureDiagnostic, inheritApplicationFirstFailureDiagnostic } from './application-failure-diagnostics.js';
import { ConnectionError, connect, TimeoutError } from '@nats-io/transport-node';
import { deploy } from 'alchemy/Deploy';
import { destroy } from 'alchemy/Destroy';
import * as Diff from 'alchemy/Diff';
import * as Provider from 'alchemy/Provider';
import { destroy as destroyResource, retain } from 'alchemy/RemovalPolicy';
import { type Resource as AlchemyResource, Resource } from 'alchemy/Resource';
import { Stack } from 'alchemy/Stack';
import * as Effect from 'effect/Effect';
import { withDeploymentLease } from './deployment-lease.js';
import {
  type ApplicationAlchemyStackIdentity,
  applicationAlchemyStackIdentity,
} from './identity.js';
import { applicationJetStreamStreamContributor } from './jetstream-stream-contributor.js';
import { runApplicationAlchemyEffect } from './runtime.js';
import { applicationAlchemyState, applicationAlchemyStateService } from './state.js';

const ownershipMetadataKey = 'archimancy.io/ownership-id';
const streamNameExistsApiCode = 10058;

export interface ApplicationJetStreamStreamInput {
  readonly implementationId: string;
  readonly servers: readonly string[];
  readonly stream: string;
  readonly subjectPrefix: string;
  readonly retention: 'retain' | 'delete';
  readonly ownershipId: string;
}

export interface ApplicationJetStreamStreamState {
  readonly servers: readonly string[];
  readonly stream: string;
  readonly subjectPrefix: string;
  readonly subjects: readonly string[];
  readonly storage: 'file';
  readonly retention: 'limits';
  readonly replicas: 1;
  readonly ownershipId: string;
  readonly createdAt: string;
}

type ApplicationJetStreamStreamDesired = Omit<
  ApplicationJetStreamStreamInput,
  'implementationId' | 'retention'
>;

type ApplicationJetStreamStreamResource = AlchemyResource<
  'Archimancy.JetStream.Stream',
  ApplicationJetStreamStreamDesired,
  ApplicationJetStreamStreamState
>;

type ApplicationJetStreamCredentials =
  | { readonly kind: 'token'; readonly token: string }
  | { readonly kind: 'userPassword'; readonly user: string; readonly pass: string };

export const ApplicationJetStreamStream = Resource<ApplicationJetStreamStreamResource>(
  'Archimancy.JetStream.Stream',
);

/** @internal Deterministic provider core; the executor owns transport and state. */
export async function reconcileApplicationJetStreamStreamWithManager(
  manager: Pick<JetStreamManager, 'streams'>,
  desired: ApplicationJetStreamStreamDesired,
): Promise<ApplicationJetStreamStreamState> {
  const checked = validateInput(desired);
  let info: StreamInfo;
  try {
    info = await manager.streams.info(checked.stream);
  } catch (cause) {
    if (!isJetStreamCode(cause, JetStreamApiCodes.StreamNotFound)) throw cause;
    try {
      info = await manager.streams.add({
        name: checked.stream,
        subjects: [`${checked.subjectPrefix}.>`],
        storage: StorageType.File,
        retention: RetentionPolicy.Limits,
        num_replicas: 1,
        metadata: { [ownershipMetadataKey]: checked.ownershipId },
      });
    } catch (createCause) {
      if (!isJetStreamCode(createCause, streamNameExistsApiCode)) throw createCause;
      info = await manager.streams.info(checked.stream);
    }
  }
  return compatibleState(info, checked);
}

/** @internal Delete only the exact stream recorded by this deployment state. */
export async function deleteApplicationJetStreamStreamWithManager(
  manager: Pick<JetStreamManager, 'streams'>,
  desired: ApplicationJetStreamStreamDesired,
  retained: ApplicationJetStreamStreamState,
): Promise<void> {
  let info: StreamInfo;
  try {
    info = await manager.streams.info(desired.stream);
  } catch (cause) {
    if (isJetStreamCode(cause, JetStreamApiCodes.StreamNotFound)) return;
    throw cause;
  }
  const current = compatibleState(info, validateInput(desired));
  if (current.ownershipId !== retained.ownershipId || current.createdAt !== retained.createdAt) {
    throw new Error(`JetStream Stream ${desired.stream} no longer has the retained deployment ownership identity; no stream was deleted.`);
  }
  await manager.streams.delete(desired.stream);
}

/** @internal Retained-state handoff required for lifecycle adoption. */
export async function observeApplicationJetStreamStreamWithManager(
  manager: Pick<JetStreamManager, 'streams'>,
  desired: ApplicationJetStreamStreamDesired,
  retained?: ApplicationJetStreamStreamState,
): Promise<ApplicationJetStreamStreamState | undefined> {
  let info: StreamInfo;
  try {
    info = await manager.streams.info(desired.stream);
  } catch (cause) {
    if (isJetStreamCode(cause, JetStreamApiCodes.StreamNotFound)) return undefined;
    throw cause;
  }
  const observed = compatibleState(info, validateInput(desired));
  if (!retained) {
    throw new Error(`JetStream Stream ${desired.stream} already exists without retained deployment state; cold adoption is refused.`);
  }
  if (observed.createdAt !== retained.createdAt
    || observed.ownershipId !== retained.ownershipId) {
    throw new Error(`JetStream Stream ${desired.stream} differs from retained deployment state; adoption is refused.`);
  }
  return observed;
}

/** @internal Reissue state only for the exact stream captured at clean stop. */
export async function observeReopenedJetStreamStream(
  manager: Pick<JetStreamManager, 'streams'>,
  desired: ApplicationJetStreamStreamDesired,
  expectedDigest: string | undefined,
): Promise<ApplicationJetStreamStreamState> {
  if (!expectedDigest) throw new Error('LOCAL_JETSTREAM_REOPEN_STREAM_UNSELECTED');
  const observed = compatibleState(await manager.streams.info(desired.stream), validateInput(desired));
  if (digestApplicationDeploymentValue(observed) !== expectedDigest) throw new Error('LOCAL_JETSTREAM_REOPEN_STREAM_CHANGED');
  return observed;
}

export function applicationJetStreamStreamProviderLayer(
  credentials?: ApplicationJetStreamCredentials,
  assertCurrent?: () => Promise<void>,
  assertRetirementCurrent = assertCurrent,
  reopenDigests?: ReadonlyMap<string, string>,
) {
  return Provider.succeed(ApplicationJetStreamStream, {
    version: 1,
    stables: ['stream', 'ownershipId'],
    list: () => Effect.succeed([]),
    diff: ({ olds, news }) => Effect.succeed(Diff.isResolved(news) && (
      olds.stream !== news.stream
      || JSON.stringify(olds.servers) !== JSON.stringify(news.servers)
      || olds.subjectPrefix !== news.subjectPrefix
      || olds.ownershipId !== news.ownershipId
    ) ? { action: 'replace' as const, deleteFirst: false } : undefined),
    read: ({ id, olds, output }) => Effect.tryPromise(async () => {
      if (reopenDigests && !output) return undefined;
      const desired = {
        servers: Diff.isResolved(olds) ? olds.servers : (output?.servers ?? []),
        stream: output?.stream ?? (Diff.isResolved(olds) ? olds.stream : ''),
        subjectPrefix: Diff.isResolved(olds) ? olds.subjectPrefix : (output?.subjectPrefix ?? ''),
        ownershipId: Diff.isResolved(olds) ? olds.ownershipId : (output?.ownershipId ?? ''),
      };
      return withManager(
        desired.servers,
        'archimancy-jetstream-stream-observer',
        credentials,
        manager => observeApplicationJetStreamStreamWithManager(manager, desired, output),
        assertRetirementCurrent, streamFailureObserver(id, 'readiness'), streamFailureObserver(id, 'readiness'),
      );
    }),
    reconcile: ({ id, news }) => Effect.tryPromise(() => withManager(
      news.servers,
      'archimancy-jetstream-stream-lifecycle',
      credentials,
      manager => reopenDigests ? observeReopenedJetStreamStream(manager, news, reopenDigests.get(id))
        : reconcileApplicationJetStreamStreamWithManager(manager, news),
      assertCurrent, streamFailureObserver(id, 'readiness'), streamFailureObserver(id, 'readiness'),
    )),
    delete: ({ id, olds, output }) => Effect.tryPromise(() => {
      const desired = {
        servers: Diff.isResolved(olds) ? olds.servers : output.servers,
        stream: output.stream,
        subjectPrefix: Diff.isResolved(olds) ? olds.subjectPrefix : output.subjectPrefix,
        ownershipId: Diff.isResolved(olds) ? olds.ownershipId : output.ownershipId,
      };
      return withManager(
        desired.servers,
        'archimancy-jetstream-stream-lifecycle',
        credentials,
        manager => deleteApplicationJetStreamStreamWithManager(manager, desired, output),
        assertRetirementCurrent, streamFailureObserver(id, 'retirement'), streamFailureObserver(id, 'retirement'),
      );
    }),
  });
}

export function applicationJetStreamStreamResourcePlan(
  input: ApplicationJetStreamStreamInput,
): ApplicationDeploymentContribution {
  const desired = validateResourceInput(input);
  return applicationJetStreamDeploymentPlan(desired);
}

export function applicationJetStreamStreamResourcesFromPlan(
  candidate: ApplicationDeploymentContribution,
) {
  const input = applicationJetStreamStreamInputFromPlan(candidate);
  const plan = applicationJetStreamStreamResourcePlan(input);
  if (digestApplicationDeploymentValue(candidate) !== digestApplicationDeploymentValue(plan)) {
    throw new Error('JetStream Stream contribution does not match its native resource contract.');
  }
  const props = {
    servers: input.servers,
    stream: input.stream,
    subjectPrefix: input.subjectPrefix,
    ownershipId: input.ownershipId,
  };
  const node = plan.nodes[0];
  if (!node) throw new Error('JetStream Stream contribution requires one native stream resource.');
  const resource = ApplicationJetStreamStream(node.id, props);
  return input.retention === 'retain'
    ? resource.pipe(retain())
    : resource.pipe(destroyResource());
}

export function applicationJetStreamStreamInputFromPlan(
  candidate: ApplicationDeploymentContribution,
): ApplicationJetStreamStreamInput {
  const node = candidate.nodes[0];
  if (candidate.nodes.length !== 1
    || candidate.edges.length
    || candidate.compositionFragments.length
    || candidate.physicalClaims?.length !== 1
    || !node
    || node.kind !== 'externalProvider'
    || node.spec.resourceType !== 'alchemy/JetStream/Stream'
    || !node.spec.configuration
    || node.lifecycle.ownership !== 'application') {
    throw new Error('JetStream Stream contribution requires exactly one native stream resource.');
  }
  const config = node.spec.configuration;
  const implementationId = node.id.endsWith('.stream')
    ? node.id.slice(0, -'.stream'.length)
    : '';
  return validateResourceInput({
    implementationId,
    servers: Array.isArray(config.servers) ? config.servers.map(String) : [],
    stream: String(config.stream ?? ''),
    subjectPrefix: String(config.subjectPrefix ?? ''),
    retention: node.lifecycle.deletion === 'delete' ? 'delete' : 'retain',
    ownershipId: String(config.ownershipId ?? ''),
  });
}

export interface ApplicationJetStreamStreamConnectionBinding {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly servers: readonly string[];
  readonly secret?: {
    readonly reference: ApplicationResourceRef;
    readonly values: Readonly<Record<string, string>>;
  };
}

export interface ApplicationJetStreamStreamPreparedDeployment {
  readonly application: string;
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly planDigest: string;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  readonly selectionAuthority: ApplicationSelectedImplementationExecution;
  readonly contribution: ApplicationDeploymentContribution;
  readonly connectionDigest: string;
}

const issuedSelections = new WeakMap<
  ApplicationJetStreamStreamPreparedDeployment,
  {
    readonly digest: string;
    readonly discoveredExecution: ReturnType<typeof issueApplicationImplementationExecutionFromDiscoveredApplication>;
    readonly credentials?: ApplicationJetStreamCredentials;
  }
>();

/**
 * Compiler-owned selected-plan preflight. It materializes graph/profile bindings,
 * compiles the registered contributor, and retains in-process selection authority.
 */
export function prepareApplicationJetStreamStreamDeployment(input: {
  readonly discovered: DiscoveredApplicationGraph;
  readonly implementationId: string;
  readonly connection: ApplicationJetStreamStreamConnectionBinding;
}): ApplicationJetStreamStreamPreparedDeployment {
  const connection = structuredClone(input.connection);
  const contributor = applicationJetStreamStreamContributor([{
    implementationId: connection.implementationId,
    configurationDigest: connection.configurationDigest,
    servers: connection.servers,
  }]);
  const issuedExecution = issueApplicationImplementationExecutionFromDiscoveredApplication(
    input.discovered,
    [contributor],
  );
  if (!isIssuedApplicationImplementationExecutionFromDiscovery(issuedExecution)) {
    invalid('SELECTED_DISCOVERY_EXECUTION_INVALID');
  }
  const plan = issuedExecution.plan;
  const implementation = unique(
    plan.implementations,
    candidate => candidate.id === input.implementationId,
  );
  if (!implementation
    || connection.implementationId !== implementation.id
    || connection.configurationDigest !== implementation.identity.configurationDigest) {
    invalid('SELECTED_CONNECTION_BINDING_INVALID');
  }
  const target = unique(
    issuedExecution.requirements.contributions,
    entry => entry.implementation.id === implementation.id,
  );
  const obligations = issuedExecution.requirements.requirements.filter(
    entry => entry.implementationId === implementation.id,
  );
  if (!target
    || obligations.length !== 2
    || canonicalJsonV1String(obligations.map(entry => entry.phase))
      !== canonicalJsonV1String(['apply', 'readiness'])
    || obligations.some(entry =>
      entry.contributionDigest !== digestApplicationDeploymentValue(target.contribution))) {
    invalid('SELECTED_REQUIREMENTS_INCOMPLETE');
  }
  const credentials = selectedCredentials(implementation, connection);
  const prepared = Object.freeze({
    application: plan.application,
    implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest,
    planDigest: digestApplicationDeploymentValue(plan),
    requirements: issuedExecution.requirements,
    requirementsDigest: issuedExecution.requirementsDigest,
    selectionAuthority: issuedExecution.selectionAuthority,
    contribution: deepFreeze(structuredClone(target.contribution)),
    connectionDigest: digestApplicationDeploymentValue({
      implementationId: connection.implementationId,
      configurationDigest: connection.configurationDigest,
      servers: connection.servers,
      ...(connection.secret ? { secret: connection.secret.reference } : {}),
    }),
  });
  issuedSelections.set(prepared, {
    digest: preparedDigest(prepared),
    discoveredExecution: issuedExecution,
    ...(credentials ? { credentials } : {}),
  });
  return prepared;
}

export interface ApplicationJetStreamStreamDeployment {
  readonly stack: ApplicationAlchemyStackIdentity;
  readonly stage: 'jetstream-stream';
  apply(): Promise<{
    readonly transaction: 'applied';
    readonly stream: ApplicationJetStreamStreamState;
    readonly planDigest: string;
  }>;
  ready(): Promise<ApplicationJetStreamStreamState>;
  destroy(): Promise<{ readonly transaction: 'destroyed'; readonly planDigest: string }>;
}

/** Maintained selected-implementation executor; no resource API is exposed to runtimes. */
export function createApplicationJetStreamStreamDeployment(options: {
  readonly prepared: ApplicationJetStreamStreamPreparedDeployment;
  readonly stateRoot: string;
  readonly owner?: string;
}): ApplicationJetStreamStreamDeployment {
  const issued = issuedSelections.get(options.prepared);
  if (!issued
    || issued.digest !== preparedDigest(options.prepared)
    || !isIssuedApplicationImplementationExecutionFromDiscovery(issued.discoveredExecution)
    || !isIssuedApplicationImplementationExecutionRequirements(
      options.prepared.requirements,
      options.prepared.requirementsDigest,
    )
    || !isIssuedSelectedApplicationImplementationExecution(
      options.prepared.selectionAuthority,
      options.prepared.selectionAuthority.selectedPlan,
      options.prepared.requirements,
      options.prepared.requirementsDigest,
    )) invalid('SELECTED_EXECUTION_INVALID');
  const contribution = structuredClone(options.prepared.contribution);
  const required = options.prepared.requirements.contributions.find(
    entry => entry.implementation.id === options.prepared.implementationId,
  )?.contribution;
  if (!required
    || digestApplicationDeploymentValue(required)
      !== digestApplicationDeploymentValue(contribution)) {
    invalid('SELECTED_CONTRIBUTION_INVALID');
  }
  const input = applicationJetStreamStreamInputFromPlan(contribution);
  const stack = applicationAlchemyStackIdentity({
    connection: {
      provider: 'nats-jetstream',
      cluster: input.servers.join(','),
      digest: digestApplicationDeploymentValue({ servers: input.servers }),
    },
    application: options.prepared.application,
    controlPlaneNamespace: 'jetstream',
    instance: input.stream,
    profile: options.prepared.selectionAuthority.selectedPlan.profile.id,
  }, 'direct');
  const stage = 'jetstream-stream' as const;
  const state = applicationAlchemyState({ root: options.stateRoot });
  const providers = applicationJetStreamStreamProviderLayer(issued.credentials);
  const effect = () => Stack(
    stack.key,
    { providers, state } as never,
    Effect.gen(function* () {
      const stream = yield* applicationJetStreamStreamResourcesFromPlan(contribution);
      return { stream };
    }),
  );
  return Object.freeze({
    stack,
    stage,
    apply: () => {
      assertCurrentDiscoveredExecution(issued.discoveredExecution);
      return withDeploymentLease(
        { stateRoot: options.stateRoot, ...(options.owner ? { owner: options.owner } : {}) },
        stack,
        async () => {
          const output = await runApplicationAlchemyEffect(
            deploy({ stack: effect(), stage, force: true }),
            { state },
          ) as { stream: ApplicationJetStreamStreamState };
          return {
            transaction: 'applied' as const,
            stream: output.stream,
            planDigest: options.prepared.planDigest,
          };
        },
      );
    },
    ready: () => {
      assertCurrentDiscoveredExecution(issued.discoveredExecution);
      return withDeploymentLease(
        { stateRoot: options.stateRoot, ...(options.owner ? { owner: options.owner } : {}) },
        stack,
        async () => {
          const retained = await Effect.runPromise(
            applicationAlchemyStateService({ root: options.stateRoot }).getOutput({
              stack: stack.key,
              stage,
            }),
          );
          const observed = await observeApplicationJetStreamStream({
            servers: input.servers,
            stream: input.stream,
            subjectPrefix: input.subjectPrefix,
            ownershipId: input.ownershipId,
          }, issued.credentials, retained);
          if (!observed) throw new Error(`JetStream Stream ${input.stream} is not ready.`);
          return observed;
        },
      );
    },
    destroy: () => {
      // Destroy intentionally requires the current discovery generation too.
      // A superseded deployment must use an accepted migration/current
      // projection rather than retaining implicit stale effect authority.
      assertCurrentDiscoveredExecution(issued.discoveredExecution);
      return withDeploymentLease(
        { stateRoot: options.stateRoot, ...(options.owner ? { owner: options.owner } : {}) },
        stack,
        async () => {
          await runApplicationAlchemyEffect(destroy({ stack: effect(), stage }), { state });
          return {
            transaction: 'destroyed' as const,
            planDigest: options.prepared.planDigest,
          };
        },
      );
    },
  });
}

function assertCurrentDiscoveredExecution(
  execution: ReturnType<typeof issueApplicationImplementationExecutionFromDiscoveredApplication>,
): void {
  if (!isIssuedApplicationImplementationExecutionFromDiscovery(execution)) {
    invalid('SELECTED_DISCOVERY_EXECUTION_STALE');
  }
}

export function applicationJetStreamStreamOwnershipId(input: {
  readonly implementationId: string;
  readonly stream: string;
  readonly subjectPrefix: string;
}): string {
  return applicationJetStreamDeploymentOwnershipId(input);
}

function selectedCredentials(
  implementation: ApplicationImplementationPlanNode,
  connection: ApplicationJetStreamStreamConnectionBinding,
): ApplicationJetStreamCredentials | undefined {
  const config = implementation.configuration;
  if (!isObject(config)) invalid('SELECTED_BINDING_INVALID');
  const reference = config.connectionSecret;
  const authMode = config.authMode ?? (reference === undefined ? undefined : 'token');
  if (reference === undefined && authMode === undefined) {
    if (connection.secret) invalid('SELECTED_CREDENTIAL_BINDING_UNUSED');
    return undefined;
  }
  if (!isResourceRef(reference)
    || (authMode !== 'token' && authMode !== 'userPassword')
    || !connection.secret
    || canonicalJsonV1String(connection.secret.reference) !== canonicalJsonV1String(reference)) {
    invalid('SELECTED_CREDENTIAL_BINDING_INVALID');
  }
  const value = (key: string): string => {
    const found = connection.secret?.values[key];
    if (typeof found !== 'string' || !found) invalid('SELECTED_CREDENTIAL_VALUE_MISSING');
    return found;
  };
  if (authMode === 'token') {
    return Object.freeze({
      kind: 'token',
      token: value(typeof config.tokenKey === 'string' ? config.tokenKey : 'token'),
    });
  }
  return Object.freeze({
    kind: 'userPassword',
    user: value(typeof config.userKey === 'string' ? config.userKey : 'user'),
    pass: value(typeof config.passwordKey === 'string' ? config.passwordKey : 'password'),
  });
}

function preparedDigest(prepared: ApplicationJetStreamStreamPreparedDeployment): string {
  return digestApplicationDeploymentValue({
    application: prepared.application,
    implementationId: prepared.implementationId,
    configurationDigest: prepared.configurationDigest,
    planDigest: prepared.planDigest,
    requirementsDigest: prepared.requirementsDigest,
    contribution: prepared.contribution,
    connectionDigest: prepared.connectionDigest,
  });
}

function validateResourceInput(
  input: ApplicationJetStreamStreamInput,
): ApplicationJetStreamStreamInput {
  if (!input.implementationId.trim() || !['retain', 'delete'].includes(input.retention)) {
    throw new TypeError('JetStream Stream implementationId and retention must be explicit.');
  }
  const desired = validateInput(input);
  return Object.freeze({
    ...desired,
    implementationId: input.implementationId,
    retention: input.retention,
  });
}

function validateInput<T extends {
  readonly servers: readonly string[];
  readonly stream: string;
  readonly subjectPrefix: string;
  readonly ownershipId: string;
}>(input: T): T {
  if (!input.servers.length
    || !input.stream.trim()
    || !input.subjectPrefix.trim()
    || !input.ownershipId.trim()
    || !/^[A-Za-z0-9_-]+$/u.test(input.stream)
    || !applicationJetStreamSubjectPrefixIsValid(input.subjectPrefix)) {
    throw new TypeError('JetStream Stream requires explicit servers, stream, subject prefix, and ownership identity.');
  }
  for (const server of input.servers) {
    if (server.includes('${') || server.includes('__KUBERNETES_REF___')) {
      throw new TypeError('JetStream Stream servers must be concrete credential-free nats:// host:port endpoints without unresolved installation references.');
    }
    const parsed = new URL(server);
    if (parsed.protocol !== 'nats:'
      || parsed.username
      || parsed.password
      || !parsed.hostname
      || !parsed.port) {
      throw new TypeError('JetStream Stream servers must be explicit credential-free nats:// host:port endpoints.');
    }
  }
  return structuredClone(input);
}

function compatibleState(
  info: StreamInfo,
  desired: ApplicationJetStreamStreamDesired,
): ApplicationJetStreamStreamState {
  const subjects = info.config.subjects ?? [];
  if (subjects.length !== 1
    || subjects[0] !== `${desired.subjectPrefix}.>`
    || info.config.storage !== StorageType.File
    || info.config.retention !== RetentionPolicy.Limits
    || info.config.num_replicas !== 1) {
    throw new Error(`Retained JetStream ${desired.stream} is incompatible with the declared stream; no data or configuration was changed.`);
  }
  if (info.config.metadata?.[ownershipMetadataKey] !== desired.ownershipId
    || typeof info.created !== 'string'
    || !info.created) {
    throw new Error(`JetStream Stream ${desired.stream} does not carry the selected deployment ownership identity; adoption is refused.`);
  }
  return Object.freeze({
    servers: Object.freeze([...desired.servers]),
    stream: desired.stream,
    subjectPrefix: desired.subjectPrefix,
    subjects: Object.freeze([...subjects]),
    storage: 'file',
    retention: 'limits',
    replicas: 1,
    ownershipId: desired.ownershipId,
    createdAt: info.created,
  });
}

export async function observeApplicationJetStreamStream(
  input: ApplicationJetStreamStreamDesired,
  credentials?: ApplicationJetStreamCredentials,
  retained?: unknown,
  assertCurrent?: () => Promise<void>,
  resourceId?: string,
): Promise<ApplicationJetStreamStreamState | undefined> {
  const desired = validateInput(input);
  const retainedState = retainedStreamState(retained, {
    ...desired,
    implementationId: 'retained-readiness',
    retention: 'retain',
  });
  return withManager(
    desired.servers,
    'archimancy-jetstream-stream-observer',
    credentials,
    manager => observeApplicationJetStreamStreamWithManager(manager, desired, retainedState),
    assertCurrent, resourceId ? streamFailureObserver(resourceId, 'readiness') : undefined,
    resourceId ? streamFailureObserver(resourceId, 'readiness') : undefined,
  );
}

/** @internal Shared readiness core; retained state is mandatory before observation. */
export async function readyApplicationJetStreamStreamWithManager(
  manager: Pick<JetStreamManager, 'streams'>,
  desired: ApplicationJetStreamStreamDesired,
  retainedOutput: unknown,
): Promise<ApplicationJetStreamStreamState | undefined> {
  const checked = validateInput(desired);
  const retained = retainedStreamState(retainedOutput, {
    ...checked,
    implementationId: 'retained-readiness',
    retention: 'retain',
  });
  return observeApplicationJetStreamStreamWithManager(manager, checked, retained);
}

function retainedStreamState(
  output: unknown,
  desired: ApplicationJetStreamStreamInput,
): ApplicationJetStreamStreamState {
  const candidate = isObject(output) && isObject(output.stream)
    ? output.stream
    : undefined;
  if (!candidate
    || !Array.isArray(candidate.servers)
    || candidate.servers.some(server => typeof server !== 'string')
    || candidate.servers.length !== desired.servers.length
    || candidate.servers.some((server, index) => server !== desired.servers[index])
    || candidate.stream !== desired.stream
    || candidate.subjectPrefix !== desired.subjectPrefix
    || !Array.isArray(candidate.subjects)
    || candidate.subjects.length !== 1
    || candidate.subjects[0] !== `${desired.subjectPrefix}.>`
    || candidate.storage !== 'file'
    || candidate.retention !== 'limits'
    || candidate.replicas !== 1
    || candidate.ownershipId !== desired.ownershipId
    || typeof candidate.createdAt !== 'string'
    || !candidate.createdAt) {
    throw new Error(`JetStream Stream ${desired.stream} has no compatible retained Alchemy creation identity.`);
  }
  return Object.freeze({
    servers: Object.freeze([...candidate.servers] as string[]),
    stream: candidate.stream,
    subjectPrefix: candidate.subjectPrefix,
    subjects: Object.freeze([...candidate.subjects] as string[]),
    storage: 'file',
    retention: 'limits',
    replicas: 1,
    ownershipId: candidate.ownershipId,
    createdAt: candidate.createdAt,
  });
}

export type JetStreamManagerFailureStep = 'connection-open' | 'manager-open' | 'manager-operation' | 'connection-close' | 'manager-currentness';
export type JetStreamStreamFailureStep = JetStreamManagerFailureStep | 'stream-info' | 'stream-add' | 'stream-delete' | 'currentness-before' | 'currentness-after';
export interface JetStreamRequestFailure { readonly step: JetStreamStreamFailureStep; readonly elapsedMs: number; }
export function registerJetStreamStreamRequestFailure(cause: unknown, resourceId: string,
  phase: 'readiness' | 'retirement', observation: JetStreamRequestFailure): void {
  registerApplicationFailureDiagnostic(cause, { class: 'Error', code: 'JETSTREAM_STREAM_REQUEST_FAILED',
    resourceId: resourceId.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), phase, reason: observation.step,
    requestElapsedMs: observation.elapsedMs,
    transportFailure: cause instanceof TimeoutError ? 'timeout' : cause instanceof ConnectionError ? 'connection' : 'unknown' });
}
function streamFailureObserver(resourceId: string, phase: 'readiness' | 'retirement') {
  return (cause: unknown, observation: JetStreamRequestFailure) => {
    try { registerJetStreamStreamRequestFailure(cause, resourceId, phase, observation); }
    catch { /* Observation cannot replace an operation or ownership failure. */ }
  };
}

/** @internal Shared transport; callers fence any additional API families per call. */
export async function withManager<T>(
  servers: readonly string[],
  name: string,
  credentials: ApplicationJetStreamCredentials | undefined,
  operation: (manager: JetStreamManager) => Promise<T>,
  assertCurrent?: () => Promise<void>,
  observeFailure?: (cause: unknown, observation: { readonly step: JetStreamManagerFailureStep; readonly elapsedMs: number }) => void,
  observeStreamFailure?: (cause: unknown, observation: JetStreamRequestFailure) => void,
): Promise<T> {
  const step = async <R>(name: JetStreamManagerFailureStep, action: () => Promise<R>): Promise<R> => {
    const began = performance.now();
    try { return await action(); }
    catch (cause) {
      try { observeFailure?.(cause, { step: name, elapsedMs: Math.max(0, Math.floor(performance.now() - began)) }); }
      catch { /* Reporting cannot change the exact thrown identity. */ }
      throw cause;
    }
  };
  validateInput({
    servers,
    stream: 'VALIDATION',
    subjectPrefix: 'validation',
    ownershipId: 'validation',
  });
  const deadline = Date.now() + 30_000;
  const connection = await step('connection-open', async () => {
    while (true) {
      try {
        await step('manager-currentness', async () => { await assertCurrent?.(); });
        const connected = await connect({
          servers: [...servers],
          timeout: Math.max(1, Math.min(1000, deadline - Date.now())),
          name,
          ...(credentials?.kind === 'token' ? { token: credentials.token } : {}),
          ...(credentials?.kind === 'userPassword'
            ? { user: credentials.user, pass: credentials.pass }
            : {}),
        });
        return connected;
      } catch (cause) {
        if (!(cause instanceof ConnectionError || cause instanceof TimeoutError)
          || Date.now() >= deadline) throw cause;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
  });
  let first: { readonly cause: unknown } | undefined;
  const close = async () => {
    try { await step('connection-close', async () => connection.close()); }
    catch (cause) {
      if (first) inheritApplicationFirstFailureDiagnostic(cause, first.cause);
      throw cause;
    }
  };
  try {
    await step('manager-currentness', async () => { await assertCurrent?.(); });
    const manager = await step('manager-open', async () => jetstreamManager(connection));
    return await step('manager-operation', () => operation(assertCurrent ? fencedApplicationJetStreamManager(manager, assertCurrent, observeStreamFailure) : manager));
  } catch (cause) { first = { cause }; throw cause; }
  finally { await close(); }
}

/** Borrow the application's epoch for each stream API call; never acquire another lease. */
export function fencedApplicationJetStreamManager<T extends { readonly streams: object }>(
  manager: T, assertCurrent: () => Promise<void>,
  observeFailure?: (cause: unknown, observation: JetStreamRequestFailure) => void,
): T {
  const streams = new Proxy(manager.streams, {
    get(target, key, receiver) {
      const member: unknown = Reflect.get(target, key, receiver);
      if (typeof member !== 'function') return member;
      // The lifecycle core uses these Promise-returning operations. Do not
      // turn synchronous iterators (for example streams.list()) into Promises.
      if (key !== 'info' && key !== 'add' && key !== 'delete') {
        return () => { throw new Error('JETSTREAM_BORROWED_SCOPE_API_UNSUPPORTED'); };
      }
      return async (...args: unknown[]) => {
        const step = async <R>(name: JetStreamStreamFailureStep, action: () => Promise<R>): Promise<R> => {
          const began = performance.now();
          try { return await action(); }
          catch (cause) {
            try { observeFailure?.(cause, { step: name, elapsedMs: Math.max(0, Math.floor(performance.now() - began)) }); }
            catch { /* Diagnostic isolation preserves the original operation/fence error. */ }
            throw cause;
          }
        };
        await step('currentness-before', assertCurrent);
        const request = key === 'info' ? 'stream-info' : key === 'add' ? 'stream-add' : 'stream-delete';
        const result: unknown = await step(request, async () => Reflect.apply(member, target, args));
        await step('currentness-after', assertCurrent);
        return result;
      };
    },
  });
  return new Proxy(manager, { get(target, key, receiver) {
    return key === 'streams' ? streams : Reflect.get(target, key, receiver);
  } });
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function isJetStreamCode(cause: unknown, code: number): boolean {
  return cause instanceof JetStreamApiError && cause.code === code;
}

function isResourceRef(value: unknown): value is ApplicationResourceRef {
  return isObject(value)
    && typeof value.apiVersion === 'string'
    && typeof value.kind === 'string'
    && typeof value.name === 'string'
    && (value.namespace === undefined || typeof value.namespace === 'string');
}

function unique<T>(items: readonly T[], predicate: (item: T) => boolean): T | undefined {
  const matches = items.filter(predicate);
  return matches.length === 1 ? matches[0] : undefined;
}

function invalid(code: string): never {
  throw new Error(code);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

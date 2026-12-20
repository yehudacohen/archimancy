import { parseApplicationRuntimeExecutionFiles, type ApplicationRuntimeExecutionFiles } from './runtime-execution-files.js';
import { sha256Hex, digestApplicationDeploymentValue } from './serialization.js';

export type ApplicationRuntimeArtifactRole =
  | 'processor'
  | 'lakehouse'
  | 'workflow'
  | 'reactive'
  | 'agent'
  | 'http'
  | 'mcp'
  | 'job'
  | 'operator';

/**
 * Framework-owned credential authorities available to generated runtimes.
 *
 * This is intentionally a closed semantic vocabulary rather than a bag of
 * environment-variable names. Target adapters decide how each credential is
 * materialized while the compiler records the exact variable name consumed by
 * the generated artifact.
 */
export type ApplicationFrameworkCredentialKind =
  | 'agent-query-context'
  | 'context'
  | 'cursor'
  | 'http-context'
  | 'internal-operation'
  | 'local-resource'
  | 'task-operation-context'
  | 'task-query-context'
  | 'task-query-authority'
  /** A runtime secret's request key, delivered only to the workflow workers that write it. */
  | 'runtime-secret-writer'
  /** A runtime secret's completion key, delivered only to its custodian reader's workload. */
  | 'runtime-secret-custodian';

export interface ApplicationFrameworkCredentialDependency {
  readonly kind: ApplicationFrameworkCredentialKind;
  readonly environmentName: string;
}

export interface ApplicationRuntimeArtifact {
  readonly nodeId: string;
  readonly name: string;
  readonly role: ApplicationRuntimeArtifactRole;
  readonly source: string;
  readonly digest: `sha256:${string}`;
  /** Compiler-authored HTTP readiness from the actual generated workload, not a role guess. */
  readonly readiness?: { readonly path: string; readonly port: number };
  /** A generated web gateway can prove readiness directly on a private Local listener. */
  readonly listenerHandoff?: 'loopback-http';
  /**
   * Executable semantic nodes deliberately co-located in this artifact.
   * Target compilers persist the resulting union on the physical workload;
   * an omitted list is resolved from the canonical graph for legacy bundles.
   */
  readonly executionNodeIds?: readonly string[];
  /** Exact database consumers used by emitted code; distinct from execution membership and grants. */
  readonly databaseConsumerNodeIds?: readonly string[];
  /** Exact declared SignalStore connection slot, present only when workflow code consumes signals. */
  readonly signalDatabaseConnectionEnvName?: string;
  /** Compiler-owned readers registered under the selected native contract; names only, no values. */
  readonly requiredNativeEnvironment?: {
    readonly apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1';
    readonly coverage: 'compiler-registered-readers';
    readonly environmentNames: readonly string[];
  };
  /** Imported host's scalar reader protocol; values still require selected non-secret configuration proofs. */
  readonly privateConfigurationDelivery?: 'environment';
  readonly manifest?: string;
  readonly container?: ApplicationRuntimeContainerArtifact;
  /**
   * Exact generated runtime services this artifact is allowed to call.
   *
   * The compiler records semantic receiver identities here; target compilers
   * hydrate their stable endpoint environment variables without exposing the
   * rest of the application's service-discovery namespace.
   */
  readonly runtimeEndpoints?: readonly ApplicationRuntimeEndpointDependency[];
  /** Exact framework credentials consumed by this generated executable. */
  readonly frameworkCredentials?: readonly ApplicationFrameworkCredentialDependency[];
  /** Exact callers of this workflow gateway, including their physical workload ownership. */
  readonly workflowGateway?: ApplicationWorkflowGatewayAuthority;
  /** Compiler-authored durable consumer policy; target lifecycle owns provisioning. */
  readonly eventConsumer?: ApplicationEventConsumerDependency;
  /**
   * Stream handlers this one process hosts (a named `processor.group`). Each
   * member keeps its own database consumers, and so its own connection and
   * login role, under its own environment scope (`applicationScopedEnvironmentName`).
   */
  readonly processGroupMembers?: readonly ApplicationRuntimeProcessGroupMember[];
}

export interface ApplicationRuntimeProcessGroupMember {
  readonly nodeId: string;
  /** `applicationEnvironmentScope(nodeId)`. */
  readonly scope: string;
  readonly databaseConsumerNodeIds: readonly string[];
  readonly requiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
}

export interface ApplicationEventConsumerDependency {
  readonly providerNodeId: string;
  readonly name: string;
  /** Subjects relative to the selected EventLog prefix, including the channel. */
  readonly filterSuffixes: readonly string[];
  readonly ackWaitMs: number;
  readonly maxDeliver: number;
  /** Processor capacity is resolved from its selected semantic graph node. */
  readonly maxAckPending: number | 'processorCapacity';
}

export function validateApplicationEventConsumer(value: ApplicationEventConsumerDependency): readonly string[] {
  if (!value || typeof value !== 'object') return ['event consumer must be an object'];
  const errors: string[] = [];
  if (typeof value.providerNodeId !== 'string' || !value.providerNodeId.trim()
    || typeof value.name !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value.name)) errors.push('event consumer requires exact provider and durable identities');
  if (!Array.isArray(value.filterSuffixes) || value.filterSuffixes.length === 0
    || value.filterSuffixes.some(filter => typeof filter !== 'string' || !/^(commands|events)\.[a-z0-9_-]+\.[a-z0-9_-]+\.>$/.test(filter))
    || new Set(value.filterSuffixes).size !== value.filterSuffixes.length) errors.push('event consumer requires unique bounded channel/contract filters');
  const limitFields: readonly ('ackWaitMs' | 'maxDeliver' | 'maxAckPending')[] = ['ackWaitMs', 'maxDeliver', 'maxAckPending'];
  for (const field of limitFields) {
    const limit = value[field];
    if (field === 'maxAckPending' && limit === 'processorCapacity') continue;
    if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit <= 0 || (field === 'ackWaitMs' && !Number.isSafeInteger(limit * 1_000_000))) errors.push(`event consumer ${field} must be a positive safe integer`);
  }
  return errors;
}

export interface ApplicationWorkflowGatewayAuthority {
  readonly endpoint: string;
  readonly namespace: string;
  /** Omission keeps startup-ready ordering; read-only observers use invocation. */
  readonly callers: readonly { readonly nodeId: string; readonly identity: string; readonly requiredAt?: 'startup' | 'invocation' }[];
}

export interface ApplicationRuntimeEndpointDependency {
  readonly nodeId: string;
  readonly environmentName: string;
  /** Omission preserves startup-ready ordering. Invocation endpoints retain projection without a startup edge. */
  readonly requiredAt?: 'startup' | 'invocation';
}

export interface ApplicationRuntimeContainerArtifact {
  /** Data-only emitted launch/build file set; not external-resolution or native reuse authority. */
  readonly executionFiles?: ApplicationRuntimeExecutionFiles;
  readonly image: string;
  readonly imageName: string;
  readonly tag: string;
  readonly baseImage: string;
  readonly contextPath: string;
  readonly dockerfilePath: string;
  readonly entrypoint: string;
  readonly command: readonly string[];
  readonly sourceDigest: `sha256:${string}`;
}

export function applicationRuntimeArtifactId(artifact: Pick<ApplicationRuntimeArtifact, 'role' | 'nodeId'>): string {
  return `${artifact.role}:${artifact.nodeId}`;
}

export function applicationRuntimeEndpointEnvironmentName(nodeId: string): string {
  if (!nodeId.trim()) throw new Error('Runtime endpoint nodeId must be non-empty.');
  return `ARCHIMANCY_RUNTIME_ENDPOINT_${sha256Hex(nodeId).slice(0, 20).toUpperCase()}`;
}

/** The environment scope of one member of a process group: its variables carry this scope's prefix. */
export function applicationEnvironmentScope(nodeId: string): string {
  if (!nodeId.trim()) throw new Error('Environment scope nodeId must be non-empty.');
  return `S${sha256Hex(nodeId).slice(0, 12).toUpperCase()}`;
}

/** The prefix of a group member's own variables in its group's process environment. */
export function applicationScopedEnvironmentPrefix(scope: string): string {
  if (!/^S[A-F0-9]{12}$/u.test(scope)) throw new Error('SCOPED_ENVIRONMENT_NAME_INVALID');
  return `ARCHIMANCY_SCOPE_${scope}__`;
}

/** A member's own name for a variable in its group's process environment; the group host passes it on as `name`. */
export function applicationScopedEnvironmentName(scope: string, name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)) throw new Error('SCOPED_ENVIRONMENT_NAME_INVALID');
  return `${applicationScopedEnvironmentPrefix(scope)}${name}`;
}

/** A Local connection is either the whole process's ('process') or one group member's (its scope). */
function memberScope(connection: { readonly environmentScopeIdentity?: string }): string | undefined {
  const scope = connection.environmentScopeIdentity;
  return scope === undefined || scope === 'process' ? undefined : scope;
}

/** A Local database connection slot's variable name in its workload's process. */
export function applicationLocalConnectionEnvironmentName(connection: { readonly connectionEnvName: string; readonly environmentScopeIdentity?: string }): string {
  const scope = memberScope(connection);
  return scope ? applicationScopedEnvironmentName(scope, connection.connectionEnvName) : connection.connectionEnvName;
}

/** What a Local connection's login role is named for: its workload, or one group member within it. */
export function applicationLocalConnectionRoleWorkload(connection: { readonly workloadIdentity: string; readonly environmentScopeIdentity?: string }): string {
  const scope = memberScope(connection);
  return scope ? `${connection.workloadIdentity}#${scope}` : connection.workloadIdentity;
}

/** Compiler-owned private dependency slot; not a separately installed resource. */
export function applicationPrivatePostgresConnectionIdentity(implementationId: string, alias: string): {
  readonly consumerNodeId: string; readonly environmentName: string;
} {
  if (!implementationId.trim() || !alias.trim()) throw new Error('PRIVATE_POSTGRES_CONNECTION_IDENTITY_INVALID');
  const digest = digestApplicationDeploymentValue({ kind: 'private-postgres/v1', implementationId, alias }).slice(7);
  return Object.freeze({ consumerNodeId: `private-postgres:${digest}`,
    environmentName: `ARCHIMANCY_PRIVATE_POSTGRES_${digest.toUpperCase()}` });
}

/** The connection a workflow worker that writes a runtime secret uses for the secret's database. */
export function applicationRuntimeSecretDatabaseEnvironmentName(secret: string): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(secret)) throw new Error('RUNTIME_SECRET_CONNECTION_ALIAS_INVALID');
  return `ARCHIMANCY_RUNTIME_SECRET_${secret.replaceAll('-', '_').toUpperCase()}_DATABASE_URL`;
}

/** The private connection slot a runtime secret reader uses for the secret's database. */
export function applicationRuntimeSecretConnectionAlias(secret: string): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(secret)) throw new Error('RUNTIME_SECRET_CONNECTION_ALIAS_INVALID');
  return `runtime-secret.${secret}`;
}

const runtimeSecretRequestKeyEnvironment = /^ARCHIMANCY_RUNTIME_SECRET_([A-Z][A-Z0-9_]{0,62})_(WRITER|CUSTODIAN)_KEY$/u;

/** The environment variable carrying a runtime secret's writer or custodian request key. */
export function applicationRuntimeSecretRequestKeyEnvironmentName(secret: string, role: 'writer' | 'custodian'): string {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(secret)) throw new Error('RUNTIME_SECRET_CONNECTION_ALIAS_INVALID');
  return `ARCHIMANCY_RUNTIME_SECRET_${secret.replaceAll('-', '_').toUpperCase()}_${role.toUpperCase()}_KEY`;
}

/** The runtime secret and role a request key environment variable belongs to, if it is one. */
export function applicationRuntimeSecretRequestKeyOf(environmentName: string):
  { readonly secret: string; readonly kind: 'runtime-secret-writer' | 'runtime-secret-custodian' } | undefined {
  const match = runtimeSecretRequestKeyEnvironment.exec(environmentName);
  if (!match?.[1] || !match[2]) return undefined;
  return Object.freeze({ secret: match[1].replaceAll('_', '-').toLowerCase(),
    kind: match[2] === 'WRITER' ? 'runtime-secret-writer' : 'runtime-secret-custodian' });
}

export function applicationFrameworkCredentialEnvironmentIsValid(
  dependency: ApplicationFrameworkCredentialDependency,
): boolean {
  const canonical = APPLICATION_FRAMEWORK_CREDENTIAL_ENVIRONMENTS[dependency.kind];
  if (dependency.kind === 'task-query-authority') return /^ARCHIMANCY_TASK_QUERY_AUTHORITY_[A-F0-9]{64}$/u.test(dependency.environmentName);
  if (dependency.kind === 'runtime-secret-writer' || dependency.kind === 'runtime-secret-custodian') {
    return applicationRuntimeSecretRequestKeyOf(dependency.environmentName)?.kind === dependency.kind;
  }
  if (dependency.kind !== 'cursor') return dependency.environmentName === canonical;
  if (!/^(?:ARCHIMANCY_[A-Z0-9_]*CURSOR[A-Z0-9_]*|[A-Z][A-Z0-9_]*_CURSOR_SECRET)$/u.test(dependency.environmentName)) return false;
  return !Object.entries(APPLICATION_FRAMEWORK_CREDENTIAL_ENVIRONMENTS)
    .some(([kind, environmentName]) => kind !== 'cursor' && environmentName === dependency.environmentName);
}

export function validateApplicationRuntimeArtifact(artifact: ApplicationRuntimeArtifact): readonly string[] {
  const errors: string[] = [];
  if (artifact.readiness && (typeof artifact.readiness.path !== 'string'
    || !/^\/(?!\/)[^?#\r\n\0]*$/u.test(artifact.readiness.path) || artifact.readiness.path.includes('${')
    || !Number.isSafeInteger(artifact.readiness.port) || artifact.readiness.port < 1 || artifact.readiness.port > 65535)) {
    errors.push('readiness requires an exact HTTP path and valid workload port');
  }
  if (artifact.listenerHandoff !== undefined && (artifact.role !== 'http'
    || artifact.listenerHandoff !== 'loopback-http' || artifact.readiness?.path !== '/__archimancy/v1/readyz')) {
    errors.push('listener handoff requires a generated HTTP application gateway');
  }
  if (artifact.eventConsumer) {
    if (artifact.role !== 'processor' && artifact.role !== 'lakehouse') errors.push('event consumer requires a processor or lakehouse artifact');
    errors.push(...validateApplicationEventConsumer(artifact.eventConsumer));
  }
  if (artifact.workflowGateway) {
    if (artifact.role !== 'workflow' || !artifact.workflowGateway.namespace.trim() || !/^http:\/\/[^/]+:[0-9]+$/u.test(artifact.workflowGateway.endpoint)) errors.push('workflow gateway requires a workflow artifact and namespace');
    const identities = new Set<string>();
    const nodes = new Set<string>();
    for (const caller of artifact.workflowGateway.callers) {
      if (!caller.nodeId.trim() || !caller.identity.trim() || identities.has(caller.identity) || nodes.has(caller.nodeId)) errors.push('workflow gateway callers must have unique non-empty workload and caller identities');
      if (caller.requiredAt !== undefined && caller.requiredAt !== 'startup' && caller.requiredAt !== 'invocation') errors.push('workflow gateway caller phase must be startup or invocation');
      identities.add(caller.identity); nodes.add(caller.nodeId);
    }
    if (identities.size === 0) errors.push('workflow gateway requires callers');
  }
  if (!artifact.name.trim() || !artifact.nodeId.trim()) errors.push('name and nodeId must be non-empty');
  if (artifact.executionNodeIds && (
    artifact.executionNodeIds.some((nodeId) => !nodeId.trim())
    || new Set(artifact.executionNodeIds).size !== artifact.executionNodeIds.length
  )) errors.push('executionNodeIds must contain unique non-empty semantic node identities');
  if (artifact.databaseConsumerNodeIds !== undefined && (!Array.isArray(artifact.databaseConsumerNodeIds)
    || artifact.databaseConsumerNodeIds.some(nodeId => typeof nodeId !== 'string' || !nodeId.trim())
    || new Set(artifact.databaseConsumerNodeIds).size !== artifact.databaseConsumerNodeIds.length)) {
    errors.push('databaseConsumerNodeIds must contain unique non-empty semantic consumer identities');
  }
  if (!/^sha256:[a-f0-9]{64}$/u.test(artifact.digest)) errors.push('digest must be a lowercase sha256 identity');
  const required = artifact.requiredNativeEnvironment;
  if (required !== undefined && (required?.apiVersion !== 'archimancy.requiredNativeEnvironment/v1alpha1'
    || required.coverage !== 'compiler-registered-readers' || !Array.isArray(required.environmentNames)
    || required.environmentNames.length > 1024
    || required.environmentNames.some(name => typeof name !== 'string' || name.length > 256 || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name))
    || new Set(required.environmentNames).size !== required.environmentNames.length)) {
    errors.push('required native environment must contain unique bounded registered reader names');
  }

  if (artifact.processGroupMembers !== undefined) errors.push(...validateProcessGroupMembers(artifact));
  if (artifact.signalDatabaseConnectionEnvName !== undefined && (artifact.role !== 'workflow'
    || typeof artifact.signalDatabaseConnectionEnvName !== 'string'
    || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(artifact.signalDatabaseConnectionEnvName))) {
    errors.push('signal database slot requires a workflow artifact and an exact environment name');
  }
  if (artifact.privateConfigurationDelivery !== undefined && (artifact.role !== 'http'
    || artifact.privateConfigurationDelivery !== 'environment')) errors.push('private scalar delivery requires an HTTP environment reader');
  if (artifact.container) {
    if (artifact.container.executionFiles !== undefined && !parseApplicationRuntimeExecutionFiles(artifact.container.executionFiles)) errors.push('container.executionFiles must be an exact supported emitted file contract');
    if (!/^sha256:[a-f0-9]{64}$/u.test(artifact.container.sourceDigest)) errors.push('container.sourceDigest must be a lowercase sha256 identity');
    if (!artifact.container.contextPath || !artifact.container.dockerfilePath || artifact.container.command.length === 0) errors.push('container build and command metadata must be complete');
  }
  const endpointNames = new Set<string>();
  for (const endpoint of artifact.runtimeEndpoints ?? []) {
    if (!endpoint.nodeId.trim()) errors.push('runtime endpoint nodeId must be non-empty');
    if (endpoint.requiredAt !== undefined && endpoint.requiredAt !== 'startup' && endpoint.requiredAt !== 'invocation') {
      errors.push('runtime endpoint requiredAt must be startup or invocation');
    }
    if (endpoint.environmentName !== applicationRuntimeEndpointEnvironmentName(endpoint.nodeId)) {
      errors.push(`runtime endpoint ${endpoint.nodeId} has a noncanonical environment name`);
    }
    if (endpointNames.has(endpoint.environmentName)) errors.push(`runtime endpoint environment ${endpoint.environmentName} is repeated`);
    endpointNames.add(endpoint.environmentName);
  }
  const credentialNames = new Set<string>();
  for (const credential of artifact.frameworkCredentials ?? []) {
    if (!APPLICATION_FRAMEWORK_CREDENTIAL_KINDS.has(credential.kind)) {
      errors.push(`framework credential kind ${String(credential.kind)} is unsupported`);
    }
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(credential.environmentName)) {
      errors.push(`framework credential ${credential.kind} has an invalid environment name`);
    } else if (APPLICATION_FRAMEWORK_CREDENTIAL_KINDS.has(credential.kind)
      && !applicationFrameworkCredentialEnvironmentIsValid(credential)) {
      errors.push(`framework credential ${credential.kind} has a noncanonical environment name`);
    }
    if (credentialNames.has(credential.environmentName)) {
      errors.push(`framework credential environment ${credential.environmentName} is repeated`);
    }
    credentialNames.add(credential.environmentName);
  }
  return errors;
}

function validateProcessGroupMembers(artifact: ApplicationRuntimeArtifact): readonly string[] {
  const members = artifact.processGroupMembers;
  if (!Array.isArray(members) || members.length === 0 || members.length > 64 || artifact.role !== 'reactive'
    || artifact.requiredNativeEnvironment !== undefined) {
    return ['process group members require a reactive artifact with 1..64 members and member-owned native environment'];
  }
  const errors: string[] = [];
  const nodes = new Set<string>();
  for (const member of members) {
    let scope: string | undefined;
    try { scope = applicationEnvironmentScope(member.nodeId); } catch { scope = undefined; }
    if (typeof member.nodeId !== 'string' || nodes.has(member.nodeId) || member.scope !== scope
      || !Array.isArray(member.databaseConsumerNodeIds) || new Set(member.databaseConsumerNodeIds).size !== member.databaseConsumerNodeIds.length
      || member.databaseConsumerNodeIds.some((nodeId: unknown) => typeof nodeId !== 'string' || !nodeId.trim())) {
      errors.push('process group members require unique node identities, their canonical scope and unique database consumers');
    }
    nodes.add(member.nodeId);
    const required = member.requiredNativeEnvironment;
    if (required !== undefined && (required.apiVersion !== 'archimancy.requiredNativeEnvironment/v1alpha1'
      || required.coverage !== 'compiler-registered-readers' || !Array.isArray(required.environmentNames)
      || required.environmentNames.some((name: unknown) => typeof name !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name)))) {
      errors.push('process group member native environment must list registered reader names');
    }
  }
  const executions = [...(artifact.executionNodeIds ?? [])].sort();
  const consumers = [...(artifact.databaseConsumerNodeIds ?? [])].sort();
  const memberConsumers = [...new Set(members.flatMap(member => member.databaseConsumerNodeIds ?? []))].sort();
  if (JSON.stringify(executions) !== JSON.stringify([...nodes].sort())
    || JSON.stringify(consumers) !== JSON.stringify(memberConsumers)) {
    errors.push('process group executions and database consumers must be exactly its members\'');
  }
  return errors;
}

const APPLICATION_FRAMEWORK_CREDENTIAL_KINDS: ReadonlySet<string> = new Set([
  'agent-query-context',
  'context',
  'cursor',
  'http-context',
  'internal-operation',
  'local-resource',
  'task-operation-context',
  'task-query-context',
  'task-query-authority',
  'runtime-secret-writer',
  'runtime-secret-custodian',
]);

const APPLICATION_FRAMEWORK_CREDENTIAL_ENVIRONMENTS: Readonly<Record<ApplicationFrameworkCredentialKind, string>> = {
  'agent-query-context': 'ARCHIMANCY_AGENT_QUERY_CONTEXT_SECRET',
  context: 'ARCHIMANCY_CONTEXT_SECRET',
  cursor: 'ARCHIMANCY_CURSOR_SECRET',
  'http-context': 'ARCHIMANCY_HTTP_CONTEXT_SECRET',
  'internal-operation': 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
  'local-resource': 'ARCHIMANCY_LOCAL_RESOURCE_TOKEN',
  'task-operation-context': 'ARCHIMANCY_TASK_OPERATION_CONTEXT_SECRET',
  'task-query-context': 'ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET',
  'task-query-authority': 'ARCHIMANCY_TASK_QUERY_AUTHORITY',
  'runtime-secret-writer': 'ARCHIMANCY_RUNTIME_SECRET_WRITER_KEY',
  'runtime-secret-custodian': 'ARCHIMANCY_RUNTIME_SECRET_CUSTODIAN_KEY',
};

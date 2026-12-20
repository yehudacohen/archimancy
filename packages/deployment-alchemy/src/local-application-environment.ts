import { isApplicationLocalHatchetCredentialCapability, type ApplicationLocalHatchetCredentialCapability } from './local-hatchet-artifacts.js';
import { isApplicationLocalS3CredentialCapability, type ApplicationLocalS3CredentialCapability } from './local-s3-artifacts.js';
import { isApplicationLocalRivetEngineCredentialCapability, type ApplicationLocalRivetEngineCredentialCapability } from './local-rivet-engine-artifacts.js';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isProxy } from 'node:util/types';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { applicationLocalConnectionEnvironmentName, applicationLocalConnectionRoleWorkload, applicationRuntimeSecretDatabaseEnvironmentName, applicationRuntimeSecretRequestKeyOf, localPrivateCredentialBindingsEnvironment, type ApplicationLocalRuntimeWorkloadContract, type ApplicationFrameworkCredentialDependency } from '@archimancy/deployment-contract';
import type { ApplicationProcessProps } from './application-process-resource.js';
import type { ApplicationLocalPostgresRuntimeBindingCapability } from './local-postgres-connection.js';
import type { readApplicationLocalPrivateCredentials } from './local-application-private-credentials.js';
import { applicationPostgresRoleNames, applicationPostgresWorkloadRoleName, type PostgresPrivilegedSetupRoles, type PostgresWorkloadRole } from '@archimancy/operations/postgres-privileged-setup';

function snapshotLocalRuntimeStateScope(value: { readonly root: string; readonly application: string; readonly profile: string } | undefined) {
  if (value === undefined) return;
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_INVALID');
  const fields = Object.getOwnPropertyDescriptors(value), keys = ['root', 'application', 'profile'];
  if (Reflect.ownKeys(fields).length !== keys.length || keys.some(key => !fields[key]?.enumerable || !Object.hasOwn(fields[key], 'value'))) {
    throw new Error('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_INVALID');
  }
  const root: unknown = fields.root?.value, application: unknown = fields.application?.value, profile: unknown = fields.profile?.value;
  if (typeof root !== 'string' || root.length > 32768 || !isAbsolute(root) || resolve(root) !== root || root === dirname(root)
    || /[\\\0\r\n]/u.test(root) || typeof application !== 'string' || !application.trim() || application.length > 4096
    || /[\0\r\n]/u.test(application) || typeof profile !== 'string' || !profile.trim() || profile.length > 4096 || /[\0\r\n]/u.test(profile)) {
    throw new Error('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_INVALID');
  }
  const identity = createHash('sha256').update(JSON.stringify(['archimancy.localRuntimeState/v1', application, profile])).digest('hex');
  return Object.freeze({ application, profile, directory: join(root, 'application-runtime-state', identity) });
}

/**
 * @internal Exact compiler slots in the current API lifetime, never ambient
 * environment forwarding or serialized provider values. The API retains this
 * resolver across complete-root updates. With a retained runtime state scope,
 * framework keys (cursor, context and the other signing secrets) live in that
 * scope, so a reopen against the same retained data accepts cursors and signed
 * references issued before the stop. Without one, a new lifetime has new keys.
 * Each workload connects to a database as its own login role
 * (docs/per-workload-postgres-roles.md), whose password is kept the same way;
 * a workload whose connection names a deferred store keeps the provider-owned
 * runtime role.
 */
export function createLocalApplicationEnvironment(
  native: ReadonlyMap<string, ApplicationLocalPostgresRuntimeBindingCapability>,
  objects: ReadonlyMap<string, ApplicationLocalS3CredentialCapability> = new Map(),
  workflows: ReadonlyMap<string, ApplicationLocalHatchetCredentialCapability> = new Map(),
  /** Fixed enclosing Root reader. Only source metadata goes to the child. */
  readPrivateCredentials?: (workloads: ApplicationLocalRuntimeWorkloadContract, workloadIdentity: string) =>
    ReturnType<typeof readApplicationLocalPrivateCredentials>,
  /** Fixed enclosing API owner, never an application/request environment map.
   * The operational state root outlives emitted generations and their updates. */
  runtimeState?: { readonly root: string; readonly application: string; readonly profile: string },
  /** Admin tokens of application-owned Rivet engines, by implementation. */
  rivetEngines: ReadonlyMap<string, ApplicationLocalRivetEngineCredentialCapability> = new Map(),
  /** Host environment read only for explicitly declared AWS STS federation slots (profile and config paths). */
  hostEnvironment: Readonly<Record<string, string | undefined>> = process.env,
) {
  const stateScope = snapshotLocalRuntimeStateScope(runtimeState);
  let current: ApplicationLocalRuntimeWorkloadContract | undefined;
  const credentials = new Map<string, string>();
  const retainedKeys = stateScope ? retainedLocalFrameworkCredentials(stateScope.directory) : undefined;
  const frameworkKey = (key: string) => {
    let value = credentials.get(key);
    if (value) return;
    value = retainedKeys?.read(key) ?? randomBytes(32).toString('base64url');
    credentials.set(key, value);
    retainedKeys?.keep(key, value);
  };
  const privateValues = new Map<string, Readonly<Record<string, string>>>();
  const generations = new Map<string, { readonly compiled: ApplicationLocalRuntimeWorkloadContract;
    readonly process: ApplicationLocalRuntimeWorkloadContract['processes'][number] }>();
  // Local shares one key per role across all gateways. A workflow or job
  // worker signs its task queries with the target gateway's task-query
  // authority; on Local that is the same key the gateway verifies with
  // (ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET), as Kubernetes projects one Secret
  // to both.
  // Runtime secret request keys are one per secret and role.
  const credentialKey = ({ kind, environmentName }: ApplicationFrameworkCredentialDependency) => {
    if (kind === 'runtime-secret-writer' || kind === 'runtime-secret-custodian') {
      const key = applicationRuntimeSecretRequestKeyOf(environmentName);
      if (key?.kind !== kind) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_CREDENTIAL_UNRESOLVED');
      return `${kind}:${key.secret}`;
    }
    return kind === 'http-context' ? 'context' : kind === 'task-query-authority' || kind === 'agent-query-context' ? 'task-query-context' : kind;
  };
  /** Request keys for each runtime secret that a selected workload writes, by the database it lives in. */
  const runtimeSecretRequestKeys = (workloads: ApplicationLocalRuntimeWorkloadContract) => {
    const keys = new Map<string, Map<string, { readonly writerKey: Buffer; readonly custodianKey: Buffer }>>();
    for (const process of workloads.processes) {
      for (const requirement of process.artifact.frameworkCredentials ?? []) {
        if (requirement.kind !== 'runtime-secret-writer') continue;
        const secret = applicationRuntimeSecretRequestKeyOf(requirement.environmentName)?.secret;
        const connection = secret === undefined ? undefined : workloads.connections.find(candidate => candidate.workloadIdentity === process.nodeId
          && candidate.connectionEnvName === applicationRuntimeSecretDatabaseEnvironmentName(secret));
        if (!secret || !connection) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RUNTIME_SECRET_DATABASE_UNRESOLVED');
        const writer = `runtime-secret-writer:${secret}`, custodian = `runtime-secret-custodian:${secret}`;
        frameworkKey(writer); frameworkKey(custodian);
        const writerValue = credentials.get(writer), custodianValue = credentials.get(custodian);
        if (!writerValue || !custodianValue) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_CREDENTIAL_UNRESOLVED');
        const database = keys.get(connection.implementationId) ?? new Map();
        database.set(secret, { writerKey: Buffer.from(writerValue, 'base64url'), custodianKey: Buffer.from(custodianValue, 'base64url') });
        keys.set(connection.implementationId, database);
      }
    }
    return keys;
  };
  /** The login role of each workload and database whose stores all use migrations; deferred ones keep the runtime role. */
  // PostgreSQL roles are server-wide: names carry the application and its environment (the profile).
  const roleScope = () => {
    if (!stateScope) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_UNRESOLVED');
    return stateScope;
  };
  // A process group member's connection has its own role, named for the member within its workload.
  const workloadRoleOf = (connection: ApplicationLocalRuntimeWorkloadContract['connections'][number]) => connection.deferredStores.length
    ? undefined : applicationPostgresWorkloadRoleName(roleScope().application, roleScope().profile,
      applicationLocalConnectionRoleWorkload(connection), connection.implementationId);
  const workloadRolePassword = (role: string) => {
    const key = `postgres-workload:${role}`;
    frameworkKey(key);
    const value = credentials.get(key);
    if (!value) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_CREDENTIAL_UNRESOLVED');
    return value;
  };
  const workloadRoleUrl = (binding: ApplicationLocalPostgresRuntimeBindingCapability, role: string) => {
    const url = new URL(binding.environmentValue());
    url.username = role;
    url.password = workloadRolePassword(role);
    return url.toString();
  };
  return Object.freeze({
    current() { return current; },
    /**
     * The runtime secret request keys the privileged setup installs in one
     * database: the same retained keys the writers and custodian receive.
     */
    runtimeSecretRequestKeys(workloads: ApplicationLocalRuntimeWorkloadContract, implementationId: string) {
      if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_AUTHORITY_INVALID');
      return Object.freeze([...(runtimeSecretRequestKeys(workloads).get(implementationId) ?? new Map())]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([secret, keys]) => Object.freeze({ secret, ...keys })));
    },
    /** Every workload login role in one database, with its exact tables, for the privileged setup and grants. */
    workloadRoles(workloads: ApplicationLocalRuntimeWorkloadContract, implementationId: string): readonly PostgresWorkloadRole[] {
      if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_AUTHORITY_INVALID');
      const roles = new Map<string, PostgresWorkloadRole>();
      for (const connection of workloads.connections) {
        const role = connection.implementationId === implementationId ? workloadRoleOf(connection) : undefined;
        if (!role || roles.has(role)) continue;
        roles.set(role, Object.freeze({ role, password: workloadRolePassword(role), tables: connection.tables, functions: connection.functions }));
      }
      return Object.freeze([...roles.values()].sort((left, right) => left.role.localeCompare(right.role)));
    },
    /** Workloads of one database that keep the runtime role, with the stores that still create schemas at startup. */
    deferredWorkloadRoles(workloads: ApplicationLocalRuntimeWorkloadContract, implementationId: string) {
      const deferred = new Map<string, readonly string[]>();
      for (const connection of workloads.connections) {
        if (connection.implementationId === implementationId && connection.deferredStores.length) deferred.set(connection.workloadIdentity, connection.deferredStores);
      }
      return Object.freeze([...deferred].sort(([left], [right]) => left.localeCompare(right)).map(([workload, stores]) => Object.freeze({ workload, stores })));
    },
    /**
     * One database's owner and runtime roles: the owner named for this
     * application environment, the runtime role the database was created with.
     */
    postgresRoles(implementationId: string): PostgresPrivilegedSetupRoles {
      const binding = native.get(implementationId);
      if (!binding) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_DATABASE_UNREADY');
      return Object.freeze({ ownerRole: applicationPostgresRoleNames(roleScope().application, roleScope().profile).ownerRole, runtimeRole: binding.role });
    },
    /** A workload role's connection URL, for its readiness check. */
    workloadRoleUrl(implementationId: string, role: string): string {
      const binding = native.get(implementationId);
      if (!binding) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_DATABASE_UNREADY');
      return workloadRoleUrl(binding, role);
    },
    select(workloads: ApplicationLocalRuntimeWorkloadContract) {
      if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_AUTHORITY_INVALID');
      if (workloads.processes.some(process => process.props.environmentNames.some(name =>
        name === 'ARCHIMANCY_ACTOR_STATE_PATH' || name === 'ARCHIMANCY_SCHEDULE_STATE_PATH'
        || name === 'ARCHIMANCY_LAKEHOUSE_STATE_ROOT'))
        && (!stateScope || workloads.profile !== stateScope.profile)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_UNRESOLVED');
      current = workloads;
      for (const gateway of workloads.workflowGateways ?? []) {
        for (const caller of gateway.callers) {
          const key = `workflow-caller:${caller.workloadIdentity}:${caller.identity}`;
          if (!credentials.has(key)) credentials.set(key, randomBytes(32).toString('base64url'));
        }
      }
      for (const process of workloads.processes) {
        generations.set(process.props.configurationDigest, { compiled: workloads, process });
        for (const requirement of process.artifact.frameworkCredentials ?? []) frameworkKey(credentialKey(requirement));
      }
    },
    redactedValues(props: ApplicationProcessProps): Readonly<Record<string, string>> {
      const selected = generations.get(props.configurationDigest);
      if (!selected) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_AUTHORITY_INVALID');
      // Only declared secrets are redacted. Configuration entries, including
      // provider-private settings, are declared non-secret and stay readable.
      if (selected.process.privateCredentials?.length && !privateValues.has(props.configurationDigest)) {
        throw new Error('LOCAL_APPLICATION_PRIVATE_CREDENTIAL_UNREADY');
      }
      // Provider libraries commonly trim token files or split PEM/line values.
      // Protect those exact derived forms too; never normalize hydration bytes.
      return Object.fromEntries(Object.entries(privateValues.get(props.configurationDigest) ?? {})
        .flatMap(([key, value]) => {
          const variants = new Set<string>();
          for (const part of [value, ...value.split(/\r\n|[\r\n]/u)]) {
            for (const variant of [part, part.replace(/^\uFEFF/u, ''), part.trim()]) if (/\S/u.test(variant)) variants.add(variant);
          }
          return [...variants].map((variant, index) => [index === 0 ? key : `normalized:${key}:${index}`, variant]);
        }));
    },
    async resolve(props: ApplicationProcessProps): Promise<Readonly<Record<string, string>>> {
      const selected = generations.get(props.configurationDigest);
      if (!selected || !isIssuedLocalRuntimeWorkloadContributions(selected.compiled)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_AUTHORITY_INVALID');
      const { compiled, process } = selected;
      if (!process || !process.artifact.readiness) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_PROCESS_UNKNOWN');
      const actorState = process.props.environmentNames.includes('ARCHIMANCY_ACTOR_STATE_PATH');
      const scheduleState = process.props.environmentNames.includes('ARCHIMANCY_SCHEDULE_STATE_PATH');
      const lakehouseState = process.props.environmentNames.includes('ARCHIMANCY_LAKEHOUSE_STATE_ROOT');
      // Declared only for runtime secret reader workloads; writers never get it.
      const runtimeSecretKeys = process.props.environmentNames.includes('ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH');
      if ((actorState || scheduleState || lakehouseState || runtimeSecretKeys) && (!stateScope || compiled.profile !== stateScope.profile)) {
        throw new Error('LOCAL_APPLICATION_ENVIRONMENT_STATE_SCOPE_UNRESOLVED');
      }
      const values: Record<string, string> = {};
      const put = (name: string, value: string) => {
        if (Object.hasOwn(values, name) && values[name] !== value) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_SLOT_CONFLICT');
        values[name] = value;
      };
      if (process.privateCredentials?.length) {
        if (!readPrivateCredentials) throw new Error('LOCAL_APPLICATION_PRIVATE_CREDENTIAL_READER_REQUIRED');
        const read = await readPrivateCredentials(compiled, process.nodeId);
        // Whitespace-only credentials cannot be safely redacted.
        if (Object.values(read.values).some(value => !/\S/u.test(value))) throw new Error('LOCAL_APPLICATION_PRIVATE_CREDENTIAL_EMPTY');
        privateValues.set(props.configurationDigest, Object.freeze({ ...read.values }));
        put(localPrivateCredentialBindingsEnvironment, JSON.stringify(read.sources));
      }
      for (const name of ['PORT', 'ARCHIMANCY_HTTP_PORT', 'ARCHIMANCY_HEALTH_PORT']) put(name, new URL(process.props.healthUrl).port);
      if (props.environmentNames.includes('ARCHIMANCY_DEPLOYMENT_TARGET')) put('ARCHIMANCY_DEPLOYMENT_TARGET', 'local');
      if (actorState && stateScope) put('ARCHIMANCY_ACTOR_STATE_PATH', join(stateScope.directory, 'actors.json'));
      if (scheduleState && stateScope) put('ARCHIMANCY_SCHEDULE_STATE_PATH', join(stateScope.directory, 'schedules.json'));
      if (lakehouseState && stateScope) put('ARCHIMANCY_LAKEHOUSE_STATE_ROOT', join(stateScope.directory, 'lakehouse'));
      if (runtimeSecretKeys && stateScope) put('ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH', join(stateScope.directory, 'runtime-secret-keys.json'));
      if (props.environmentNames.includes('ARCHIMANCY_PROFILE_VARIANT')) {
        const profile = compiled.profile;
        if (!profile?.trim() || /[\0\r\n]/u.test(profile)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_PROFILE_UNRESOLVED');
        put('ARCHIMANCY_PROFILE_VARIANT', profile);
      }
      // Only the issued compiler contract can reserve this slot. Never forward
      // an ambient HOST that could expose the local application publicly.
      if (process.props.environmentNames.includes('HOST')) put('HOST', '127.0.0.1');
      for (const connection of compiled.connections.filter(connection => connection.workloadIdentity === process.nodeId)) {
        const binding = native.get(connection.implementationId);
        if (!binding) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_DATABASE_UNREADY');
        const role = workloadRoleOf(connection);
        put(applicationLocalConnectionEnvironmentName(connection), role ? workloadRoleUrl(binding, role) : binding.environmentValue());
      }
      for (const connection of compiled.eventLogs ?? []) {
        if (connection.workloadIdentity !== process.nodeId) continue;
        put('ARCHIMANCY_NATS_SERVERS', JSON.stringify(connection.servers));
        put('ARCHIMANCY_NATS_STREAM', connection.stream);
        put('ARCHIMANCY_NATS_SUBJECT_PREFIX', connection.subjectPrefix);
      }
      for (const connection of compiled.objectStores ?? []) {
        if (connection.workloadIdentity !== process.nodeId) continue;
        const capability = objects.get(connection.implementationId);
        if (!isApplicationLocalS3CredentialCapability(capability) || capability.artifacts.configFile !== `${connection.artifactDirectory}/s3.json`) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_OBJECT_STORAGE_UNREADY');
        const credential = capability.credentials();
        put('AWS_ACCESS_KEY_ID', credential.accessKeyId);
        put('AWS_SECRET_ACCESS_KEY', credential.secretAccessKey);
      }
      // Workloads declaring AWS STS workload identity federation receive only the
      // explicit profile name and INI/executable lookup paths — never static host
      // AWS keys or API keys — so STS resolves the named profile without being
      // hijacked by local object-storage credentials.
      const hostValue = (raw: string | undefined, fallback = '') => {
        const value = raw ?? fallback;
        if (value.includes('\0')) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_PROFILE_UNRESOLVED');
        return value;
      };
      if (props.environmentNames.includes('ARCHIMANCY_AWS_STS_PROFILE')) {
        put('ARCHIMANCY_AWS_STS_PROFILE', hostValue(hostEnvironment.ARCHIMANCY_AWS_STS_PROFILE?.trim() || hostEnvironment.AWS_PROFILE?.trim(), ''));
      }
      if (props.environmentNames.includes('HOME')) put('HOME', hostValue(hostEnvironment.HOME, ''));
      if (props.environmentNames.includes('PATH')) put('PATH', hostValue(hostEnvironment.PATH, '/usr/bin:/bin'));
      if (props.environmentNames.includes('AWS_CONFIG_FILE')) put('AWS_CONFIG_FILE', hostValue(hostEnvironment.AWS_CONFIG_FILE, ''));
      if (props.environmentNames.includes('AWS_SHARED_CREDENTIALS_FILE')) put('AWS_SHARED_CREDENTIALS_FILE', hostValue(hostEnvironment.AWS_SHARED_CREDENTIALS_FILE, ''));
      for (const connection of compiled.rivetEngines ?? []) {
        if (connection.workloadIdentity !== process.nodeId) continue;
        const capability = rivetEngines.get(connection.implementationId);
        if (!isApplicationLocalRivetEngineCredentialCapability(capability) || capability.artifacts.directory !== connection.artifactDirectory) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RIVET_ENGINE_UNREADY');
        put('ARCHIMANCY_RIVET_TOKEN', capability.token());
      }
      for (const connection of compiled.workflows ?? []) {
        if (connection.workloadIdentity !== process.nodeId) continue;
        const capability = workflows.get(connection.implementationId);
        if (!isApplicationLocalHatchetCredentialCapability(capability) || capability.artifacts.directory !== connection.artifactDirectory) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_WORKFLOW_UNREADY');
        put('HATCHET_CLIENT_TOKEN', capability.credentials().token);
      }
      for (const requirement of process.artifact.frameworkCredentials ?? []) {
        const value = credentials.get(credentialKey(requirement));
        if (!value) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_CREDENTIAL_UNRESOLVED');
        put(requirement.environmentName, value);
      }
      for (const endpoint of process.artifact.runtimeEndpoints ?? []) {
        const receiver = compiled.processes.filter(candidate => candidate.artifact.nodeId === endpoint.nodeId);
        if (receiver.length !== 1 || !receiver[0]?.artifact.readiness) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_ENDPOINT_UNRESOLVED');
        put(endpoint.environmentName, new URL(receiver[0].props.healthUrl).origin);
      }
      const authority = compiled.localResourceAuthority;
      if (authority?.workloadIdentity === process.nodeId) {
        put('ARCHIMANCY_LOCAL_RESOURCE_STATE_PATH', authority.statePath);
        put('ARCHIMANCY_LOCAL_OPERATOR_ARTIFACTS', '[]');
      }
      const gateways = compiled.workflowGateways ?? [];
      const owned = gateways.find(gateway => gateway.workloadIdentity === process.nodeId);
      const called = gateways.filter(gateway => gateway.callers.some(caller => caller.workloadIdentity === process.nodeId));
      const callerToken = (caller: { readonly workloadIdentity: string; readonly identity: string }) => {
        const value = credentials.get(`workflow-caller:${caller.workloadIdentity}:${caller.identity}`);
        if (!value) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_WORKFLOW_CREDENTIAL_UNRESOLVED');
        return value;
      };
      if (owned) {
        const resource = compiled.processes.find(candidate => candidate.nodeId === authority?.workloadIdentity);
        if (!resource) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_WORKFLOW_AUTHORITY_UNRESOLVED');
        put('ARCHIMANCY_LOCAL_RESOURCE_URL', new URL(resource.props.healthUrl).origin);
        put('ARCHIMANCY_LOCAL_WORKFLOW_CALLERS', JSON.stringify(owned.callers.map(caller => ({ caller: caller.identity, token: callerToken(caller) }))));
        put('ARCHIMANCY_WORKFLOW_NAMESPACE', owned.namespace);
        put('ARCHIMANCY_WORKFLOW_POD_NAME', process.nodeId);
        put('ARCHIMANCY_WORKFLOW_GATEWAY_PORT', new URL(owned.localEndpoint).port);
      }
      if (called.length) {
        const callers = called.flatMap(gateway => gateway.callers.filter(caller => caller.workloadIdentity === process.nodeId));
        if (new Set(callers.map(caller => caller.identity)).size !== 1) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_WORKFLOW_CALLER_AMBIGUOUS');
        const caller = callers[0];
        if (!caller) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_WORKFLOW_CALLER_AMBIGUOUS');
        put('ARCHIMANCY_LOCAL_WORKFLOW_CALLER_TOKEN', callerToken(caller));
        put('ARCHIMANCY_LOCAL_WORKFLOW_GATEWAYS', JSON.stringify(Object.fromEntries(called.map(gateway => [gateway.endpoint, gateway.localEndpoint]))));
      }
      // Issuer-resolved non-secret settings of a referenced external
      // runtime-only provider, and the literal callable runtime environment of
      // an in-process provider, exactly as compiled into the issued contract.
      for (const entry of process.configuration ?? []) if (entry.delivery !== 'privateFile') put(entry.environmentName, entry.value);
      if (Object.keys(values).length !== props.environmentNames.length
        || props.environmentNames.some(name => !Object.hasOwn(values, name))) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_INCOMPLETE');
      return Object.freeze(values);
    },
  });
}

const retainedCredentialFile = 'framework-credentials.json';
const retainedCredentialVersion = 'archimancy.localFrameworkCredentials/v1';

/** @internal Framework signing keys kept in the retained runtime state scope.
 * Owner-only file, written atomically; a damaged file refuses rather than
 * silently issuing new keys. */
export function retainedLocalFrameworkCredentials(directory: string) {
  const path = join(directory, retainedCredentialFile);
  const values = new Map<string, string>();
  // Read on demand, so a lifetime opened after another one stopped sees the
  // keys it kept, and a write merges with what is already retained.
  const load = () => {
    let stat: ReturnType<typeof lstatSync>;
    try { stat = lstatSync(path); }
    catch (cause) { if (cause instanceof Error && 'code' in cause && cause.code === 'ENOENT') return; throw cause; }
    if (!stat.isFile() || (stat.mode & 0o077) !== 0) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RETAINED_CREDENTIALS_INVALID');
    let parsed: unknown;
    try { parsed = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RETAINED_CREDENTIALS_INVALID'); }
    const keys = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? Reflect.get(parsed, 'keys') : undefined;
    if (!parsed || typeof parsed !== 'object' || Reflect.get(parsed, 'version') !== retainedCredentialVersion
      || !keys || typeof keys !== 'object' || Array.isArray(keys)) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RETAINED_CREDENTIALS_INVALID');
    for (const [key, value] of Object.entries(keys)) {
      if (!/^(?:[a-z-]{1,64}|runtime-secret-(?:writer|custodian):[a-z][a-z0-9-]{0,62}|postgres-workload:archimancy_w_[a-f0-9]{24})$/u.test(key) || typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/u.test(value)) {
        throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RETAINED_CREDENTIALS_INVALID');
      }
      if (!values.has(key)) values.set(key, value);
    }
  };
  const write = () => {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const temporary = join(directory, `.${retainedCredentialFile}.${randomUUID()}.tmp`);
    const descriptor = openSync(temporary, 'wx', 0o600);
    try {
      writeSync(descriptor, JSON.stringify({ version: retainedCredentialVersion, keys: Object.fromEntries([...values].sort()) }));
      fsyncSync(descriptor);
    } finally { closeSync(descriptor); }
    renameSync(temporary, path);
  };
  return Object.freeze({
    read(key: string) { if (!values.has(key)) load(); return values.get(key); },
    keep(key: string, value: string) {
      load();
      if (values.has(key) && values.get(key) !== value) throw new Error('LOCAL_APPLICATION_ENVIRONMENT_RETAINED_CREDENTIALS_CHANGED');
      if (values.get(key) === value) return;
      values.set(key, value); write();
    },
  });
}

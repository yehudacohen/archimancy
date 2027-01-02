import type { ApplicationGraph, ApplicationImplementationPlan, ApplicationSatelliteNode, ApplicationTaskObjectOperation, JsonObject, JsonValue } from '@archimancy/core';
import {
  type ApplicationEksProductBindings,
  type ApplicationEksProductLakehouseAccess,
  type ApplicationEksProductLakehouseOperation,
  type ApplicationEksProductObjectAccess,
  type ApplicationRuntimeArtifact,
  applicationEksProductLakehouseAccessAnnotation,
  applicationEksProductObjectAccessAnnotation,
  applicationEksProductTaskObjectOperationsAnnotation,
  applicationEksProductWorkloadSecretName,
  applicationLocalConnectionEnvironmentName,
  applicationLocalConnectionRoleWorkload,
  applicationPostgresWorkloadRoleName,
  applicationRuntimeArtifactId,
  isApplicationEksProductObjectOperations,
  sha256Hex,
} from '@archimancy/deployment-contract';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import {
  applicationCommandBookkeepingPublicStreamWindowEnv,
  applicationCommandBookkeepingReplayWindowEnv,
} from '@archimancy/operations';
import {
  applicationPostgresMaxLifetimeEnvironment,
  applicationPostgresPoolingEnvironment,
  applicationPostgresReadOnlyEnvironment,
} from '@archimancy/archimancy/postgres-runtime-contract';
const operationCatalogActivationEnvironment = 'ARCHIMANCY_OPERATION_CATALOG_ACTIVATION';
const rivetWorkflowRetentionSecondsEnv = 'ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS';
const rivetIdempotencyRetentionSecondsEnv = 'ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS';
const rivetWorkflowShardsEnv = 'ARCHIMANCY_RIVET_WORKFLOW_SHARDS';
const scopedEnvironmentPrefixPattern = /^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__/u;

interface PartitionedContainerEnv {
  readonly unscoped: readonly JsonObject[];
  readonly unscopedNames: ReadonlySet<string>;
  readonly scopes: ReadonlyMap<string, readonly JsonObject[]>;
}

function partitionContainerEnv(env: readonly JsonValue[]): PartitionedContainerEnv {
  const unscoped: JsonObject[] = [];
  const unscopedNames = new Set<string>();
  const scopes = new Map<string, JsonObject[]>();
  for (const variable of env) {
    const entry = object(variable);
    if (!entry || typeof entry.name !== 'string') continue;
    const match = entry.name.match(scopedEnvironmentPrefixPattern);
    if (!match) {
      unscoped.push(entry);
      unscopedNames.add(entry.name);
      continue;
    }
    const prefix = match[0];
    const plainName = entry.name.slice(prefix.length);
    if (!plainName) continue;
    const entries = scopes.get(prefix) ?? [];
    entries.push({ ...entry, name: plainName });
    scopes.set(prefix, entries);
  }
  return { unscoped, unscopedNames, scopes };
}

function effectiveScopedContainerEnv(
  unscoped: readonly JsonObject[],
  scoped: readonly JsonObject[],
): { readonly entries: readonly JsonObject[]; readonly names: ReadonlySet<string>; readonly scopedNames: ReadonlySet<string> } {
  const byName = new Map<string, JsonObject>();
  for (const entry of unscoped) {
    if (typeof entry.name === 'string') byName.set(entry.name, entry);
  }
  const scopedNames = new Set<string>();
  for (const entry of scoped) {
    if (typeof entry.name === 'string') {
      byName.set(entry.name, entry);
      scopedNames.add(entry.name);
    }
  }
  return { entries: [...byName.values()], names: new Set(byName.keys()), scopedNames };
}
import {
  isRivetEnvoyHostEnvironment,
  withRivetSqliteMemoryBudgets,
} from '../application-workload-resources.js';
import type { TypeKroCompositionResource } from './index.js';

/** Bind product workload identities using the Local grant inputs and the EKS product plan. */
export function bindEksProductWorkloads(
  resources: readonly TypeKroCompositionResource[],
  bindings: ApplicationEksProductBindings,
  graph: ApplicationGraph,
  plan: ApplicationImplementationPlan,
  artifacts: readonly ApplicationRuntimeArtifact[],
): readonly TypeKroCompositionResource[] {
  if (graph.metadata.name !== bindings.application || graph.metadata.namespace !== bindings.namespace) {
    throw new Error('PRODUCT_PLATFORM_BINDINGS_MISMATCH: the product bindings belong to a different application or namespace.');
  }
  const workloads = new Map(artifacts.map(artifact => [`runtime:${applicationRuntimeArtifactId(artifact)}`, artifact]));
  const runtimeByName = new Map(artifacts.map(artifact => [artifact.name, artifact]));
  const inboxSchedule = bindings.inbox && graph.nodes.find(node => node.kind === 'schedule'
    && node.definition.id === bindings.inbox?.scheduleId && node.definition.configuration === 'fixed');
  const inboxWorkload = inboxSchedule && artifacts.find(artifact => artifact.nodeId === `schedule-control.${graph.metadata.name}`
    && artifact.databaseConsumerNodeIds?.includes(inboxSchedule.id));
  if (bindings.inbox && !inboxWorkload) throw new Error('PRODUCT_MAIL_INBOX_WORKLOAD_UNRESOLVED: receiving requires the selected fixed schedule workload.');
  const workloadRoles = new Map<string, Map<string, string>>();
  const workloadEndpoints = new Map<string, Map<string, 'read-service' | 'read-pooler'>>();
  const localEndpointByRole = new Map<string, 'read-service' | 'read-pooler'>();
  const deferred = new Map<string, Set<string>>();
  for (const connection of applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts })) {
    const workload = workloads.get(connection.workloadIdentity);
    if (!workload) throw new Error('PRODUCT_DATABASE_WORKLOAD_UNRESOLVED: a connection has no owning emitted workload.');
    const { name } = workload;
    const slot = applicationLocalConnectionEnvironmentName(connection);
    if (connection.deferredStores.length > 0) {
      const active = deferred.get(name) ?? new Set<string>();
      active.add(slot);
      deferred.set(name, active);
      if (graph.nodes.some(node => node.id === workload.nodeId
        && node.kind === 'gateway' && node.layout?.reason === 'authority')) {
        throw new Error(`PRODUCT_DATABASE_WORKLOAD_ROLE_REQUIRED: ${name} cannot use an application runtime role in an authority partition.`);
      }
      continue;
    }
    const slots = workloadRoles.get(name) ?? new Map<string, string>();
    const role = applicationPostgresWorkloadRoleName(bindings.application, bindings.environment,
      applicationLocalConnectionRoleWorkload(connection), connection.implementationId);
    if (slots.has(slot) && slots.get(slot) !== role) {
      throw new Error(`PRODUCT_DATABASE_WORKLOAD_AMBIGUOUS: ${name} declares different roles for ${slot}.`);
    }
    slots.set(slot, role);
    workloadRoles.set(name, slots);
    if (connection.databaseEndpoint) {
      const endpoints = workloadEndpoints.get(name) ?? new Map<string, 'read-service' | 'read-pooler'>();
      const existingSlotEndpoint = endpoints.get(slot);
      if (existingSlotEndpoint && existingSlotEndpoint !== connection.databaseEndpoint) {
        throw new Error(`PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS: ${name} declares conflicting databaseEndpoint values for ${slot} (${existingSlotEndpoint} vs ${connection.databaseEndpoint}).`);
      }
      endpoints.set(slot, connection.databaseEndpoint);
      workloadEndpoints.set(name, endpoints);
      const roleKey = `${name}\0${role}`;
      const existingRoleEndpoint = localEndpointByRole.get(roleKey);
      if (existingRoleEndpoint && existingRoleEndpoint !== connection.databaseEndpoint) {
        throw new Error(`PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS: ${name} declares conflicting databaseEndpoint values for role ${role} (${existingRoleEndpoint} vs ${connection.databaseEndpoint}).`);
      }
      localEndpointByRole.set(roleKey, connection.databaseEndpoint);
    }
  }
  const databaseSecrets = new Set(bindings.databases.map(database => database.connectionSecret.name));
  // Databases whose workload roles connect through the pooler: a process that reads one runs on a transaction-pooled session.
  const pooledSecrets = new Set(bindings.databases.filter(database => database.pooling === 'transaction').map(database => database.connectionSecret.name));
  const workloadEndpointByKey = new Map<string, 'read-service' | 'read-pooler'>();
  for (const database of bindings.databases) {
    for (const workload of database.workloads) {
      if (workload.databaseEndpoint) {
        workloadEndpointByKey.set(`${database.connectionSecret.name}\0${workload.role}`, workload.databaseEndpoint);
      }
    }
  }
  const seen = new Set<string>();
  const rewrite = <T extends JsonObject>(resource: T): T => {
    const spec = object(resource.spec);
    if (resource.kind === 'ResourceGraphDefinition' && Array.isArray(spec?.resources)) {
      return { ...resource, spec: { ...spec, resources: spec.resources.map(entry => {
        const node = object(entry);
        const template = object(node?.template);
        return template ? { ...node, template: rewrite(template) } : entry;
      }) } };
    }
    const metadata = object(resource.metadata);
    const name = metadata?.name;
    if (typeof name !== 'string'
      || (resource.kind !== 'Deployment' && resource.kind !== 'StatefulSet' && resource.kind !== 'Job')) return resource;
    const template = object(spec?.template);
    const pod = object(template?.spec);
    if (!pod) return resource;
    const slots = workloadRoles.get(name);
    const tenant = metadata?.namespace === bindings.namespace;
    const component = object(metadata?.labels)?.['app.kubernetes.io/component'];
    const artifact = runtimeByName.get(name);
    const injectBookkeepingRetention = tenant && component === 'command-processor' && bindings.bookkeepingRetention !== undefined;
    const hasHatchetWorkflowEnv = (env: readonly JsonObject[], existingNames: ReadonlySet<string>): boolean => (
      existingNames.has('HATCHET_CLIENT_HOST_PORT')
      || existingNames.has('HATCHET_CLIENT_API_URL')
      || env.some(entry => entry.name === 'ARCHIMANCY_WORKFLOW_ENGINE' && entry.value !== 'rivet')
    );
    const isRivetWorkflowContainerEnv = (
      env: readonly JsonObject[],
      existingNames: ReadonlySet<string>,
      allowBareComponentFallback: boolean,
    ): boolean => {
      if (env.some(entry => entry.name === 'ARCHIMANCY_WORKFLOW_ENGINE' && entry.value === 'rivet')) {
        return true;
      }
      if (!allowBareComponentFallback || component !== 'workflow-worker') return false;
      return !hasHatchetWorkflowEnv(env, existingNames);
    };
    const isRivetWorkflowShardsContainerEnv = (
      env: readonly JsonObject[],
      existingNames: ReadonlySet<string>,
      allowBareComponentFallback: boolean,
    ): boolean => {
      if (isRivetWorkflowContainerEnv(env, existingNames, allowBareComponentFallback)) return true;
      if (hasHatchetWorkflowEnv(env, existingNames)) return false;
      return existingNames.has('ARCHIMANCY_RIVET_WORKFLOW_POOL')
        || existingNames.has('ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS');
    };
    const envHasMatchingScope = (
      env: readonly JsonValue[],
      predicate: (entries: readonly JsonObject[], names: ReadonlySet<string>, allowBareComponentFallback: boolean) => boolean,
    ): boolean => {
      const partitioned = partitionContainerEnv(env);
      if (predicate(partitioned.unscoped, partitioned.unscopedNames, partitioned.scopes.size === 0)) return true;
      for (const scoped of partitioned.scopes.values()) {
        const effective = effectiveScopedContainerEnv(partitioned.unscoped, scoped);
        if (predicate(effective.entries, effective.names, false)) return true;
      }
      return false;
    };
    const matchesPodContainerEnv = (
      predicate: (entries: readonly JsonObject[], names: ReadonlySet<string>, allowBareComponentFallback: boolean) => boolean,
    ): boolean => (
      Array.isArray(pod.containers) && pod.containers.some(container => {
        const env = object(container)?.env;
        if (!Array.isArray(env)) return component === 'workflow-worker';
        return envHasMatchingScope(env, predicate);
      })
    );
    const injectWorkflowRetention = tenant && bindings.workflowRetention !== undefined
      && matchesPodContainerEnv(isRivetWorkflowContainerEnv);
    const injectWorkflowShards = tenant && bindings.workflowShards !== undefined
      && matchesPodContainerEnv(isRivetWorkflowShardsContainerEnv);
    const generated = tenant && (artifact !== undefined || component === 'application-host' || component === 'migration' || component === 'satellite-hub');
    const annotations = object(metadata?.annotations);
    const storageAccess = tenant && bindings.objects
      ? applicationEksStorageAccess(bindings.objects, pod, `${resource.kind}/${name}`, annotations, artifact) : undefined;
    const inboxAccount = tenant && name === inboxWorkload?.name && bindings.inbox
      ? inboxServiceAccount(pod, bindings.inbox.serviceAccount) : undefined;
    // The receiving role holds the product's attachment store itself, so the workload keeps one Pod Identity account.
    if (storageAccess && inboxAccount && !bindings.inbox?.attachmentStore) {
      throw new Error('PRODUCT_MAIL_POD_IDENTITY_CONFLICT: the receiving workload uses object storage that its mail role does not hold.');
    }
    const lakehouseAccess = tenant && bindings.lakehouse
      ? applicationEksLakehouseAccess(bindings.lakehouse, pod, `${resource.kind}/${name}`, artifact, graph, object(metadata?.labels)) : undefined;
    if (!slots && !storageAccess && !inboxAccount && !lakehouseAccess && !generated && !injectBookkeepingRetention && !injectWorkflowRetention && !injectWorkflowShards) return resource;
    const rolesBySecret = new Map<string, Set<string>>();
    for (const value of [...(Array.isArray(pod.containers) ? pod.containers : []), ...(Array.isArray(pod.initContainers) ? pod.initContainers : [])]) {
      const env = object(value)?.env;
      if (!Array.isArray(env)) continue;
      for (const variable of env) {
        const element = object(variable);
        const ref = object(object(element?.valueFrom)?.secretKeyRef);
        if (typeof element?.name !== 'string' || typeof ref?.name !== 'string' || !databaseSecrets.has(ref.name)) continue;
        const role = slots?.get(element.name);
        if (!role) continue;
        const roles = rolesBySecret.get(ref.name) ?? new Set<string>();
        roles.add(role);
        rolesBySecret.set(ref.name, roles);
      }
    }
    const containers = (values: JsonValue | undefined, isInitContainer: boolean) => Array.isArray(values) ? values.map(container => {
      const entry = object(container);
      if (!entry) return container;
      const security = generated ? { securityContext: {
        allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }, ...object(entry.securityContext),
      } } : {};
      if (!Array.isArray(entry.env)) return { ...entry, ...security };
      let pooled = false;
      let readService = false;
      let readPooler = false;
      const injected: JsonValue[] = [];
      const jobDatabaseSecretNames = new Map<string, string>();
      const rewritten = entry.env.map(variable => {
        const env = object(variable);
        if (typeof env?.name !== 'string') return variable;
        const from = object(env.valueFrom);
        const ref = object(from?.secretKeyRef);
        const bySlot = slots?.get(env.name);
        const candidates = typeof ref?.name === 'string' ? rolesBySecret.get(ref.name) : undefined;
        const [only] = candidates ?? [];
        const role = bySlot ?? (deferred.get(name)?.has(env.name) ? undefined : candidates?.size === 1 ? only : undefined);
        if (!role) return variable;
        if (typeof ref?.name !== 'string' || ref.key !== 'uri' || !databaseSecrets.has(ref.name)) {
          throw new Error(`PRODUCT_DATABASE_WORKLOAD_SECRET_UNRESOLVED: ${name} ${env.name} does not reference a declared product database.`);
        }
        seen.add(`${name}\0${env.name}`);
        // First-pass CLI compilation calls bindEksProductWorkloads before bindings.databases[].workloads
        // is populated, so read connection.databaseEndpoint from local workload connections directly and
        // fail closed if both sources specify conflicting endpoints.
        const localEndpoint = bySlot
          ? workloadEndpoints.get(name)?.get(env.name)
          : localEndpointByRole.get(`${name}\0${role}`);
        const bindingEndpoint = workloadEndpointByKey.get(`${ref.name}\0${role}`);
        if (localEndpoint && bindingEndpoint && localEndpoint !== bindingEndpoint) {
          throw new Error(`PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS: ${name} ${env.name} resolves conflicting databaseEndpoint values (${localEndpoint} vs ${bindingEndpoint}).`);
        }
        const endpoint = localEndpoint ?? bindingEndpoint;
        if (endpoint === 'read-service') readService = true;
        else if (endpoint === 'read-pooler') {
          readPooler = true;
          pooled = true;
        } else if (pooledSecrets.has(ref.name)) {
          pooled = true;
        }
        const workloadSecretName = applicationEksProductWorkloadSecretName(ref.name, role);
        if (artifact?.role === 'job') {
          jobDatabaseSecretNames.set(env.name, workloadSecretName);
        }
        return { ...env, valueFrom: { ...from, secretKeyRef: { ...ref, name: workloadSecretName } } };
      });
      const existingEnvNames = new Set(rewritten.flatMap(variable => {
        const envName = object(variable)?.name;
        return typeof envName === 'string' ? [envName] : [];
      }));
      if (jobDatabaseSecretNames.size > 0) {
        const primaryJobDatabaseSecret = jobDatabaseSecretNames.get('DATABASE_URL');
        if (primaryJobDatabaseSecret && !existingEnvNames.has('ARCHIMANCY_JOB_DATABASE_SECRET_NAME')) {
          injected.push({ name: 'ARCHIMANCY_JOB_DATABASE_SECRET_NAME', value: primaryJobDatabaseSecret });
        }
        if (!existingEnvNames.has('ARCHIMANCY_JOB_DATABASE_SECRET_NAMES')) {
          const ordered = Object.fromEntries(
            [...jobDatabaseSecretNames.entries()].sort(([left], [right]) => left.localeCompare(right)),
          );
          injected.push({ name: 'ARCHIMANCY_JOB_DATABASE_SECRET_NAMES', value: JSON.stringify(ordered) });
        }
      }
      // The runtime reads this to keep session-bound features (LISTEN) off a transaction-pooled connection.
      if (pooled && !existingEnvNames.has(applicationPostgresPoolingEnvironment)) {
        injected.push({ name: applicationPostgresPoolingEnvironment, value: 'transaction' });
      }
      // Workloads routed to read-only endpoints (`read-service` or `read-pooler`) must skip catalog activation,
      // audit/observation writes, and model-change positioning writes so standbys never raise 25006.
      if ((readService || readPooler) && !existingEnvNames.has(applicationPostgresReadOnlyEnvironment)) {
        injected.push({ name: applicationPostgresReadOnlyEnvironment, value: 'true' });
      }
      if ((readService || readPooler) && !existingEnvNames.has(operationCatalogActivationEnvironment)) {
        injected.push({ name: operationCatalogActivationEnvironment, value: 'verify' });
      }
      // Workloads routed directly to CNPG's `<cluster>-r` Service recycle connections quickly so sticky TCP
      // sockets rebalance back onto a restarted standby.
      if (readService && !existingEnvNames.has(applicationPostgresMaxLifetimeEnvironment)) {
        injected.push({ name: applicationPostgresMaxLifetimeEnvironment, value: '90' });
      }
      if (!isInitContainer && injectBookkeepingRetention && bindings.bookkeepingRetention) {
        const { replayWindowSeconds, publicStreamWindowSeconds } = bindings.bookkeepingRetention;
        if (replayWindowSeconds !== undefined && !existingEnvNames.has(applicationCommandBookkeepingReplayWindowEnv)) {
          injected.push({ name: applicationCommandBookkeepingReplayWindowEnv, value: String(replayWindowSeconds) });
        }
        if (publicStreamWindowSeconds !== undefined && !existingEnvNames.has(applicationCommandBookkeepingPublicStreamWindowEnv)) {
          injected.push({ name: applicationCommandBookkeepingPublicStreamWindowEnv, value: String(publicStreamWindowSeconds) });
        }
      }
      if (!isInitContainer && (injectWorkflowRetention || injectWorkflowShards)) {
        const partitioned = partitionContainerEnv(rewritten);
        const allowBareComponentFallback = partitioned.scopes.size === 0;
        const injectedUnscoped = new Set<string>();
        const pushScopedOrUnscoped = (
          prefix: string,
          name: string,
          value: string,
          scopedNames?: ReadonlySet<string>,
        ) => {
          if (partitioned.unscopedNames.has(name)) return;
          if (!prefix) {
            if (injectedUnscoped.has(name)) return;
            injectedUnscoped.add(name);
            injected.push({ name, value });
            return;
          }
          if (injectedUnscoped.has(name) || scopedNames?.has(name)) return;
          injected.push({ name: `${prefix}${name}`, value });
        };
        const projectWorkflowEnv = (
          prefix: string,
          entries: readonly JsonObject[],
          names: ReadonlySet<string>,
          bareFallback: boolean,
          scopedNames?: ReadonlySet<string>,
        ) => {
          if (injectWorkflowRetention && bindings.workflowRetention && isRivetWorkflowContainerEnv(entries, names, bareFallback)) {
            const { workflowRetentionSeconds, idempotencyRetentionSeconds } = bindings.workflowRetention;
            if (workflowRetentionSeconds !== undefined) {
              pushScopedOrUnscoped(prefix, rivetWorkflowRetentionSecondsEnv, String(workflowRetentionSeconds), scopedNames);
            }
            if (idempotencyRetentionSeconds !== undefined) {
              pushScopedOrUnscoped(prefix, rivetIdempotencyRetentionSecondsEnv, String(idempotencyRetentionSeconds), scopedNames);
            }
          }
          if (injectWorkflowShards && bindings.workflowShards !== undefined && isRivetWorkflowShardsContainerEnv(entries, names, bareFallback)) {
            pushScopedOrUnscoped(prefix, rivetWorkflowShardsEnv, String(bindings.workflowShards), scopedNames);
          }
        };
        projectWorkflowEnv('', partitioned.unscoped, partitioned.unscopedNames, allowBareComponentFallback);
        for (const [prefix, scoped] of partitioned.scopes) {
          const effective = effectiveScopedContainerEnv(partitioned.unscoped, scoped);
          projectWorkflowEnv(prefix, effective.entries, effective.names, false, effective.scopedNames);
        }
      }
      const baseEnv = injected.length > 0 ? [...rewritten, ...injected] : rewritten;
      const containerResources = object(entry.resources);
      const containerLimits = object(containerResources?.limits);
      const memoryLimit = typeof containerLimits?.memory === 'string' ? containerLimits.memory : undefined;
      let finalEnv: readonly JsonValue[] = baseEnv;
      if (!isInitContainer && tenant && memoryLimit !== undefined) {
        const envObjects = baseEnv.flatMap((item) => {
          const record = object(item);
          return record ? [record] : [];
        });
        if (isRivetEnvoyHostEnvironment(envObjects)) {
          const budgeted = withRivetSqliteMemoryBudgets(envObjects, { limits: { memory: memoryLimit } });
          const converted: JsonObject[] = baseEnv.flatMap((item) => {
            const record = object(item);
            if (!record) return [];
            const name = record.name;
            if (typeof name !== 'string') return [record];
            const updated = budgeted.find((candidate) => candidate.name === name);
            if (name === 'NODE_OPTIONS' && updated && typeof updated.value === 'string' && updated.value !== record.value) {
              return [{ ...record, value: updated.value }];
            }
            return [record];
          });
          for (const candidate of budgeted) {
            const name = candidate.name;
            if (typeof name !== 'string' || typeof candidate.value !== 'string') continue;
            if (!envObjects.some((record) => record.name === name)) {
              converted.push({ name, value: candidate.value });
            }
          }
          finalEnv = converted;
        }
      }
      return { ...entry, ...security, env: finalEnv };
    }) : values;
    const boundServiceAccount = inboxAccount ?? storageAccess?.serviceAccount ?? lakehouseAccess?.serviceAccount;
    const podSpec = {
      ...pod,
      ...(boundServiceAccount ? { serviceAccountName: boundServiceAccount } : {}),
      ...(generated ? { securityContext: {
        runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' }, ...object(pod.securityContext),
      } } : {}),
      ...(Array.isArray(pod.containers) ? { containers: containers(pod.containers, false) ?? [] } : {}),
      ...(Array.isArray(pod.initContainers) ? { initContainers: containers(pod.initContainers, true) ?? [] } : {}),
    };
    const nextAnnotations = {
      ...annotations,
      ...(inboxAccount ? { 'archimancy.com/eks-mail-inbox-service-account': inboxAccount } : {}),
      ...(!inboxAccount && storageAccess ? { [applicationEksProductObjectAccessAnnotation]: JSON.stringify(storageAccess) } : {}),
      ...(lakehouseAccess ? { [applicationEksProductLakehouseAccessAnnotation]: JSON.stringify(lakehouseAccess) } : {}),
    };
    return {
      ...resource,
      ...(inboxAccount || storageAccess || lakehouseAccess ? { metadata: { ...metadata, annotations: nextAnnotations } } : {}),
      spec: { ...spec, template: { ...template, spec: podSpec } },
    };
  };
  const bound = resources.map(resource => rewrite(resource));
  for (const [name, slots] of workloadRoles) {
    for (const slot of slots.keys()) {
      if (!seen.has(`${name}\0${slot}`)) {
        throw new Error(`PRODUCT_DATABASE_WORKLOAD_SECRET_UNRESOLVED: ${name} has no emitted ${slot} database connection.`);
      }
    }
  }
  return bound;
}

function inboxServiceAccount(pod: JsonObject, fallback: string): string {
  const name = pod.serviceAccountName ?? fallback;
  if (typeof name !== 'string' || name === 'default' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(name)) {
    throw new Error('PRODUCT_MAIL_INBOX_SERVICE_ACCOUNT_REQUIRED: the receiving workload needs a dedicated, concrete service account.');
  }
  return name;
}

function applicationEksStorageAccess(
  storage: NonNullable<ApplicationEksProductBindings['objects']>,
  pod: JsonObject,
  workload: string,
  annotations: JsonObject | undefined,
  artifact: ApplicationRuntimeArtifact | undefined,
): ApplicationEksProductObjectAccess | undefined {
  const containers = [...(Array.isArray(pod.containers) ? pod.containers : []), ...(Array.isArray(pod.initContainers) ? pod.initContainers : [])];
  const environments = containers.map(container => {
    const values = object(container)?.env;
    return Array.isArray(values) ? values.flatMap(value => {
      const variable = object(value);
      return typeof variable?.name === 'string'
        ? [{ name: variable.name, value: variable.value }]
        : [];
    }) : [];
  });
  const providers = ['ARCHIMANCY_OBJECT_STORAGE', 'ARCHIMANCY_TASK_OBJECT', 'ARCHIMANCY_REBUILD_OBJECT'];
  const selected = providers.filter(provider => environments.some(environment => environment.some(variable => {
    const scope = variable.name.match(/^ARCHIMANCY_SCOPE_[A-Za-z0-9_-]+__/u)?.[0] ?? '';
    return variable.name === `${scope}${provider}_BUCKET` && variable.value === storage.bucket
      && environment.some(other => other.name === `${scope}${provider}_PREFIX` && other.value === storage.prefix);
  })));
  if (selected.length === 0) return undefined;
  if (environments.some(environment => environment.some(variable => ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']
    .includes(variable.name.replace(/^ARCHIMANCY_SCOPE_[A-Za-z0-9_-]+__/u, ''))))) {
    throw new Error('PRODUCT_OBJECT_CREDENTIALS_CONFLICT: a Pod Identity workload projects static AWS credentials.');
  }
  const authored = pod.serviceAccountName;
  if (authored !== undefined && (typeof authored !== 'string' || authored === 'default' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(authored))) {
    throw new Error('PRODUCT_OBJECT_SERVICE_ACCOUNT_REQUIRED: the workload needs a dedicated, concrete service account.');
  }
  const operations = new Set<ApplicationTaskObjectOperation>();
  if (selected.includes('ARCHIMANCY_OBJECT_STORAGE') || selected.includes('ARCHIMANCY_REBUILD_OBJECT')) {
    for (const operation of ['get', 'head', 'put'] as const) operations.add(operation); // typecast: these are the existing read and write operations of this object runtime.
  }
  if (selected.includes('ARCHIMANCY_REBUILD_OBJECT') || artifact?.role === 'lakehouse') operations.add('delete');
  if (selected.includes('ARCHIMANCY_TASK_OBJECT')) {
    const projection = annotations?.[applicationEksProductTaskObjectOperationsAnnotation];
    const methods = typeof projection === 'string' ? projection.split(',') : undefined;
    if (!isApplicationEksProductObjectOperations(methods)) {
      throw new Error(`PRODUCT_OBJECT_OPERATIONS_REQUIRED: ${workload} has no exact task object operations.`);
    }
    for (const operation of methods) operations.add(operation);
  }
  return {
    serviceAccount: authored ?? `${storage.serviceAccount.slice(0, 48)}-${sha256Hex(workload).slice(0, 12)}`,
    provisionServiceAccount: authored === undefined,
    operations: [...operations].sort(),
  };
}

function applicationEksLakehouseAccess(
  lakehouse: NonNullable<ApplicationEksProductBindings['lakehouse']>,
  pod: JsonObject,
  workload: string,
  artifact: ApplicationRuntimeArtifact | undefined,
  graph: ApplicationGraph,
  labels: JsonObject | undefined,
): ApplicationEksProductLakehouseAccess | undefined {
  const containers = [...(Array.isArray(pod.containers) ? pod.containers : []), ...(Array.isArray(pod.initContainers) ? pod.initContainers : [])];
  const environments = containers.map(container => {
    const values = object(container)?.env;
    return Array.isArray(values) ? values.flatMap(value => {
      const variable = object(value);
      return typeof variable?.name === 'string'
        ? [{ name: variable.name, value: variable.value }]
        : [];
    }) : [];
  });
  const usesLakehouse = environments.some(environment => environment.some(variable =>
    (variable.name === 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN' && variable.value === lakehouse.tableBucketArn)
    || (variable.name === 'ARCHIMANCY_ICEBERG_CATALOG_URI' && variable.value === lakehouse.endpoint)));
  if (!usesLakehouse) return undefined;
  if (environments.some(environment => environment.some(variable => ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN']
    .includes(variable.name.replace(/^ARCHIMANCY_SCOPE_[A-Za-z0-9_-]+__/u, ''))))) {
    throw new Error('PRODUCT_LAKEHOUSE_CREDENTIALS_CONFLICT: a Pod Identity lakehouse workload projects static AWS credentials.');
  }
  const authored = pod.serviceAccountName;
  if (authored !== undefined && (typeof authored !== 'string' || authored === 'default' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(authored))) {
    throw new Error('PRODUCT_LAKEHOUSE_SERVICE_ACCOUNT_REQUIRED: the lakehouse workload needs a dedicated, concrete service account.');
  }
  const satelliteName = labels?.['app.kubernetes.io/component'] === 'satellite-hub'
    ? labels['archimancy.com/satellite']
    : undefined;
  const satelliteNode = typeof satelliteName === 'string'
    ? graph.nodes.find((node): node is ApplicationSatelliteNode => node.kind === 'satellite' && node.name === satelliteName)
    : undefined;
  const operations: ApplicationEksProductLakehouseOperation[] = satelliteNode?.lakehouse
    ? [...new Set(satelliteNode.lakehouse.operations)].sort()
    : artifact?.role === 'lakehouse'
      ? ['read', 'write']
      : ['read'];
  const externalLakehouseServiceAccount = Boolean(satelliteNode?.lakehouse?.serviceAccount);
  return {
    serviceAccount: authored ?? `${lakehouse.serviceAccount.slice(0, 48)}-${sha256Hex(workload).slice(0, 12)}`,
    provisionServiceAccount: authored === undefined || externalLakehouseServiceAccount,
    operations,
  };
}

function object(value: JsonValue | undefined): JsonObject | undefined {
  // typecast: only non-array JSON objects reach the mutable projection.
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : undefined;
}

// typecast-file-boundary: application graph metadata is attached through shared symbol keys and structurally checked before compiler projection.

import { createHash } from 'node:crypto';
import type {
  ApplicationGraph,
  ApplicationImplementationPlan,
  ApplicationImplementationPlanSet,
  ApplicationInstallationArtifactContract,
  ApplicationModelNode,
  ApplicationProviderNode,
  JsonObject,
} from '@archimancy/core';
import { applicationGraphMetadataProperty, applicationImplementationPlanSetVersion, applicationImplementationPlansMetadataProperty, applicationInstallationMetadataProperty } from '@archimancy/core';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import {
  applicationGraphAllConditions,
  applicationGraphBooleanCondition,
  applicationGraphStringValue,
  applicationKroIncludeWhen,
} from '../application-installation-values.js';
import type { GeneratedApplicationProcessorArtifact } from '../application-processors/index.js';
import type {
  TypeKroCompositionContainerArtifactReference,
  TypeKroCompositionResource,
} from './index.js';
import { typeKroGeneratedResourceId } from './typekro-emission-plan.js';

export interface TypeKroFactoryArtifactsProjection {
  readonly resources: readonly TypeKroCompositionResource[];
  readonly instances: readonly TypeKroCompositionResource[];
  readonly instancesAreAuthoritative: boolean;
}

/** @internal Existing emitted artifact membership, before concrete KRO projection. */
export interface ApplicationMigrationWorkloadMembership {
  readonly name: string;
  readonly databaseConsumerNodeIds: readonly string[];
  readonly resources: readonly TypeKroCompositionResource[];
}

/** @internal Connect semantic consumers to their exact generated migration Jobs. */
export function applicationMigrationPrerequisites(options: {
  readonly graph: ApplicationGraph;
  readonly plan?: ApplicationImplementationPlan;
  readonly migrations: readonly { readonly name: string; readonly databaseConsumerNodeIds: readonly string[]; readonly resources: readonly TypeKroCompositionResource[] }[];
  readonly workloads: readonly ApplicationMigrationWorkloadMembership[];
  readonly resources: readonly TypeKroCompositionResource[];
}): ReadonlyMap<string, readonly string[]> {
  const nodes = new Map(options.graph.nodes.map(node => [node.id, node]));
  const connections = options.plan ? applicationImplementationRuntimeConnections(options.graph, options.plan) : [];
  const byConsumer = new Map(connections.map(connection => [connection.consumerNodeId, connection]));
  const models = options.graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model' && node.native?.kind === 'drizzle-table' && Boolean(node.runtime?.nativeRelational));
  const jobsByModel = new Map<string, Set<string>>();
  const jobsByFrameworkConsumer = new Map<string, Set<string>>();
  const emittedModels = new Set<string>();
  const emittedFrameworkConsumers = new Set<string>();
  for (const migration of options.migrations) {
    const jobs = migration.resources.filter(resource => resource.kind === 'Job');
    if (jobs.length > 1 || jobs.length === 1 && jobs[0]?.metadata.name !== migration.name || migration.databaseConsumerNodeIds.length === 0
      || new Set(migration.databaseConsumerNodeIds).size !== migration.databaseConsumerNodeIds.length) throw new Error('Migration Job requires exact emitted model membership.');
    const allFrameworkConsumers = migration.databaseConsumerNodeIds.every(id => {
      const node = nodes.get(id);
      return node?.kind === 'schedule' || node?.kind === 'saga';
    });
    if (allFrameworkConsumers) {
      for (const id of migration.databaseConsumerNodeIds) {
        if (emittedFrameworkConsumers.has(id)) throw new Error('Migration Job model membership is foreign or duplicated.');
        emittedFrameworkConsumers.add(id);
        if (jobs.length === 1) jobsByFrameworkConsumer.set(id, new Set([migration.name]));
      }
      continue;
    }
    for (const id of migration.databaseConsumerNodeIds) {
      if (!models.some(model => model.id === id) || emittedModels.has(id)) throw new Error('Migration Job model membership is foreign or duplicated.');
      emittedModels.add(id);
      // Provider-native distribution has no Kubernetes Job, but still has exact coverage.
      if (jobs.length === 1) jobsByModel.set(id, new Set([migration.name]));
    }
  }
  const requiredJobs = (consumerIds: readonly string[]) => {
    if (new Set(consumerIds).size !== consumerIds.length) throw new Error('Migration workload database consumer membership is duplicated.');
    const required = new Set<string>();
    for (const id of consumerIds) {
      const node = nodes.get(id);
      const connection = byConsumer.get(id);
      // Private provider slots are canonical consumers derived by the selected
      // connection planner, not authored graph nodes. A prefix or an arbitrary
      // provider node is insufficient; require its exact selected connection.
      const privateProviderConsumer = !node && connection?.consumerKind === 'provider';
      if (!privateProviderConsumer && (!node || !['model', 'query', 'stream', 'streamProcessor', 'schedule', 'feed', 'runtimeSecret', 'job', 'saga'].includes(node.kind))) {
        throw new Error(`Migration workload references a foreign database consumer: ${id}.`);
      }
      for (const job of jobsByFrameworkConsumer.get(id) ?? []) required.add(job);
      const readModels = new Set<string>(node?.kind === 'model' ? [node.id]
        : node?.kind === 'query' ? node.reads.map(read => read.model.nodeId) : []);
      if (node?.kind === 'query' && node.modelOperation) readModels.add(node.modelOperation.model.nodeId);
      // Stream/schedule/feed/Saga state and runtime secret writers (sealed generations)
      // consume framework tables in the selected database, which its migration
      // creates. Preserve the authored database name as well as selected binding
      // provenance. The runtime secret request objects come from the privileged
      // setup, which runs before migrations and is not a migration Job.
      const databaseName = node?.kind === 'query' || node?.kind === 'stream' || node?.kind === 'streamProcessor' ? node.database?.name : undefined;
      const wholeDatabase = node?.kind === 'schedule' || node?.kind === 'feed' || node?.kind === 'saga' || node?.kind === 'runtimeSecret' || privateProviderConsumer;
      if (connection && (databaseName !== undefined || wholeDatabase)) {
        for (const model of models) {
          const candidate = byConsumer.get(model.id);
          if (candidate && candidate.implementationId === connection.implementationId
            && candidate.configurationDigest === connection.configurationDigest && candidate.runtimeAdapter === connection.runtimeAdapter
            && (wholeDatabase || model.native?.artifact.database === databaseName)) readModels.add(model.id);
        }
      }
      for (const modelId of readModels) {
        if (nodes.get(modelId)?.kind !== 'model') throw new Error('Migration workload reads a foreign source model.');
        if (models.some(model => model.id === modelId) && !emittedModels.has(modelId)) throw new Error('Required native model has no emitted migration coverage.');
        for (const job of jobsByModel.get(modelId) ?? []) required.add(job);
      }
    }
    return [...required].sort();
  };
  const records = new Map<string, ApplicationMigrationWorkloadMembership>();
  const byResource = new Map<string, Set<string>>();
  for (const workload of options.workloads) {
    // Two generated workloads with one name (for example a gateway and an MCP server whose generated names meet)
    // would share one Deployment; name it so the author can rename one of the declarations.
    if (records.has(workload.name)) throw new Error(`Migration workload artifact names are ambiguous: two generated workloads are named ${JSON.stringify(workload.name)}.`);
    records.set(workload.name, workload);
    const required = requiredJobs(workload.databaseConsumerNodeIds);
    if (required.length > 0 && !workload.resources.some(resource => applicationTemplateRunsApplicationCode(resource) && resource.metadata.name === workload.name)) {
      throw new Error('Required migration workload has no owning executable resource membership.');
    }
    for (const resource of workload.resources) {
      const identity = applicationKubernetesResourceIdentity(resource);
      if (!identity || !applicationTemplateRunsApplicationCode(resource)) continue;
      const previous = byResource.get(identity) ?? new Set<string>();
      // Provider installation children are not the artifact's application code.
      if (resource.metadata.name === workload.name) for (const name of required) previous.add(name);
      byResource.set(identity, previous);
    }
  }
  for (const resource of options.resources) {
    if (!applicationTemplateRunsApplicationCode(resource) || resource.kind === 'Job'
      && resource.metadata.labels && isJsonObject(resource.metadata.labels)
      && resource.metadata.labels['app.kubernetes.io/component'] === 'migration') continue;
    const identity = applicationKubernetesResourceIdentity(resource);
    if (!identity) continue;
    // The owning co-location emitter already records its exact artifact members.
    // Reuse that record rather than reconstructing placement from images or Secrets.
    const spec = isJsonObject(resource.spec) ? resource.spec : undefined;
    const template = spec && isJsonObject(spec.template) ? spec.template : undefined;
    const metadata = template && isJsonObject(template.metadata) ? template.metadata : undefined;
    const annotations = metadata && isJsonObject(metadata.annotations) ? metadata.annotations : undefined;
    const membership = annotations?.['archimancy.com/workload-members'];
    if (membership === undefined) continue;
    if (typeof membership !== 'string' || !membership || new Set(membership.split(',')).size !== membership.split(',').length) throw new Error('Co-located migration membership is invalid.');
    const required = new Set<string>();
    for (const name of membership.split(',')) {
      const member = records.get(name);
      if (!member) throw new Error('Co-located migration membership is foreign.');
      for (const job of requiredJobs(member.databaseConsumerNodeIds)) required.add(job);
    }
    byResource.set(identity, required);
  }
  return new Map([...byResource].map(([identity, names]) => [identity, [...names].sort()]));
}

export function typeKroContainerArtifactReference(
  container: GeneratedApplicationProcessorArtifact['container'],
): TypeKroCompositionContainerArtifactReference {
  return {
    image: container.image,
    imageName: container.imageName,
    tag: container.tag,
    baseImage: container.baseImage,
    contextPath: container.contextPath,
    dockerfilePath: container.dockerfilePath,
    entrypoint: container.entrypoint,
    command: [...container.command],
    sourceDigest: container.sourceDigest,
    ...(container.executionFiles ? { executionFiles: container.executionFiles } : {}),
    ...(container.retainedPayload ? { retainedPayload: container.retainedPayload } : {}),
  };
}

export function injectGeneratedResourcesIntoApplicationRgd(
  artifacts: TypeKroFactoryArtifactsProjection,
  generatedResources: readonly TypeKroCompositionResource[],
  applicationName: string,
  installation?: ApplicationInstallationArtifactContract,
  graph?: ApplicationGraph,
  migrationPrerequisites?: ReadonlyMap<string, readonly string[]>,
): TypeKroFactoryArtifactsProjection {
  const target = artifacts.resources.find((resource) => resource.apiVersion === 'kro.run/v1alpha1'
    && resource.kind === 'ResourceGraphDefinition'
    && resource.metadata.name === applicationName);
  if (!target) {
    if (generatedResources.length === 0) return artifacts;
    const definitions = artifacts.resources
      .filter(
        (resource) =>
          resource.apiVersion === 'kro.run/v1alpha1'
          && resource.kind === 'ResourceGraphDefinition',
      )
      .map((resource) => resource.metadata.name);
    throw new Error(
      `Application ${applicationName} generated processor resources but its TypeKro ResourceGraphDefinition was not found. Emitted definitions: ${definitions.length > 0 ? definitions.join(', ') : '<none>'}.`,
    );
  }
  const spec = target.spec;
  if (!isJsonObject(spec) || !Array.isArray(spec.resources)) {
    throw new Error(`Application ResourceGraphDefinition ${applicationName} does not expose spec.resources.`);
  }
  const schema = isJsonObject(spec.schema) ? spec.schema : undefined;
  // CRDs are cluster-scoped installation prerequisites shared by every instance.
  // Keeping them outside the per-instance graph prevents one instance deletion
  // from removing the API and avoids CRD cleanup finalizers blocking KRO teardown.
  const generatedResourceIdentities = new Set(
    generatedResources.flatMap((resource) => {
      const identity = applicationKubernetesResourceIdentity(resource);
      return identity ? [identity] : [];
    }),
  );
  const replacedFunctionNativeServerResources = graph
    ? applicationFunctionNativeServerResourceIdentities(graph)
    : new Set<string>();
  const retainClickHouseAnalytics = applicationGraphRetainsClickHouseAnalytics(graph);
  const existingResources = spec.resources
    .filter((resource) => !isResourceGraphTemplateKind(resource, 'CustomResourceDefinition'))
    .filter((resource) => retainClickHouseAnalytics || !isUnselectedClickHouseAnalyticsGraphEntry(resource))
    .filter((resource) => {
      const identity = applicationResourceGraphEntryIdentity(resource);
      return identity === undefined
        || (
          !generatedResourceIdentities.has(identity)
          && !replacedFunctionNativeServerResources.has(identity)
        );
    })
    .map((resource) => graph ? applicationProviderConditionalGraphEntry(resource, graph) : resource)
    .map((resource) => applicationInstallationRuntimeGraphEntry(resource, schema, applicationName, true));
  const injected = generatedResources
    .map((resource, index) => applicationGeneratedResourceGraphEntry(resource, index))
    .map((resource) => applicationInstallationRuntimeGraphEntry(resource, schema, applicationName, false));
  const requiredReferences = graph ? applicationRequiredExternalReferences(graph) : [];
  const applicationResources = [...existingResources, ...requiredReferences, ...injected];
  // KRO status CEL cannot read schema.spec directly. Keep one always-present
  // graph resource as the status projection boundary for installation values
  // and conditional-resource activation flags.
  const installationResources = schema
    && (installation?.statusProjection?.mode === 'standardApplicationReadiness'
      || applicationResources.some(applicationResourceUsesInstallationContract))
    ? [applicationInstallationContractResource(schema, applicationResources, applicationName, graph && applicationGraphStringValue(graph.metadata?.namespace))]
    : [];
  // External references are graph inputs. Emit them before every authored or
  // generated consumer so downstream composition adapters can bind typed
  // dependencies while materializing Pod specs in one pass.
  const resources = applicationProviderLifecycleGraph(
    [...requiredReferences, ...existingResources, ...installationResources, ...injected]
      .filter(isJsonObject),
    migrationPrerequisites,
  );
  const projectedSchema = schema && installation?.statusProjection?.mode === 'standardApplicationReadiness'
    ? { ...schema, status: applicationInstallationStatusProjection(schema, resources, installation.statusProjection.fields, graph) }
    : schema;
  return {
    ...artifacts,
    resources: artifacts.resources
      .filter((resource) => retainClickHouseAnalytics || !isUnselectedClickHouseAnalyticsTopLevelResource(resource))
      .map((resource) => resource === target ? {
        ...resource,
        spec: { ...spec, ...(projectedSchema ? { schema: projectedSchema } : {}), resources },
      } : resource),
  };
}

/**
 * Preserve provider lifecycle edges that cannot be inferred from ordinary
 * Kubernetes fields. In particular, NACK owns finalizers on JetStream
 * resources, so KRO must delete command processors, Consumers, and Streams
 * before it removes NACK or the NATS server.
 */
function applicationProviderLifecycleGraph(
  resources: readonly JsonObject[],
  migrationPrerequisites?: ReadonlyMap<string, readonly string[]>,
): readonly JsonObject[] {
  const indexed = resources.map((entry) => ({
    entry,
    id: typeof entry.id === 'string' ? entry.id : undefined,
    template: isJsonObject(entry.template)
      ? entry.template
      : isJsonObject(entry.externalRef)
        ? entry.externalRef
        : undefined,
  }));
  const withDependencies = new Map<string, Set<string>>();
  const depend = (
    dependent: (typeof indexed)[number] | undefined,
    dependency: (typeof indexed)[number] | undefined,
  ) => {
    if (!dependent?.id || !dependency?.id || dependent.id === dependency.id) return;
    const dependencies = withDependencies.get(dependent.id) ?? new Set<string>();
    dependencies.add(dependency.id);
    withDependencies.set(dependent.id, dependencies);
  };
  const inNamespace = (namespace: string | undefined) =>
    indexed.filter((candidate) => applicationTemplateNamespace(candidate.template) === namespace);

  for (const candidate of indexed) {
    const template = candidate.template;
    if (!template) continue;
    const namespace = applicationTemplateNamespace(template);
    const namespaceResources = inNamespace(namespace);
    const migrations = namespaceResources.filter((other) =>
      other.template !== undefined
      && applicationTemplateKind(other.template) === 'Job'
      && applicationTemplateLabels(other.template)?.['app.kubernetes.io/component'] === 'migration');
    const identity = applicationKubernetesResourceIdentity(template);
    const selected = identity ? migrationPrerequisites?.get(identity) : undefined;
    if (
      (migrations.length > 0 || (selected?.length ?? 0) > 0)
      && applicationTemplateLabels(template)?.['app.kubernetes.io/component'] !== 'migration'
      && applicationTemplateLabels(template)?.['app.kubernetes.io/managed-by'] === 'archimancy'
      && !applicationTemplateIsOperatorHost(template)
      && applicationTemplateRunsApplicationCode(template)
    ) {
      // Framework and promoted-model tables have one authoritative owner: the
      // generated migration Jobs. Runtime processes may retain idempotent
      // bootstraps for backwards compatibility, but they must not race the
      // application migration transaction on a fresh database. The synthetic
      // reference gives KRO a real readiness/lifecycle edge, so workloads are
      // created only after the Job completes and are deleted before it.
      if (migrationPrerequisites && selected === undefined) {
        throw new Error(`Generated application workload ${applicationTemplateName(template) ?? '<unnamed>'} has no explicit migration membership.`);
      }
      if (!migrationPrerequisites && migrations.length !== 1) throw new Error('Multiple migration Jobs require explicit workload membership.');
      for (const name of selected ?? [applicationTemplateName(migrations[0]?.template)]) {
        const migration = migrations.find(other => applicationTemplateName(other.template) === name);
        if (!migration) throw new Error('Workload migration prerequisite is missing or in a foreign namespace.');
        depend(candidate, migration);
      }
    }
    const chart = applicationHelmReleaseChart(template);
    if (
      chart === 'nats'
      || candidate.id === 'archimancyEventsNatsHelmRelease'
      || candidate.id?.startsWith('archimancyEventsNatsHelmReleaseVariant')
    ) {
      const repositoryName = applicationHelmReleaseRepositoryName(template);
      depend(candidate, namespaceResources.find((other) =>
        applicationTemplateKind(other.template) === 'HelmRepository'
        && applicationTemplateName(other.template) === repositoryName));
      continue;
    }
    if (
      chart === 'nack'
      || candidate.id === 'archimancyEventsNackHelmRelease'
      || candidate.id?.startsWith('archimancyEventsNackHelmReleaseVariant')
    ) {
      depend(candidate, namespaceResources.find((other) =>
        applicationHelmReleaseChart(other.template) === 'nats'
        || other.id === 'archimancyEventsNatsHelmRelease'
        || other.id?.startsWith('archimancyEventsNatsHelmReleaseVariant')));
      continue;
    }
    if (applicationTemplateKind(template) === 'Stream') {
      const namespaceController = namespaceResources.find((other) =>
        applicationHelmReleaseChart(other.template) === 'nack'
        || other.id === 'archimancyEventsNackHelmRelease'
        || other.id?.startsWith('archimancyEventsNackHelmReleaseVariant'));
      const singletonController = indexed.find((other) =>
        (other.id === 'archimancyEventsNackHelmRelease'
          || other.id?.startsWith('archimancyEventsNackHelmReleaseVariant'))
        && applicationTemplateKind(other.template) === 'HelmRelease'
        && applicationTemplateName(other.template) === 'nack'
        && applicationTemplateNamespace(other.template) === 'typekro-nack-system');
      // TypeKro >=0.33.4 owns NACK once per cluster, outside the workload
      // namespace. Preserve support for older namespace-local controllers, but
      // bind every managed Stream to the singleton when that is the observed
      // prerequisite. The synthetic reference becomes a real KRO readiness and
      // reverse-teardown edge.
      depend(candidate, namespaceController ?? singletonController);
      continue;
    }
    if (applicationTemplateKind(template) === 'Consumer') {
      const streamName = isJsonObject(template.spec) ? template.spec.streamName : undefined;
      const streams = namespaceResources.filter((other) =>
        applicationTemplateKind(other.template) === 'Stream');
      const stream = streams.find((other) =>
        isJsonObject(other.template?.spec)
        && other.template.spec.name === streamName)
        ?? (streams.length === 1 ? streams[0] : undefined);
      // A reference to a conditionally omitted resource remains a graph
      // dependency in KRO. It therefore omits the Consumer as well, even when
      // an External profile supplies the Stream. Keep the strong lifecycle
      // edge for unconditional managed Streams; conditional Streams reconcile
      // independently while NACK remains ordered after both descendants.
      if (!Array.isArray(stream?.entry.includeWhen)) {
        depend(candidate, stream);
      }
      continue;
    }
    if (applicationTemplateRunsApplicationCode(template)) {
      // A workload that reads its event-log stream fails or crash-loops until
      // that stream exists. Order the managed Stream before every consumer of
      // it, so one failed workload cannot leave the others without their
      // stream. A conditionally omitted Stream is skipped: a reference to it
      // would omit the workload too.
      const streamNames = applicationTemplateEventLogStreamNames(template);
      if (streamNames.length > 0) {
        const streams = namespaceResources.filter((other) =>
          applicationTemplateKind(other.template) === 'Stream'
          && !Array.isArray(other.entry.includeWhen));
        for (const stream of streams.length === 1 && streamNames.some(name => name === undefined)
          ? streams
          : streams.filter((other) => isJsonObject(other.template?.spec)
            && streamNames.includes(typeof other.template.spec.name === 'string' ? other.template.spec.name : undefined))) {
          depend(candidate, stream);
        }
      }
    }
    if (
      applicationTemplateKind(template) === 'Deployment'
      && applicationTemplateLabels(template)?.['app.kubernetes.io/component'] === 'command-processor'
    ) {
      const name = applicationTemplateName(template);
      depend(candidate, namespaceResources.find((other) =>
        applicationTemplateKind(other.template) === 'Consumer'
        && applicationTemplateName(other.template) === name));
    }
  }

  return indexed.map(({ entry, id, template }) => {
    const dependencies = id ? withDependencies.get(id) : undefined;
    const migrationReadyWhen =
      id
      && template
      && applicationTemplateKind(template) === 'Job'
      && applicationTemplateLabels(template)?.['app.kubernetes.io/component'] === 'migration'
        ? [`\${${id}.status.succeeded == 1}`]
        : undefined;
    const entryWithReadiness = migrationReadyWhen
      ? {
          ...entry,
          readyWhen: [
            ...(Array.isArray(entry.readyWhen) ? entry.readyWhen : []),
            ...migrationReadyWhen,
          ],
        }
      : entry;
    if (
      !template
      || !isJsonObject(entry.template)
      || !dependencies
      || dependencies.size === 0
    ) {
      return entryWithReadiness;
    }
    const metadata = isJsonObject(template.metadata) ? template.metadata : {};
    const annotations = isJsonObject(metadata.annotations) ? metadata.annotations : {};
    return {
      ...entryWithReadiness,
      template: {
        ...template,
        metadata: {
          ...metadata,
          annotations: {
            ...annotations,
            ...Object.fromEntries([...dependencies].sort().map((dependencyId) => [
              applicationDependencyAnnotationKey(dependencyId),
              applicationDependencyReference(indexed, dependencyId),
            ])),
          },
        },
      },
    };
  });
}

function applicationDependencyReference(
  resources: readonly {
    readonly id: string | undefined;
    readonly template: JsonObject | undefined;
  }[],
  dependencyId: string,
): string {
  const dependency = resources.find((candidate) => candidate.id === dependencyId);
  if (
    dependency?.template
    && applicationTemplateKind(dependency.template) === 'Job'
    && applicationTemplateLabels(dependency.template)?.['app.kubernetes.io/component'] === 'migration'
  ) {
    // A metadata reference becomes concrete as soon as KRO creates the Job.
    // That is enough for topological deletion, but not for migration admission:
    // database-backed application processes must remain unmaterializable until
    // the authoritative Job has actually succeeded. The status reference stays
    // unresolved while the Job is pending or failed and becomes the annotation
    // string "1" only after successful completion.
    return `\${string(${dependencyId}.status.succeeded)}`;
  }
  return `\${${dependencyId}.metadata.name}`;
}

function applicationDependencyAnnotationKey(dependencyId: string): string {
  const digest = createHash('sha256').update(dependencyId).digest('hex').slice(0, 24);
  return `typekro.dev/depends-on-${digest}`;
}

function applicationTemplateKind(template: JsonObject | undefined): string | undefined {
  return typeof template?.kind === 'string' ? template.kind : undefined;
}

function applicationTemplateName(template: JsonObject | undefined): string | undefined {
  return isJsonObject(template?.metadata) && typeof template.metadata.name === 'string'
    ? template.metadata.name
    : undefined;
}

function applicationTemplateNamespace(template: JsonObject | undefined): string | undefined {
  return isJsonObject(template?.metadata) && typeof template.metadata.namespace === 'string'
    ? template.metadata.namespace
    : undefined;
}

function applicationTemplateLabels(template: JsonObject): JsonObject | undefined {
  return isJsonObject(template.metadata) && isJsonObject(template.metadata.labels)
    ? template.metadata.labels
    : undefined;
}

function applicationTemplateIsOperatorHost(template: JsonObject): boolean {
  if (applicationTemplateKind(template) !== 'Deployment') return false;
  const metadata = isJsonObject(template.metadata) ? template.metadata : undefined;
  const annotations = metadata && isJsonObject(metadata.annotations) ? metadata.annotations : undefined;
  if (typeof annotations?.['archimancy.com/handler-abi'] !== 'string') return false;
  const spec = isJsonObject(template.spec) ? template.spec : undefined;
  const podTemplate = spec && isJsonObject(spec.template) ? spec.template : undefined;
  const podSpec = podTemplate && isJsonObject(podTemplate.spec) ? podTemplate.spec : undefined;
  const containers = podSpec && Array.isArray(podSpec.containers) ? podSpec.containers : undefined;
  return containers?.length === 1 && isJsonObject(containers[0]) && containers[0].name === 'operator-host';
}

function applicationTemplateRunsApplicationCode(template: JsonObject): boolean {
  return applicationTemplateKind(template) === 'Deployment'
    || applicationTemplateKind(template) === 'StatefulSet'
    || applicationTemplateKind(template) === 'DaemonSet'
    || applicationTemplateKind(template) === 'Job'
    || applicationTemplateKind(template) === 'CronJob';
}

/**
 * The JetStream `Stream` CRD names a workload's containers are configured with;
 * undefined marks a non-literal value. Used only to order Kubernetes JetStream
 * `kind: Stream` CRDs ahead of consumers (`EventLog.rivet` emits no `Stream` CRD).
 */
function applicationTemplateEventLogStreamNames(template: JsonObject): readonly (string | undefined)[] {
  const spec = isJsonObject(template.spec) ? template.spec : undefined;
  const jobSpec = isJsonObject(spec?.jobTemplate) && isJsonObject(spec.jobTemplate.spec) ? spec.jobTemplate.spec : spec;
  const pod = isJsonObject(jobSpec?.template) && isJsonObject(jobSpec.template.spec) ? jobSpec.template.spec : undefined;
  const names: (string | undefined)[] = [];
  for (const group of [pod?.containers, pod?.initContainers]) {
    if (!Array.isArray(group)) continue;
    for (const container of group) {
      if (!isJsonObject(container) || !Array.isArray(container.env)) continue;
      for (const variable of container.env) {
        if (isJsonObject(variable) && variable.name === 'ARCHIMANCY_NATS_STREAM') {
          names.push(typeof variable.value === 'string' ? variable.value : undefined);
        }
      }
    }
  }
  return names;
}

function applicationHelmReleaseChart(template: JsonObject | undefined): string | undefined {
  if (applicationTemplateKind(template) !== 'HelmRelease' || !isJsonObject(template?.spec)) return undefined;
  const chart = isJsonObject(template.spec.chart) ? template.spec.chart : undefined;
  const chartSpec = isJsonObject(chart?.spec) ? chart.spec : undefined;
  return typeof chartSpec?.chart === 'string' ? chartSpec.chart : undefined;
}

function applicationHelmReleaseRepositoryName(template: JsonObject): string | undefined {
  if (!isJsonObject(template.spec)) return undefined;
  const chart = isJsonObject(template.spec.chart) ? template.spec.chart : undefined;
  const chartSpec = isJsonObject(chart?.spec) ? chart.spec : undefined;
  const sourceRef = isJsonObject(chartSpec?.sourceRef) ? chartSpec.sourceRef : undefined;
  return typeof sourceRef?.name === 'string' ? sourceRef.name : undefined;
}

export function filterReplacedFunctionNativeServerResources<
  TResource extends TypeKroCompositionResource,
>(
  resources: readonly TResource[],
  graph: ApplicationGraph,
): readonly TResource[] {
  const replaced = applicationFunctionNativeServerResourceIdentities(graph);
  const retainClickHouseAnalytics = applicationGraphRetainsClickHouseAnalytics(graph);
  return resources.filter((resource) => {
    if (!retainClickHouseAnalytics && isUnselectedClickHouseAnalyticsTopLevelResource(resource)) return false;
    const identity = applicationKubernetesResourceIdentity(resource);
    return identity === undefined || !replaced.has(identity);
  });
}

function applicationFunctionNativeServerResourceIdentities(
  graph: ApplicationGraph,
): ReadonlySet<string> {
  const identities = new Set<string>();
  for (const node of graph.nodes) {
    if (
      node.kind !== 'server'
      || !node.routes.some((route) => route.functionNative !== undefined)
    ) {
      continue;
    }
    for (const generated of node.generatedResources ?? []) {
      if (!generated.resource) continue;
      if (
        generated.role !== 'workload'
        && generated.role !== 'service'
        && generated.role !== 'rbac'
        && generated.role !== 'runtimeBundle'
        && generated.role !== 'routeDiagnostics'
      ) {
        continue;
      }
      const identity = applicationKubernetesResourceIdentity({
        apiVersion: generated.resource.apiVersion,
        kind: generated.resource.kind,
        metadata: {
          name: generated.resource.name,
          ...(generated.resource.namespace
            ? { namespace: generated.resource.namespace }
            : {}),
        },
      });
      if (identity) identities.add(identity);
      if (generated.role === 'rbac') {
        for (const kind of ['ServiceAccount', 'RoleBinding']) {
          const rbacIdentity = applicationKubernetesResourceIdentity({
            apiVersion:
              kind === 'ServiceAccount'
                ? 'v1'
                : 'rbac.authorization.k8s.io/v1',
            kind,
            metadata: {
              name: generated.resource.name,
              ...(generated.resource.namespace
                ? { namespace: generated.resource.namespace }
                : {}),
            },
          });
          if (rbacIdentity) identities.add(rbacIdentity);
        }
      }
    }
  }
  return identities;
}

function applicationResourceGraphEntryIdentity(
  value: unknown,
): string | undefined {
  if (!isJsonObject(value) || !isJsonObject(value.template)) return undefined;
  return applicationKubernetesResourceIdentity(value.template);
}

function applicationKubernetesResourceIdentity(
  value: unknown,
): string | undefined {
  if (
    !isJsonObject(value)
    || typeof value.apiVersion !== 'string'
    || typeof value.kind !== 'string'
    || !isJsonObject(value.metadata)
    || typeof value.metadata.name !== 'string'
  ) {
    return undefined;
  }
  const namespace =
    typeof value.metadata.namespace === 'string'
      ? value.metadata.namespace
      : '';
  return [
    value.apiVersion,
    value.kind,
    namespace,
    value.metadata.name,
  ].join('\u0000');
}

function applicationResourceUsesInstallationContract(resource: unknown): boolean {
  if (!isJsonObject(resource) || !isJsonObject(resource.template) || resource.template.kind !== 'Deployment') return false;
  const spec = isJsonObject(resource.template.spec) ? resource.template.spec : undefined;
  const podTemplate = spec && isJsonObject(spec.template) ? spec.template : undefined;
  const podSpec = podTemplate && isJsonObject(podTemplate.spec) ? podTemplate.spec : undefined;
  const containers = podSpec && Array.isArray(podSpec.containers) ? podSpec.containers : [];
  return containers.some((container) => isJsonObject(container)
    && Array.isArray(container.env)
    && container.env.some((entry) => isJsonObject(entry) && entry.name === 'ARCHIMANCY_INSTALLATION_SPEC'));
}

const applicationArtifactSetDigestPlaceholder = '__ARCHIMANCY_ARTIFACT_SET_DIGEST__';

function applicationInstallationContractResource(
  schema: JsonObject,
  resources: readonly unknown[],
  applicationName: string,
  namespace: string | undefined,
): JsonObject {
  const data: Record<string, string> = {
    artifactDigest: applicationArtifactSetDigestPlaceholder,
    'spec.json': '$' + '{json.marshal(schema.spec)}',
    'status.NotConfigured': 'NotConfigured',
    'status.NotRequired': 'NotRequired',
  };
  if (applicationSchemaField(schema, 'version')) data.version = '$' + '{string(schema.spec.version)}';
  if (applicationSchemaField(schema, 'hostname')) data.hostname = '$' + '{string(schema.spec.hostname)}';
  for (const resource of resources) {
    if (!isJsonObject(resource) || typeof resource.id !== 'string') continue;
    const active = applicationResourceRawActiveExpression(resource);
    if (active === 'true' || active === 'false') continue;
    data[applicationResourceActiveFlagKey(resource.id)] = `\${string(${active})}`;
  }
  return {
    id: 'archimancyInstallationContract',
    template: {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: {
        name: `${applicationName}-installation-contract`,
        ...(namespace ? { namespace } : {}),
        labels: {
          'app.kubernetes.io/managed-by': 'archimancy',
          'archimancy.com/application': applicationName,
        },
      },
      data,
    },
  };
}

function applicationGeneratedResourceGraphEntry(resource: TypeKroCompositionResource, index: number): JsonObject {
  const metadata = isJsonObject(resource.metadata) ? resource.metadata : undefined;
  const annotations = metadata && isJsonObject(metadata.annotations) ? metadata.annotations : undefined;
  const authoredIncludeWhen = annotations?.['archimancy.com/include-when'];
  const includeWhen = applicationKroIncludeWhen(typeof authoredIncludeWhen === 'string' ? authoredIncludeWhen : undefined);
  const generatedResource = applicationResourceWithoutCompilerAnnotations(resource);
  const generatedMetadata: JsonObject = isJsonObject(generatedResource.metadata)
    ? generatedResource.metadata
    : {};
  const generatedLabels = isJsonObject(generatedMetadata.labels)
    ? generatedMetadata.labels
    : {};
  return {
    id: typeKroGeneratedResourceId(resource, index),
    ...(typeof includeWhen === 'string' && includeWhen.trim().length > 0 ? { includeWhen: [includeWhen] } : {}),
    template: {
      ...generatedResource,
      metadata: {
        ...generatedMetadata,
        labels: {
          ...generatedLabels,
          // This is the semantic boundary between compiler-owned application
          // workloads and provider infrastructure that merely happens to be
          // present in the same RGD. Lifecycle ordering, rollout intent, and
          // migration readiness can therefore target generated resources
          // without accidentally coupling third-party controllers or charts.
          'app.kubernetes.io/managed-by': 'archimancy',
        },
      },
    },
  };
}

/**
 * A declared Application version is rollout intent, not decorative status.
 * Stamp authored Deployments at the pod-template boundary so changing
 * `spec.version` produces a Kubernetes rollout even when a deployment reuses
 * an already-published immutable image digest.
 */
function applicationInstallationRuntimeGraphEntry(
  resource: unknown,
  schema: JsonObject | undefined,
  applicationName: string,
  requireManagedByLabel: boolean,
): unknown {
  if (!schema || !isJsonObject(resource) || !isJsonObject(resource.template)) {
    return resource;
  }
  const template = resource.template;
  if (template.kind !== 'Deployment' || !isJsonObject(template.metadata) || !isJsonObject(template.spec)) return resource;
  const labels = isJsonObject(template.metadata.labels) ? template.metadata.labels : undefined;
  if (requireManagedByLabel && labels?.['app.kubernetes.io/managed-by'] !== 'archimancy') return resource;
  const podTemplate = isJsonObject(template.spec.template) ? template.spec.template : undefined;
  if (!podTemplate) return resource;
  const podMetadata = isJsonObject(podTemplate.metadata) ? podTemplate.metadata : {};
  const annotations = isJsonObject(podMetadata.annotations) ? podMetadata.annotations : {};
  const podSpec = isJsonObject(podTemplate.spec) ? podTemplate.spec : {};
  const containers = Array.isArray(podSpec.containers)
    ? podSpec.containers.map((container) => applicationInstallationRuntimeContainer(container, applicationName))
    : podSpec.containers;
  return {
    ...resource,
    template: {
      ...template,
      spec: {
        ...template.spec,
        template: {
          ...podTemplate,
          metadata: {
            ...podMetadata,
            annotations: {
              ...annotations,
              ...(applicationSchemaField(schema, 'version')
                ? { 'archimancy.com/requested-version': '$' + '{string(schema.spec.version)}' }
                : {}),
            },
          },
          spec: {
            ...podSpec,
            ...(Array.isArray(containers) ? { containers } : {}),
          },
        },
      },
    },
  };
}

function applicationInstallationRuntimeContainer(container: unknown, applicationName: string): unknown {
  if (!isJsonObject(container)) return container;
  const env = Array.isArray(container.env)
    ? container.env.filter((entry) => !isJsonObject(entry) || entry.name !== 'ARCHIMANCY_INSTALLATION_SPEC')
    : [];
  return {
    ...container,
    env: [...env, {
      name: 'ARCHIMANCY_INSTALLATION_SPEC',
      valueFrom: {
        configMapKeyRef: {
          name: `${applicationName}-installation-contract`,
          key: 'spec.json',
        },
      },
    }],
  };
}

function applicationGraphRetainsClickHouseAnalytics(graph: ApplicationGraph | undefined): boolean {
  if (!graph) return true;
  const providers = graph.nodes.filter((node): node is ApplicationProviderNode<'AnalyticalDatabase'> =>
    node.kind === 'provider' && node.interface === 'AnalyticalDatabase');
  if (providers.length === 0) return true;
  return providers.some((node) =>
    node.implementation === 'clickhouse'
    || node.implementation === 'application-provider-selection'
    || node.implementation === 'target-selected');
}

function isUnselectedClickHouseAnalyticsGraphEntry(resource: unknown): boolean {
  if (!isJsonObject(resource)) return false;
  if (resource.id === 'archimancyAnalyticalDatabase' || resource.id === 'archimancyAnalyticalDatabaseClientAccess') return true;
  const target = isJsonObject(resource.template) ? resource.template : isJsonObject(resource.externalRef) ? resource.externalRef : undefined;
  if (!target || typeof target.kind !== 'string') return false;
  return target.kind === 'ClickHouseInstallation'
    || target.kind === 'ClickHouseHelmRepository'
    || target.kind === 'ClickHouseOperatorBootstrap';
}

function isUnselectedClickHouseAnalyticsTopLevelResource(resource: TypeKroCompositionResource): boolean {
  if (resource.kind === 'ClickHouseInstallation'
    || resource.kind === 'ClickHouseHelmRepository'
    || resource.kind === 'ClickHouseOperatorBootstrap') return true;
  if (resource.apiVersion === 'kro.run/v1alpha1' && resource.kind === 'ResourceGraphDefinition'
    && (resource.metadata.name === 'clickhouse-helm-repository' || resource.metadata.name === 'clickhouse-operator-bootstrap')) {
    return true;
  }
  if (resource.kind === 'NetworkPolicy' && isJsonObject(resource.spec)
    && isJsonObject(resource.spec.podSelector) && isJsonObject(resource.spec.podSelector.matchLabels)
    && Object.hasOwn(resource.spec.podSelector.matchLabels, 'clickhouse.altinity.com/chi')) {
    return true;
  }
  return false;
}

function applicationProviderConditionalGraphEntry(resource: unknown, graph: ApplicationGraph): unknown {
  if (!isJsonObject(resource)) return resource;
  const analyticalDatabase = graph.nodes.find((node): node is ApplicationProviderNode<'AnalyticalDatabase'> =>
    node.kind === 'provider' && node.interface === 'AnalyticalDatabase' && node.implementation === 'clickhouse');
  const analyticalConfig = analyticalDatabase && isJsonObject(analyticalDatabase.config)
    ? (isJsonObject(analyticalDatabase.config.analyticalDatabase)
      ? analyticalDatabase.config.analyticalDatabase
      : analyticalDatabase.config)
    : undefined;
  const condition = applicationKroIncludeWhen(analyticalConfig
    ? applicationGraphAllConditions(analyticalConfig.enabled, analyticalConfig.provision)
    : undefined);
  if (!condition) return resource;
  const target = isJsonObject(resource.template) ? resource.template : isJsonObject(resource.externalRef) ? resource.externalRef : undefined;
  if (!target || typeof target.kind !== 'string') return resource;
  if (target.kind !== 'ClickHouseInstallation'
    && target.kind !== 'ClickHouseHelmRepository'
    && target.kind !== 'ClickHouseOperatorBootstrap') return resource;
  const existing = Array.isArray(resource.includeWhen)
    ? resource.includeWhen.filter((value): value is string => typeof value === 'string' && value.length > 0)
    : [];
  return { ...resource, includeWhen: [...new Set([...existing, condition])] };
}

function applicationResourceWithoutCompilerAnnotations(resource: TypeKroCompositionResource): TypeKroCompositionResource {
  if (!isJsonObject(resource.metadata) || !isJsonObject(resource.metadata.annotations)
    || !Object.hasOwn(resource.metadata.annotations, 'archimancy.com/include-when')) return resource;
  const annotations = { ...resource.metadata.annotations };
  delete annotations['archimancy.com/include-when'];
  const metadata = { ...resource.metadata, ...(Object.keys(annotations).length > 0 ? { annotations } : {}) };
  if (Object.keys(annotations).length === 0) delete metadata.annotations;
  return { ...resource, metadata };
}

function applicationRequiredExternalReferences(graph: ApplicationGraph): readonly JsonObject[] {
  const references: JsonObject[] = [];
  const eventLogs = graph.nodes.filter(
    (node): node is ApplicationProviderNode<'EventLog'> =>
      node.kind === 'provider'
      && node.interface === 'EventLog'
      && node.implementation === 'nats-jetstream',
  );
  for (const eventLog of eventLogs) {
    const config = isJsonObject(eventLog.config) ? eventLog.config : {};
    const provision = applicationGraphBooleanCondition(config.provision);
    if (provision === 'false') continue;
    const name = applicationGraphStringValue(config.name) ?? 'archimancy-events';
    const namespace =
      applicationGraphStringValue(config.namespace)
      ?? applicationGraphStringValue(graph.metadata.namespace);
    const identitySuffix = eventLog.id === 'provider.event-log'
      ? ''
      : `Variant${createHash('sha256').update(eventLog.id).digest('hex').slice(0, 10)}`;
    const reference = (
      id: string,
      releaseName: string,
    ) => applicationExternalReference(id, {
      apiVersion: 'helm.toolkit.fluxcd.io/v2',
      kind: 'HelmRelease',
      name: releaseName,
      ...(namespace ? { namespace } : {}),
    }, provision);
    references.push(
      reference(`archimancyEventsNatsHelmRelease${identitySuffix}`, name),
      applicationExternalReference(
        `archimancyEventsNackHelmRelease${identitySuffix}`,
        {
          apiVersion: 'helm.toolkit.fluxcd.io/v2',
          kind: 'HelmRelease',
          name: 'nack',
          // TypeKro >=0.33.4 owns NACK once per cluster. The application RGD
          // observes that singleton instead of the retired per-NATS release.
          namespace: 'typekro-nack-system',
        },
        provision,
      ),
    );
  }
  const objectStorage = graph.nodes.find((node): node is ApplicationProviderNode<'ObjectStorage'> => node.kind === 'provider' && node.interface === 'ObjectStorage');
  const credentials = objectStorage && isJsonObject(objectStorage.config) && isJsonObject(objectStorage.config.objectStorage)
    ? objectStorage.config.objectStorage.credentialsSecret
    : undefined;
  const objectStorageEnabled = objectStorage && isJsonObject(objectStorage.config) && isJsonObject(objectStorage.config.objectStorage)
    ? applicationGraphBooleanCondition(objectStorage.config.objectStorage.enabled)
    : undefined;
  if (isJsonObject(credentials) && typeof credentials.apiVersion === 'string' && typeof credentials.kind === 'string' && typeof credentials.name === 'string') {
    references.push(applicationExternalReference('archimancyObjectStorageCredentials', credentials, objectStorageEnabled));
  }
  const registry = graph.nodes.find(
    (node) =>
      node.kind === 'provider'
      && node.interface === 'ContainerRegistry'
      && !isJsonObject(node.config?.qualification),
  );
  const registryConfig = registry?.kind === 'provider' && isJsonObject(registry.config) && isJsonObject(registry.config.containerRegistry)
    ? registry.config.containerRegistry
    : undefined;
  const pullSecret = registryConfig ? applicationContainerRegistryPullSecret(registryConfig) : undefined;
  if (pullSecret && typeof pullSecret.apiVersion === 'string' && typeof pullSecret.kind === 'string' && typeof pullSecret.name === 'string') {
    references.push(applicationExternalReference(
      'archimancyContainerRegistryPullSecret',
      pullSecret,
      undefined,
      'containerRegistryPullSecret',
    ));
  }
  return references;
}

function applicationContainerRegistryPullSecret(config: JsonObject): JsonObject | undefined {
  if (isJsonObject(config.pullSecret)) return config.pullSecret;
  if (config.kind !== 'application-provider-selection') return undefined;
  if (typeof config.selector !== 'string' || !/^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(config.selector)) {
    throw new Error('ContainerRegistry provider selection must use a direct schema.spec discriminator.');
  }
  if (!isJsonObject(config.cases) || !isJsonObject(config.default)) {
    throw new Error('ContainerRegistry provider selection must declare object cases and a default provider.');
  }
  const branches = [
    ...Object.entries(config.cases).map(([name, provider]) => ({ name, provider })),
    { name: 'default', provider: config.default },
  ].map(({ name, provider }) => {
    if (!isJsonObject(provider) || !isJsonObject(provider.pullSecret)) {
      throw new Error(`ContainerRegistry provider selection branch ${name} must expose a pullSecret.`);
    }
    const { pullSecret } = provider;
    if (typeof pullSecret.apiVersion !== 'string' || typeof pullSecret.kind !== 'string'
      || typeof pullSecret.name !== 'string') {
      throw new Error(`ContainerRegistry provider selection branch ${name} has an incomplete pullSecret reference.`);
    }
    return {
      name,
      secret: {
        apiVersion: pullSecret.apiVersion,
        kind: pullSecret.kind,
        name: pullSecret.name,
        ...(typeof pullSecret.namespace === 'string' ? { namespace: pullSecret.namespace } : {}),
      },
    };
  });
  const fallback = branches.at(-1);
  if (!fallback) return undefined;
  for (const branch of branches) {
    if (branch.secret.apiVersion !== fallback.secret.apiVersion || branch.secret.kind !== fallback.secret.kind) {
      throw new Error('ContainerRegistry provider selection pullSecret references must share one Kubernetes GVK.');
    }
  }
  const cases = branches.slice(0, -1);
  const namespaceValues = branches.map((branch) => branch.secret.namespace);
  if (namespaceValues.some((value) => value === undefined) && namespaceValues.some((value) => value !== undefined)) {
    throw new Error('ContainerRegistry provider selection pullSecret references must be consistently namespaced.');
  }
  return {
    apiVersion: fallback.secret.apiVersion,
    kind: fallback.secret.kind,
    name: applicationProviderSelectionString(config.selector, cases.map((branch) => [branch.name, branch.secret.name]), fallback.secret.name),
    ...(fallback.secret.namespace === undefined ? {} : {
      namespace: applicationProviderSelectionString(
        config.selector,
        cases.map((branch) => [branch.name, branch.secret.namespace]),
        fallback.secret.namespace,
      ),
    }),
  };
}

function applicationProviderSelectionString(
  selector: string,
  cases: readonly (readonly [string, unknown])[],
  fallback: unknown,
): string {
  const normalizedFallback = applicationGraphStringValue(fallback);
  if (normalizedFallback === undefined) throw new Error('Application provider selection fallback must be a string.');
  const normalizedCases = cases.map(([name, value]) => {
    const normalized = applicationGraphStringValue(value);
    if (normalized === undefined) throw new Error(`Application provider selection branch ${name} must resolve to a string.`);
    return [name, normalized] as const;
  });
  if (normalizedCases.every(([, value]) => value === normalizedFallback)) return normalizedFallback;
  const expression = normalizedCases.reduceRight(
    (otherwise, [name, value]) => `${selector} == ${JSON.stringify(name)} ? ${applicationCelString(value)} : (${otherwise})`,
    applicationCelString(normalizedFallback),
  );
  return `\${${expression}}`;
}

function applicationCelString(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('${') && trimmed.endsWith('}')
    ? trimmed.slice(2, -1)
    : JSON.stringify(value);
}

function applicationExternalReference(
  id: string,
  reference: JsonObject,
  includeWhen?: string,
  role?: 'containerRegistryPullSecret',
): JsonObject {
  if (typeof reference.apiVersion !== 'string' || typeof reference.kind !== 'string' || typeof reference.name !== 'string') {
    throw new Error(`Application external reference ${id} requires string apiVersion, kind, and name fields.`);
  }
  const condition = applicationKroIncludeWhen(includeWhen);
  return {
    id,
    ...(role ? { role } : {}),
    ...(condition ? { includeWhen: [condition] } : {}),
    externalRef: {
      apiVersion: reference.apiVersion,
      kind: reference.kind,
      metadata: {
        name: reference.name,
        ...(typeof reference.namespace === 'string' ? { namespace: reference.namespace } : {}),
      },
    },
  };
}

function applicationInstallationStatusProjection(
  schema: JsonObject,
  resources: readonly unknown[],
  fields: NonNullable<ApplicationInstallationArtifactContract['statusProjection']>['fields'],
  graph?: ApplicationGraph,
): JsonObject {
  const selected = new Set(fields);
  const ready = applicationReadinessExpression(resources);
  const failed = applicationTerminalFailureExpression(resources);
  const existing = isJsonObject(schema.status) ? schema.status : {};
  const projected: Record<string, unknown> = { ...existing };
  if (selected.has('ready')) projected.ready = `\${${ready}}`;
  if (selected.has('phase')) projected.phase = `\${(${ready}) ? "Ready" : ((${failed}) ? "Degraded" : "Installing")}`;
  if (selected.has('url') && applicationSchemaField(schema, 'hostname')) {
    const publicUrl = applicationPublicUrlProjection(resources);
    if (publicUrl) projected.url = publicUrl;
  }
  if (selected.has('observedVersion') && applicationSchemaField(schema, 'version')) {
    projected.observedVersion = '$' + '{archimancyInstallationContract.data.version}';
  }
  if (selected.has('artifactDigest')) {
    projected.artifactDigest = '$' + '{archimancyInstallationContract.data.artifactDigest}';
  }
  if (selected.has('providerStatus')) {
    projected.providerStatus = applicationProviderStatusProjection(resources, graph, existing.providerStatus);
  }
  if (selected.has('migrationStatus')) {
    projected.migrationStatus = applicationResourceGroupStatus(resources, (_entry, resource) =>
      resource.kind === 'Job'
      && isJsonObject(resource.metadata)
      && isJsonObject(resource.metadata.labels)
      && resource.metadata.labels['app.kubernetes.io/component'] === 'migration', 'NotRequired');
  }
  if (selected.has('rolloutStatus')) {
    projected.rolloutStatus = `\${(${ready}) ? "Current" : ((${failed}) ? "Blocked" : "Reconciling")}`;
  }
  if (selected.has('backupStatus')) {
    projected.backupStatus = applicationResourceGroupStatus(resources, (_entry, resource) =>
      ['Backup', 'ScheduledBackup', 'VolumeSnapshot'].includes(String(resource.kind))
      || (resource.kind === 'CronJob'
        && isJsonObject(resource.metadata)
        && /backup|export/i.test(String(resource.metadata.name))), 'NotConfigured');
  }
  if (selected.has('projectionStatus')) {
    projected.projectionStatus = {
      online: applicationResourceGroupStatus(resources, (_entry, resource) =>
        resource.kind === 'Valkey' && resource.apiVersion === 'hyperspike.io/v1', 'NotConfigured'),
      analytics: applicationResourceGroupStatus(resources, (_entry, resource) =>
        resource.kind === 'ClickHouseInstallation', 'NotConfigured'),
    };
  }
  if (selected.has('degradedReasons')) {
    projected.degradedReasons = applicationDegradedReasonsProjection(resources);
  }
  return projected as JsonObject;
}

function applicationResourceGroupStatus(
  resources: readonly unknown[],
  predicate: (entry: JsonObject, resource: JsonObject) => boolean,
  empty: 'NotRequired' | 'NotConfigured',
): string {
  const matching = resources.flatMap((value) => {
    if (!isJsonObject(value)) return [];
    const resource = isJsonObject(value.template) ? value.template : isJsonObject(value.externalRef) ? value.externalRef : undefined;
    if (!resource || !predicate(value, resource)) return [];
    return [value];
  });
  const checks = matching.flatMap((value) => applicationResourceReadinessExpression(value) ?? []);
  const failures = matching.flatMap((value) => applicationResourceFailureExpression(value) ?? []);
  // KRO status fields must refer to a graph resource. Even a constant CEL
  // expression is rejected, so expose capability fallbacks through the
  // always-present installation contract ConfigMap.
  if (checks.length === 0) return `\${archimancyInstallationContract.data[${JSON.stringify(`status.${empty}`)}]}`;
  const active = matching.map(applicationResourceActiveExpression);
  const anyActive = active.includes('true') ? 'true' : active.map((condition) => `(${condition})`).join(' || ');
  const failed = failures.length > 0 ? failures.map((check) => `(${check})`).join(' || ') : 'false';
  return `\${(${anyActive}) ? ((${failed}) ? "Failed" : ((${checks.map((check) => `(${check})`).join(' && ')}) ? "Ready" : "Pending")) : "${empty}"}`;
}

function applicationProviderStatusProjection(resources: readonly unknown[], graph: ApplicationGraph | undefined, schema: unknown): JsonObject {
  const workloadComponent = (resource: JsonObject): string | undefined => resource.kind === 'Deployment'
    && isJsonObject(resource.metadata)
    && isJsonObject(resource.metadata.labels)
    && typeof resource.metadata.labels['app.kubernetes.io/component'] === 'string'
    ? resource.metadata.labels['app.kubernetes.io/component']
    : undefined;
  const identityWorkload = (_entry: JsonObject, resource: JsonObject) => ['application-host', 'query-gateway'].includes(workloadComponent(resource) ?? '');
  const authorizationWorkload = (entry: JsonObject, resource: JsonObject) => identityWorkload(entry, resource)
    || workloadComponent(resource) === 'command-processor';
  const categories: Readonly<Record<string, {
    readonly predicate: (entry: JsonObject, resource: JsonObject) => boolean;
    readonly configured?: boolean;
  }>> = {
    registry: { predicate: (entry) => entry.id === 'archimancyContainerRegistryPullSecret' },
    database: { predicate: (_entry, resource) => resource.kind === 'Cluster' && resource.apiVersion === 'postgresql.cnpg.io/v1' },
    eventLog: { predicate: (_entry, resource) => resource.apiVersion === 'jetstream.nats.io/v1beta2'
      || (resource.kind === 'HelmRelease' && isJsonObject(resource.metadata) && ['nats', 'nack', 'archimancy-events'].includes(String(resource.metadata.name))),
    },
    index: { predicate: (_entry, resource) => resource.kind === 'Valkey' && resource.apiVersion === 'hyperspike.io/v1' },
    analytics: { predicate: (_entry, resource) => resource.kind === 'ClickHouseInstallation' },
    objectStorage: { predicate: (entry) => entry.id === 'archimancyObjectStorageCredentials' },
    workflows: { predicate: (entry, resource) => /workflow/i.test(String(entry.id)) && ['Cluster', 'HelmRelease', 'Deployment'].includes(String(resource.kind)) },
    identity: { predicate: identityWorkload, configured: applicationProviderIsConfigured(graph, 'IdentityProvider') },
    authorization: { predicate: authorizationWorkload, configured: applicationProviderIsConfigured(graph, 'Authorization') },
    exposure: {
      predicate: (_entry, resource) => resource.kind === 'Ingress'
        || resource.kind === 'Certificate'
        || resource.kind === 'DNSEndpoint'
        || (resource.kind === 'Service'
          && isJsonObject(resource.metadata)
          && isJsonObject(resource.metadata.annotations)
          && typeof resource.metadata.annotations['archimancy.com/public-url'] === 'string'),
      configured: applicationProviderIsConfigured(graph, 'HttpExposure'),
    },
    workloads: { predicate: (_entry, resource) => resource.kind === 'Deployment' },
  };
  const selected = isJsonObject(schema) ? new Set(Object.keys(schema)) : new Set(Object.keys(categories));
  return Object.fromEntries(Object.entries(categories).filter(([name]) => selected.has(name)).map(([name, category]) => {
    const matching = resources.flatMap((value) => {
      if (!isJsonObject(value)) return [];
      const resource = isJsonObject(value.template) ? value.template : isJsonObject(value.externalRef) ? value.externalRef : undefined;
      if (!resource || !category.predicate(value, resource)) return [];
      return [value];
    });
    const checks = matching.flatMap((value) => applicationResourceReadinessExpression(value) ?? []);
    const failures = matching.flatMap((value) => applicationResourceFailureExpression(value) ?? []);
    if (matching.length === 0) {
      return [name, '${archimancyInstallationContract.data["status.NotConfigured"]}'];
    }
    const readiness = checks.length > 0 ? checks.map((check) => `(${check})`).join(' && ') : 'false';
    const failed = failures.length > 0 ? failures.map((check) => `(${check})`).join(' || ') : 'false';
    const active = category.configured === false ? [] : matching.map(applicationResourceActiveExpression);
    const anyActive = active.includes('true') ? 'true' : active.length > 0
      ? active.map((condition) => `(${condition})`).join(' || ')
      : 'false';
    return [name, `\${(${anyActive}) ? ((${failed}) ? "Failed" : ((${readiness}) ? "Ready" : "Pending")) : "NotConfigured"}`];
  })) as JsonObject;
}

function applicationProviderIsConfigured(graph: ApplicationGraph | undefined, providerInterface: string): boolean {
  if (!graph) return false;
  const provider = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.interface === providerInterface);
  const bindingKind = provider?.config?.bindingKind;
  return bindingKind === 'provided' || bindingKind === 'default' || bindingKind === 'frameworkDefault';
}

function applicationSchemaField(schema: JsonObject, field: string): boolean {
  return isJsonObject(schema.spec) && Object.hasOwn(schema.spec, field);
}

function applicationPublicUrlProjection(resources: readonly unknown[]): string | undefined {
  const candidates: { readonly active: string; readonly value: string }[] = [];
  for (const entry of resources) {
    if (!isJsonObject(entry) || typeof entry.id !== 'string' || !isJsonObject(entry.template) || entry.template.kind !== 'Ingress' || !isJsonObject(entry.template.spec)) continue;
    const scheme = Array.isArray(entry.template.spec.tls) && entry.template.spec.tls.length > 0 ? 'https' : 'http';
    candidates.push({ active: applicationResourceActiveExpression(entry), value: `"${scheme}://" + string(${entry.id}.spec.rules[0].host)` });
  }
  for (const entry of resources) {
    if (!isJsonObject(entry) || typeof entry.id !== 'string' || !isJsonObject(entry.template) || entry.template.kind !== 'Service' || !isJsonObject(entry.template.spec) || entry.template.spec.type !== 'NodePort') continue;
    const metadata = isJsonObject(entry.template.metadata) ? entry.template.metadata : undefined;
    const annotations = metadata && isJsonObject(metadata.annotations) ? metadata.annotations : undefined;
    const publicUrl = annotations?.['archimancy.com/public-url'];
    if (typeof publicUrl === 'string' && publicUrl.length > 0) {
      candidates.push({ active: applicationResourceActiveExpression(entry), value: `string(${entry.id}.metadata.annotations["archimancy.com/public-url"])` });
    }
  }
  if (candidates.length === 0) return undefined;
  const unconditional = candidates.find((candidate) => candidate.active === 'true');
  if (unconditional) return `\${${unconditional.value}}`;
  const expression = candidates.reduceRight(
    (otherwise, candidate) => `(${candidate.active}) ? (${candidate.value}) : (${otherwise})`,
    '""',
  );
  return `\${${expression}}`;
}

function applicationReadinessExpression(resources: readonly unknown[]): string {
  const checks = resources.flatMap((entry) => applicationResourceReadinessExpression(entry) ?? []);
  return checks.length > 0 ? checks.map((check) => `(${check})`).join(' && ') : 'false';
}

function applicationTerminalFailureExpression(resources: readonly unknown[]): string {
  const checks = resources.flatMap((entry) => applicationResourceFailureExpression(entry) ?? []);
  return checks.length > 0 ? checks.map((check) => `(${check})`).join(' || ') : 'false';
}

function applicationDegradedReasonsProjection(resources: readonly unknown[]): string {
  const failures = resources.flatMap((entry) => {
    const check = applicationResourceFailureExpression(entry);
    if (!check || !isJsonObject(entry)) return [];
    const resource = isJsonObject(entry.template) ? entry.template : isJsonObject(entry.externalRef) ? entry.externalRef : undefined;
    if (!resource || typeof resource.kind !== 'string') return [];
    const metadata = isJsonObject(resource.metadata) ? resource.metadata : undefined;
    const name = typeof metadata?.name === 'string' && !metadata.name.includes('${') ? metadata.name : entry.id;
    return [{ check, reason: `${resource.kind}/${name} reported a terminal reconciliation failure` }];
  });
  if (failures.length === 0) return '${archimancyInstallationContract.data["status.NotConfigured"] == "NotConfigured" ? [] : []}';
  // KRO's SimpleSchema status expressions support ordinary CEL ternaries. A
  // nested expression is deliberately used instead of list concatenation so
  // the generated contract remains valid on every supported KRO release.
  const expression = failures.reduceRight(
    (otherwise, failure) => `(${failure.check}) ? [${JSON.stringify(failure.reason)}] : (${otherwise})`,
    '[]',
  );
  return `\${${expression}}`;
}

function applicationResourceReadinessExpression(entry: unknown): string | undefined {
  const readiness = applicationResourceBaseReadinessExpression(entry);
  if (!readiness || !isJsonObject(entry)) return readiness;
  const active = applicationResourceActiveExpression(entry);
  return active === 'true' ? readiness : `!(${active}) || (${readiness})`;
}

function applicationResourceFailureExpression(entry: unknown): string | undefined {
  const failure = applicationResourceBaseFailureExpression(entry);
  if (!failure || !isJsonObject(entry)) return failure;
  const active = applicationResourceActiveExpression(entry);
  return active === 'true' ? failure : `(${active}) && (${failure})`;
}

function applicationResourceBaseFailureExpression(entry: unknown): string | undefined {
  if (!isJsonObject(entry) || typeof entry.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.id)) return undefined;
  const resource = isJsonObject(entry.template) ? entry.template : isJsonObject(entry.externalRef) ? entry.externalRef : undefined;
  if (!resource || typeof resource.kind !== 'string') return undefined;
  const id = entry.id;
  switch (resource.kind) {
    case 'Deployment':
      return `has(${id}.status.conditions) && (${id}.status.conditions.exists(c, c.type == "Progressing" && c.status == "False" && c.reason == "ProgressDeadlineExceeded") || ${id}.status.conditions.exists(c, c.type == "ReplicaFailure" && c.status == "True"))`;
    case 'Job':
      return `has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Failed" && c.status == "True")`;
    case 'HelmRelease':
      return `has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Stalled" && c.status == "True")`;
    case 'ClickHouseInstallation':
      return `has(${id}.status.status) && (string(${id}.status.status) == "Failed" || string(${id}.status.status) == "Aborted")`;
    default:
      return undefined;
  }
}

function applicationResourceActiveExpression(entry: JsonObject): string {
  const active = applicationResourceRawActiveExpression(entry);
  if (active === 'true' || active === 'false') return active;
  if (typeof entry.id !== 'string') {
    throw new Error('A conditional Application resource requires a stable graph id for status projection.');
  }
  return `archimancyInstallationContract.data[${JSON.stringify(applicationResourceActiveFlagKey(entry.id))}] == "true"`;
}

function applicationResourceRawActiveExpression(entry: JsonObject): string {
  if (!Array.isArray(entry.includeWhen)) return 'true';
  const conditions = entry.includeWhen.flatMap((condition) => {
    if (typeof condition !== 'string' || condition.trim().length === 0) return [];
    const trimmed = condition.trim();
    return [trimmed.startsWith('${') && trimmed.endsWith('}') ? trimmed.slice(2, -1) : trimmed];
  });
  return conditions.length > 0 ? conditions.map((condition) => `(${condition})`).join(' && ') : 'true';
}

function applicationResourceActiveFlagKey(resourceId: string): string {
  const key = `active.${resourceId}`;
  if (key.length > 253 || !/^[A-Za-z0-9_.-]+$/.test(key)) {
    throw new Error(`Application resource ${resourceId} cannot be represented as an installation status activation flag.`);
  }
  return key;
}

function applicationResourceBaseReadinessExpression(entry: unknown): string | undefined {
  if (!isJsonObject(entry) || typeof entry.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(entry.id)) return undefined;
  const resource = isJsonObject(entry.template) ? entry.template : isJsonObject(entry.externalRef) ? entry.externalRef : undefined;
  if (!resource || typeof resource.kind !== 'string') return undefined;
  const id = entry.id;
  switch (resource.kind) {
    case 'Deployment':
      return `has(${id}.status.observedGeneration) && ${id}.status.observedGeneration >= ${id}.metadata.generation && has(${id}.status.availableReplicas) && ${id}.status.availableReplicas >= (has(${id}.spec.replicas) ? ${id}.spec.replicas : 1)`;
    case 'StatefulSet':
      return `has(${id}.status.observedGeneration) && ${id}.status.observedGeneration >= ${id}.metadata.generation && has(${id}.status.readyReplicas) && ${id}.status.readyReplicas >= (has(${id}.spec.replicas) ? ${id}.spec.replicas : 1)`;
    case 'DaemonSet':
      return `has(${id}.status.observedGeneration) && ${id}.status.observedGeneration >= ${id}.metadata.generation && has(${id}.status.numberReady) && ${id}.status.numberReady >= ${id}.status.desiredNumberScheduled`;
    case 'Job':
      return `has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Complete" && c.status == "True")`;
    case 'Backup':
      return resource.apiVersion === 'postgresql.cnpg.io/v1'
        ? `has(${id}.status.phase) && (string(${id}.status.phase) == "completed" || string(${id}.status.phase) == "Completed")`
        : undefined;
    case 'ScheduledBackup':
      return resource.apiVersion === 'postgresql.cnpg.io/v1'
        ? `has(${id}.metadata.resourceVersion) && ${id}.metadata.resourceVersion != ""`
        : undefined;
    case 'VolumeSnapshot':
      return `has(${id}.status.readyToUse) && ${id}.status.readyToUse == true`;
    case 'CronJob':
      return `has(${id}.metadata.resourceVersion) && ${id}.metadata.resourceVersion != ""`;
    case 'Service':
    case 'Ingress':
    case 'DNSEndpoint':
      return `has(${id}.metadata.resourceVersion) && ${id}.metadata.resourceVersion != ""`;
    case 'Cluster':
      return resource.apiVersion === 'postgresql.cnpg.io/v1'
        ? `has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Ready" && c.status == "True")`
        : undefined;
    case 'HelmRelease':
    case 'Certificate':
      return `has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Ready" && c.status == "True")`;
    case 'ClickHouseInstallation':
      return `has(${id}.status.status) && ${id}.status.status == "Completed"`;
    case 'Valkey':
      return resource.apiVersion === 'hyperspike.io/v1'
        ? `((has(${id}.status.ready) && ${id}.status.ready == true) || (has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Ready" && c.status == "True")))`
        : undefined;
    case 'Stream':
    case 'Consumer':
      return resource.apiVersion === 'jetstream.nats.io/v1beta2'
        ? `has(${id}.status.observedGeneration) && ${id}.status.observedGeneration >= ${id}.metadata.generation && has(${id}.status.conditions) && ${id}.status.conditions.exists(c, c.type == "Ready" && c.status == "True")`
        : undefined;
    case 'Secret':
    case 'ConfigMap':
      return isJsonObject(entry.externalRef) ? `has(${id}.metadata.resourceVersion) && ${id}.metadata.resourceVersion != ""` : undefined;
    default:
      return isJsonObject(entry.externalRef) && resource.kind.endsWith('Bootstrap')
        ? `has(${id}.status.ready) && ${id}.status.ready == true`
        : undefined;
  }
}

function isResourceGraphTemplateKind(resource: unknown, kind: string): boolean {
  return isJsonObject(resource) && isJsonObject(resource.template) && resource.template.kind === kind;
}

export function applicationGraphForComposition(composition: object): ApplicationGraph | undefined {
  const graph = Reflect.get(composition, applicationGraphMetadataProperty);
  const result = graph && typeof graph === 'object'
    && Reflect.get(graph, 'apiVersion') === 'archimancy.appGraph/v1alpha1'
    && Reflect.get(graph, 'kind') === 'ApplicationGraph'
    ? graph as ApplicationGraph
    : undefined;
  return result;
}

export function applicationImplementationPlansForComposition(
  composition: object,
): ApplicationImplementationPlanSet | undefined {
  const value = Reflect.get(composition, applicationImplementationPlansMetadataProperty);
  const plans = value && typeof value === 'object'
    ? Reflect.get(value, 'plans')
    : undefined;
  return value && typeof value === 'object'
    && Reflect.get(value, 'apiVersion') === applicationImplementationPlanSetVersion
    && Array.isArray(plans)
    && plans.length > 0
    ? value as ApplicationImplementationPlanSet
    : undefined;
}

export function applicationInstallationForComposition(composition: object): ApplicationInstallationArtifactContract | undefined {
  const value = Reflect.get(composition, applicationInstallationMetadataProperty);
  if (!value || typeof value !== 'object') return undefined;
  const apiVersion = Reflect.get(value, 'apiVersion');
  const kind = Reflect.get(value, 'kind');
  const emitDefaultInstance = Reflect.get(value, 'emitDefaultInstance');
  const controlPlaneNamespace = Reflect.get(value, 'controlPlaneNamespace');
  const statusProjectionValue = Reflect.get(value, 'statusProjection');
  const statusProjectionFields = statusProjectionValue && typeof statusProjectionValue === 'object'
    && Reflect.get(statusProjectionValue, 'mode') === 'standardApplicationReadiness'
    ? Reflect.get(statusProjectionValue, 'fields')
    : undefined;
  const statusProjection = Array.isArray(statusProjectionFields)
    && statusProjectionFields.every((field) => [
      'ready',
      'phase',
      'url',
      'observedVersion',
      'artifactDigest',
      'providerStatus',
      'migrationStatus',
      'rolloutStatus',
      'backupStatus',
      'projectionStatus',
      'degradedReasons',
    ].includes(String(field)))
    ? {
        mode: 'standardApplicationReadiness' as const,
        fields: statusProjectionFields as NonNullable<ApplicationInstallationArtifactContract['statusProjection']>['fields'],
      }
    : undefined;
  return typeof apiVersion === 'string' && typeof kind === 'string' && typeof emitDefaultInstance === 'boolean'
    ? {
        apiVersion,
        kind,
        emitDefaultInstance,
        ...(typeof controlPlaneNamespace === 'string' && controlPlaneNamespace.length > 0 ? { controlPlaneNamespace } : {}),
        ...(statusProjection ? { statusProjection } : {}),
      }
    : undefined;
}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

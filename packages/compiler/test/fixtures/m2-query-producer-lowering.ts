// Labelled neutral producer fixture: real contributor and workload lowering,
// fictional physical allocations, no provider execution or readiness claim.
import type { ApplicationGraph, ApplicationImplementationPlan, JsonObject, JsonValue } from '@archimancy/core';
import { applicationLocalPostgresContributor } from '../../../deployment-alchemy/src/local-postgres-contributor.js';
import { type ApplicationImplementationPhysicalContributor, compileApplicationImplementationExecutionRequirements, applicationLocalManagedHostContributor, applicationLocalJetStreamContributor } from '@archimancy/deployment-compiler/implementation-contributions';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { applicationLocalFixedCapacityBacking, type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { join } from 'node:path';

export function neutralQueryProducerRequirements(plan: ApplicationImplementationPlan, root: string) {
  const postgres = plan.implementations.filter(member => member.identity.provider.export === 'Database.postgres.local');
  if (postgres.length !== 1) throw new Error('NEUTRAL_QUERY_POSTGRES_SELECTION_INVALID');
  const bindings = postgres.map(member => {
    const configuration = member.configuration;
    if (!record(configuration) || typeof configuration.context !== 'string') {
      throw new Error('NEUTRAL_QUERY_POSTGRES_CONTEXT_INVALID');
    }
    const physical = configuration.physical;
    if (physical !== undefined && (!record(physical)
      || typeof physical.port !== 'number' || typeof physical.containerName !== 'string' || typeof physical.volumeName !== 'string')) {
      throw new Error('NEUTRAL_QUERY_POSTGRES_PHYSICAL_INVALID');
    }
    const suppliedPhysical = physical !== undefined && record(physical) ? physical : undefined;
    const port = suppliedPhysical?.port, containerName = suppliedPhysical?.containerName, volumeName = suppliedPhysical?.volumeName;
    return { implementationId: member.id, configurationDigest: member.identity.configurationDigest,
      resources: { implementationId: member.id, context: configuration.context,
        image: typeof configuration.image === 'string' ? configuration.image : `postgres@sha256:${'a'.repeat(64)}`,
        port: typeof port === 'number' ? port : 24339,
        containerName: typeof containerName === 'string' ? containerName : 'neutral-producer-db',
        volumeName: typeof volumeName === 'string' ? volumeName : 'neutral-producer-data',
        credentialFile: join(root, 'administrator-password'), runtimeBootstrap: {
          credentialFile: join(root, 'runtime-password'), scriptFile: join(root, 'runtime-bootstrap.sh') } },
      administratorCredential: { source: 'generated' as const }, runtimeCredential: { source: 'generated' as const }, configuration: [] };
  });
  const events = plan.implementations.filter(member => member.identity.provider.export === 'EventLog.jetStream');
  if (events.length !== 1) throw new Error('NEUTRAL_QUERY_EVENT_LOG_SELECTION_INVALID');
  // Fictional physical allocation, never executed or claimed on the host. The
  // maintained contributor validates the actual selected owned implementation.
  const eventAllocations = events.map(member => ({ implementationId: member.id,
    configurationDigest: member.identity.configurationDigest, context: 'native-query-fixture',
    image: `nats@sha256:${'b'.repeat(64)}`, containerName: 'neutral-producer-events',
    volumeName: 'neutral-producer-event-data', port: 24340,
    ...(record(member.configuration) && member.configuration.storageSize === '1Gi'
      ? { fixedCapacityBacking: applicationLocalFixedCapacityBacking(join(root, 'capacity-artifacts'), member.id, 'darwin-apfs-sparseimage-1gi') } : {}) }));
  // Preserve the actual selected lifecycle. A declared external broker has
  // no application-owned resources; a managed broker uses the real contributor.
  // This fixture never replaces a managed binding with an empty contribution.
  const externalEvents: ApplicationImplementationPhysicalContributor = {
    id: '@archimancy/deployment-compiler/providers/nats-jetstream',
    providers: [{ package: '@archimancy/archimancy', export: 'EventLog.jetStream', version: '0.1.0' }],
    contribute(implementation) {
      if (implementation.lifecycle !== 'external') throw Error('NEUTRAL_QUERY_EVENTS_MUST_BE_EXTERNAL');
      return { nodes: [], edges: [], compositionFragments: [] };
    },
  };
  return compileApplicationImplementationExecutionRequirements(plan, [applicationLocalPostgresContributor(bindings),
    events[0]?.lifecycle === 'external' ? externalEvents : applicationLocalJetStreamContributor(eventAllocations),
    applicationLocalManagedHostContributor()]);
}

export function neutralQueryProducerLowering(graph: ApplicationGraph, plan: ApplicationImplementationPlan, root: string) {
  const requirements = neutralQueryProducerRequirements(plan, root);
  return (artifacts: readonly ApplicationRuntimeArtifact[], workingDirectories: readonly { readonly artifactId: string; readonly cwd: string }[] = []) =>
    compileLocalRuntimeWorkloadContributions({ graph, plan, requirements: requirements.artifact, requirementsDigest: requirements.digest,
      artifacts, artifactWorkingDirectories: workingDirectories, cwd: root, executable: process.execPath,
      ports: artifacts.map((artifact, index) => ({ artifactId: applicationRuntimeArtifactId(artifact), port: 24390 + index })) });
}

function record(value: JsonValue): value is JsonObject { return value !== null && typeof value === 'object' && !Array.isArray(value); }

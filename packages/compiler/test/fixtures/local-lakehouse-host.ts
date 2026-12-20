import { ApplicationHost, app, applicationGraphFor, EventLog, event, Lakehouse, LakehouseDataset, LakehouseQuery, type } from '@archimancy/archimancy';
import { applicationLocalJetStreamContributor, applicationLocalManagedHostContributor, compileApplicationImplementationExecutionRequirements } from '../../../deployment-compiler/src/implementation-contributions.js';
import { applicationDeploymentGraphForImplementationPlan } from '../../../deployment-compiler/src/implementation-plan-graph.js';
import { applicationGraphWithEntrypointPublicSurface } from '../../src/application-facade/public-surface.js';

/** Public authoring only; no broker, lifecycle authority or effect executes. */
export function localLakehouseHostFixture(root: string, withHost = true) {
  const application = app('neutral-single-owner-lakehouse');
  const History = LakehouseDataset.named('history');
  const Queries = LakehouseQuery.named('history');
  const dataset = Lakehouse.duckdbDataset({ root, cursorSecretEnvironment: 'NEUTRAL_HISTORY_CURSOR_SECRET',
    maximumObjectsPerSnapshot: 7, retainedSnapshots: 3 });
  const queries = Lakehouse.duckdbQueries({ maximumRows: 100 });
  const events = EventLog.jetStream({ name: 'neutral-events', namespace: 'neutral' });
  const owner = ApplicationHost.managed({ name: 'neutral-history-host' });
  application.provide(History, dataset); application.provide(Queries, queries); application.provide(EventLog, events);
  if (withHost) application.provide(ApplicationHost, owner);
  application.profile('local', profile => {
    profile.provide(History, dataset); profile.provide(Queries, queries); profile.provide(EventLog, events);
    if (withHost) profile.provide(ApplicationHost, owner);
  });
  const Changed = event('neutral.history-changed.v1', { payload: type({ id: 'string', value: 'number' }) });
  const rowSchema = type({ id: 'string', value: 'number' });
  const publication = Changed.publish(History, rowSchema, (row, output) => output.append(row));
  const original = applicationGraphFor(application.composition);
  if (!original) throw new Error('Missing public lakehouse graph');
  const plan = application.implementationPlan('local');
  const graph = applicationDeploymentGraphForImplementationPlan(applicationGraphWithEntrypointPublicSurface(original,
    { operationIds: [], modelNames: [], lakehousePublications: [publication.graphNode] }), plan);
  const implementation = plan.implementations.find(value => value.identity.provider.export === 'EventLog.jetStream');
  if (!implementation) throw new Error('Missing genuine selected EventLog');
  const issued = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalManagedHostContributor(),
    applicationLocalJetStreamContributor([{ implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest, context: 'inert-daemon', image: `nats@sha256:${'b'.repeat(64)}`,
      containerName: 'neutral-history-events', volumeName: 'neutral-history-events-data', port: 24552 }])]);
  const host = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
  return { graph, plan, requirements: issued.artifact, requirementsDigest: issued.digest, host, History, publication, rowSchema };
}

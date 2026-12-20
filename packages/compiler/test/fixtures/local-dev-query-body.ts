// Neutral synthetic captured location; source preparation, never origin/authority proof.
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { app, applicationGraphFor, config, defineApplicationCapabilityImplementation, defineApplicationProviderRuntime, EventLog, IdentityProvider } from '@archimancy/archimancy';
import { applicationImplementationGraphSelection } from '../../../deployment-compiler/src/implementation-plan-graph.js';
import { resolveApplicationLocalPrivateConfiguration } from '../../../deployment-compiler/src/implementation-contributions.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../../src/application-profile-authority.js';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { createLocalDevModuleBodyTracker } from '../../src/pipeline/local-dev-body-source-tracker.js';
import { prepareLocalDevQueryBodyCandidate } from '../../src/pipeline/local-dev-query-body.js';

export async function localDevQueryBodyFixture(options: { splitSiblings?: boolean; duplicatePublication?: boolean; captureSibling?: boolean; privateIdentity?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-dev-query-body-')), file = join(root, 'application.ts');
  const callback = 'async ({ input }) => { return { value: input.value + 1 }; }';
  const source = `throw Error("MUST_NOT_EVALUATE");\nexport const run = ${callback};`;
  const position = { line: 2, column: 'export const run = '.length + 1 };
  await writeFile(file, source);
  const application = app('dev-query-body', { namespace: 'dev-query-body' });
  if (options.privateIdentity) {
    const validate = IdentityProvider.accepts;
    if (!validate) throw Error('NEUTRAL_IDENTITY_VALIDATOR');
    const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
      provider: { package: '@neutral/query-identity', export: 'identity', version: '1' },
      configuration: { kind: 'neutral-query-identity' }, runtimeAdapter: '@archimancy/identity/server', lifecycle: 'external',
      readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', maturity: 'beta',
      value: defineApplicationProviderRuntime(IdentityProvider, {
        implementation: 'neutral-query-identity', validate, configuration: { note: config.env('NEUTRAL_QUERY_NOTE') },
        construct: async () => { throw Error('NEUTRAL_IDENTITY_MUST_NOT_EXECUTE'); },
      }),
    });
    application.profile('local', profile => {
      profile.provide(IdentityProvider, identity);
      profile.provide(EventLog, EventLog.jetStream({ name: 'neutral-query-events', namespace: 'dev-query-body' }));
    });
  }
  const records = pgTable('dev_query_body_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'Record', database });
  const query = application.query('record.read.v1', { input: type({ value: 'number' }), output: type({ value: 'number' }),
    database, reads: [Record], authorize: () => false, run: async ({ input }) => ({ value: input.value + 1 }) });
  const sibling = application.query('record.other.v1', { input: type({}), output: type({ ok: 'boolean' }),
    database, reads: [Record], authorize: () => false, run: async () => ({ ok: true }) });
  application.gateway('reads', { queries: options.splitSiblings ? [query] : [query, sibling], deployment: { namespace: 'dev-query-body', cursorSecret: { name: 'read-cursor', key: 'secret' },
    authenticate: async () => { throw new Error('Neutral denies authentication'); } } });
  if (options.splitSiblings) application.gateway('other-reads', { queries: [sibling], deployment: { namespace: 'dev-query-body', cursorSecret: { name: 'other-read-cursor', key: 'secret' },
    authenticate: async () => { throw new Error('Neutral denies authentication'); } } });
  if (options.duplicatePublication) application.gateway('extra-reads', { queries: [query], deployment: { namespace: 'dev-query-body', cursorSecret: { name: 'extra-read-cursor', key: 'secret' },
    authenticate: async () => { throw new Error('Neutral denies authentication'); } } });
  let graph = applicationGraphFor(application.composition); if (!graph) throw new Error('NEUTRAL_GRAPH');
  const nodes = graph.nodes.filter(node => node.kind === 'query');
  const node = nodes.find(value => value.name === query.name && value.version === query.version), other = nodes.find(value => value.name === sibling.name && value.version === sibling.version);
  if (!node || !other) throw new Error('NEUTRAL_QUERY');
  // Synthetic captured location for the supplier fixture, not an origin proof.
  Object.assign(node, { handlerSource: callback, handlerLocation: { file, ...position }, handlerDependencies: undefined, handlerUnresolved: undefined });
  let siblingCapture: { file: string; source: string; callback: string; position: { line: number; column: number } } | undefined;
  if (options.captureSibling) {
    const file = join(root, 'other.ts'), callback = 'async () => ({ ok: true })', source = `export const other = ${callback};`;
    const position = { line: 1, column: 'export const other = '.length + 1 };
    await writeFile(file, source);
    Object.assign(other, { handlerSource: callback, handlerLocation: { file, ...position }, handlerDependencies: undefined, handlerUnresolved: undefined });
    siblingCapture = { file, source, callback, position };
  }
  let privateConfiguration: ReturnType<typeof resolveApplicationLocalPrivateConfiguration> | undefined;
  if (options.privateIdentity) {
    // Actual public profile/plan with a deliberately synthetic discovery origin.
    // This test proves emission wiring, not application source authority.
    // The older synthetic callback helper clears these fields with undefined;
    // selected profile provenance uses strict JSON and requires true omission.
    for (const query of graph.nodes.filter(candidate => candidate.kind === 'query')) {
      for (const field of ['handlerDependencies', 'handlerUnresolved']) {
        if (Reflect.get(query, field) === undefined) Reflect.deleteProperty(query, field);
      }
    }
    const authored = graph, plan = application.implementationPlan('local');
    const selectedGraph = applicationImplementationGraphSelection(authored, plan).graph;
    graph = selectedGraph;
    // Synthetic compiler-lowered identity receiver metadata, like the captured
    // handler locations above. No public authoring/origin/activation proof.
    for (const receiver of graph.nodes.filter(candidate => candidate.kind === 'gateway')) {
      Object.assign(receiver, { authenticationOrigin: 'identity-provider' });
    }
    const selected = plan.bindings.map(binding => {
      const provider = selectedGraph.nodes.find(candidate => candidate.kind === 'provider' && candidate.config?.assemblyBinding
        && typeof candidate.config.assemblyBinding === 'object' && Reflect.get(candidate.config.assemblyBinding, 'bindingId') === binding.id);
      const member = plan.implementations.find(candidate => candidate.id === binding.implementation);
      if (!provider || !member) throw Error('NEUTRAL_SELECTED_BINDING');
      return { providerNodeId: provider.id, bindingId: binding.id, implementationId: member.id,
        profileDigest: plan.profile.digest, configurationDigest: member.identity.configurationDigest };
    });
    captureDiscoveredApplicationProfileAuthority(authored);
    if (!inheritSelectedApplicationAssemblyProfileAuthority(authored, graph, 'local', ['local'], selected, plan)) throw Error('NEUTRAL_SELECTED_AUTHORITY');
    const member = plan.implementations.find(candidate => candidate.identity.provider.package === '@neutral/query-identity');
    if (!member) throw Error('NEUTRAL_SELECTED_IDENTITY');
    privateConfiguration = resolveApplicationLocalPrivateConfiguration(member, { NEUTRAL_QUERY_NOTE: 'neutral-local-note' });
    if (!privateConfiguration) throw Error('NEUTRAL_PRIVATE_CONFIGURATION');
  }
  const emittingGateway = graph.nodes.find(value => value.kind === 'gateway' && value.queries.some(ref => ref.nodeId === node.id));
  if (!emittingGateway) throw new Error('NEUTRAL_GATEWAY');
  const tracker = createLocalDevModuleBodyTracker({ sourceName: file, source, callbacks: [position] });
  if (tracker.kind !== 'captured') throw new Error('NEUTRAL_TRACKER');
  const next = source.replace('+ 1', '+ 2'); await writeFile(file, next);
  const candidate = tracker.inspect(next); if (candidate.kind !== 'body-candidate') throw new Error('NEUTRAL_BODY');
  const prepared = prepareLocalDevQueryBodyCandidate(graph, node.id, candidate);
  if (prepared.kind !== 'query-body-candidate') throw new Error('NEUTRAL_PREPARATION');
  return { root, file, source, graph, node, other, gateway: emittingGateway, callback, candidate, prepared, siblingCapture, privateConfiguration, close: () => rm(root, { recursive: true, force: true }) };
}

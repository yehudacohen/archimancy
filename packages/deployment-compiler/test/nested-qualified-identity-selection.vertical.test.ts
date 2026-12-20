// No constructor execution, compiler worker, provider effect or authentication qualification.
import { app, applicationGraphFor, config, defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime, IdentityProvider } from '@archimancy/archimancy';
import { AgenticStarter } from '@archimancy/start-agentic';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import { expect, it } from 'vitest';
import { applicationImplementationGraphSelection } from '../src/implementation-plan-graph.js';
import { applicationLocalPrivateRuntimeRefusals, compileApplicationImplementationExecutionRequirements } from '../src/implementation-contributions.js';
import { applicationImplementationPlanHasCompleteBindingClosure,
  issueSelectedApplicationImplementationExecution, isIssuedSelectedApplicationImplementationExecution } from '../src/selected-implementation-execution.js';

function fixture() {
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing identity validation contract');
  const application = app('neutral-nested-identity');
  const context = { application: 'neutral-nested-identity', namespace: 'neutral-identity-system' };
  const browser = AgenticStarter.identity({ identitySchema: '{"type":"object"}',
    issuer: config.env('NEUTRAL_BROWSER_ISSUER'), connection: {
      publicUrl: config.env('NEUTRAL_BROWSER_PUBLIC'), adminUrl: config.env('NEUTRAL_BROWSER_ADMIN'),
    } }, context, IdentityProvider.named('neutral-browser'));
  const runtime = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-evidence-browser-composition',
    configuration: { issuer: config.env.url('NEUTRAL_EVIDENCE_ISSUER'), audience: config.env('NEUTRAL_EVIDENCE_AUDIENCE') },
    providers: { browser: { input: browser, operations: ['authenticate', 'authenticateOptional', 'handle', 'ready'] } },
    validate: accepts,
    // This public-plan test proves declaration/selection, not runtime readiness.
    construct: async () => { throw new Error('neutral-private-constructor-must-not-run'); },
  });
  const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/application', export: 'composedIdentity', version: '1.0.0' },
    configuration: { kind: 'neutral-evidence-browser-composition' },
    runtimeAdapter: '@archimancy/identity/server', readiness: 'neutral.identity.ready.v1',
    lifecycle: 'external', migration: 'neutral.identity.migration.v1', maturity: 'beta', value: runtime,
  });
  application.profile('local', profile => profile.provide(IdentityProvider, identity));
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing genuinely authored graph');
  const plan = application.implementationPlan('local');
  const graph = applicationImplementationGraphSelection(authored, plan, { configuration: {
    NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid', NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public',
    NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
    NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid', NEUTRAL_EVIDENCE_AUDIENCE: 'neutral',
  } }).graph;
  const root = plan.implementations.find(implementation => implementation.identity.provider.export === 'composedIdentity');
  const nested = plan.implementations.find(implementation => implementation.identity.provider.export === 'AgenticStarter.identity');
  if (!root || !nested) throw new Error('Missing real root/inline browser implementations');
  const selected = plan.bindings.map(binding => {
    const node = graph.nodes.find(node => node.kind === 'provider'
      && node.config?.assemblyBinding && typeof node.config.assemblyBinding === 'object'
      && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = plan.implementations.find(implementation => implementation.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing genuine selected binding');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest };
  });
  const compiled = compileApplicationImplementationExecutionRequirements(plan, []);
  const issue = (candidate: ApplicationGraph = graph) => issueSelectedApplicationImplementationExecution({
    graph: candidate, profile: 'local', selectedPlan: plan, requirements: compiled.artifact,
    requirementsDigest: compiled.digest, selected,
  });
  const rootNode = graph.nodes.find(node => node.kind === 'provider'
    && selected.some(entry => entry.implementationId === root.id && entry.graphNodeId === node.id));
  if (rootNode?.kind !== 'provider' || !rootNode.config) throw new Error('Missing selected private root');
  return { plan, graph, root, nested, rootNode, compiled, issue };
}

it('issues real selected root with an inline qualified browser without inventing a browser binding', () => {
  const f = fixture();
  expect(f.plan.implementations).toHaveLength(2);
  expect(f.plan.bindings).toHaveLength(1);
  expect(f.plan.bindings.some(binding => binding.implementation === f.nested.id)).toBe(false);
  expect(f.nested.identity.capability.qualifier).toBe('neutral-browser');
  expect(f.nested.configurationSources.map(source => source.reference).sort())
    .toEqual(['NEUTRAL_BROWSER_ADMIN', 'NEUTRAL_BROWSER_ISSUER', 'NEUTRAL_BROWSER_PUBLIC']);
  expect(f.root.privateRuntime?.providers).toEqual([expect.objectContaining({ slot: 'browser',
    operations: ['authenticate', 'authenticateOptional', 'handle', 'ready'] })]);
  expect(f.plan.dependencies).toEqual([expect.objectContaining({ consumer: f.root.id, dependency: f.nested.id,
    slot: 'browser', visibility: 'private' })]);
  expect(applicationImplementationPlanHasCompleteBindingClosure(f.plan)).toBe(true);
  const issued = f.issue();
  expect(isIssuedSelectedApplicationImplementationExecution(issued, f.plan, f.compiled.artifact, f.compiled.digest)).toBe(true);
});

it('refuses missing, foreign and changed private root edge projections before issuing selection', () => {
  const f = fixture();
  const replace = (config: NonNullable<typeof f.rootNode.config>): ApplicationGraph => ({ ...f.graph,
    nodes: f.graph.nodes.map(node => node.id === f.rootNode.id ? { ...f.rootNode, config } : node) });
  const config = f.rootNode.config;
  if (!config || !Array.isArray(config.assemblyDependencies) || !config.assemblyDependencies[0]) throw new Error('Missing exact public dependency projection');
  const { assemblyDependencies: omitted, ...withoutEdges } = config;
  const { selectedPrivateRuntime: missingRuntime, ...withoutRuntime } = config;
  expect(() => f.issue(replace(withoutEdges))).toThrow(/DEPENDENCY|BINDINGS/u);
  expect(() => f.issue(replace({ ...config, assemblyDependencies: [] }))).toThrow(/DEPENDENCY|BINDINGS/u);
  const first = config.assemblyDependencies[0];
  if (typeof first !== 'object' || Array.isArray(first) || first === null) throw new Error('Malformed fixture edge');
  expect(() => f.issue(replace({ ...config, assemblyDependencies: [{ ...first, implementationId: f.root.id }] }))).toThrow(/DEPENDENCY|BINDINGS/u);
  expect(() => f.issue(replace({ ...config, assemblyDependencies: [{ ...first, edgeId: 'neutral-foreign-edge' }] }))).toThrow(/DEPENDENCY|BINDINGS/u);
  expect(() => f.issue(replace(withoutRuntime))).toThrow(/DEPENDENCY|BINDINGS/u);
  void omitted; void missingRuntime;
});

it('refuses orphan inline members and dependency cycles instead of granting them synthetic bindings', () => {
  const f = fixture();
  const orphan: ApplicationImplementationPlan = { ...f.plan, dependencies: [] };
  expect(applicationImplementationPlanHasCompleteBindingClosure(orphan)).toBe(false);
  const first = f.plan.dependencies[0];
  if (!first) throw new Error('Missing real private edge');
  const cycle: ApplicationImplementationPlan = { ...f.plan, dependencies: [...f.plan.dependencies,
    { ...first, id: 'neutral-private-backedge', consumer: f.nested.id, dependency: f.root.id, slot: 'cycle' }] };
  expect(applicationImplementationPlanHasCompleteBindingClosure(cycle)).toBe(false);
});


it('refuses changed private dependency visibility and operation authority', () => {
  const f = fixture();
  const first = f.plan.dependencies[0];
  if (!first) throw new Error('Missing private browser edge');
  expect(applicationImplementationPlanHasCompleteBindingClosure({ ...f.plan,
    dependencies: [{ ...first, visibility: 'explicitly-provided' }] })).toBe(false);
  expect(applicationImplementationPlanHasCompleteBindingClosure({ ...f.plan,
    dependencies: [{ ...first, operations: ['authenticate'] }] })).toBe(false);
});


it('recognizes actual captured browser and required private configuration declarations without issuing runtime inputs', () => {
  const f = fixture();
  expect(f.nested.callbackRuntime?.kind).toBe('captured-identity-callbacks');
  expect(applicationLocalPrivateRuntimeRefusals(f.plan).size).toBe(0);
});


it('binds the inline member configuration stamp through the genuine parent edge without adding a child binding', () => {
  const f = fixture();
  const nested = { ...f.nested, identity: { ...f.nested.identity, configurationDigest: `sha256:${'9'.repeat(64)}` } };
  const plan = { ...f.plan, implementations: f.plan.implementations.map(member => member.id === nested.id ? nested : member) };
  const compiled = compileApplicationImplementationExecutionRequirements(plan, []);
  const selected = plan.bindings.map(binding => {
    const node = f.graph.nodes.find(candidate => candidate.kind === 'provider' && candidate.config?.assemblyBinding
      && typeof candidate.config.assemblyBinding === 'object' && Reflect.get(candidate.config.assemblyBinding, 'bindingId') === binding.id);
    const member = plan.implementations.find(candidate => candidate.id === binding.implementation);
    if (!node || !member) throw new Error('Missing genuine root selection');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: member.id, configurationDigest: member.identity.configurationDigest };
  });
  expect(() => issueSelectedApplicationImplementationExecution({ graph: f.graph, profile: 'local', selectedPlan: plan,
    requirements: compiled.artifact, requirementsDigest: compiled.digest, selected }))
    .toThrow('SELECTED_IMPLEMENTATION_GRAPH_BINDINGS_INVALID');
  expect(f.issue().selectedBindingIds).toHaveLength(1);
});

import { localPrivateCredentialBindingsEnvironment } from '@archimancy/deployment-contract';
// Normal emitted-module loader with real owned neutral source files. No provider/auth/SQL/lifecycle effects.
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { app, applicationGraphFor, Database, defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import type { ApplicationGraphNode, ApplicationProviderNode } from '@archimancy/core';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, test } from 'vitest';
import { captureLocalProtectedCredentialSource,
  type LocalProtectedCredentialReference } from '../../deployment-alchemy/src/local-protected-credential-source.js';
import { applicationLocalPostgresContributor } from '../../deployment-alchemy/src/local-postgres-contributor.js';
import { applicationImplementationGraphSelection } from '../../deployment-compiler/src/implementation-plan-graph.js';
import { compileApplicationImplementationExecutionRequirements } from '../../deployment-compiler/src/implementation-contributions.js';
import { issueSelectedApplicationImplementationExecution } from '../../deployment-compiler/src/selected-implementation-execution.js';
import { issueApplicationLocalPrivateCredentials } from '../../deployment-compiler/src/local-private-credentials.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { managedPrivateProviderEffects } from '../src/application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderConstructorModuleFile, privateProviderRuntimeVariable,
  privateProviderValidatorModuleFile } from '../src/application-workflows/provider-private-runtime.js';
import { generatedWorkflowPrivateProviderSource, writeWorkflowPrivateProviderModules } from '../src/application-workflows/source.js';
import { nativePrivateCredentialGenerationReferences, withNativePrivateCredentialReferences } from '../src/pipeline/native-private-credential-references.js';

function fixture() {
  const application = app('neutral-emitted-private-credential', { namespace: 'neutral-private-system' });
  const Primary = TransactionalDatabase.named('primary');
  const image = `postgres@sha256:${'a'.repeat(64)}`;
  const primary = Database.postgres.local({ context: 'inert-daemon', image,
    physical: { port: 25439, containerName: 'neutral-hydration-db', volumeName: 'neutral-hydration-data' } });
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing real identity validator');
  const runtime = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-emitted-private-identity', validate: accepts,
    credentials: { accessToken: { secret: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system',
      name: 'neutral-provider-token' }, key: 'accessToken' } },
    construct: async input => ({
      // typecast: preserve the literal kind required by the genuine captured identity validator.
      kind: 'identity-provider' as const,
      authenticate: async () => undefined,
      credentialSnapshot: () => input.credentials.accessToken,
      credentialAliases: () => Object.keys(input.credentials),
    }),
  });
  const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/emitted-private-input', export: 'identity', version: '1.0.0' },
    configuration: { kind: 'neutral-emitted-private-identity' }, runtimeAdapter: '@archimancy/identity/server',
    readiness: 'neutral.identity.ready.v1', lifecycle: 'external', migration: 'neutral.identity.migration.v1', maturity: 'experimental',
    dependencies: [{ slot: 'database', requirement: TransactionalDatabase, operations: ['database.read','database.write'],
      requiredGuarantees: ['transactions','strongReads'], input: primary, visibility: 'explicitly-provided' }], value: runtime,
  });
  application.profile('local', profile => { profile.provide(Primary, primary); profile.provide(IdentityProvider, identity); });
  application.inject(Primary);
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing genuine authoring graph');
  const plan = application.implementationPlan('local');
  const selectedGraph = applicationImplementationGraphSelection(authored, plan);
  const graph = selectedGraph.graph;
  const member = plan.implementations.find(entry => entry.identity.provider.package === '@neutral/emitted-private-input');
  const postgres = plan.implementations.find(entry => entry.identity.provider.export === 'Database.postgres.local');
  if (!member?.privateRuntime || !postgres) throw new Error('Missing actual selected implementations');
  const contributor = applicationLocalPostgresContributor([{
    implementationId: postgres.id, configurationDigest: postgres.identity.configurationDigest,
    resources: { implementationId: postgres.id, context: 'inert-daemon', image, port: 25439,
      containerName: 'neutral-hydration-db', volumeName: 'neutral-hydration-data',
      credentialFile: '/private/inert/neutral-hydration/administrator-password',
      runtimeBootstrap: { credentialFile: '/private/inert/neutral-hydration/runtime-password', scriptFile: '/private/inert/neutral-hydration/runtime-bootstrap.sh' } },
    administratorCredential: { source: 'generated' }, runtimeCredential: { source: 'generated' }, configuration: [],
  }]);
  const compiled = compileApplicationImplementationExecutionRequirements(plan, [contributor]);
  const selected = plan.bindings.map(binding => {
    const node = graph.nodes.find(node => node.kind === 'provider' && node.config?.assemblyBinding
      && typeof node.config.assemblyBinding === 'object' && Reflect.get(node.config.assemblyBinding, 'bindingId') === binding.id);
    const implementation = plan.implementations.find(entry => entry.id === binding.implementation);
    if (!node || !implementation) throw new Error('Missing real graph/binding correspondence');
    return { graphNodeId: node.id, bindingId: binding.id, implementationId: implementation.id,
      configurationDigest: implementation.identity.configurationDigest };
  });
  const selection = issueSelectedApplicationImplementationExecution({ graph, profile: 'local', selectedPlan: plan,
    requirements: compiled.artifact, requirementsDigest: compiled.digest, selected });
  // Same compiler authority inheritance seam as native-private-config-hydration.
  captureDiscoveredApplicationProfileAuthority(authored);
  const authorityBindings = selectedGraph.bindings.map(binding => {
    const provider = graph.nodes.find(node => node.id === binding.providerNodeId);
    if (provider?.kind !== 'provider' || !provider.config?.assemblyBinding || typeof provider.config.assemblyBinding !== 'object') {
      throw new Error('Missing selected assembly authority');
    }
    return { providerNodeId: provider.id, bindingId: binding.bindingId, implementationId: binding.implementationId,
      profileDigest: String(Reflect.get(provider.config.assemblyBinding, 'profileDigest')),
      configurationDigest: String(Reflect.get(provider.config.assemblyBinding, 'configurationDigest')) };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(authored, graph, 'local', ['local'], authorityBindings, plan)).toBe(true);
  const provider = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider'
    && node.interface === 'IdentityProvider' && selected.some(binding => binding.implementationId === member.id && binding.graphNodeId === node.id));
  if (!provider) throw new Error('Missing actual private identity receiver');
  const nodes = new Map<string, ApplicationGraphNode>();
  for (const node of graph.nodes) nodes.set(node.id, node);
  const effects = managedPrivateProviderEffects(graph, nodes, [{ handler: {
    id: 'neutral.credential-handler', providerBindings: [{ identifier: 'identity', provider: { interface: 'IdentityProvider', nodeId: provider.id },
      projection: 'binding', privateRuntime: true, operation: { member: 'authenticate' } }],
  } }], 'neutral-private-system', { id: 'worker.neutral-credential-hydration' });
  const root = effects?.providers.find(entry => entry.implementationId === member.id);
  if (!effects || !root) throw new Error('Missing genuine private constructor/guard effects');
  return { member, selection, effects, root };
}

test('hydrates the actual emitted private constructor/guard from exact captured bytes and sanitizes watcher drift outside env', async () => {
  const f = fixture();
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-emitted-private-credential-')));
  const generation = join(directory, 'generated'), path = join(directory, 'token-source');
  const bytes = '\uFEFF neutral-private-byte-value\n\t ';
  const changed = 'changed-private-source-value';
  const timers: Array<{ callback: () => Promise<void>; active: boolean }> = [];
  const setWatch = (callback: () => Promise<void>) => { const timer = { callback, active: true, unref() {} }; timers.push(timer); return timer; };
  const clearWatch = (timer: { active: boolean }) => { timer.active = false; };
  const exits: number[] = [], diagnostics: string[] = [];
  try {
    await chmod(directory, 0o700); await mkdir(generation, { mode: 0o700 });
    await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
    const reference: LocalProtectedCredentialReference = { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-private-system',
      name: 'neutral-provider-token', key: 'accessToken' };
    const captured = await captureLocalProtectedCredentialSource({ reference, path });
    const proof = issueApplicationLocalPrivateCredentials({ selection: f.selection, implementationId: f.member.id });
    if (!proof) throw new Error('Missing exact nominal credential projection');
    const nativeProcess = { env: { accessToken: 'ambient-must-not-supply-private-credential',
      [localPrivateCredentialBindingsEnvironment]: JSON.stringify([captured]) },
      getuid: process.getuid?.bind(process), exit: (code: number) => { exits.push(code); } };
    const artifact: Pick<ApplicationRuntimeArtifact, 'role' | 'nodeId'> = { role: 'workflow', nodeId: 'worker.neutral-credential-hydration' };
    const emitted = await withNativePrivateCredentialReferences([proof], async () => {
      await writeWorkflowPrivateProviderModules(generation, { privateProviderEffects: f.effects });
      const { imports, initialization } = generatedWorkflowPrivateProviderSource({ privateProviderEffects: f.effects,
        worker: { deployment: { taskSlots: 1 } } }, artifact);
      return { source: [imports, initialization].filter(Boolean).join('\n'), imports, initialization };
    });
    expect(nativePrivateCredentialGenerationReferences(emitted)).toEqual([{ artifactId: 'workflow:worker.neutral-credential-hydration',
      implementationId: f.member.id, alias: 'accessToken', reference: proof.slots[0]?.reference }]);
    expect(emitted.source).toContain("observePrivateProviderStartup('credential-read', () => requiredNativePrivateProviderCredential(");
    expect(emitted.source).not.toContain(bytes);
    expect(JSON.stringify(proof)).not.toContain('neutral-private-byte-value');
    const names = f.effects.providers.flatMap(provider => [privateProviderBranchVariable(provider.provider.id, 'local', 'construct'),
      privateProviderBranchVariable(provider.provider.id, 'local', 'validate')]);
    const modules = await Promise.all(f.effects.providers.flatMap(provider => [privateProviderConstructorModuleFile(provider.provider.id,'local'),
      privateProviderValidatorModuleFile(provider.provider.id,'local')]).map(async file => {
      // static-import-exception: actual compiler-owned generated constructor/validator in this fresh owned directory.
      return import(pathToFileURL(join(generation,file)).href);
    }));
    const factories = modules.map((module,index) => index % 2 === 0 ? module.createConstructor : module.createValidator);
    const runnerPath = join(generation, 'credential-hydration.generated.ts');
    // Static imports stay at module scope, as the generated gateway places them.
    await writeFile(runnerPath, `${emitted.imports}\nexport async function hydrate(factories, requiredEnv, readFile, postgres, process, setInterval, clearInterval, console) {\nconst [${names.join(',')}] = factories;\n${emitted.initialization}\nreturn ${privateProviderRuntimeVariable(f.root.provider.id)};\n}`, { mode: 0o600 });
    // static-import-exception: the same normal module loader as private config hydration transforms actual emitted source and builtin imports.
    const runner = (await import(pathToFileURL(runnerPath).href)).hydrate;
    const instance: unknown = await runner(factories, () => 'local', readFile, undefined, nativeProcess, setWatch, clearWatch,
      { error: (value: unknown) => diagnostics.push(String(value)) });
    if (!instance || typeof instance !== 'object') throw new Error('Missing constructed identity');
    const snapshot = Object.getOwnPropertyDescriptor(instance,'credentialSnapshot')?.value;
    const aliases = Object.getOwnPropertyDescriptor(instance,'credentialAliases')?.value;
    if (typeof snapshot !== 'function' || typeof aliases !== 'function') throw new Error('Missing emitted constructor methods');
    expect(Reflect.apply(snapshot, instance, [])).toBe(bytes);
    expect(Reflect.apply(aliases, instance, [])).toEqual(['accessToken']);
    expect(emitted.source).not.toContain(path);
    expect(Object.isFrozen(instance)).toBe(true);
    const rootIndex = f.effects.providers.findIndex(provider => provider.implementationId === f.member.id);
    expect(modules[rootIndex * 2 + 1]?.createValidator()(instance)).toBe(true);
    expect(modules[rootIndex * 2 + 1]?.createValidator()({kind:'identity-provider',authenticate:'invalid'})).toBe(false);
    expect(timers.filter(timer => timer.active)).toHaveLength(1);
    const watcher = timers.find(timer => timer.active)?.callback;
    if (!watcher) throw new Error('Missing actual generated custody verifier');
    await watcher(); expect(exits).toEqual([]);
    await writeFile(path, changed, { flag: 'r+' });
    await watcher(); expect(exits).toEqual([1]);
    expect(diagnostics.join('\n')).toContain('Provider-private credential source is unavailable or changed.');
    for (const value of [bytes, 'neutral-private-byte-value', changed, path]) expect(diagnostics.join('\n')).not.toContain(value);
    expect(Reflect.apply(snapshot, instance, [])).toBe(bytes);
    // No authenticate/optional authentication/handle/ready callback, SQL, listener or Root lifecycle is invoked.
  } finally {
    // Actual generated watch callbacks are captured, never scheduled globally.
    // Clear them before removing files so Vitest cannot later exit on teardown.
    for (const timer of timers) clearWatch(timer);
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

// typecast-file-boundary: Validated compiler-emitted modules are loaded from a fresh private directory and inspected without authentication or provider effects.
import { mkdtemp, mkdir, readdir, realpath, readFile, rm, chmod, writeFile, symlink, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { app, applicationGraphFor, config, Database, defineApplicationCapabilityImplementation,
  defineApplicationProviderRuntime, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import type { ApplicationProviderNode } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { resolveApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { AgenticStarter } from '@archimancy/start-agentic';
import { expect, test, vi } from 'vitest';
import { workflowPrivateProviderResources } from '../src/application-workflows/resources.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { managedPrivateProviderEffects } from '../src/application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderConstructorModuleFile,
  privateProviderRuntimeVariable, privateProviderValidatorModuleFile } from '../src/application-workflows/provider-private-runtime.js';
import { generatedWorkflowPrivateProviderSource, writeWorkflowPrivateProviderModules } from '../src/application-workflows/source.js';
import { withNativePrivateConfigurationFiles, nativePrivateConfigurationFileReference } from '../src/pipeline/native-private-configuration-files.js';

// One test-owned file-write latch. All files/handles remain the real filesystem implementation.
const atomicPublicationPause = vi.hoisted((): { active?: {
  root: string; claimed: boolean; pausedPath?: string; entered(): void; released: Promise<void>;
} } => ({}));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open: typeof actual.open = async (path, flags, mode) => {
    const handle = await actual.open(path, flags, mode);
    const pause = atomicPublicationPause.active;
    if (pause && !pause.claimed && typeof path === 'string' && path.startsWith(pause.root + '/')
      && path.endsWith('.json') && typeof flags === 'number' && (flags & (actual.constants.O_WRONLY | actual.constants.O_RDWR)) !== 0) {
      pause.claimed = true;
      const write = handle.writeFile.bind(handle);
      handle.writeFile = async (data, options) => {
        pause.pausedPath = path; pause.entered();
        await pause.released;
        return write(data, options);
      };
    }
    return handle;
  };
  return { ...actual, open };
});

function fixture(defaults = false) {
  const application = app('neutral-private-file-hydration', { namespace: 'neutral-private-system' });
  const Browser = IdentityProvider.named('neutral-browser');
  const browser = AgenticStarter.identity({ identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_BROWSER_ISSUER'),
    connection: { publicUrl: config.env('NEUTRAL_BROWSER_PUBLIC'), adminUrl: config.env('NEUTRAL_BROWSER_ADMIN') } },
  { application: 'neutral-private-file-hydration', namespace: 'neutral-private-system' }, Browser);
  const accepts = IdentityProvider.accepts;
  if (!accepts) throw new Error('Missing real identity guard');
  const primary = Database.postgres.local();
  const Primary = TransactionalDatabase.named('primary');
  const value = defineApplicationProviderRuntime(IdentityProvider, {
    implementation: 'neutral-private-file-identity', validate: accepts,
    configuration: { issuer: config.env.url('NEUTRAL_PRIVATE_ISSUER'), attempts: defaults ? config.env.integer('NEUTRAL_PRIVATE_ATTEMPTS', { default: 0 }) : config.env.integer('NEUTRAL_PRIVATE_ATTEMPTS'),
      enabled: defaults ? config.env.boolean('NEUTRAL_PRIVATE_ENABLED', { default: false }) : config.env.boolean('NEUTRAL_PRIVATE_ENABLED'), note: config.env('NEUTRAL_PRIVATE_NOTE') },
    providers: { browser: { input: browser, operations: ['authenticate','authenticateOptional','handle','ready'] } },
    construct: async runtime => ({ kind: 'identity-provider' as const,
      authenticate: runtime.providers.browser.authenticate,
      authenticateOptional: runtime.providers.browser.authenticateOptional,
      handle: runtime.providers.browser.handle, ready: runtime.providers.browser.ready,
      configurationSnapshot: () => runtime.configuration,
      browserOperations: () => Object.keys(runtime.providers.browser),
    }),
  });
  const identity = defineApplicationCapabilityImplementation(IdentityProvider, {
    provider: { package: '@neutral/application', export: 'identity', version: '1' },
    configuration: { kind: 'neutral-private-file-identity' }, runtimeAdapter: '@archimancy/identity/server',
    lifecycle: 'external', readiness: 'neutral.identity.ready.v1', migration: 'neutral.identity.migration.v1', maturity: 'beta',
    dependencies: [{ slot: 'database', requirement: TransactionalDatabase, operations: ['database.read','database.write'],
      requiredGuarantees: ['transactions','strongReads'], input: primary, visibility: 'explicitly-provided' }], value,
  });
  application.profile('local', profile => { profile.provide(IdentityProvider, identity); profile.provide(Primary, primary); });
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Missing genuine source graph');
  const plan = application.implementationPlan('local');
  const selection = applicationImplementationGraphSelection(authored, plan);
  captureDiscoveredApplicationProfileAuthority(authored);
  const bindings = selection.bindings.map(binding => {
    const provider = selection.graph.nodes.find(node => node.id === binding.providerNodeId);
    if (provider?.kind !== 'provider' || !provider.config?.assemblyBinding || typeof provider.config.assemblyBinding !== 'object') throw new Error('Missing selected binding');
    const authority = provider.config.assemblyBinding;
    return { providerNodeId: provider.id, bindingId: binding.bindingId, implementationId: binding.implementationId,
      profileDigest: String(Reflect.get(authority, 'profileDigest')), configurationDigest: String(Reflect.get(authority, 'configurationDigest')) };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(authored, selection.graph, 'local', ['local'], bindings, plan)).toBe(true);
  const provider = selection.graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (!provider) throw new Error('Missing selected private identity');
  const nodes = new Map(selection.graph.nodes.map(node => [node.id, node] as const));
  const effects = managedPrivateProviderEffects(selection.graph, nodes, [{ handler: { id: 'neutral.handler', providerBindings: [{
    identifier: 'identity', provider: { interface: 'IdentityProvider', nodeId: provider.id },
    projection: 'binding', privateRuntime: true, operation: { member: 'authenticate' },
  }] } }], 'neutral-private-system', { id: 'worker.neutral' });
  if (!effects) throw new Error('Missing genuine selected private effects');
  const root = effects.providers.find(item => item.implementationId === plan.bindings.find(binding => binding.capability.interface === 'IdentityProvider@v1alpha1')?.implementation);
  const implementation = plan.implementations.find(item => item.id === root?.implementationId);
  if (!root || !implementation?.privateRuntime) throw new Error('Missing actual constructor');
  return { effects, root, plan, implementation };
}

interface HydratedIdentity {
  configurationSnapshot(): { issuer: string; attempts: number; enabled: boolean; note: string };
  browserOperations(): string[];
}

test.each([false, true])('hydrates actual emitted B07 constructor and guard from owned files; declared defaults=%s', async defaults => {
  const f = fixture(defaults);
  const values = { NEUTRAL_PRIVATE_ISSUER: 'HTTPS://ISSUER.INVALID', NEUTRAL_PRIVATE_ATTEMPTS: defaults ? undefined : '1e2',
    NEUTRAL_PRIVATE_ENABLED: defaults ? undefined : 'true', NEUTRAL_PRIVATE_NOTE: 'neutral-file-note' };
  const first = resolveApplicationLocalPrivateConfiguration(f.implementation, values);
  const rotated = resolveApplicationLocalPrivateConfiguration(f.implementation, { ...values, NEUTRAL_PRIVATE_NOTE: 'rotated-neutral-note' });
  if (!first || !rotated) throw new Error('Missing explicit config proofs');
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-private-file-hydration-')));
  const generationA = join(directory, 'generation-a'), generationB = join(directory, 'generation-b');
  await mkdir(generationA, { mode: 0o700 }); await mkdir(generationB, { mode: 0o700 });
  const timers: Array<{ callback: () => Promise<void>; active: boolean }> = [];
  const fakeInterval = (callback: () => Promise<void>) => { const timer = { callback, active: true, unref() {} }; timers.push(timer); return timer; };
  const clear = (timer: { active: boolean }) => { timer.active = false; };
  const exits: number[] = [];
  const ambient = defaults ? { NEUTRAL_PRIVATE_ATTEMPTS: '99', NEUTRAL_PRIVATE_ENABLED: 'true' } : {};
  // Local fixes a private-file worker's working directory to its generation root.
  let workingDirectory = generationA;
  const nativeProcess = { env: ambient, getuid: process.getuid?.bind(process), cwd: () => workingDirectory, exit: (code: number) => { exits.push(code); } };
  const generate = (root: string, proof: typeof first) => withNativePrivateConfigurationFiles(root, [proof], async () => {
    await writeWorkflowPrivateProviderModules(root, { privateProviderEffects: f.effects });
    return generatedWorkflowPrivateProviderSource({ privateProviderEffects: f.effects, worker: { deployment: { taskSlots: 1 } } });
  });
  const imported = async (root: string) => Promise.all(f.effects.providers.flatMap(provider => [
    privateProviderConstructorModuleFile(provider.provider.id, 'local'), privateProviderValidatorModuleFile(provider.provider.id, 'local'),
  ]).map(async file => {
    // static-import-exception: actual compiler-owned generated modules in this fresh directory.
    return import(`${pathToFileURL(join(root, file)).href}?test=${Date.now()}`);
  }));
  try {
    const sourceA = await generate(generationA, first), sourceB = await generate(generationB, rotated);
    expect(sourceA.initialization).not.toContain(values.NEUTRAL_PRIVATE_ISSUER);
    expect(sourceA.initialization).not.toContain(values.NEUTRAL_PRIVATE_NOTE);
    expect(sourceA.initialization).toContain("await observePrivateProviderStartup('configuration-read', () => privateProviderConfigurationFromFile(");
    expect(sourceB.initialization).not.toBe(sourceA.initialization);
    expect(await generate(generationA, first)).toEqual(sourceA);
    // Root-relative: the same proof emits identical bytes into another fresh root.
    expect(sourceA.initialization).not.toContain(directory);
    await mkdir(join(directory, 'generation-c'), { mode: 0o700 });
    expect(await generate(join(directory, 'generation-c'), first)).toEqual(sourceA);
    await expect(generate(generationA, rotated)).rejects.toThrow('FILE_CHANGED');
    const names = f.effects.providers.flatMap(provider => [privateProviderBranchVariable(provider.provider.id, 'local', 'construct'),
      privateProviderBranchVariable(provider.provider.id, 'local', 'validate')]);
    const modules = await imported(generationA);
    const factories = modules.map((module, index) => index % 2 === 0 ? module.createConstructor : module.createValidator);
    const loadRunner = async (root: string, source: typeof sourceA) => {
      const path = join(root, 'hydration-runner.generated.ts');
      await writeFile(path, `${source.imports}\nexport async function hydrate(factories, requiredEnv, readFile, postgres, process, setInterval, clearInterval, console) {\nconst [${names.join(',')}] = factories;\n${source.initialization}\nreturn ${privateProviderRuntimeVariable(f.root.provider.id)};\n}`, { mode: 0o600 });
      // static-import-exception: actual generated runtime is transformed by the normal module loader, including its builtin dynamic imports.
      return (await import(`${pathToFileURL(path).href}?test=${Date.now()}`)).hydrate;
    };
    const diagnostics: string[] = [];
    const diagnosticConsole = { error: (value: unknown) => diagnostics.push(String(value)) };
    const run = await loadRunner(generationA, sourceA);
    const instance = await run(factories, () => 'local', readFile, undefined, nativeProcess, fakeInterval, clear, diagnosticConsole) as HydratedIdentity;
    expect(instance.configurationSnapshot()).toEqual({ issuer: 'https://issuer.invalid/', attempts: defaults ? 0 : 100, enabled: !defaults, note: values.NEUTRAL_PRIVATE_NOTE });
    expect(instance.browserOperations()).toEqual(['authenticate','authenticateOptional','handle','ready']);
    expect(nativeProcess.env).toEqual(ambient);
    expect(timers.filter(timer => timer.active)).toHaveLength(1);
    const modulesB = await imported(generationB), factoriesB = modulesB.map((module, index) => index % 2 === 0 ? module.createConstructor : module.createValidator);
    const runB = await loadRunner(generationB, sourceB);
    workingDirectory = generationB;
    const next = await runB(factoriesB, () => 'local', readFile, undefined, nativeProcess, fakeInterval, clear, diagnosticConsole) as HydratedIdentity;
    expect(next.configurationSnapshot().note).toBe('rotated-neutral-note');
    expect(instance.configurationSnapshot().note).toBe('neutral-file-note');
    // No authentication/optional auth/handle/ready method is invoked.
    const filePath = sourceA.initialization.match(/privateProviderConfigurationFromFile\(("[^"]+")/)?.[1];
    if (!filePath) throw new Error('Missing actual emitted private file reference');
    const file = join(generationA, JSON.parse(filePath) as string), original = await readFile(file);
    const verify = timers.find(timer => timer.active)?.callback;
    if (!verify) throw new Error('Missing real verifier watcher callback');
    await verify(); expect(exits).toEqual([]);
    const tampered = JSON.parse(original.toString('utf8'));
    tampered.slots[0].value = 'https://tampered.example.invalid/';
    await writeFile(file, JSON.stringify(tampered), { mode: 0o600 }); await verify(); expect(exits).toEqual([1]);
    await writeFile(file, original); await chmod(file, 0o600);
    await verify(); expect(exits).toEqual([1]);
    await chmod(file, 0o644); await verify(); expect(exits).toEqual([1,1]);
    await chmod(file, 0o600);
    const moved = join(generationA, 'preserved-original.json'); await writeFile(moved, original, { mode: 0o600 });
    await rm(file); await symlink(moved, file); await verify(); expect(exits).toEqual([1,1,1]);
    expect(diagnostics.join('\n')).not.toContain('https://tampered.example.invalid/');
    expect(diagnostics.join('\n')).not.toContain(values.NEUTRAL_PRIVATE_NOTE);
    expect(() => modules.at(-1)?.createValidator()({ kind: 'identity-provider', authenticate: 'invalid' })).not.toThrow();
    expect(modules.at(-1)?.createValidator()({ kind: 'identity-provider', authenticate: 'invalid' })).toBe(false);
  } finally {
    for (const timer of timers) clear(timer);
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);

test('atomically publishes one complete private generation for concurrent compilers and ignores interrupted staging', async () => {
  const f = fixture(), directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-atomic-private-config-')));
  const runtime = f.implementation.privateRuntime;
  const proof = resolveApplicationLocalPrivateConfiguration(f.implementation, {
    NEUTRAL_PRIVATE_ISSUER: 'https://atomic.example.invalid/', NEUTRAL_PRIVATE_ATTEMPTS: '2',
    NEUTRAL_PRIVATE_ENABLED: 'false', NEUTRAL_PRIVATE_NOTE: 'atomic-neutral-note',
  });
  if (!runtime || !proof) throw new Error('Missing genuine source-owned private contract');
  const orphan = join(directory, '.native-private-config-stage-interrupted');
  await mkdir(orphan, { mode: 0o700 });
  await writeFile(join(orphan, 'partial'), 'interrupted', { mode: 0o600 });
  const publish = () => withNativePrivateConfigurationFiles(directory, [proof], async () => {
    const reference = nativePrivateConfigurationFileReference(f.implementation.id, runtime);
    if (!reference) throw new Error('Missing actual registered file');
    // The final namespace remains absent until the complete staged directory is published.
    return reference;
  });
  try {
    const results = await Promise.all(Array.from({ length: 8 }, publish));
    expect(new Set(results.map(result => result.path)).size).toBe(1);
    expect(new Set(results.map(result => result.digest)).size).toBe(1);
    expect(JSON.parse(await readFile(results[0]?.path ?? '', 'utf8'))).toEqual(proof);
    expect(await readdir(directory)).toEqual(expect.arrayContaining(['private-configuration', '.native-private-config-stage-interrupted']));
    expect((await readdir(directory)).filter(name => name.startsWith('.native-private-config-stage-'))).toEqual(['.native-private-config-stage-interrupted']);
    expect(await readFile(join(orphan, 'partial'), 'utf8')).toBe('interrupted');
    const wrong = resolveApplicationLocalPrivateConfiguration(f.implementation, {
      NEUTRAL_PRIVATE_ISSUER: 'https://foreign.example.invalid/', NEUTRAL_PRIVATE_ATTEMPTS: '2',
      NEUTRAL_PRIVATE_ENABLED: 'false', NEUTRAL_PRIVATE_NOTE: 'atomic-neutral-note',
    });
    if (!wrong) throw new Error('Missing declared wrong-generation proof');
    await expect(withNativePrivateConfigurationFiles(directory, [wrong], async () =>
      nativePrivateConfigurationFileReference(f.implementation.id, runtime))).rejects.toThrow('FILE_CHANGED');
    expect(JSON.parse(await readFile(results[0]?.path ?? '', 'utf8'))).toEqual(proof);
  } finally { await rm(directory, { recursive: true, force: true }); }
});


test('query receiver private resources require exact native proof and preserve Kubernetes/legacy ConfigMap guards', () => {
  const f = fixture();
  const values = { NEUTRAL_PRIVATE_ISSUER: 'https://receiver.invalid', NEUTRAL_PRIVATE_ATTEMPTS: '2',
    NEUTRAL_PRIVATE_ENABLED: 'true', NEUTRAL_PRIVATE_NOTE: 'neutral-query-receiver' };
  const proof = resolveApplicationLocalPrivateConfiguration(f.implementation, values);
  if (!proof) throw new Error('Missing proof from actual selected constructor');
  const base = { privateProviderEffects: f.effects,
    worker: { id: 'gateway.neutral-http-query-receiver' }, namespace: 'neutral-private-system' };
  const local = workflowPrivateProviderResources({ ...base, executionTarget: 'local', privateConfiguration: [proof] });
  expect(local.environment.some(entry => Object.hasOwn(values, String(entry.name)))).toBe(false);
  expect(() => workflowPrivateProviderResources({ ...base, executionTarget: 'local', privateConfiguration: [] }))
    .toThrow('LOCAL_PRIVATE_CONFIGURATION_PROOF_MISSING');
  expect(() => workflowPrivateProviderResources({ ...base, executionTarget: 'local',
    privateConfiguration: [{ ...proof, runtimeDigest: `sha256:${'f'.repeat(64)}` }] }))
    .toThrow('LOCAL_PRIVATE_CONFIGURATION_RUNTIME_MISMATCH');
  expect(() => workflowPrivateProviderResources({ ...base, executionTarget: 'local' }))
    .toThrow('requires an explicit Kubernetes projection');
  expect(() => workflowPrivateProviderResources({ ...base, executionTarget: 'kubernetes', privateConfiguration: [proof] }))
    .toThrow('requires an explicit Kubernetes projection');
});


test('a racing private publisher sees complete publication while the first real writable handle is paused', async () => {
  const f = fixture(), directory = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-paused-private-publication-')));
  const runtime = f.implementation.privateRuntime;
  const proof = resolveApplicationLocalPrivateConfiguration(f.implementation, {
    NEUTRAL_PRIVATE_ISSUER: 'https://publication.invalid/', NEUTRAL_PRIVATE_ATTEMPTS: '2',
    NEUTRAL_PRIVATE_ENABLED: 'false', NEUTRAL_PRIVATE_NOTE: 'neutral-atomic-publication',
  });
  if (!runtime || !proof) throw new Error('Missing genuine selected configuration contract');
  let entered: () => void = () => {};
  const paused = new Promise<void>(resolve => { entered = resolve; });
  let release: () => void = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  atomicPublicationPause.active = { root: directory, claimed: false, entered, released };
  const publish = () => withNativePrivateConfigurationFiles(directory, [proof], async () => {
    const reference = nativePrivateConfigurationFileReference(f.implementation.id, runtime);
    if (!reference) throw new Error('Missing actual file registration');
    return reference;
  });
  let firstSettled = false;
  const first = publish().then(value => { firstSettled = true; return { ok: true, value }; },
    cause => { firstSettled = true; return { ok: false, cause }; });
  try {
    // No timing sleeps: the latch fires only from the first actual FileHandle.writeFile.
    await Promise.race([paused, first.then(() => { throw new Error('First publisher settled before reaching controlled write'); })]);
    const path = atomicPublicationPause.active?.pausedPath;
    if (!path) throw new Error('Missing paused owned writable file');
    expect((await stat(path)).size).toBe(0);
    expect(firstSettled).toBe(false);
    const second = await publish();
    // The old final O_EXCL/write implementation deterministically rejects here:
    // its final file exists but has zero bytes. A staged publisher completes independently.
    expect(firstSettled).toBe(false);
    expect(JSON.parse(await readFile(second.path, 'utf8'))).toEqual(proof);
    release();
    const completed = await first;
    expect(completed.ok).toBe(true);
    if (!('value' in completed)) throw new Error('First publisher did not settle successfully');
    expect(completed.value).toEqual(second);
    expect(JSON.parse(await readFile(second.path, 'utf8'))).toEqual(proof);
    expect((await readdir(directory)).filter(name => name.startsWith('.native-private-config-stage-'))).toEqual([]);
  } finally {
    // Also retire the real first handle before cleanup when the causal old implementation rejects second.
    release(); await first;
    delete atomicPublicationPause.active;
    await rm(directory, { recursive: true, force: true });
  }
}, 60_000);


test('actual shared hydration observer preserves held returns and exact rejected causes without granting completion', async () => {
  const f = fixture();
  const source = generatedWorkflowPrivateProviderSource({ privateProviderEffects: f.effects, worker: { deployment: { taskSlots: 2 } } }).initialization;
  const parsed = ts.createSourceFile('private.generated.ts', source, ts.ScriptTarget.Latest, true);
  const node = parsed.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'observePrivateProviderStartup');
  if (!node) throw new Error('Missing genuine emitted hydration observer');
  const phases: string[] = [];
  const scope = { [Symbol.for('archimancy.internal.startup-phase/v1')]: (phase: string) => phases.push(phase) };
  const observe = runInNewContext(node.getText(parsed) + '; observePrivateProviderStartup', { globalThis: scope, Symbol });
  let release: (value: object) => void = () => {};
  const held = new Promise<object>(resolve => { release = resolve; });
  const pending = observe('private-constructor', () => held);
  expect(phases).toEqual(['private-constructor-pending']);
  const result = Object.freeze({ neutral: true }); release(result);
  await expect(pending).resolves.toBe(result);
  expect(phases).toEqual(['private-constructor-pending', 'private-constructor-completed']);
  for (const cause of [undefined, false, 0, new Error('neutral constructor failure')]) {
    phases.length = 0;
    await expect(observe('configuration-read', async () => { throw cause; })).rejects.toBe(cause);
    expect(phases).toEqual(['configuration-read-pending']);
  }
  scope[Symbol.for('archimancy.internal.startup-phase/v1')] = () => { throw new Error('neutral observer failure'); };
  await expect(observe('credential-read', async () => result)).resolves.toBe(result);
});

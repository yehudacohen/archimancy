import { app, IdentityProvider } from '@archimancy/archimancy';
import { applicationCapabilityImplementationValue } from '../../archimancy/src/application-capability-implementation.js';
import { expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { inheritSelectedApplicationAssemblyProfileAuthority, selectedApplicationAssemblyProviderAuthority } from '../src/application-profile-authority.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { applicationExternalIdentityCallbackRuntime } from '@archimancy/deployment-compiler/implementation-contributions';
import { applicationPrivateIdentityRuntime } from '../src/application-private-identity.js';
import { workflowPrivateProviderModules } from '../src/application-workflows/source.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('constructs an actual selected unqualified identity root from its nominal callback capsule', async () => {
  const entrypoint = new URL('../../server/test/fixtures/local-native-http-application.ts', import.meta.url).pathname;
  const discovery = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovery.ok) throw new Error(discovery.error.message);
  const { graph, selectedImplementationPlan: plan } = discovery.value;
  if (!plan) throw new Error('Missing actual selected plan');
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (provider?.kind !== 'provider') throw new Error('Missing selected identity node');
  const implementation = plan.implementations.find(member => member.identity.capability.interface === 'IdentityProvider@v1alpha1');
  if (!implementation) throw new Error('Missing selected identity implementation');
  const capsule = applicationExternalIdentityCallbackRuntime(implementation, plan);
  expect(capsule?.callbacks.map(callback => callback.operation)).toEqual(['authenticate','authenticateOptional','handle','ready']);
  const selected = applicationPrivateIdentityRuntime(graph, provider, 'neutral-system', 'http:server.api');
  expect(selected?.effects.providers).toHaveLength(1);
  expect(selected?.effects.providers[0]).toMatchObject({ implementationId: implementation.id,
    providerNodeIds: [provider.id], provider: { id: provider.id }, branches: [{ callbackRuntime: capsule }] });
  if (!selected) throw new Error('Missing actual selected constructor closure');
  const files = workflowPrivateProviderModules({ privateProviderEffects: selected.effects });
  expect(Object.keys(files).filter(file => /-(authenticate|authenticateOptional|handle|ready)\.generated\.ts$/u.test(file))).toHaveLength(4);
  expect(Object.values(files).join('\n')).toContain('x-native-test-identity');
  const output = await mkdtemp(join(tmpdir(), 'neutral-root-identity-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph, entrypoint, outDir: output, executionTarget: 'local' });
    expect(artifacts).toHaveLength(1);
    for (const [file, source] of Object.entries(files)) await writeFile(join(output, file), source);
    const constructorFile = Object.entries(files).find(([, source]) => source.includes('export function createConstructor'))?.[0];
    const validator = Object.entries(files).find(([, source]) => source.includes('export function createValidator'))?.[0];
    if (!constructorFile || !validator) throw new Error('Missing actual generated constructor/validator');
    await writeFile(join(output, 'identity-entry.ts'), `export { createConstructor } from './${constructorFile}';\nexport { createValidator } from './${validator}';\n`);
    await symlink(resolve('node_modules'), join(output, 'node_modules'), 'dir');
    const bundled = join(output, 'identity.mjs');
    await build({ entryPoints: [join(output, 'identity-entry.ts')], outfile: bundled, bundle: true, platform: 'node', format: 'esm', packages: 'external' });
    // static-import-exception: The selected callback constructor is emitted at this test's temporary path.
    const generated = await import(pathToFileURL(bundled).href);
    const identity = await generated.createConstructor()();
    expect(generated.createValidator()(identity)).toBe(true);
    expect(identity.authenticationMode).toBe('provider-evidence');
    const authenticated = new Request('http://localhost/ping', { headers: { 'x-native-test-identity': 'native-user' } });
    expect(await identity.authenticate(authenticated)).toMatchObject({ kind: 'provider-identity-evidence', principal: { id: 'native-user' } });
    expect(await identity.authenticateOptional(authenticated)).toMatchObject({ state: 'authenticated', admission: { kind: 'provider-identity-evidence' } });
    expect(await identity.authenticateOptional(new Request('http://localhost/ping'))).toEqual({ state: 'absent' });
    expect((await identity.handle(new Request('http://localhost/identity'))).status).toBe(404);
    await expect(identity.ready()).resolves.toBeUndefined();
  } finally { await rm(output, { recursive: true, force: true }); }
  // No raw graph copy acquires compiler-private profile/capsule origin.
  const clone = structuredClone(graph);
  const copied = clone.nodes.find(node => node.id === provider.id);
  if (copied?.kind !== 'provider') throw new Error('Missing copied fixture node');
  expect(() => applicationPrivateIdentityRuntime(clone, copied, 'neutral-system', 'http:server.api')).toThrow('trusted selected assembly-profile');
  const wrongMarker = { ...structuredClone(graph), nodes: graph.nodes.map(node => node.id === provider.id
    ? { ...node, config: { ...provider.config, selectedCallbackRuntimeDigest: `sha256:${'b'.repeat(64)}` } } : node) };
  const authority = selectedApplicationAssemblyProviderAuthority(graph, provider.id);
  if (!authority) throw new Error('Missing real selected binding authority');
  expect(() => inheritSelectedApplicationAssemblyProfileAuthority(graph, wrongMarker, 'local', ['local'], [authority], plan))
    .toThrow('callback runtime digest');
  expect(applicationExternalIdentityCallbackRuntime(implementation, { ...plan, bindings: [] })).toBeUndefined();
  const binding = plan.bindings.find(value => value.implementation === implementation.id);
  if (!binding) throw new Error('Missing actual root binding');
  expect(applicationExternalIdentityCallbackRuntime(implementation, { ...plan, bindings: [...plan.bindings, { ...binding, id: 'ambiguous-neutral' }] })).toBeUndefined();
  const { callbackRuntime: missingCapsule, ...withoutCapture } = implementation;
  expect(missingCapsule).toBeDefined();
  expect(applicationExternalIdentityCallbackRuntime(withoutCapture, plan)).toBeUndefined();
}, 120_000);


it('retains unqualified nominal origin and refuses capsule tampering and undeclared obligations', () => {
  const application = app('neutral-root-callback-origin');
  const identity = IdentityProvider.fromEvidence(async () => undefined, {
    authenticateOptional: async () => ({ state: 'absent' }),
    handle: async () => new Response(null, { status: 404 }), ready: async () => undefined,
  });
  expect(applicationCapabilityImplementationValue(identity)).toBeDefined();
  expect(applicationCapabilityImplementationValue({ ...identity })).toBeUndefined();
  application.profile('local', profile => profile.provide(IdentityProvider, identity));
  const plan = application.implementationPlan('local');
  const member = plan.implementations.find(value => value.identity.capability.interface === 'IdentityProvider@v1alpha1');
  if (!member?.callbackRuntime) throw new Error('Missing genuine root capsule');
  expect(applicationExternalIdentityCallbackRuntime(member, plan)).toBe(member.callbackRuntime);
  const changed = { ...member, callbackRuntime: { ...member.callbackRuntime, callbacks: member.callbackRuntime.callbacks.map((entry, index) =>
    index === 0 ? { ...entry, callback: { ...entry.callback, source: 'async () => undefined /* changed neutral capsule */' } } : entry) } };
  expect(() => applicationExternalIdentityCallbackRuntime(changed, plan)).toThrow('digest');
  const dependency = { id: 'neutral-unproved-edge', consumer: member.id, dependency: member.id, slot: 'foreign',
    requirement: { interface: 'IdentityProvider@v1alpha1' }, requiredGuarantees: [], operations: ['authenticate'],
    // typecast: The malformed dependency keeps literal discriminants for a deliberate obligation refusal.
    resolution: 'implementation' as const, visibility: 'private' as const };
  expect(applicationExternalIdentityCallbackRuntime(member, { ...plan, dependencies: [dependency] })).toBeUndefined();
});

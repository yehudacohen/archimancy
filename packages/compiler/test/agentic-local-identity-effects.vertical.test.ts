import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { applicationExternalIdentityCallbackRuntime } from '@archimancy/deployment-compiler/implementation-contributions';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { applicationPrivateIdentityRuntime } from '../src/application-private-identity.js';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';

it('lowers both public Agentic Local identity roles into genuine managed HTTP callback effects', async () => {
  const entrypoint = new URL('./fixtures/agentic-local-external-identity.ts', import.meta.url).pathname;
  const discovery = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local', isolation: 'worker', configuration: { NEUTRAL_IDENTITY_ISSUER: 'https://issuer.example.test', NEUTRAL_IDENTITY_PUBLIC: 'https://public.example.test', NEUTRAL_IDENTITY_ADMIN: 'https://admin.example.test' } });
  if (!discovery.ok) throw new Error(discovery.error.message);
  const { graph, selectedImplementationPlan: plan } = discovery.value;
  if (!plan) throw new Error('Missing selected public plan');
  const providers = graph.nodes.filter(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  expect(providers.length).toBeGreaterThan(0);
  for (const provider of providers) {
    if (provider.kind !== 'provider') throw new Error('Wrong fixture kind');
    const result = applicationPrivateIdentityRuntime(graph, provider, 'neutral-identity-system', 'http.server.administration.identity');
    expect(result?.effects.providers).toHaveLength(1);
    expect(result?.effects.providers[0]?.branches[0]?.callbackRuntime).toBeDefined();
  }
  const identities = plan.implementations.filter(member => member.identity.capability.interface === 'IdentityProvider@v1alpha1');
  // Before the fix the wrapper has one capsule, two root bindings and a private DB edge.
  expect(identities).toHaveLength(2);
  expect(identities.map(member => member.identity.capability.qualifier ?? 'unqualified').sort()).toEqual(['primary','unqualified']);
  for (const member of identities) {
    expect(plan.bindings.filter(binding => binding.implementation === member.id)).toHaveLength(1);
    expect(plan.dependencies.filter(edge => edge.consumer === member.id)).toEqual([
      expect.objectContaining({ slot: 'database', visibility: 'explicitly-provided', operations: ['database.read','database.write'] }),
    ]);
    expect(applicationExternalIdentityCallbackRuntime(member, plan)).toBe(member.callbackRuntime);
    expect(member.callbackRuntime).toBeDefined();
  }
  const directory = await mkdtemp(join(tmpdir(), 'neutral-local-identity-effects-'));
  try {
    const artifacts = await emitGeneratedApplicationHttpServers({ graph, entrypoint, outDir: directory, executionTarget: 'local' });
    expect(artifacts).toHaveLength(1);
    expect(artifacts[0]?.name).toBe('administration');
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120_000);

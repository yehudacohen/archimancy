import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { withDiscoveryTemporaryRoot } from '../src/pipeline/entrypoint-discovery-cleanup.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { selectedApplicationAssemblyProviderProfileAuthority, selectedApplicationImplementationPlanAuthority } from '../src/application-profile-authority.js';
import { applicationPrivateIdentityRuntime } from '../src/application-private-identity.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';

const temporaryRoot = resolve('.archimancy-tmp');
const fixture = resolve('packages/vite/test/fixtures/application.ts');
const profileFixture = resolve('packages/compiler/test/fixtures/v09-profile-selected-celld-app.ts');
async function workerDirectories(directory: string) {
  return (await readdir(directory)).filter(name => name.startsWith('isolated-discovery-')).sort();
}

// Like packaged consumer gates, these tests require build:packages: the worker
// is an emitted artifact of the same compiler, not a second TS loader/runtime.
describe('isolated application graph discovery', () => {
  it('preserves the complete hosted graph and exported operation identities', async () => {
    const direct = await discoverApplicationGraphWithExports(fixture, undefined, { hosted: true });
    const isolated = await discoverApplicationGraphWithExports(fixture, undefined, { hosted: true, isolation: 'worker' });
    expect(direct.ok).toBe(true);
    expect(isolated).toEqual(direct);
  }, 120_000);

  it('materializes the authored profile before isolated runtime consumers inspect providers', async () => {
    const result = await discoverApplicationGraphWithExports(
      profileFixture,
      undefined,
      {
        hosted: true,
        isolation: 'worker',
        profile: 'starter',
        installationSpec: {},
      },
    );
    expect(result.ok).toBe(true);
    expect(result.ok && result.value.graph.nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'provider', interface: 'ActorRuntime', implementation: 'celld-actors' }),
      ]),
    );
    expect(result.ok && result.value.graph.nodes.some(
      node => node.kind === 'provider' && node.implementation === 'application-provider-selection',
    )).toBe(false);
  }, 120_000);

  it('keeps authored module globals and environment mutations out of the caller, and discovers edits afresh', async () => {
    await mkdir(temporaryRoot, { recursive: true });
    const directory = await mkdtemp(join(temporaryRoot, 'discovery-test-'));
    const entrypoint = join(directory, 'application.ts');
    const before = await workerDirectories(directory);
    const discover = (path: string, options: Parameters<typeof discoverApplicationGraphWithExports>[2]) =>
      withDiscoveryTemporaryRoot(directory, () => discoverApplicationGraphWithExports(path, undefined, options));
    const marker = 'archimancy.isolated-discovery.test';
    const environmentName = 'ARCHIMANCY_ISOLATED_DISCOVERY_TEST';
    const previous = process.env[environmentName];
    try {
      for (const name of ['first-discovery', 'edited-discovery']) {
        await writeFile(entrypoint, [
          "import { app } from '@archimancy/archimancy';",
          `Reflect.set(globalThis, Symbol.for(${JSON.stringify(marker)}), true);`,
          `process.env.${environmentName} = 'worker-only';`,
          `export const application = app(${JSON.stringify(name)});`,
        ].join('\n'));
        const result = await discover(entrypoint, { isolation: 'worker' });
        expect(result.ok ? result.value.graph.metadata.name : result.error).toBe(name);
        expect(Reflect.get(globalThis, Symbol.for(marker))).toBeUndefined();
        expect(process.env[environmentName]).toBe(previous);
        expect(await workerDirectories(directory)).toEqual(before);
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);

  it('returns discovery failures and cleans up after worker timeout or early exit', async () => {
    await mkdir(temporaryRoot, { recursive: true });
    const directory = await mkdtemp(join(temporaryRoot, 'discovery-test-'));
    const entrypoint = join(directory, 'application.ts');
    const before = await workerDirectories(directory);
    const discover = (path: string, options: Parameters<typeof discoverApplicationGraphWithExports>[2]) =>
      withDiscoveryTemporaryRoot(directory, () => discoverApplicationGraphWithExports(path, undefined, options));
    try {
      const missing = await discover(join(directory, 'missing.ts'), { isolation: 'worker' });
      expect(missing.ok).toBe(false);
      await writeFile(entrypoint, 'process.exit(7);');
      const exited = await discover(entrypoint, { isolation: 'worker' });
      expect(exited).toMatchObject({ ok: false, error: { code: 'BUNDLE_INVALID', message: expect.stringContaining('before returning metadata (7)') } });
      await writeFile(entrypoint, 'await new Promise(resolve => setTimeout(resolve, 60000));');
      const timedOut = await discover(entrypoint, { isolation: 'worker', timeoutMs: 10 });
      expect(timedOut).toMatchObject({ ok: false, error: { message: expect.stringContaining('exceeded 10ms') } });
      expect(await workerDirectories(directory)).toEqual(before);
      await expect(discover(entrypoint, { isolation: 'worker', timeoutMs: 0 }))
        .resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('positive integer') } });
      await expect(discover(entrypoint, { isolation: 'worker', timeoutMs: Number.MAX_SAFE_INTEGER }))
        .resolves.toMatchObject({ ok: false, error: { message: expect.stringContaining('at most 2147483647') } });
      // typecast: Keep the worker isolation option within the discovery API union.
      for (const options of [{}, { isolation: 'worker' as const }]) {
        await expect(withDiscoveryTemporaryRoot(entrypoint, () =>
          discoverApplicationGraphWithExports(entrypoint, undefined, options)))
          .resolves.toMatchObject({ ok: false, error: { code: 'BUNDLE_INVALID' } });
      }
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 120_000);
});


it('retains the genuine selected identity branch through hosted worker discovery and refuses graph copies', async () => {
  const entrypoint = resolve('packages/server/test/fixtures/local-native-http-application.ts');
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { hosted: true, isolation: 'worker', profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  expect(plan?.profile.id).toBe('local');
  expect(selectedApplicationImplementationPlanAuthority(graph)).toEqual(plan);
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (provider?.kind !== 'provider') throw new Error('Missing genuine selected identity');
  expect(selectedApplicationAssemblyProviderProfileAuthority(graph, provider.id)?.callbackRuntime?.callbacks.map(callback => callback.operation))
    .toEqual(['authenticate', 'authenticateOptional', 'handle', 'ready']);
  expect(applicationPrivateIdentityRuntime(graph, provider, 'neutral-system', 'fetch.application-host.identity')).toBeDefined();
  const files = generatedApplicationFetchGatewayModules(graph, { modelExports: discovered.value.modelExports })?.files;
  expect(Object.values(files ?? {}).join('\n')).toContain('x-native-test-identity');
  for (const clone of [structuredClone(graph), JSON.parse(JSON.stringify(graph))]) {
    expect(selectedApplicationImplementationPlanAuthority(clone)).toBeUndefined();
    const copied = clone.nodes.find((node: import('@archimancy/core').ApplicationGraph['nodes'][number]) => node.id === provider.id);
    if (copied?.kind !== 'provider') throw new Error('Missing copied identity');
    expect(() => applicationPrivateIdentityRuntime(clone, copied, 'neutral-system', 'fetch.application-host.identity'))
      .toThrow('no trusted selected assembly-profile branch');
  }
}, 120_000);

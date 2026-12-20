import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { compileTypeKroComposition, createCompilationObservation, readDeclaredLocalApplicationWebBuild } from '@archimancy/compiler';
import { expect, test } from 'vitest';
import { withLocalCompiledGenerationCacheDirectory } from '../../compiler/src/pipeline/local-compiled-generation-cache.js';
import { localWebAuthorityManifestFile } from '../../compiler/src/application-host/local-web-authority.js';
import { createApiLocalNativeCompilerIssuer } from '../src/local-native-compiler-issuer.js';

test('publishes a declared Vite build and reuses it through fresh Local admissions', async () => {
  const fixtures = resolve('packages/server/test/fixtures');
  const workspace = await mkdtemp(join(fixtures, '.declared-web-build-'));
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-declared-web-')));
  const configurationEnvironment = {
    NEUTRAL_BROWSER_ISSUER: 'https://browser.invalid',
    NEUTRAL_BROWSER_PUBLIC: 'https://browser.invalid/public',
    NEUTRAL_BROWSER_ADMIN: 'https://browser.invalid/admin',
    NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.invalid',
  };
  const operator = (subject: string) => ({ NEUTRAL_OPERATOR_ID: `identity:neutral:${subject}`,
    NEUTRAL_OPERATOR_ISSUER: 'https://identity.invalid', NEUTRAL_OPERATOR_SUBJECT: subject });
  try {
    const authored = await readFile(join(fixtures, 'local-native-api-nested-identity-query-app.ts'), 'utf8');
    const entrypoint = join(workspace, 'app.ts');
    await writeFile(entrypoint, authored.replace('../../../compiler/test/fixtures/', '../../../../compiler/test/fixtures/')
      .replace('export const composition = application.composition;', `
application.role('operator').bootstrapFromProfile('local', IdentityProvider, {
  kind: 'human', id: config.env('NEUTRAL_OPERATOR_ID'), issuer: config.env('NEUTRAL_OPERATOR_ISSUER'), subject: config.env('NEUTRAL_OPERATOR_SUBJECT'),
});
export const composition = application.composition;`));
    await writeFile(join(workspace, 'package.json'), JSON.stringify({
      name: 'neutral-declared-web-build', private: true, type: 'module',
      scripts: { 'build:web': 'vite build --ssr handler.ts' },
      archimancy: { builds: { web: { script: 'build:web', profiles: ['local'], inputs: ['app.ts', 'handler.ts', 'vite.config.ts'],
        configuration: Object.keys(configurationEnvironment) } } },
    }));
    const handler = join(workspace, 'handler.ts');
    await writeFile(handler, 'export default () => new Response("neutral content");\n');
    await writeFile(join(workspace, 'vite.config.ts'), [
      "import { archimancyVite } from '@archimancy/vite';",
      'export default { plugins: [archimancyVite({ application: "app.ts", compositionName: "composition",',
      "configuration: Object.fromEntries(Object.entries(process.env).filter(([name]) => name.startsWith('NEUTRAL_'))) })] };",
    ].join('\n'));
    const oldManifest = join(workspace, '.archimancy', 'web-artifacts', 'server.json');
    await mkdir(join(workspace, '.archimancy', 'web-artifacts'), { recursive: true });
    await writeFile(oldManifest, '{"old":true}\n');
    expect(await readDeclaredLocalApplicationWebBuild(entrypoint, 'starter')).toBeUndefined();
    const preliminary = await compileTypeKroComposition({
      entrypoint, compositionName: 'composition', profile: 'local', executionTarget: 'local',
      outDir: join(root, 'preliminary'), omitDeclaredLocalWebArtifacts: true,
      configuration: { ...configurationEnvironment, ...operator('preliminary') }, artifactStorage: { retention: 'ephemeral' },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
    });
    expect(preliminary.ok).toBe(true);

    const admit = async (name: string) => {
      const privateArtifactRoot = join(root, name);
      await mkdir(privateArtifactRoot, { mode: 0o700 });
      const issuer = createApiLocalNativeCompilerIssuer({
        operationId: 'development', application: 'nested-identity-query-native-api',
        entrypoint, profile: 'local', compositionName: 'composition',
        privateArtifactRoot, genericSupervisorRecordPaths: [join(privateArtifactRoot, 'legacy-state.json')],
        releasedSnapshotRoot: join(privateArtifactRoot, 'released'),
        environment: 'retained', configurationEnvironment: { ...configurationEnvironment, ...operator(name) },
      });
      try {
        const observed = createCompilationObservation();
        const compiled = await observed.run(() => issuer.issue('development'));
        const host = compiled?.compilerExecution?.workloads?.processes.find(process =>
          process.artifact.privateConfigurationDelivery === 'environment');
        if (!host) throw new Error('NEUTRAL_WEB_HOST_REQUIRED');
        const manifest = JSON.parse(await readFile(join(dirname(host.artifact.source), localWebAuthorityManifestFile), 'utf8'));
        expect(manifest.roleBootstraps).toEqual([expect.objectContaining({ identity: expect.objectContaining({ subject: name }) })]);
        return observed.snapshot().phases.map(phase => phase.phase);
      } finally { await issuer.close(); }
    };
    await withLocalCompiledGenerationCacheDirectory(join(root, 'cache'), async () => {
      const firstBuilds = await Promise.all([admit('first'), admit('second')]);
      expect(firstBuilds.flat().filter(phase => phase === 'web-build-cache-miss')).toHaveLength(1);
      expect(firstBuilds.flat().filter(phase => phase === 'web-build-cache-hit')).toHaveLength(1);
      const generatedGateway = await readFile(join(workspace, '.archimancy/generated/gateway.generated.ts'), 'utf8');
      expect(generatedGateway).toContain('authorityManifest: readLocalWebAuthorityManifest(),');
      await appendFile(handler, 'export const builtRevision = 2;\n');
      expect(await admit('changed')).toContain('web-build-cache-miss');
    });
    expect(await readFile(oldManifest, 'utf8')).toBe('{"old":true}\n');
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(workspace, { recursive: true, force: true });
  }
}, 360_000);

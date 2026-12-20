import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it, vi } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { localApplicationRuntimeSourceIdentity } from '../src/pipeline/local-application-runtime.js';
import { emitLocalRuntimeInCompilerProcess } from '../src/pipeline/local-runtime-compiler-emission.js';

const control = vi.hoisted((): { after?: (() => Promise<void>) } => ({}));
vi.mock('../src/pipeline/index.js', async importOriginal => {
  const original = await importOriginal<typeof import('../src/pipeline/index.js')>();
  return { ...original, async compileTypeKroComposition(request: Parameters<typeof original.compileTypeKroComposition>[0]) {
    if (!request.outDir) throw new Error('NEUTRAL_OUTPUT_REQUIRED');
    const manifestJsonPath = join(request.outDir, 'typekro', 'typekro-composition.json');
    await mkdir(join(request.outDir, 'typekro'), { recursive: true });
    await writeFile(manifestJsonPath, '{"neutral":"emission-data-only"}');
    await control.after?.();
    // typecast: The only controlled seam is emitted artifact data. The discovery,
    // typecast: Only artifact data is controlled; real discovery/reproof issues no workload.
    return { ok: true, value: { artifacts: { manifestJsonPath } } } as Awaited<ReturnType<typeof original.compileTypeKroComposition>>;
  } };
});

it.each(['unchanged', 'mutated', 'web-unconsumed'])('re-proves %s imported source bytes without evaluating post-emission mutations', async mode => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-source-drift-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.compiler-source-drift-'));
  const entrypoint = join(sourceRoot, 'app.ts'), helper = join(sourceRoot, 'helper.ts');
  try {
    let authored = await readFile(resolve('packages/server/test/fixtures/local-native-source-update-app.ts'), 'utf8');
    if (mode === 'web-unconsumed') {
      const host = "const host = ApplicationHost.managed({ name: 'neutral-unconsumed-host' }); application.provide(ApplicationHost, host);\n";
      authored = authored.replace('import { app, Database,', 'import { app, ApplicationHost, Database,')
        .replace("application.profile('local',", host + "application.profile('local',")
        .replace('profile => { profile.provide(TransactionalDatabase, primary);', 'profile => { profile.provide(ApplicationHost, host); profile.provide(TransactionalDatabase, primary);');
      const source = 'export const neutralWeb = true;';
      const path = join(sourceRoot, '.output/server/index.mjs');
      await mkdir(dirname(path), { recursive: true }); await writeFile(path, source);
      const artifacts = [{ path: 'server/index.mjs', bytes: Buffer.byteLength(source), digest: createHash('sha256').update(source).digest('hex') }];
      await mkdir(join(sourceRoot, '.archimancy/web-artifacts'), { recursive: true });
      await writeFile(join(sourceRoot, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1',
        application: 'app.ts', output: '.output', target: 'server', entrypoint: 'server/index.mjs', artifacts,
        digest: 'sha256:' + createHash('sha256').update(JSON.stringify(artifacts)).digest('hex') }));
    }
    await writeFile(helper, "export const message = 'first';");
    await writeFile(entrypoint, "import { message } from './helper.js';\n" + authored.replace("message: 'alpha-initial'", 'message'));
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok || !discovered.value.sourceBundleDigest || !discovered.value.selectedImplementationPlan) throw new Error('NEUTRAL_DISCOVERY_REQUIRED');
    const graph = discovered.value.graph;
    const input = { entrypoint, compositionName: 'composition', profile: 'local', outDir: root,
      sourceBundleDigest: discovered.value.sourceBundleDigest, graphDigest: digestApplicationDeploymentValue(graph),
      sourcePlanDigest: digestApplicationDeploymentValue(discovered.value.selectedImplementationPlan),
      requirementsDigest: 'sha256:' + createHash('sha256').update('neutral').digest('hex'),
      expectedRuntimeSourceIdentity: await localApplicationRuntimeSourceIdentity(graph, entrypoint), retainedOutputBudgetBytes: 700 * 1024 * 1024,
      configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
    if (mode === 'mutated') control.after = async () => { await writeFile(helper, "throw new Error('CHANGED_SOURCE_MUST_NOT_EXECUTE'); export const message = 'second';"); };
    if (mode === 'mutated') await expect(emitLocalRuntimeInCompilerProcess(input)).rejects.toThrow('LOCAL_RUNTIME_SOURCE_REPROOF_FINAL_BUNDLE_MISMATCH');
    else if (mode === 'web-unconsumed') await expect(emitLocalRuntimeInCompilerProcess(input)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_WEB_NOT_CONSUMED' });
    else expect((await emitLocalRuntimeInCompilerProcess(input)).manifestJsonPath).toBe(join(root, 'typekro', 'typekro-composition.json'));
  } finally { delete control.after; await rm(sourceRoot, { recursive: true, force: true }); await rm(root, { recursive: true, force: true }); }
}, 120000);

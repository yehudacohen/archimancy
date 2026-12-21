import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test.each(['default', 'explicit'].flatMap(namespace => ['private', 'public'].map(surface => ({ namespace, surface }))))('compiles $surface modular HTTP queries with $namespace namespace and selected identity', async ({ namespace, surface }) => {
  const outDir = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-http-query-profile-'));
  try {
    const fixtures = join(process.cwd(), 'packages/compiler/test/fixtures');
    let application = await readFile(join(fixtures, 'http-query-profile-application.ts'), 'utf8');
    if (namespace === 'explicit') application = application.replace("app('http-query-profile')", "app('http-query-profile', { namespace: 'explicit-query-space' })");
    await writeFile(join(outDir, 'http-query-profile-application.ts'), application);
    let local = await readFile(join(fixtures, 'http-query-profile-local.ts'), 'utf8');
    if (surface === 'public') local = local.replace("import { application }", "import { application, EntryById, http }")
      .replace('export const readApplication', "export const DirectRead = http.get('direct-read', '/entries/direct', EntryById);\nexport const readApplication");
    await writeFile(join(outDir, 'local.ts'), local);
    await cp(join(fixtures, 'native-query-get-migrations'), join(outDir, 'native-query-get-migrations'), { recursive: true });
    const result = await compileTypeKroComposition({
      entrypoint: join(outDir, 'local.ts'),
      compositionName: 'readApplication', profile: 'local', executionTarget: 'local', outDir,
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const receiver = result.value.artifacts.reactiveArtifacts.find(artifact => artifact.nodeId === (surface === 'private' ? 'gateway.entries-http-query-receiver' : 'gateway.web'));
    if (!receiver) throw new Error('Missing inferred private query receiver');
    const authentication = await readFile(join(dirname(receiver.sourcePath), 'authentication.generated.ts'), 'utf8');
    expect(authentication).toContain('selected-profile-identity-boundary');
    const source = await readFile(join(dirname(receiver.sourcePath), 'gateway.generated.ts'), 'utf8');
    if (surface === 'private') expect(source).toContain('Internal query gateway requires signed workload admission.');
    else expect(source).toContain('/entries/direct');
    expect(source).toContain('verifyApplicationHttpQueryAdmission');
    expect(result.value.artifacts.httpArtifacts[0]?.runtimeEndpoints).toContainEqual(
      expect.objectContaining({ nodeId: 'gateway.entries-http-query-receiver' }));
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120000);

test('preserves an exported function-native callback query on its hosted inferred receiver', async () => {
  const outDir = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-http-callback-receiver-'));
  try {
    const fixtures = join(process.cwd(), 'packages/compiler/test/fixtures');
    const application = (await readFile(join(fixtures, 'http-query-profile-application.ts'), 'utf8'))
      .replace("export const http = application.http('entries');", `
const PublicList = Entry.query({
  input: type({}), output: Entry.schema.select.array(), database,
  authorize: () => true, budgets: { maxRows: 10 },
}, function publicList(_input, context) {
  return context.select(Entry).orderBy(entry => entry.id.asc());
});
application.gateway('public', { queries: [PublicList] });
export const http = application.http('entries');`);
    await writeFile(join(outDir, 'http-query-profile-application.ts'), application);
    const local = (await readFile(join(fixtures, 'http-query-profile-local.ts'), 'utf8'))
      .replace('export { ReadEntry }', 'export { ReadEntry, EntryById }');
    await writeFile(join(outDir, 'local.ts'), local);
    await cp(join(fixtures, 'native-query-get-migrations'), join(outDir, 'native-query-get-migrations'), { recursive: true });

    const result = await compileTypeKroComposition({
      entrypoint: join(outDir, 'local.ts'),
      compositionName: 'readApplication', profile: 'local', executionTarget: 'local', outDir,
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const receiver = result.value.artifacts.reactiveArtifacts.find(
      artifact => artifact.nodeId === 'gateway.entries-http-query-receiver',
    );
    expect(receiver).toBeDefined();
    expect(result.value.artifacts.httpArtifacts[0]?.runtimeEndpoints).toContainEqual(
      expect.objectContaining({ nodeId: receiver?.nodeId }),
    );
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120000);

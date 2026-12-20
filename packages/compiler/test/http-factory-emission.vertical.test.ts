import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { expect, test } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

test('compiled HTTP authorizers execute distinct factory captures without shadowing module policy', async () => {
  const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-http-factory-'));
  try {
    const fixtures = join(process.cwd(), 'packages/compiler/test/fixtures');
    const application = await readFile(join(fixtures, 'http-query-profile-application.ts'), 'utf8');
    await writeFile(join(directory, 'http-query-profile-application.ts'), `${application}
const action = 'module-policy';
function operator(context) { return action === 'module-policy' && context.principal.roles.includes('operator'); }
function lifecycle(action) {
  return http.post(action, '/' + action, {
    input: type({ action: 'string' }), output: type({ action: 'string' }),
    authorize: (request, context) => operator(context) && request.input.action === action,
  }, async function invokeLifecycle() {
    await EntryById({ id: action });
    if (action === 'start') { return { action }; }
    return { action };
  }).public();
}
export const Start = lifecycle('start');
export const Pause = lifecycle('pause');
`);
    // Public routes are served through their exported operations.
    await writeFile(join(directory, 'local.ts'), (await readFile(join(fixtures, 'http-query-profile-local.ts'), 'utf8'))
      .replace('export { ReadEntry }', 'export { ReadEntry, Start, Pause }'));
    await cp(join(fixtures, 'native-query-get-migrations'), join(directory, 'native-query-get-migrations'), { recursive: true });
    const result = await compileTypeKroComposition({
      entrypoint: join(directory, 'local.ts'), compositionName: 'readApplication',
      profile: 'local', executionTarget: 'local', outDir: join(directory, 'dist'),
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const artifact = result.value.artifacts.httpArtifacts[0];
    if (!artifact) throw new Error('Missing HTTP artifact');
    for (const [index, action] of ['start', 'pause'].entries()) {
      const source = await readFile(join(dirname(artifact.sourcePath), `authorize-${index + 1}.generated.ts`), 'utf8');
      const authorize = runInNewContext(`${source.replace('export const callback =', 'const callback =')}\ncallback;`);
      expect(authorize({ input: { action } }, { principal: { roles: ['operator'] } })).toBe(true);
      expect(authorize({ input: { action: 'other' } }, { principal: { roles: ['operator'] } })).toBe(false);
      expect(authorize({ input: { action } }, { principal: { roles: [] } })).toBe(false);
      const handlerSource = await readFile(join(dirname(artifact.sourcePath), `route-${index + 1}.generated.ts`), 'utf8');
      const createHandler = runInNewContext(`${handlerSource.replace('export function createHandler', 'function createHandler')}\ncreateHandler;`);
      const calls: unknown[] = [];
      const handler = createHandler({ EntryById: async (input: unknown) => { calls.push(input); return []; } });
      expect(await handler({ input: { action } }, {})).toEqual({ action });
      expect(calls).toEqual([{ id: action }]);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120000);

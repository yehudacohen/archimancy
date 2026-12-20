import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runIsolatedLocalRuntimePreflight } from '../src/pipeline/local-runtime-preflight-process.js';

let root: string;
let entry: URL;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'neutral-preflight-entry-'));
  // Focused source-entry test, not a publishable-package build. The frozen
  // package gate must also run against the canonical emitted private entry.
  for (const name of ['core', 'host-policy', 'process', 'entry']) {
    const source = await readFile(new URL(`../src/pipeline/local-runtime-preflight-${name}.ts`, import.meta.url), 'utf8');
    const result = ts.transpileModule(source, { fileName: `local-runtime-preflight-${name}.ts`, reportDiagnostics: true,
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
    expect(result.diagnostics).toEqual([]);
    await writeFile(join(root, `local-runtime-preflight-${name}.js`), result.outputText);
  }
  await writeFile(join(root, 'package.json'), JSON.stringify({ type: 'module' }));
  await symlink(fileURLToPath(new URL('../../../node_modules', import.meta.url)), join(root, 'node_modules'), 'dir');
  entry = pathToFileURL(join(root, 'local-runtime-preflight-entry.js'));
});
afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function input(name: string, sourceText: string) {
  const source = join(root, name);
  await writeFile(source, sourceText);
  return { workload: 'http:provider.neutral-host', source, digest: `sha256:${createHash('sha256').update(sourceText).digest('hex')}`, importRoot: root };
}

it('runs the actual parser entry without executing a resolvable application or dependency', async () => {
  const marker = join(root, 'application-executed');
  await writeFile(join(root, 'dependency.mjs'), `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'executed'); throw Error('DEPENDENCY_MUST_NOT_EXECUTE');`);
  const descriptor = await input('neutral-safe.mjs', `import './dependency.mjs'; throw Error('APPLICATION_MUST_NOT_EXECUTE');`);
  await expect(runIsolatedLocalRuntimePreflight(descriptor, { timeoutMs: 10_000, heapMiB: 256 }, entry)).resolves.toBeUndefined();
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});

it('preserves a named module-format refusal through the actual entry and joined process retirement', async () => {
  const descriptor = await input('neutral-loader.mjs', 'void module;');
  await expect(runIsolatedLocalRuntimePreflight(descriptor, { timeoutMs: 10_000, heapMiB: 256 }, entry))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED' });
});

it('refuses changed bytes through the actual entry before parsing or issuing success', async () => {
  const descriptor = await input('neutral-changed.mjs', 'export const value = 1;');
  await writeFile(descriptor.source, 'export const value = 2;');
  await expect(runIsolatedLocalRuntimePreflight(descriptor, { timeoutMs: 10_000, heapMiB: 256 }, entry))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_CHANGED' });
});

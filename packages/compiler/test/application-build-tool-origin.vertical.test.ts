import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { afterEach, expect, it } from 'vitest';
import { preserveApplicationBuildToolOrigin } from '../src/pipeline/application-build-tool-origin.js';

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (!root.startsWith(join(realpathSync(tmpdir()), 'neutral-authoring-detached-'))) throw new Error('NEUTRAL_FIXTURE_ROOT');
    await rm(root, { recursive: true });
  }
});

it('rewrites only the exact SDK self-resolution expression, preserving other expressions', () => {
  const source = `// import.meta.resolve('@archimancy/archimancy') is not code.
const ordinary = "import.meta.resolve('@archimancy/archimancy')";
const selected = import.meta.resolve('@archimancy/archimancy');
const other = import.meta.resolve('other');
const overridden = import.meta.resolve('@archimancy/archimancy', 'file:///neutral/other');
const optional = import.meta.resolve?.('@archimancy/archimancy');
const lookalike = meta.resolve('@archimancy/archimancy');
`;
  const result = preserveApplicationBuildToolOrigin(source, '/neutral/sdk/dist/application-build-tool.js');
  expect(result).toContain(JSON.stringify('file:///neutral/sdk/dist/application-build-tool.js'));
  expect(result).toContain("import.meta.resolve('other')");
  expect(result).toContain("import.meta.resolve('@archimancy/archimancy', 'file:///neutral/other')");
  expect(result).toContain("import.meta.resolve?.('@archimancy/archimancy')");
  expect(result).toContain("meta.resolve('@archimancy/archimancy')");
  expect(result).toContain("// import.meta.resolve('@archimancy/archimancy') is not code.");
});

it('returns unrelated source byte-for-byte and encodes the original file URL normally', () => {
  const source = 'export const unchanged = 1;\n';
  expect(preserveApplicationBuildToolOrigin(source, '/neutral/sdk/dist/application-build-tool.js')).toBe(source);
  const name = '/neutral/sdk with space/dist/application-build-tool.js';
  expect(preserveApplicationBuildToolOrigin("const selected = import.meta.resolve('@archimancy/archimancy');", name))
    .toContain(JSON.stringify(pathToFileURL(name).href));
});

it('keeps the origin rewrite opt-in to discovery and host composition', async () => {
  const pipeline = new URL('../src/pipeline/', import.meta.url);
  const instrumentation = await readFile(new URL('entrypoint-handler-instrumentation.ts', pipeline), 'utf8');
  const discovery = await readFile(new URL('entrypoint-discovery-build.ts', pipeline), 'utf8');
  const composition = await readFile(new URL('runtime-entrypoint.ts', pipeline), 'utf8');
  expect(instrumentation).toContain('options.preserveAuthoringToolOrigin');
  expect(instrumentation).toContain("applicationPackageName(args.path) === '@archimancy/archimancy'");
  expect(instrumentation).toContain('preserveApplicationBuildToolOrigin(source, realpathSync(args.path))');
  expect(discovery).toContain('preserveAuthoringToolOrigin: true');
  expect(composition).toContain('handlerSourceMetadataPlugin(source, { preserveAuthoringToolOrigin: true })');
  // Source wiring is a bounded static control, not a real esbuild/plugin run.
});

it('preserves the real lazy facade in detached Node output without evaluating SDK or vendor code', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-authoring-detached-')));
  roots.push(root);
  const owner = join(root, 'consumer/node_modules/@archimancy/archimancy');
  const tool = join(owner, 'node_modules/esbuild');
  const original = join(owner, 'dist/application-build-tool.js');
  const uncorrected = join(root, 'owned-discovery/uncorrected.mjs');
  const corrected = join(root, 'owned-discovery/corrected.mjs');
  await mkdir(join(owner, 'dist'), { recursive: true });
  await mkdir(tool, { recursive: true });
  await mkdir(join(root, 'owned-discovery'), { recursive: true });
  await writeFile(join(root, 'consumer/package.json'), JSON.stringify({ name: 'neutral-consumer', type: 'module' }));
  await writeFile(join(owner, 'package.json'), JSON.stringify({
    name: '@archimancy/archimancy', type: 'module',
    exports: { '.': { import: './dist/index.js', default: './dist/index.js' } },
    dependencies: { esbuild: '0.0.0' },
  }));
  await writeFile(join(owner, 'dist/index.js'), "throw Error('NEUTRAL_SDK_ENTRY_MUST_NOT_EVALUATE');\n");
  await writeFile(join(tool, 'package.json'), JSON.stringify({ name: 'esbuild', version: '0.0.0', main: 'index.cjs' }));
  // First-party fake implementation only; no installed esbuild/native process.
  await writeFile(join(tool, 'index.cjs'), `module.exports = {
    buildSync: () => ({ neutral: true }),
    transformSync: () => ({ code: 'neutral source result' }),
  };\n`);
  const facade = await readFile(new URL('../../archimancy/src/application-build-tool.ts', import.meta.url), 'utf8');
  const javascript = ts.transpileModule(facade, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  await writeFile(original, javascript);
  await writeFile(uncorrected, javascript);
  await writeFile(corrected, preserveApplicationBuildToolOrigin(javascript, original));
  const probe = join(root, 'probe.mjs');
  await writeFile(probe, `import {pathToFileURL} from 'node:url';
const results = [];
for (const [name, file] of ${JSON.stringify([['original', original], ['uncorrected', uncorrected], ['corrected', corrected]])}) {
 const module = await import(pathToFileURL(file).href);
 try {
  const result = module.applicationTransformSync('neutral', {loader:'tsx'});
  results.push({name,ok:true,code:result.code});
 } catch (error) {
  results.push({name,ok:false,phase:module.applicationBuildToolFailurePhase(error)});
 }
}
console.log(JSON.stringify(results));
`);
  const stdout = execFileSync(process.execPath, [probe], {
    cwd: root, env: { PATH: '/usr/bin:/bin', LANG: 'C', TZ: 'UTC' },
    encoding: 'utf8', timeout: 5_000, maxBuffer: 65_536,
  });
  expect(JSON.parse(stdout)).toEqual([
    { name: 'original', ok: true, code: 'neutral source result' },
    { name: 'uncorrected', ok: false, phase: 'module-load' },
    { name: 'corrected', ok: true, code: 'neutral source result' },
  ]);
  expect(fileURLToPath(pathToFileURL(original))).toBe(original);
});

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';

const exec = promisify(execFile);
const specifier = '@neutral/dual-package';
const workload = 'http:provider.neutral-host:server/_libs/dual.mjs';
const valid = './available.js', missing = './missing.js';
interface Shape { readonly label: string; readonly manifest: Readonly<Record<string, unknown>>; }

async function fixture(manifest: Readonly<Record<string, unknown>>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-node-preflight-')));
  const directory = join(root, 'server/node_modules/@neutral/dual-package');
  const source = join(root, 'server/_libs/dual.mjs');
  await mkdir(directory, { recursive: true }); await mkdir(dirname(source), { recursive: true });
  await writeFile(join(directory, 'package.json'), JSON.stringify({ name: specifier, ...manifest }));
  await writeFile(join(directory, 'available.js'), "throw new Error('DEPENDENCY_MUST_NOT_EXECUTE');\n");
  const code = `import '${specifier}'; throw new Error('ENTRY_MUST_NOT_EXECUTE');\n`;
  await writeFile(source, code);
  return { root, directory, source, input: { workload, source,
    digest: 'sha256:' + createHash('sha256').update(code).digest('hex'), importRoot: root } };
}

/** Run Node's resolver only. Neither the importing module nor its selected dependency is evaluated. */
async function nodeResolution(parent: string) {
  const { stdout } = await exec(process.execPath, ['--experimental-import-meta-resolve', '--input-type=module', '-e',
    `const [specifier,parent]=process.argv.slice(1);\nlet result;\ntry { result={version:process.version,resolved:import.meta.resolve(specifier,parent)}; }\ncatch { result={version:process.version,resolved:null}; }\nconsole.log(JSON.stringify(result));`,
    specifier, pathToFileURL(parent).href], { env: {}, cwd: dirname(parent), timeout: 5000 });
  const value: unknown = JSON.parse(stdout);
  if (!value || typeof value !== 'object' || !('version' in value) || typeof value.version !== 'string'
    || !('resolved' in value) || (value.resolved !== null && typeof value.resolved !== 'string')) throw new Error('Invalid neutral resolver observation.');
  return { version: value.version, resolved: value.resolved };
}

const accepted: readonly Shape[] = [
  { label: 'Node 22.22 default node-addons condition before a missing default', manifest: {
    exports: { '.': { 'node-addons': valid, default: missing } } } },
  { label: 'Node 22.22 default module-sync condition before a missing import', manifest: {
    exports: { '.': { 'module-sync': valid, import: missing, default: missing } } } },
  { label: 'tslib-style nested import.node with absent module target', manifest: {
    exports: { '.': { module: missing, import: { node: valid, default: missing }, default: missing } } } },
  { label: 'nested import.default with absent module target', manifest: {
    exports: { '.': { module: missing, import: { default: valid }, default: missing } } } },
  { label: 'default export with absent module target', manifest: {
    exports: { '.': { module: missing, default: valid } } } },
  { label: 'React-style unused custom condition and valid default', manifest: {
    exports: { '.': { 'react-server': missing, default: valid } } } },
  { label: 'Radix-style types/import/require exports with valid import', manifest: {
    exports: { '.': { types: './missing.d.ts', import: valid, require: missing } } } },
  { label: 'legacy main with absent module/browser fields', manifest: {
    main: valid, module: missing, browser: missing } },
];

it.each(accepted)('preflights $label with the same resolver target as Node', async ({ manifest }) => {
  const f = await fixture(manifest);
  try {
    const observed = await nodeResolution(f.source);
    expect(observed.resolved).toBe(pathToFileURL(join(f.directory, 'available.js')).href);
    await expect(access(fileURLToPath(observed.resolved ?? ''))).resolves.toBeUndefined();
    await expect(assertLocalRuntimeEntrypoint(f.input)).resolves.toBeUndefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

const refused: readonly Shape[] = [
  { label: 'missing selected node-addons despite a valid default', manifest: {
    exports: { '.': { 'node-addons': missing, default: valid } } } },
  { label: 'missing selected module-sync despite a valid import/default', manifest: {
    exports: { '.': { 'module-sync': missing, import: valid, default: valid } } } },
  { label: 'missing selected import.node despite valid module/default', manifest: {
    exports: { '.': { module: valid, import: { node: missing, default: valid }, default: valid } } } },
  { label: 'missing legacy main despite valid module field', manifest: { main: missing, module: valid } },
  { label: 'module-only legacy package without a Node index', manifest: { module: valid } },
  { label: 'module-only export condition without a Node branch', manifest: { exports: { '.': { module: valid } } } },
];

it.each(refused)('keeps named preflight refusal for $label', async ({ manifest }) => {
  const f = await fixture(manifest);
  try {
    const observed = await nodeResolution(f.source);
    if (observed.resolved !== null) await expect(access(fileURLToPath(observed.resolved))).rejects.toThrow();
    await expect(assertLocalRuntimeEntrypoint(f.input)).rejects.toThrow(
      `LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: workload=${workload} specifier=${specifier}`);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps captured-import containment and module-format refusals while aligning package conditions', async () => {
  const f = await fixture({ main: valid });
  try {
    await expect(assertLocalRuntimeEntrypoint({ ...f.input, importRoot: dirname(f.source) })).rejects.toThrow(
      `LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: workload=${workload} specifier=${specifier}`);
    const source = "import '@neutral/dual-package'; console.log(module, exports);";
    await writeFile(f.source, source);
    await expect(assertLocalRuntimeEntrypoint({ ...f.input,
      digest: 'sha256:' + createHash('sha256').update(source).digest('hex') })).rejects.toThrow(
      `LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED: workload=${workload} specifier=module/exports`);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

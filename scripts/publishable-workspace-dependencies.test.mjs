// Synthetic installed workspace namespace only. No real package Source or
// vendor body, emitted module, application, provider, or installed patch.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { createPublishableSourceInputs, publishableSourceInputFailure } from './publishable-source-inputs.mjs';
import { createPublishablePackageProgram, createPublishablePackageCompilerHost } from './publishable-package-compiler.mjs';
import { publishablePackageBuildInputs } from './publishable-package-provenance.mjs';
const sourceRoot = resolve('.'), root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-workspace-dependency-')));
const src = join(root, 'packages/vite/src'), other = join(root, 'packages/neutral-dependency/src');
const namespace = join(root, 'packages/vite/node_modules'), privateFile = join(other, 'private-untracked.ts');
let opens = 0, walks = 0;
const original = { openSync: fs.openSync, readFileSync: fs.readFileSync, readdirSync: fs.readdirSync };
const originalAsync = { open: fs.promises.open, readFile: fs.promises.readFile, readdir: fs.promises.readdir, opendir: fs.promises.opendir };
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', root, ...args], { stdio: 'pipe' });
const passed = [];
try {
  for (const path of publishablePackageBuildInputs.filter(path => path !== 'bun.lock')) {
    await mkdir(dirname(join(root, path)), { recursive: true }); await cp(join(sourceRoot, path), join(root, path));
  }
  await mkdir(src, { recursive: true }); await mkdir(other, { recursive: true });
  await mkdir(join(root, 'node_modules/.store/local'), { recursive: true });
  await mkdir(join(root, 'node_modules/neutral-dependency'), { recursive: true });
  await mkdir(join(namespace, '@neutral'), { recursive: true });
  await symlink(join(sourceRoot, 'node_modules/typescript'), join(root, 'node_modules/typescript'), 'junction');
  for (const [directory, value] of [[join(root, 'node_modules/.store/local'), 'local'], [join(root, 'node_modules/neutral-dependency'), 'root']]) {
    await writeFile(join(directory, 'package.json'), JSON.stringify({ name: 'neutral-dependency', version: '1.0.0', types: 'index.d.ts' }));
    await writeFile(join(directory, 'index.d.ts'), 'export declare const value: "' + value + '";\n');
  }
  await symlink(join(root, 'node_modules/.store/local'), join(namespace, 'neutral-dependency'), 'junction');
  await symlink(join(root, 'node_modules/.store/local'), join(namespace, '@neutral/dependency'), 'junction');
  await symlink(dirname(other), join(namespace, 'neutral-workspace'), 'junction');
  await writeFile(join(namespace, 'unsealed.d.ts'), 'export declare const mustNotRead: true;');
  await writeFile(join(root, 'packages/vite/package.json'), JSON.stringify({ name: '@archimancy/vite', version: '0.1.0', type: 'module' }));
  await writeFile(join(root, 'packages/neutral-dependency/package.json'), JSON.stringify({ name: 'neutral-workspace', version: '1.0.0', types: 'src/index.ts' }));
  await writeFile(join(src, 'index.ts'), "import { value } from 'neutral-dependency'; import { value as scoped } from '@neutral/dependency'; import { sourceValue } from 'neutral-workspace'; export const checked: 'local' = value; export const scopedChecked: 'local' = scoped; export const sourceChecked: true = sourceValue;\n");
  await writeFile(join(other, 'index.ts'), 'export const sourceValue = true as const;\n');
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [], skipLibCheck: true } }));
  await writeFile(join(root, 'tsconfig.publish.json'), JSON.stringify({ extends: './tsconfig.json', include: ['packages/*/src/**/*.ts'] }));
  await writeFile(join(root, 'bun.lock'), 'neutral-workspace-lock\n');
  git('init', '--quiet');
  git('add', '--', 'scripts', 'publish-source-inputs.json', 'tsconfig.json', 'tsconfig.publish.json', 'bun.lock', 'packages/vite/src', 'packages/vite/package.json', 'packages/neutral-dependency/src', 'packages/neutral-dependency/package.json');
  await writeFile(privateFile, 'PRIVATE_NEUTRAL_CANARY_BODY_NEVER_READ');
  const sourceAlias = join(namespace, 'neutral-workspace/src');
  const forbidden = new Set([privateFile, join(sourceAlias, 'private-untracked.ts'), join(namespace, 'unsealed.d.ts')]);
  const opening = path => {
    if (typeof path === 'string' && forbidden.has(path)) { opens++; throw Error('PRIVATE_CANARY_OPEN'); }
  };
  const walking = path => {
    if (typeof path === 'string' && [src, other, sourceAlias].some(directory => path === directory || path.startsWith(directory + '/'))) { walks++; throw Error('SOURCE_DIRECTORY_WALK'); }
  };
  fs.openSync = (path, ...args) => { opening(path); return original.openSync(path, ...args); };
  fs.readFileSync = (path, ...args) => { opening(path); return original.readFileSync(path, ...args); };
  fs.readdirSync = (path, ...args) => { walking(path); return original.readdirSync(path, ...args); };
  fs.promises.open = async (path, ...args) => { opening(path); return originalAsync.open(path, ...args); };
  fs.promises.readFile = async (path, ...args) => { opening(path); return originalAsync.readFile(path, ...args); };
  for (const name of ['readdir', 'opendir']) fs.promises[name] = async (path, ...args) => { walking(path); return originalAsync[name](path, ...args); };
  syncBuiltinESMExports();
  const input = createPublishableSourceInputs(root);
  assert.equal(input.directoryExists(namespace), true);
  for (const file of [join(root, 'node_modules/.store/local/index.d.ts'), join(namespace, 'unsealed.d.ts'), join(namespace, 'neutral-dependency/index.d.ts')]) {
    assert.equal(input.directoryExists(file), false);
    assert.deepEqual(input.getDirectories(file), []);
    assert.deepEqual(input.readDirectory(file, ['.ts'], undefined, ['**/*']), []);
  }
  passed.push('dependency-store and namespace files never acquire directory roles');
  assert.deepEqual(input.getDirectories(namespace), ts.sys.getDirectories(namespace));
  const program = createPublishablePackageProgram(root, 'vite', { sourceInputs: input });
  assert.equal(ts.getPreEmitDiagnostics(program).filter(d => d.category === ts.DiagnosticCategory.Error).length, 0);
  const files = program.getSourceFiles().map(file => fs.realpathSync(file.fileName));
  assert.ok(files.includes(join(root, 'node_modules/.store/local/index.d.ts')));
  assert.ok(!files.includes(join(root, 'node_modules/neutral-dependency/index.d.ts')));
  passed.push('package-local and scoped imports preserve local-version precedence over root');
  assert.ok(files.includes(join(other, 'index.ts')));
  const visible = input.readDirectory(sourceAlias, ['.ts'], undefined, ['**/*.ts']);
  assert.ok(visible.includes(join(sourceAlias, 'index.ts')));
  assert.ok(!visible.some(path => path.endsWith('private-untracked.ts')));
  passed.push('workspace dependency aliases stay catalogue-backed without source walks');
  assert.throws(() => input.bytes(join(sourceAlias, 'private-untracked.ts')), /check=unknown/u);
  assert.throws(() => input.bytes(join(namespace, 'unsealed.d.ts')), /check=unknown/u);
  assert.equal(opens, 0); assert.equal(walks, 0);
  passed.push('namespace traversal grants no unknown physical file or private-source body access');
  let issued;
  try { input.bytes(join(sourceAlias, 'private-untracked.ts')); } catch (error) { issued = error; }
  const witness = publishableSourceInputFailure(issued);
  assert.deepEqual(witness, { check: 'unknown', operation: 'read', operandRole: 'workspace-source' });
  for (const key of ['message', 'stack', 'cause']) Object.defineProperty(issued, key, { configurable: true, get() { throw new Error('ERROR_FIELD_READ'); } });
  assert.equal(publishableSourceInputFailure(issued), witness);
  for (const foreign of [null, 1, new Error('PUBLISHABLE_SOURCE_INPUT_INVALID check=unknown'), Object.create(issued), new Proxy({}, { get() { throw new Error('FOREIGN_FIELD_READ'); } })]) {
    assert.equal(publishableSourceInputFailure(foreign), undefined);
  }
  const output = join(root, 'packages/vite/dist/neutral-unread.d.ts');
  await mkdir(dirname(output), { recursive: true }); await writeFile(output, 'NEUTRAL_OUTPUT_BODY_NEVER_SELECTED');
  let outputFailure;
  try { input.fileExists(output); } catch (error) { outputFailure = error; }
  assert.deepEqual(publishableSourceInputFailure(outputFailure), { check: 'unknown', operation: 'file-exists', operandRole: 'workspace-package-output' });
  assert.equal(opens, 0); assert.equal(walks, 0);
  passed.push('closed failure witness requires original issued identity and reads no Error fields');

  const outsideRoot = join(root, '../' + root.split('/').at(-1) + '-outside-neutral');
  await mkdir(outsideRoot);
  const outside = join(outsideRoot, 'package.json'); forbidden.add(outside);
  await writeFile(outside, 'NEUTRAL_OUTSIDE_BODY_NOT_READ');
  try {
    let outsideFailure;
    try { input.fileExists(outside); } catch (error) { outsideFailure = error; }
    assert.deepEqual(publishableSourceInputFailure(outsideFailure), { check: 'outside', operation: 'file-exists', operandRole: 'outside-workspace', memberKind: 'package-metadata' });
    assert.equal(JSON.stringify(publishableSourceInputFailure(outsideFailure)).includes(outside), false);
    const host = createPublishablePackageCompilerHost(root, program.getCompilerOptions(), input);
    assert.equal(host.fileExists(outside), false);
    assert.throws(() => host.readFile(outside), error => publishableSourceInputFailure(error)?.check === 'outside');
    assert.throws(() => host.getSourceFile(outside, ts.ScriptTarget.Latest), error => publishableSourceInputFailure(error)?.check === 'outside');
    assert.throws(() => host.fileExists(join(sourceAlias, 'private-untracked.ts')), error => publishableSourceInputFailure(error)?.check === 'unknown');
    assert.throws(() => host.fileExists(join(namespace, 'unsealed.d.ts')), error => publishableSourceInputFailure(error)?.check === 'unknown');
    assert.throws(() => createPublishablePackageCompilerHost(root, {}, { ...input }), /check=contract/u);
    assert.equal(opens, 0); assert.equal(walks, 0);

  } finally { await rm(outsideRoot, { recursive: true }); }
  passed.push('outside operand witness is fixed kind/operation without a path or body');
  passed.push('production host closes only outside package-metadata existence probes; all body/private readers stay strict');

  input.assertCurrent();
  await writeFile(join(namespace, 'changed-namespace-marker'), 'neutral metadata change');
  assert.throws(() => input.assertCurrent(), /check=dependency-namespace-changed/u);
  passed.push('observed dependency namespace replacement/content-directory change refuses');
  await rm(join(namespace, 'changed-namespace-marker'));
  await rm(namespace, { recursive: true }); await symlink(join(root, 'node_modules'), namespace, 'junction');
  assert.throws(() => createPublishableSourceInputs(root), /check=dependency-namespace/u);
  passed.push('symlinked package-local namespace root does not acquire traversal authority');
  console.log(JSON.stringify({ outcome: 'pass', checks: passed.length, passed, privateCanaryOpens: opens, sourceDirectoryWalks: walks,
    physicalVendorTrustExpanded: false, emittedModulesEvaluated: false, actualPackageSourceRead: false }));
} finally {
  Object.assign(fs, original); Object.assign(fs.promises, originalAsync); syncBuiltinESMExports();
  await rm(root, { recursive: true, force: true });
}

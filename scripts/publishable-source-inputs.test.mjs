// Synthetic repository only. Never open actual protected Source or execute an
// emitted module. A canary open/source walk is a test failure, not a fixture.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import ts from 'typescript';
import { buildPublishablePackages } from './build-publishable-packages.mjs';
import { createPublishableSourceInputs } from './publishable-source-inputs.mjs';
import { createPublishablePackageProgram } from './publishable-package-compiler.mjs';
import { publishablePackageBuildInputs, verifyPublishablePackageProvenance } from './publishable-package-provenance.mjs';

const sourceRoot = resolve('.');
const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-publish-source-inputs-')));
const pkg = join(root, 'packages/vite'), src = join(pkg, 'src');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const privateFile = join(src, 'private-draft.ts'), privateConfig = join(root, 'private-config.json');
const forbidden = new Set([privateFile, privateConfig]);
let privateOpens = 0, sourceWalks = 0, sourceOpens = 0, checks = 0;
const original = { openSync: fs.openSync, readFileSync: fs.readFileSync, readdirSync: fs.readdirSync };
const originalAsync = { open: fs.promises.open, readFile: fs.promises.readFile, readdir: fs.promises.readdir, opendir: fs.promises.opendir };
const sourcePath = path => typeof path === 'string' && /^packages\/[^/]+\/src(?:\/|$)/u.test(path.slice(root.length + 1));
const opening = path => {
  if (forbidden.has(path)) { privateOpens++; throw Error('NEUTRAL_PRIVATE_OPEN_ATTEMPT'); }
  if (sourcePath(path)) sourceOpens++;
};
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', root, ...args], { stdio: 'pipe' });
const declarationPath = join(root, 'publish-source-inputs.json');
const declaration = generated => JSON.stringify({ schema: 'archimancy.publishSourceInputs/v1', generated }, null, 2) + '\n';
const configuration = { extends: './tsconfig.json', include: ['packages/*/src/**/*.ts'], exclude: ['**/excluded.ts'] };
const publishConfig = join(root, 'tsconfig.publish.json');
const index = join(src, 'index.ts');
const normalIndex = "import { value } from '#shared'; export const answer = value + 1;\n";
const bodyFailure = /PUBLISHABLE_SOURCE_INPUT_INVALID check=(?:unknown|outside|file|index-mode|path)/u;
try {
  for (const path of publishablePackageBuildInputs.filter(path => path !== 'bun.lock')) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(sourceRoot, path), join(root, path));
  }
  await mkdir(src, { recursive: true });
  await mkdir(join(pkg, 'dist'), { recursive: true });
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(join(sourceRoot, 'node_modules/typescript'), join(root, 'node_modules/typescript'), 'junction');
  await writeFile(join(root, 'bun.lock'), 'neutral-lock\n');
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true,
    baseUrl: '.', paths: { '#shared': ['shared.ts'] },
  } }));
  await writeFile(publishConfig, JSON.stringify(configuration));
  await writeFile(join(root, 'shared.ts'), 'export const value = 1;\n');
  await writeFile(join(pkg, 'package.json'), JSON.stringify({ name: '@archimancy/vite', version: '0.1.0', type: 'module' }));
  await writeFile(index, normalIndex);
  await writeFile(join(src, 'excluded.ts'), 'this intentionally is not valid TypeScript !');
  await writeFile(join(pkg, 'dist/previous.txt'), 'original fixture output');
  const producer = join(root, 'scripts/generate-neutral.mjs');
  await writeFile(producer, '// Synthetic declared producer identity only; never executed.\n');
  git('init', '--quiet');
  git('add', '--', 'scripts', 'packages', 'bun.lock', 'tsconfig.json', 'tsconfig.publish.json', 'shared.ts', 'publish-source-inputs.json');
  // Create protected canaries only AFTER known inputs are tracked.
  await writeFile(privateFile, 'throw Error("PRIVATE_BODY_MUST_NOT_BE_READ");');
  await writeFile(privateConfig, '{"private":"must never be opened"}');

  fs.openSync = (path, ...args) => { opening(path); return original.openSync(path, ...args); };
  fs.readFileSync = (path, ...args) => { opening(path); return original.readFileSync(path, ...args); };
  fs.readdirSync = (path, ...args) => {
    if (sourcePath(path)) { sourceWalks++; throw Error('NEUTRAL_SOURCE_GLOB_ATTEMPT'); }
    return original.readdirSync(path, ...args);
  };
  fs.promises.open = async (path, ...args) => { opening(path); return originalAsync.open(path, ...args); };
  fs.promises.readFile = async (path, ...args) => { opening(path); return originalAsync.readFile(path, ...args); };
  for (const name of ['readdir', 'opendir']) fs.promises[name] = async (path, ...args) => {
    if (sourcePath(path)) { sourceWalks++; throw Error('NEUTRAL_SOURCE_GLOB_ATTEMPT'); }
    return originalAsync[name](path, ...args);
  };
  syncBuiltinESMExports();

  const inputs = createPublishableSourceInputs(root);
  assert.ok(!inputs.filesUnder(src).includes(privateFile));
  const program = createPublishablePackageProgram(root, 'vite', { sourceInputs: inputs });
  assert.deepEqual(program.getRootFileNames(), [index]);
  assert.throws(() => inputs.readFile(privateFile), bodyFailure);
  assert.equal(privateOpens, 0); assert.equal(sourceWalks, 0); checks += 3;
  await buildPublishablePackages({ root, packageName: 'vite' });
  assert.match(await readFile(join(pkg, 'dist/index.js'), 'utf8'), /value \+ 1/u);
  assert.equal(fs.existsSync(join(pkg, 'dist/private-draft.js')), false);
  const provenancePath = join(pkg, 'dist/.archimancy-build-provenance.json');
  const initialProvenance = await readFile(provenancePath);
  const parsed = JSON.parse(initialProvenance);
  assert.ok(!parsed.source.files.some(row => row.path.includes('private-draft')));
  assert.deepEqual(parsed.sourceClosure.files.map(row => row.path), ['shared.ts']);
  await verifyPublishablePackageProvenance(root, pkg); checks += 3;

  const before = await readFile(join(pkg, 'dist/index.js'));
  await writeFile(index, "import { hidden } from './private-draft.js'; export const answer = hidden;\n");
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), bodyFailure);
  await assert.rejects(verifyPublishablePackageProvenance(root, pkg), bodyFailure);
  assert.deepEqual(await readFile(join(pkg, 'dist/index.js')), before);
  assert.equal(privateOpens, 0); checks += 3;
  await writeFile(index, normalIndex);

  await writeFile(publishConfig, JSON.stringify({ ...configuration, extends: './private-config.json' }));
  assert.throws(() => createPublishablePackageProgram(root, 'vite'), bodyFailure);
  assert.equal(privateOpens, 0); checks++;
  await writeFile(publishConfig, JSON.stringify(configuration));

  const generatedPath = join(src, 'generated.ts'), generatedBody = 'export const generatedValue = 2;\n';
  await writeFile(generatedPath, generatedBody);
  await writeFile(index, "import { generatedValue } from './generated.js'; export const answer = generatedValue;\n");
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), bodyFailure); checks++;
  const row = { path: 'packages/vite/src/generated.ts', bytes: Buffer.byteLength(generatedBody), sha256: digest(generatedBody),
    producer: { path: 'scripts/generate-neutral.mjs', sha256: digest(await readFile(producer)) } };
  await writeFile(declarationPath, declaration([row]));
  await buildPublishablePackages({ root, packageName: 'vite' });
  assert.equal(fs.existsSync(join(pkg, 'dist/generated.js')), true);
  await verifyPublishablePackageProvenance(root, pkg); checks++;

  await writeFile(declarationPath, declaration([{ ...row, bytes: row.bytes + 1 }]));
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), /check=generated-metadata/u); checks++;
  await writeFile(declarationPath, declaration([{ ...row, sha256: '0'.repeat(64) }]));
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), /check=generated-content/u); checks++;
  await writeFile(declarationPath, declaration([{ ...row, producer: { ...row.producer, sha256: '0'.repeat(64) } }]));
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), /check=generated-producer/u); checks++;
  await writeFile(declarationPath, declaration([{ ...row, path: '../private.ts' }]));
  assert.throws(() => createPublishableSourceInputs(root), /check=member/u); checks++;
  await writeFile(declarationPath, declaration([row, row]));
  assert.throws(() => createPublishableSourceInputs(root), /check=declaration/u); checks++;
  const privateEnvironment = join(src, '.env.local');
  await writeFile(privateEnvironment, 'NEUTRAL_PRIVATE_ENV_CANARY'); forbidden.add(privateEnvironment);
  await writeFile(declarationPath, declaration([{ ...row, path: 'packages/vite/src/.env.local' }]));
  assert.throws(() => createPublishableSourceInputs(root), /check=private/u); checks++;
  await writeFile(declarationPath, declaration([row]));

  const captured = createPublishableSourceInputs(root);
  await writeFile(join(root, 'tracked-new.ts'), 'export const added = true;');
  git('add', '--', 'tracked-new.ts');
  assert.throws(() => captured.assertCurrent(), /check=catalogue-changed/u); checks++;

  const link = join(src, 'linked.ts');
  await writeFile(link, 'export const linked = 1;'); git('add', '--', 'packages/vite/src/linked.ts');
  await rm(link); await symlink(privateFile, link);
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), /check=file/u);
  assert.equal(privateOpens, 0); checks++;
  await rm(link); await writeFile(link, 'export const linked = 1;');

  await buildPublishablePackages({ root, packageName: 'vite' });
  const validProvenance = await readFile(provenancePath);
  const legacy = JSON.parse(validProvenance);
  legacy.buildInputs = legacy.buildInputs.filter(row => row.path !== 'publish-source-inputs.json');
  await writeFile(provenancePath, JSON.stringify(legacy));
  const priorOpens = sourceOpens;
  await assert.rejects(verifyPublishablePackageProvenance(root, pkg), /check=provenance-contract-required/u);
  assert.equal(sourceOpens, priorOpens); checks++;
  await writeFile(provenancePath, validProvenance);
  await writeFile(join(root, 'bun.lock'), 'changed-lock\n');
  await assert.rejects(verifyPublishablePackageProvenance(root, pkg), /source, build inputs, package manifest, or dist changed/u); checks++;
  await writeFile(join(root, 'bun.lock'), 'neutral-lock\n');
  await verifyPublishablePackageProvenance(root, pkg);
  // Scaffold copying must use the same catalogue, including its exact three
  // existing public environment examples. An undeclared template stays closed.
  const starter = join(root, 'packages/start-agentic');
  await mkdir(join(starter, 'src/templates/product'), { recursive: true });
  await mkdir(join(starter, 'src/templates/research'), { recursive: true });
  await mkdir(join(starter, 'src/templates/lean'), { recursive: true });
  await writeFile(join(starter, 'package.json'), JSON.stringify({ name: '@archimancy/start-agentic', version: '0.1.0', type: 'module' }));
  await writeFile(join(starter, 'src/index.ts'), 'export const starter = true;');
  await writeFile(join(starter, 'src/templates/product/.env.example'), 'PUBLIC_EXAMPLE=1\n');
  await writeFile(join(starter, 'src/templates/research/.env.example'), 'PUBLIC_EXAMPLE=2\n');
  await writeFile(join(starter, 'src/templates/lean/.env.example'), 'PUBLIC_EXAMPLE=3\n');
  git('add', '--', 'packages/start-agentic');
  git('add', '--force', '--', 'packages/start-agentic/src/templates/product/.env.example', 'packages/start-agentic/src/templates/research/.env.example', 'packages/start-agentic/src/templates/lean/.env.example');
  const privateTemplate = join(starter, 'src/templates/private-draft.template');
  await writeFile(privateTemplate, 'UNDECLARED_TEMPLATE_MUST_NOT_OPEN'); forbidden.add(privateTemplate);
  await buildPublishablePackages({ root, packageName: 'start-agentic' });
  assert.equal(await readFile(join(starter, 'dist/templates/product/.env.example'), 'utf8'), 'PUBLIC_EXAMPLE=1\n');
  assert.equal(await readFile(join(starter, 'dist/templates/lean/.env.example'), 'utf8'), 'PUBLIC_EXAMPLE=3\n');
  assert.equal(fs.existsSync(join(starter, 'dist/templates/private-draft.template')), false); checks++;
  await verifyPublishablePackageProvenance(root, starter); checks++;
  const all = createPublishablePackageProgram(root, undefined);
  assert.ok(!all.getRootFileNames().includes(privateFile));
  assert.equal(ts.getPreEmitDiagnostics(all).filter(row => row.category === ts.DiagnosticCategory.Error).length, 0); checks++;
  assert.equal(privateOpens, 0); assert.equal(sourceWalks, 0);
  console.log(JSON.stringify({ outcome: 'pass', checks, privateCanaryOpens: privateOpens, sourceDirectoryWalks: sourceWalks,
    syntheticOnly: true, emittedModulesEvaluated: false, realProtectedBodiesRead: false, maintainedBuildRun: false }));
} finally {
  Object.assign(fs, original); Object.assign(fs.promises, originalAsync); syncBuiltinESMExports();
  await rm(root, { recursive: true, force: true });
}

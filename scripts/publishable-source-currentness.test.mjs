// Owned synthetic repository only: no real package Source, emitted evaluation,
// package manager, application, provider, or private input is selected.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildPublishablePackages, DirectoryReplacementCustodyError } from './build-publishable-packages.mjs';
import { createPublishableSourceInputs } from './publishable-source-inputs.mjs';
import { publishablePackageNames } from './publishable-packages.mjs';
import { publishablePackageBuildInputs } from './publishable-package-provenance.mjs';
import { updateSchemaValidatorProtocol } from './schema-validator-protocol.mjs';

const sourceRoot = resolve('.');
const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-publish-currentness-')));
const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', root, ...args], { stdio: 'pipe' });
const hash = body => createHash('sha256').update(body).digest('hex');
const declarationPath = join(root, 'publish-source-inputs.json');
const declare = rows => writeFile(declarationPath, JSON.stringify({ schema: 'archimancy.publishSourceInputs/v1', generated: rows }));
const passed = [];
try {
  for (const path of publishablePackageBuildInputs.filter(path => path !== 'bun.lock')) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(sourceRoot, path), join(root, path));
  }
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(join(sourceRoot, 'node_modules/typescript'), join(root, 'node_modules/typescript'), 'junction');
  await writeFile(join(root, 'bun.lock'), 'synthetic-currentness-lock\n');
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [], skipLibCheck: true,
  } }));
  await writeFile(join(root, 'tsconfig.publish.json'), JSON.stringify({ extends: './tsconfig.json', include: ['packages/*/src/**/*.ts'] }));
  for (const name of publishablePackageNames) {
    const packageRoot = join(root, 'packages', name);
    await mkdir(join(packageRoot, 'src'), { recursive: true });
    await mkdir(join(packageRoot, 'dist'), { recursive: true });
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@archimancy/' + name, version: '0.1.0', type: 'module' }));
    await writeFile(join(packageRoot, 'src/index.ts'), 'export const neutral = true;\n');
    await writeFile(join(packageRoot, 'dist/previous.txt'), 'old ' + name);
  }
  for (const name of ['node-build-runner.mjs', 'node-deploy-runner.mjs', 'application-environment-file.mjs', 'node-typescript-loader.mjs', 'node-register-typescript.mjs']) {
    await writeFile(join(root, 'packages/cli/src', name), '// Neutral asset. Never evaluated.\n');
  }
  for (const name of ['product', 'research']) {
    await mkdir(join(root, 'packages/start-agentic/src/templates', name), { recursive: true });
    await writeFile(join(root, 'packages/start-agentic/src/templates', name, '.env.example'), 'PUBLIC_EXAMPLE=1\n');
  }
  await writeFile(join(root, 'packages/sdk/src/schema-runtime.ts'), 'export const jsonSchemaCallableValidationProtocol = "archimancy.jsonSchemaCallable/v4+sha256:' + '0'.repeat(64) + '" as const;\n');
  await writeFile(join(root, 'packages/archimancy/src/application-query-runtime.ts'), 'export const neutralQuery = true;\n');
  await updateSchemaValidatorProtocol(root); // Only the owned synthetic marker.
  const asset = join(root, 'packages/vite/src/neutral.txt');
  await writeFile(asset, 'tracked asset\n');
  const producer = join(root, 'scripts/generate-neutral.mjs');
  await writeFile(producer, '// Neutral producer identity, never executed.\n');
  git('init', '--quiet');
  git('add', '--', 'scripts', 'packages', 'bun.lock', 'tsconfig.json', 'tsconfig.publish.json', 'publish-source-inputs.json');
  git('add', '--force', '--', 'packages/start-agentic/src/templates/product/.env.example', 'packages/start-agentic/src/templates/research/.env.example');
  const known = join(root, 'packages/vite/src/index.ts');
  const original = await readFile(known);
  const optional = join(root, 'packages/vite/src/optional-absent.ts');
  let input = createPublishableSourceInputs(root);
  assert.equal(input.fileExists(optional), false);
  assert.equal(input.readFile(optional), undefined);
  input.assertCurrent(); passed.push('unknown optional lookup remains absent');

  input.bytes(known); await rm(known);
  for (const read of [() => input.assertCurrent(), () => input.fileExists(known), () => input.readFile(known)]) assert.throws(read, /check=missing/u);
  passed.push('observed tracked deletion refuses across currentness/existence/read');
  await mkdir(known);
  for (const read of [() => input.assertCurrent(), () => input.fileExists(known), () => input.bytes(known)]) assert.throws(read, /check=file/u);
  passed.push('observed tracked file-to-directory replacement refuses');
  await rm(known, { recursive: true }); await writeFile(known, original);

  await rm(asset);
  input = createPublishableSourceInputs(root);
  assert.throws(() => input.bytes(asset), /check=missing/u);
  const oldDist = await readFile(join(root, 'packages/vite/dist/previous.txt'));
  await assert.rejects(buildPublishablePackages({ root, packageName: 'vite' }), /check=missing/u);
  assert.deepEqual(await readFile(join(root, 'packages/vite/dist/previous.txt')), oldDist);
  assert.equal(existsSync(join(root, '.package-build')), false);
  passed.push('never-observed tracked asset loss refuses before any emit/scratch');
  await writeFile(asset, 'tracked asset\n');

  const generatedPath = join(root, 'packages/vite/src/generated.ts');
  const generatedBody = Buffer.from('export const generated = true;\n');
  const row = { path: 'packages/vite/src/generated.ts', bytes: generatedBody.length, sha256: hash(generatedBody),
    producer: { path: 'scripts/generate-neutral.mjs', sha256: hash(await readFile(producer)) } };
  await declare([row]);
  input = createPublishableSourceInputs(root);
  for (const read of [() => input.bytes(generatedPath), () => input.fileExists(generatedPath)]) assert.throws(read, /check=missing/u);
  passed.push('never-observed declared-generated loss refuses');
  await writeFile(generatedPath, generatedBody);
  input = createPublishableSourceInputs(root); input.bytes(generatedPath); await rm(generatedPath);
  assert.throws(() => input.assertCurrent(), /check=missing/u);
  await mkdir(generatedPath);
  assert.throws(() => input.assertCurrent(), /check=file/u);
  assert.throws(() => input.fileExists(generatedPath), /check=file/u);
  passed.push('observed generated deletion and directory replacement refuse');
  await rm(generatedPath, { recursive: true }); await declare([]);

  const retained = join(root, '.package-build/selected/retained-neutral/previous-dist/custody.txt');
  await mkdir(dirname(retained), { recursive: true }); await writeFile(retained, 'selected recovery must survive');
  await buildPublishablePackages({ root });
  assert.equal(await readFile(retained, 'utf8'), 'selected recovery must survive');
  assert.deepEqual(await readdir(join(root, '.package-build/cohort')), []);
  for (const name of publishablePackageNames) assert.ok(existsSync(join(root, 'packages', name, 'dist/index.js')));
  passed.push('successful tiny cohort preserves selected recovery and removes only own scratch');

  const first = publishablePackageNames[0];
  await writeFile(join(root, 'packages', first, 'dist/custody-before.txt'), 'cohort previous output');
  let failedBackup;
  await assert.rejects(buildPublishablePackages({ root, fileOperations: { rm: async path => {
    failedBackup = path; throw new Error('NEUTRAL_BACKUP_RETIREMENT_FAILURE');
  } } }), cause => cause instanceof DirectoryReplacementCustodyError && /could not safely retire/u.test(cause.message));
  assert.ok(failedBackup && failedBackup.startsWith(join(root, '.package-build/cohort/') ));
  assert.equal(await readFile(join(failedBackup, 'custody-before.txt'), 'utf8'), 'cohort previous output');
  assert.equal(await readFile(retained, 'utf8'), 'selected recovery must survive');
  assert.ok(existsSync(join(root, 'packages', first, 'dist/index.js')));
  assert.equal((await readdir(join(root, '.package-build/cohort'))).length, 1);
  passed.push('uncertain cohort backup retirement retains own recovery and selected recovery');
  console.log(JSON.stringify({ outcome: 'pass', checks: passed.length, passed, syntheticPackages: publishablePackageNames.length,
    emittedModulesEvaluated: false, actualPackageSourceRead: false, realMaintainedBuildRun: false }));
} finally { await rm(root, { recursive: true, force: true }); }

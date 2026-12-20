// Owned synthetic repository only: no real package Source, emitted evaluation,
// package manager, application, provider, or private input is selected.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildPublishablePackages } from './build-publishable-packages.mjs';
import { defaultPackageBuildCacheDirectory } from './publishable-package-build-cache.mjs';
import { publishablePackageBuildInputs, verifyPublishablePackageProvenance } from './publishable-package-provenance.mjs';
import { publishablePackageNames } from './publishable-packages.mjs';
import { updateSchemaValidatorProtocol } from './schema-validator-protocol.mjs';

const sourceRoot = resolve('.');
const base = await realpath(await mkdtemp(join(tmpdir(), 'neutral-publish-build-cache-')));
const cacheDirectory = join(base, 'cache');
const passed = [];

async function checkout(name) {
  const root = join(base, name);
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-C', root, ...args], { stdio: 'pipe' });
  for (const path of publishablePackageBuildInputs.filter(path => path !== 'bun.lock')) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(sourceRoot, path), join(root, path));
  }
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(join(sourceRoot, 'node_modules/typescript'), join(root, 'node_modules/typescript'), 'junction');
  await writeFile(join(root, 'bun.lock'), 'synthetic-build-cache-lock\n');
  await writeFile(join(root, 'publish-source-inputs.json'), JSON.stringify({ schema: 'archimancy.publishSourceInputs/v1', generated: [] }));
  await writeFile(join(root, 'tsconfig.json'), JSON.stringify({ compilerOptions: {
    target: 'ES2022', module: 'ESNext', moduleResolution: 'bundler', strict: true, types: [], skipLibCheck: true,
  } }));
  await writeFile(join(root, 'tsconfig.publish.json'), JSON.stringify({ extends: './tsconfig.json', include: ['packages/*/src/**/*.ts'] }));
  for (const name of publishablePackageNames) {
    const packageRoot = join(root, 'packages', name);
    await mkdir(join(packageRoot, 'src'), { recursive: true });
    await writeFile(join(packageRoot, 'package.json'), JSON.stringify({ name: '@archimancy/' + name, version: '0.1.0', type: 'module' }));
    await writeFile(join(packageRoot, 'src/index.ts'), 'export const neutral = true;\n');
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
  await updateSchemaValidatorProtocol(root);
  git('init', '--quiet');
  git('add', '--', 'scripts', 'packages', 'bun.lock', 'tsconfig.json', 'tsconfig.publish.json', 'publish-source-inputs.json');
  git('add', '--force', '--', 'packages/start-agentic/src/templates/product/.env.example', 'packages/start-agentic/src/templates/research/.env.example');
  return root;
}

async function build(root) {
  const logged = [], log = console.log;
  console.log = (...args) => { logged.push(args.join(' ')); };
  try { await buildPublishablePackages({ root, cacheDirectory }); } finally { console.log = log; }
  return logged.some(line => line.startsWith('Reused the verified package build'));
}

async function allVerify(root) {
  for (const name of publishablePackageNames) await verifyPublishablePackageProvenance(root, join(root, 'packages', name));
}

try {
  const first = await checkout('first');
  assert.equal(await build(first), false);
  await allVerify(first);
  passed.push('a cold build emits and records an entry');

  const second = await checkout('second');
  assert.equal(await build(second), true);
  await allVerify(second);
  const firstCore = await readFile(join(first, 'packages/core/dist/index.js'), 'utf8');
  assert.equal(await readFile(join(second, 'packages/core/dist/index.js'), 'utf8'), firstCore);
  passed.push('another checkout with the same inputs publishes the verified entry');

  await writeFile(join(second, 'packages/core/src/index.ts'), 'export const neutral = false;\n');
  assert.equal(await build(second), false);
  await allVerify(second);
  assert.match(await readFile(join(second, 'packages/core/dist/index.js'), 'utf8'), /neutral = false/u);
  passed.push('a changed source builds normally and records its own entry');

  const [entry] = (await readdir(cacheDirectory)).filter(name => !name.startsWith('.')).sort();
  const third = await checkout('third');
  for (const name of (await readdir(cacheDirectory)).filter(item => !item.startsWith('.'))) {
    await writeFile(join(cacheDirectory, name, 'dist', 'core', 'index.js'), 'export const tampered = true;\n');
  }
  assert.equal(await build(third), false);
  await allVerify(third);
  assert.doesNotMatch(await readFile(join(third, 'packages/core/dist/index.js'), 'utf8'), /tampered/u);
  assert.ok(entry);
  passed.push('a cached dist that no longer reproduces its provenance is refused');

  assert.equal(defaultPackageBuildCacheDirectory({ ARCHIMANCY_PACKAGE_BUILD_CACHE: 'off' }), undefined);
  assert.equal(defaultPackageBuildCacheDirectory({ CI: 'true' }), undefined);
  assert.equal(defaultPackageBuildCacheDirectory({ CI: 'true', ARCHIMANCY_PACKAGE_BUILD_CACHE: '/x' }), '/x');
  passed.push('the cache is off in CI and on request');
  console.log(JSON.stringify({ outcome: 'pass', checks: passed.length, passed, syntheticPackages: publishablePackageNames.length,
    emittedModulesEvaluated: false, actualPackageSourceRead: false, realMaintainedBuildRun: false }));
} finally { await rm(base, { recursive: true, force: true }); }

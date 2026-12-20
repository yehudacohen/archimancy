import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { publishablePackageBuildInputs, writePublishablePackageProvenance } from './publishable-package-provenance.mjs';

const execFileAsync = promisify(execFile);
const sourceRoot = resolve('.');
const root = await mkdtemp(join(tmpdir(), 'archimancy-package-provenance-'));
const packageDirectory = join(root, 'packages/billing');

try {
  for (const path of publishablePackageBuildInputs.filter(path => path !== 'bun.lock')) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(sourceRoot, path), join(root, path));
  }
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(
    join(sourceRoot, 'node_modules/typescript'),
    join(root, 'node_modules/typescript'),
    'junction',
  );
  await mkdir(join(root, 'config'), { recursive: true });
  await writeFile(join(root, 'tsconfig.publish.json'), `${JSON.stringify({
    extends: './config/intermediate.json',
    include: ['packages/*/src/**/*.ts'],
  })}\n`);
  await writeFile(join(root, 'config/intermediate.json'), `${JSON.stringify({
    extends: './base.json',
    compilerOptions: { declaration: true },
  })}\n`);
  const baseConfig = join(root, 'config/base.json');
  await writeFile(baseConfig, `${JSON.stringify({
    compilerOptions: { target: 'ES2022', module: 'ESNext' },
  })}\n`);
  await mkdir(join(packageDirectory, 'src'), { recursive: true });
  await mkdir(join(packageDirectory, 'dist'), { recursive: true });
  await writeFile(join(packageDirectory, 'package.json'), `${JSON.stringify({
    name: '@archimancy/billing',
    version: '0.1.0',
  })}\n`);
  await writeFile(join(packageDirectory, 'src/index.ts'), 'export const value = 1;\n');
  await writeFile(join(packageDirectory, 'dist/index.js'), 'export const value = 1;\n');

  await writeFile(join(root, 'bun.lock'), 'neutral-provenance-lock\n');
  await trackFixtureInputs();
  const baseConfigSource = await readFile(baseConfig, 'utf8');
  await writePublishablePackageProvenance(root, packageDirectory);
  const receipt = JSON.parse(await readFile(
    join(packageDirectory, 'dist/.archimancy-build-provenance.json'),
    'utf8',
  ));
  assert.deepEqual(
    receipt.buildInputs
      .map((input) => input.path)
      .filter((path) => path.endsWith('.json')),
    ['config/base.json', 'config/intermediate.json', 'packages/billing/package.json', 'publish-source-inputs.json', 'tsconfig.publish.json'],
  );
  assert.ok(receipt.buildInputs.some(input=>input.path==='scripts/portable-archive-failure-observation.mjs'));
  await runPrepackVerifier();

  await writeFile(baseConfig, `${JSON.stringify({
    compilerOptions: { target: 'ES2021', module: 'ESNext' },
  })}\n`);
  await assert.rejects(
    runPrepackVerifier(),
    (error) => error.stderr.includes('source, build inputs, package manifest, or dist changed'),
  );
  await writeFile(baseConfig, baseConfigSource);
  await runPrepackVerifier();
  const bootstrapWriter = join(root, 'scripts/compiler-checkpoint-bootstrap-publication.mjs');
  const bootstrapSource=await readFile(bootstrapWriter,'utf8');
  await writeFile(bootstrapWriter, bootstrapSource+'\n// neutral transitive writer mutation\n');
  await assert.rejects(runPrepackVerifier(), error => error.stderr.includes('source, build inputs, package manifest, or dist changed'));
  await writeFile(bootstrapWriter,bootstrapSource);await runPrepackVerifier();
  const archiveObserver=join(root,'scripts/portable-archive-failure-observation.mjs');
  const observerSource=await readFile(archiveObserver,'utf8');
  await writeFile(archiveObserver,observerSource+'\n// neutral archive observer mutation\n');
  await assert.rejects(runPrepackVerifier(), error => error.stderr.includes('source, build inputs, package manifest, or dist changed'));
  await writeFile(archiveObserver,observerSource);await runPrepackVerifier();
  console.log('Package provenance: inherited configuration, bootstrap and archive observer changes refuse; exact restoration passes.');
} finally {
  await rm(root, { recursive: true, force: true });
}

async function runPrepackVerifier() {
  return execFileAsync(
    process.execPath,
    [join(root, 'scripts/check-publishable-package-provenance.mjs')],
    { cwd: packageDirectory },
  );
}

async function trackFixtureInputs() {
  await execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '--quiet', root]);
  await execFileAsync('git', ['-C', root, 'add', '--', 'scripts', 'packages', 'bun.lock', 'publish-source-inputs.json', 'tsconfig.publish.json', ...(['config'])]);
}

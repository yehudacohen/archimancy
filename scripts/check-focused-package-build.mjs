import assert from 'node:assert/strict';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { publishablePackageBuildInputs } from './publishable-package-provenance.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import {
  buildPublishablePackages,
  parseBuildArguments,
} from './build-publishable-packages.mjs';

const execFileAsync = promisify(execFile);
const sourceRoot = resolve('.');
// The build refuses any output path that is not already canonical, and the OS temp directory may sit behind a
// symlink (on macOS /var is /private/var), so the fixture root is canonicalized once here.
const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-focused-package-build-')));
const externalRoot = `${root}-external`;
const packageRoot = join(root, 'packages/vite');
let externalBodyOpens = 0;
const originalReadFileSync = fs.readFileSync, originalOpenSync = fs.openSync;
const externalBody = join(externalRoot, 'shared.d.ts');

try {
  await copyBuildScripts();
  await mkdir(join(root, 'node_modules'), { recursive: true });
  await symlink(
    join(sourceRoot, 'node_modules/typescript'),
    join(root, 'node_modules/typescript'),
    'junction',
  );
  await mkdir(join(root, 'node_modules/@fixture/dependency'), { recursive: true });
  await writeFile(
    join(root, 'node_modules/@fixture/dependency/package.json'),
    `${JSON.stringify({
      name: '@fixture/dependency',
      version: '1.0.0',
      type: 'module',
      types: './index.d.ts',
    })}\n`,
  );
  await writeFile(
    join(root, 'node_modules/@fixture/dependency/index.d.ts'),
    'export declare const installedValue: number;\n',
  );
  await writeFile(join(root, 'bun.lock'), 'fixture-lock\n');
  await writeFile(join(root, 'tsconfig.json'), `${JSON.stringify({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      strict: true,
      baseUrl: '.',
      paths: {
        '@archimancy/compiler': ['packages/compiler/src/index.ts'],
        '#shared': ['shared.ts'],
      },
    },
  })}\n`);
  const publishConfiguration = `${JSON.stringify({
    extends: './tsconfig.json',
    include: ['packages/*/src/**/*.ts'],
    exclude: ['node_modules', 'dist'],
  })}\n`;
  await writeFile(join(root, 'tsconfig.publish.json'), publishConfiguration);

  await mkdir(join(packageRoot, 'src'), { recursive: true });
  await mkdir(join(packageRoot, 'dist'), { recursive: true });
  await mkdir(join(root, 'packages/compiler/src'), { recursive: true });
  await mkdir(join(root, 'packages/core/dist'), { recursive: true });
  await writeFile(join(packageRoot, 'package.json'), `${JSON.stringify({
    name: '@archimancy/vite',
    version: '0.1.0',
    type: 'module',
    files: ['dist'],
    scripts: {
      prepack: 'node ../../scripts/check-publishable-package-provenance.mjs',
    },
    dependencies: {
      '@fixture/dependency': '1.0.0',
    },
    exports: {
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.js',
      },
    },
  })}\n`);
  await writeFile(
    join(packageRoot, 'src/index.ts'),
    "import { installedValue } from '@fixture/dependency';\nimport { compilerValue } from '@archimancy/compiler';\nimport { sharedValue } from '#shared';\nexport const viteValue = installedValue + compilerValue + sharedValue;\n",
  );
  await writeFile(
    join(root, 'packages/compiler/src/index.ts'),
    'export const compilerValue = 1;\n',
  );
  await writeFile(join(root, 'shared.ts'), 'export const sharedValue = 1;\n');
  await writeFile(join(packageRoot, 'dist/previous.txt'), 'preserved on failure\n');
  await writeFile(join(root, 'packages/core/dist/sentinel.txt'), 'unrelated\n');

  await trackFixtureInputs();

  assert.deepEqual(parseBuildArguments(['--package', 'vite']), { packageName: 'vite' });
  assert.throws(() => parseBuildArguments(['--package']), /Usage/u);

  const beforeInvalid = await directoryDigest(join(packageRoot, 'dist'));
  await assert.rejects(
    buildPublishablePackages({ root, packageName: 'not-a-package' }),
    /Unknown publishable package/u,
  );
  assert.equal(await directoryDigest(join(packageRoot, 'dist')), beforeInvalid);
  assert.equal(await pathExists(join(root, '.package-build')), false);

  const preexistingStage = join(root, '.package-build/selected/vite');
  await mkdir(preexistingStage, { recursive: true });
  await writeFile(join(preexistingStage, 'custody.txt'), 'preexisting custody\n');

  await writeFile(join(root, 'tsconfig.publish.json'), '{ invalid configuration\n');
  await assert.rejects(
    buildPublishablePackages({ root, packageName: 'vite' }),
    /Cannot read the publish compiler configuration/u,
  );
  assert.deepEqual(await selectedScratchDirectories(), ['vite']);
  assert.equal(
    await readFile(join(preexistingStage, 'custody.txt'), 'utf8'),
    'preexisting custody\n',
  );
  await writeFile(join(root, 'tsconfig.publish.json'), publishConfiguration);

  await buildPublishablePackages({ root, packageName: 'vite' });
  assert.equal(await readFile(join(root, 'packages/core/dist/sentinel.txt'), 'utf8'), 'unrelated\n');
  assert.equal(await pathExists(join(packageRoot, 'dist/previous.txt')), false);
  assert.equal(await pathExists(join(packageRoot, 'dist/index.js')), true);
  assert.equal(await pathExists(join(packageRoot, 'dist/index.d.ts')), true);
  assert.match(
    await readFile(join(packageRoot, 'dist/index.js'), 'utf8'),
    /from '@archimancy\/compiler'/u,
  );
  assert.equal(
    await readFile(join(preexistingStage, 'custody.txt'), 'utf8'),
    'preexisting custody\n',
  );
  assert.deepEqual(await selectedScratchDirectories(), ['vite']);

  const provenance = JSON.parse(await readFile(
    join(packageRoot, 'dist/.archimancy-build-provenance.json'),
    'utf8',
  ));
  assert.deepEqual(
    provenance.sourceClosure.files.map(({ path }) => path),
    ['packages/compiler/src/index.ts', 'shared.ts'],
  );
  await runPrepackVerifier();

  await writeFile(join(root, 'shared.ts'), 'export const sharedValue = 2;\n');
  await assert.rejects(
    runPrepackVerifier(),
    (error) => error.stderr.includes('source, build inputs, package manifest, or dist changed'),
  );
  await writeFile(join(root, 'shared.ts'), 'export const sharedValue = 1;\n');
  await runPrepackVerifier();

  await writeFile(
    join(root, 'packages/compiler/src/index.ts'),
    'export const compilerValue = 2;\n',
  );
  await assert.rejects(
    runPrepackVerifier(),
    (error) => error.stderr.includes('source, build inputs, package manifest, or dist changed'),
  );
  await writeFile(
    join(root, 'packages/compiler/src/index.ts'),
    'export const compilerValue = 1;\n',
  );
  await runPrepackVerifier();

  const firstArchive = await packInto(join(root, 'packs/first'));
  const secondArchive = await packInto(join(root, 'packs/second'));
  assert.equal(await fileDigest(firstArchive), await fileDigest(secondArchive));

  const beforeDiagnostic = await directoryDigest(join(packageRoot, 'dist'));
  await writeFile(
    join(packageRoot, 'src/index.ts'),
    "import { installedValue } from '@fixture/dependency';\nimport { compilerValue } from '@archimancy/compiler';\nimport { sharedValue } from '#shared';\nexport const viteValue: string = installedValue + compilerValue + sharedValue;\n",
  );
  await assert.rejects(
    buildPublishablePackages({ root, packageName: 'vite' }),
    /Cannot build publishable package vite/u,
  );
  assert.equal(await directoryDigest(join(packageRoot, 'dist')), beforeDiagnostic);
  assert.equal(await readFile(join(root, 'packages/core/dist/sentinel.txt'), 'utf8'), 'unrelated\n');
  assert.equal(
    await readFile(join(preexistingStage, 'custody.txt'), 'utf8'),
    'preexisting custody\n',
  );
  assert.deepEqual(await selectedScratchDirectories(), ['vite']);

  await writeFile(
    join(packageRoot, 'src/index.ts'),
    "import { installedValue } from '@fixture/dependency';\nimport { compilerValue } from '@archimancy/compiler';\nimport { sharedValue } from '#shared';\nexport const viteValue = installedValue + compilerValue + sharedValue;\n",
  );
  let rejectedBackup;
  await assert.rejects(
    buildPublishablePackages({
      root,
      packageName: 'vite',
      fileOperations: {
        async rm(path, options) {
          if (path.endsWith('/previous-dist')) {
            rejectedBackup = path;
            throw new Error('fixture backup cleanup rejected');
          }
          return rm(path, options);
        },
      },
    }),
    /could not safely retire its previous output/u,
  );
  assert.equal(await pathExists(join(packageRoot, 'dist/index.js')), true);
  assert.equal(typeof rejectedBackup, 'string');
  assert.equal(await pathExists(join(rejectedBackup, 'index.js')), true);
  assert.equal(
    await readFile(join(preexistingStage, 'custody.txt'), 'utf8'),
    'preexisting custody\n',
  );
  assert.equal((await selectedScratchDirectories()).length, 2);

  let renameAttempt = 0;
  let rejectedRestoreBackup;
  let rejectedRestoreStaged;
  await assert.rejects(
    buildPublishablePackages({
      root,
      packageName: 'vite',
      fileOperations: {
        async rename(from, to) {
          renameAttempt += 1;
          if (renameAttempt === 2) {
            rejectedRestoreStaged = from;
            throw new Error('fixture publication rename rejected');
          }
          if (renameAttempt === 3) {
            rejectedRestoreBackup = from;
            throw new Error('fixture restoration rename rejected');
          }
          return rename(from, to);
        },
      },
    }),
    /recovery custody remains/u,
  );
  assert.equal(typeof rejectedRestoreBackup, 'string');
  assert.equal(typeof rejectedRestoreStaged, 'string');
  assert.equal(await pathExists(join(rejectedRestoreBackup, 'index.js')), true);
  assert.equal(await pathExists(join(rejectedRestoreStaged, 'index.js')), true);
  // A failed rollback retains the emit tree, exposing writes that a
  // successful build would discard before we could inspect them.
  const retainedEmit = join(dirname(rejectedRestoreStaged), 'emit');
  assert.deepEqual((await readdir(retainedEmit, { recursive: true })).sort(), [
    'packages',
    'packages/vite',
    'packages/vite/src',
    'packages/vite/src/index.d.ts',
    'packages/vite/src/index.js',
  ]);
  assert.equal((await selectedScratchDirectories()).length, 3);

  // Restore only the disposable fixture's working dist so the subsequent
  // pre-write external-source rejection can prove byte preservation. The
  // retained backup and staged trees remain present for the custody assertion.
  await cp(rejectedRestoreBackup, join(packageRoot, 'dist'), { recursive: true });

  await mkdir(externalRoot, { recursive: true });
  await writeFile(
    join(externalRoot, 'shared.d.ts'),
    'export declare const externalValue: 1;\n',
  );
  const externalSpecifier = relative(
    join(packageRoot, 'src'),
    join(externalRoot, 'shared.js'),
  ).replaceAll('\\', '/');
  fs.readFileSync = (path, ...args) => { if (path === externalBody) { externalBodyOpens++; throw Error('NEUTRAL_EXTERNAL_BODY_OPEN'); } return originalReadFileSync(path, ...args); };
  fs.openSync = (path, ...args) => { if (path === externalBody) { externalBodyOpens++; throw Error('NEUTRAL_EXTERNAL_BODY_OPEN'); } return originalOpenSync(path, ...args); };
  syncBuiltinESMExports();
  const beforeExternalSource = await directoryDigest(join(packageRoot, 'dist'));
  const scratchBeforeExternalSource = await selectedScratchDirectories();
  await writeFile(
    join(packageRoot, 'src/index.ts'),
    `import { externalValue } from ${JSON.stringify(externalSpecifier)};\nexport const viteValue = externalValue;\n`,
  );
  await assert.rejects(
    buildPublishablePackages({ root, packageName: 'vite' }),
    /(?:PUBLISHABLE_SOURCE_INPUT_INVALID check=outside|error TS2307: Cannot find module)/u,
  );
  assert.equal(
    await directoryDigest(join(packageRoot, 'dist')),
    beforeExternalSource,
  );
  assert.deepEqual(
    await selectedScratchDirectories(),
    scratchBeforeExternalSource,
  );

  for (const literal of [1, 2]) {
    await writeFile(
      join(externalRoot, 'shared.d.ts'),
      `/// <reference no-default-lib="true"/>\n/// <reference lib="es2022"/>\nexport declare const externalValue: ${literal};\n`,
    );
    await assert.rejects(
      buildPublishablePackages({ root, packageName: 'vite' }),
      /(?:PUBLISHABLE_SOURCE_INPUT_INVALID check=outside|error TS2307: Cannot find module)/u,
    );
    assert.equal(
      await directoryDigest(join(packageRoot, 'dist')),
      beforeExternalSource,
    );
    assert.deepEqual(
      await selectedScratchDirectories(),
      scratchBeforeExternalSource,
    );
  }

  assert.equal(externalBodyOpens, 0);
  console.log('Focused package build: atomic selected output, closure provenance, and deterministic pack passed.');
} finally {
  fs.readFileSync = originalReadFileSync; fs.openSync = originalOpenSync; syncBuiltinESMExports();
  await rm(root, { recursive: true, force: true });
  await rm(externalRoot, { recursive: true, force: true });
}

async function copyBuildScripts() {
  for (const path of publishablePackageBuildInputs.filter(path => path !== 'bun.lock')) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await cp(join(sourceRoot, path), join(root, path));
  }
}

async function runPrepackVerifier() {
  return execFileAsync(
    process.execPath,
    [join(root, 'scripts/check-publishable-package-provenance.mjs')],
    { cwd: packageRoot },
  );
}

async function packInto(directory) {
  await mkdir(directory, { recursive: true });
  const bun = process.env.BUN_EXECUTABLE ?? 'bun';
  const { stdout: version } = await execFileAsync(bun, ['--no-env-file', '--version']);
  assert.equal(version.trim(), '1.3.13');
  await execFileAsync(bun, ['--no-env-file', 'pm', 'pack', '--destination', directory], { cwd: packageRoot, maxBuffer: 10 * 1024 * 1024 });
  const names = (await readdir(directory)).filter(name => name.endsWith('.tgz'));
  assert.equal(names.length, 1);
  return join(directory, names[0]);
}

async function directoryDigest(directory) {
  const records = [];
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) records.push([
        path.slice(directory.length + 1),
        await fileDigest(path),
      ]);
    }
  }
  records.sort(([left], [right]) => left.localeCompare(right));
  return createHash('sha256').update(JSON.stringify(records)).digest('hex');
}

async function fileDigest(path) {
  return createHash('sha256').update(await readFile(path)).digest('hex');
}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch (cause) {
    if (cause?.code === 'ENOENT') return false;
    throw cause;
  }
}

async function selectedScratchDirectories() {
  return (await readdir(join(root, '.package-build/selected'))).sort();
}

async function trackFixtureInputs() {
  await execFileAsync('git', ['-c', 'core.hooksPath=/dev/null', 'init', '--quiet', root]);
  await execFileAsync('git', ['-C', root, 'add', '--', 'scripts', 'packages', 'bun.lock', 'publish-source-inputs.json', 'tsconfig.publish.json', ...(['tsconfig.json', 'shared.ts'])]);
}

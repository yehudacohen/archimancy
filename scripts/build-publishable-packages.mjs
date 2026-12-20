import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import {
  assertNoCompilerErrors,
  createPublishablePackageProgram,
  publishablePackageSourceClosure,
  publishablePackageProgramInputs,
} from './publishable-package-compiler.mjs';
import { writePublishablePackageProvenance } from './publishable-package-provenance.mjs';
import { defaultPackageBuildCacheDirectory, packageBuildCacheKey, packageBuildExtraInputs, restorePackageBuild, storePackageBuild } from './publishable-package-build-cache.mjs';
import { publishablePackageNames } from './publishable-packages.mjs';
import { createPublishableSourceInputs } from './publishable-source-inputs.mjs';
import { assertSchemaValidatorProtocol } from './schema-validator-protocol.mjs';
import {PublicPackageOutputError,copyNewPublicPackageFile,copyNewPublicPackageTree} from './publishable-package-modes.mjs';


export async function buildPublishablePackages(options = {}) {
  const root = resolve(options.root ?? process.cwd());
  const selectedPackage = options.packageName;
  if (selectedPackage !== undefined && !publishablePackageNames.includes(selectedPackage)) {
    throw new Error(`Unknown publishable package ${JSON.stringify(selectedPackage)}.`);
  }
  if (selectedPackage === undefined) {
    await buildAllPublishablePackages(root, options);
    return;
  }
  await buildSelectedPublishablePackage(root, selectedPackage, options);
}

async function buildAllPublishablePackages(root, options) {
  const sourceInputs = createPublishableSourceInputs(root);
  await assertSchemaValidatorProtocol(root, sourceInputs);
  const parent = join(root, '.package-build', 'cohort');
  const buildRoot = join(parent, randomUUID()), emitRoot = join(buildRoot, 'emit');
  // Only the command line selects the shared cache by default; library callers pass `cacheDirectory`.
  const cacheDirectory = options.cacheDirectory || undefined;
  const cached = cacheDirectory && await packageBuildCacheKey(root, publishablePackageNames, sourceInputs);
  const cacheKey = cached?.key;
  if (cached && await publishCachedPackages(root, parent, buildRoot, cacheDirectory, cached, sourceInputs, options)) return;
  const program = createPublishablePackageProgram(root, undefined, { outDir: emitRoot, sourceInputs });
  assertNoCompilerErrors(ts.getPreEmitDiagnostics(program), 'Cannot build publishable packages');
  for (const name of publishablePackageNames) {
    for (const path of sourceInputs.filesUnder(join(root, 'packages', name, 'src'))) sourceInputs.bytes(path);
  }
  sourceInputs.assertCurrent();
  // Never delete the common .package-build parent: another completed build
  // may retain an uncertain staged output or backup under selected/.
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await mkdir(buildRoot, { mode: 0o700 });
  let cleanupBuildRoot = true;
  try {
    await mkdir(emitRoot, { mode: 0o700 });
    const emitted = program.emit();
    assertNoCompilerErrors(emitted.diagnostics, 'Cannot emit publishable packages');
    if (emitted.emitSkipped) throw new Error('Cannot emit publishable packages: TypeScript skipped output.');
    sourceInputs.assertCurrent();
    const stagedRoot = join(buildRoot, 'staged'), previousRoot = join(buildRoot, 'previous');
    await mkdir(stagedRoot, { mode: 0o700 }); await mkdir(previousRoot, { mode: 0o700 });
    const destinations = new Map();
    for (const name of publishablePackageNames) {
      const dist = join(stagedRoot, name); destinations.set(name, dist);
      await copyNewPublicPackageTree(name, join(emitRoot, 'packages', name, 'src'), dist);
    }
    await copySpecialPackageAssets(root, destinations, sourceInputs);
    // One memo: the configuration and shared inputs are read once, and currentness is asserted before publication.
    const provenanceMemo = new Map();
    for (const name of publishablePackageNames) {
      await writePublishablePackageProvenance(root, join(root, 'packages', name), {
        createNew: true, distDirectory: destinations.get(name), sourceInputs, memo: provenanceMemo,
      });
    }
    // Publication is atomic per package, not a global cohort transaction. Currentness is asserted before and
    // after the loop (each assertion re-reads every observed input, about 0.6 s on the full cohort); a change
    // during publication still fails the build.
    sourceInputs.assertCurrent();
    for (const name of publishablePackageNames) {
      await replaceDirectoryAtomically(join(root, 'packages', name, 'dist'), destinations.get(name),
        join(previousRoot, name), options.fileOperations);
    }
    sourceInputs.assertCurrent();
    if (cacheKey) {
      await storePackageBuild({ directory: cacheDirectory, key: cacheKey, root, packageNames: publishablePackageNames,
        extraInputs: packageBuildExtraInputs(root, program), sourceInputs });
    }
  } catch (cause) {
    if (cause instanceof DirectoryReplacementCustodyError || cause instanceof PublicPackageOutputError) cleanupBuildRoot = false;
    throw cause;
  } finally {
    if (cleanupBuildRoot) await rm(buildRoot, { recursive: true, force: true });
  }
}

// A verified cache entry replaces the program, diagnostics and emit; publication is unchanged.
async function publishCachedPackages(root, parent, buildRoot, cacheDirectory, cached, sourceInputs, options) {
  await mkdir(parent, { recursive: true, mode: 0o700 });
  await mkdir(buildRoot, { mode: 0o700 });
  let cleanupBuildRoot = true;
  try {
    const stagedRoot = join(buildRoot, 'staged'), previousRoot = join(buildRoot, 'previous');
    await mkdir(stagedRoot, { mode: 0o700 }); await mkdir(previousRoot, { mode: 0o700 });
    if (!await restorePackageBuild({ directory: cacheDirectory, key: cached.key, expected: cached.packages, root,
      packageNames: publishablePackageNames, sourceInputs, stagedRoot })) return false;
    sourceInputs.assertCurrent();
    for (const name of publishablePackageNames) {
      await replaceDirectoryAtomically(join(root, 'packages', name, 'dist'), join(stagedRoot, name),
        join(previousRoot, name), options.fileOperations);
    }
    sourceInputs.assertCurrent();
    console.log(`Reused the verified package build for unchanged inputs (${cacheDirectory}; ARCHIMANCY_PACKAGE_BUILD_CACHE=off disables).`);
    return true;
  } catch (cause) {
    if (cause instanceof DirectoryReplacementCustodyError) cleanupBuildRoot = false;
    throw cause;
  } finally {
    if (cleanupBuildRoot) await rm(buildRoot, { recursive: true, force: true });
  }
}

async function buildSelectedPublishablePackage(root, packageName, options) {
  const packageRoot = join(root, 'packages', packageName);
  const buildRoot = join(
    root,
    '.package-build',
    'selected',
    `${packageName}-${randomUUID()}`,
  );
  const emitRoot = join(buildRoot, 'emit');
  const stagedDist = join(buildRoot, 'staged-dist');
  const previousDist = join(buildRoot, 'previous-dist');

  // Configuration parsing and all pre-emit diagnostics happen before the
  // producer creates its uniquely owned scratch directory. A failed build must
  // never delete another invocation's staging area or preserved recovery data.
  const program = createPublishablePackageProgram(root, packageName, {
    outDir: emitRoot,
  });
  assertNoCompilerErrors(
    ts.getPreEmitDiagnostics(program),
    `Cannot build publishable package ${packageName}`,
  );
  const sourceInputs = publishablePackageProgramInputs(program);
  const sourceClosureFiles = publishablePackageSourceClosure(
    root,
    packageName,
    program,
  );

  for (const path of sourceInputs.filesUnder(join(packageRoot, 'src'))) sourceInputs.bytes(path);
  sourceInputs.assertCurrent();
  let cleanupBuildRoot = true;
  try {
    await mkdir(emitRoot, { recursive: true, mode: 0o700 });
    const emitted = program.emit();
    assertNoCompilerErrors(
      emitted.diagnostics,
      `Cannot emit publishable package ${packageName}`,
    );
    if (emitted.emitSkipped) {
      throw new Error(`Cannot emit publishable package ${packageName}: TypeScript skipped output.`);
    }

    await copyNewPublicPackageTree(packageName, join(emitRoot, 'packages', packageName, 'src'), stagedDist);
    sourceInputs.assertCurrent();
    await copySpecialPackageAssets(root, new Map([[packageName, stagedDist]]), sourceInputs);
    await writePublishablePackageProvenance(root, packageRoot, {
      distDirectory: stagedDist,
      sourceClosureFiles, sourceInputs,
      createNew: true,
    });
    sourceInputs.assertCurrent();
    await replaceDirectoryAtomically(
      join(packageRoot, 'dist'),
      stagedDist,
      previousDist,
      options.fileOperations,
    );
  } catch (cause) {
    if (cause instanceof DirectoryReplacementCustodyError || cause instanceof PublicPackageOutputError) {
      cleanupBuildRoot = false;
    }
    throw cause;
  } finally {
    if (cleanupBuildRoot) {
      await rm(buildRoot, { recursive: true, force: true });
    }
  }
}

export async function replaceDirectoryAtomically(
  destination,
  staged,
  backup,
  operations = {},
) {
  const renameDirectory = operations.rename ?? rename;
  const removeDirectory = operations.rm ?? rm;
  const hadDestination = existsSync(destination);
  if (hadDestination) await renameDirectory(destination, backup);
  try {
    await renameDirectory(staged, destination);
  } catch (cause) {
    if (hadDestination && existsSync(backup)) {
      try {
        await renameDirectory(backup, destination);
      } catch (recoveryCause) {
        throw new DirectoryReplacementCustodyError(
          `Could not publish ${destination} or restore its previous output; recovery custody remains at ${backup}.`,
          { cause: new AggregateError([cause, recoveryCause]) },
        );
      }
    }
    throw cause;
  }
  if (hadDestination) {
    try {
      await removeDirectory(backup, { recursive: true, force: true });
    } catch (cause) {
      // A recursive removal can fail after deleting only part of the backup.
      // Do not attempt a lossy rollback and never let outer cleanup erase the
      // surviving recovery evidence. The newly published destination remains
      // usable while the isolated work root retains whatever backup survived.
      throw new DirectoryReplacementCustodyError(
        `Published ${destination}, but could not safely retire its previous output at ${backup}.`,
        { cause },
      );
    }
  }
}

export class DirectoryReplacementCustodyError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = 'DirectoryReplacementCustodyError';
  }
}

async function copySpecialPackageAssets(root, destinations, sourceInputs) {
  const startAgenticDist = destinations.get('start-agentic');
  if (startAgenticDist !== undefined) {
    const source = join(root, 'packages/start-agentic/src/templates');
    const target = join(startAgenticDist, 'templates');
    await mkdir(target, { mode: 0o700 });
    for (const path of sourceInputs.filesUnder(source)) {
      const part = path.slice(source.length + 1);
      sourceInputs.bytes(path);
      await mkdir(dirname(join(target, part)), { recursive: true, mode: 0o700 });
      await copyNewPublicPackageFile('start-agentic', path, join(target, part), 'templates/' + part);
    }
  }

  const cliDist = destinations.get('cli');
  if (cliDist !== undefined) {
    for (const file of [
      'node-build-runner.mjs',
      'node-deploy-runner.mjs',
      'application-environment-file.mjs',
      'node-typescript-loader.mjs',
      'node-register-typescript.mjs',
    ]) {
      sourceInputs.bytes(join(root, 'packages/cli/src', file));
      await copyNewPublicPackageFile('cli',join(root, 'packages/cli/src', file), join(cliDist, file),file);
    }
  }

  const studioDist = destinations.get('studio');
  if (studioDist !== undefined) {
    const source = join(root, 'packages/studio/src/client');
    const target = join(studioDist, 'client');
    await mkdir(target, { mode: 0o700 });
    for (const path of sourceInputs.filesUnder(source)) {
      const part = path.slice(source.length + 1);
      sourceInputs.bytes(path);
      await mkdir(dirname(join(target, part)), { recursive: true, mode: 0o700 });
      await copyNewPublicPackageFile('studio', path, join(target, part), 'client/' + part);
    }
  }
}

export function parseBuildArguments(args) {
  if (args.length === 0) return {};
  if (args.length === 2 && args[0] === '--package' && args[1] !== '') {
    return { packageName: args[1] };
  }
  throw new Error('Usage: node scripts/build-publishable-packages.mjs [--package <publishable-directory-name>]');
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) {
  await buildPublishablePackages({
    root: process.cwd(),
    cacheDirectory: defaultPackageBuildCacheDirectory(),
    ...parseBuildArguments(process.argv.slice(2)),
  });
}

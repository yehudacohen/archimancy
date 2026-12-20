import {writeNewPublicPackageFile} from './publishable-package-modes.mjs';
import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import {
  createPublishablePackageProgram,
  publishablePackageSourceClosure,
  publishablePackageConfiguration,
} from './publishable-package-compiler.mjs';

import { createPublishableSourceInputs, assertPublishableSourceInputsRoot, publishableSourceInputsManifest } from './publishable-source-inputs.mjs';

export const publishablePackageProvenanceFile = '.archimancy-build-provenance.json';

const sharedBuildInputs = Object.freeze([
  'bun.lock',
  'scripts/build-publishable-packages.mjs',
  'scripts/publishable-package-modes.mjs',
  'scripts/schema-validator-protocol.mjs',
  'scripts/check-focused-package-build.mjs',
  'scripts/check-publishable-package-provenance.mjs',
  'scripts/publishable-package-compiler.mjs',
  'scripts/publishable-source-inputs.mjs',
  publishableSourceInputsManifest,
  'scripts/publishable-package-provenance.mjs',
  'scripts/publishable-package-build-cache.mjs',
  'scripts/pack-source-cohort.mjs',
  'scripts/portable-compiler-unit-publication.mjs',
  'scripts/portable-archive-failure-observation.mjs',
  'scripts/mixed-portable-member-proof.mjs',
  'scripts/mixed-portable-archive-reader.mjs',
  'scripts/fixed-tar-courier.mjs',
  'scripts/child-journal.mjs',
  'scripts/compiler-checkpoint-bootstrap-publication.mjs',
  'scripts/publishable-packages.mjs',
]);

export const publishablePackageBuildInputs = sharedBuildInputs;

export async function writePublishablePackageProvenance(root, packageDirectory, options = {}) {
  const provenance = await publishablePackageProvenance(root, packageDirectory, options);
  const path = join(options.distDirectory ?? join(packageDirectory, 'dist'), publishablePackageProvenanceFile);
  const bytes = Buffer.from(`${JSON.stringify(provenance, undefined, 2)}\n`);
  if (options.createNew === true) await writeNewPublicPackageFile(path, bytes);
  else await writeFile(path, bytes);
}

export async function verifyPublishablePackageProvenance(root, packageDirectory) {
  await verifiedPublishablePackageSourceClosure(root, packageDirectory);
}

// Recomputes and compares the existing provenance before returning the actual
// TypeScript-derived closure. It never trusts paths from the recorded JSON.
// Full-cohort provenance returns undefined and keeps its existing behavior.
export async function verifiedPublishablePackageSourceClosure(root, packageDirectory) {
  const sourceInputs = createPublishableSourceInputs(root);
  const manifest = JSON.parse(sourceInputs.readFile(join(packageDirectory, 'package.json')));
  const path = join(packageDirectory, 'dist', publishablePackageProvenanceFile);
  let recorded;
  try {
    recorded = JSON.parse(await readFile(path, 'utf8'));
  } catch (cause) {
    throw new Error(
      `${manifest.name}: publish output has no readable build provenance; run bun run build:packages before packing.`,
      { cause },
    );
  }
  // Old provenance predates the guarded input contract. Refuse before deriving
  // a program or reading any package Source, rather than falling back to a walk.
  if (!recorded.buildInputs?.some(row => row.path === publishableSourceInputsManifest)
    || !recorded.buildInputs?.some(row => row.path === 'scripts/publishable-source-inputs.mjs')) {
    throw new Error('PUBLISHABLE_SOURCE_INPUT_INVALID check=provenance-contract-required');
  }
  const packageName = relative(join(root, 'packages'), packageDirectory);
  const sourceClosureFiles = recorded.sourceClosure === undefined
    ? undefined
    : publishablePackageSourceClosure(
      root,
      packageName,
      createPublishablePackageProgram(root, packageName, { sourceInputs }),
    );
  const current = await publishablePackageProvenance(root, packageDirectory, {
    sourceInputs, sourceClosureFiles,
  });
  if (JSON.stringify(recorded) !== JSON.stringify(current)) {
    throw new Error(
      `${manifest.name}: source, build inputs, package manifest, or dist changed after the publish build; run bun run build:packages before packing.`,
    );
  }
  return sourceClosureFiles === undefined ? undefined : Object.freeze([...sourceClosureFiles]);
}

export async function publishablePackageProvenance(root, packageDirectory, options = {}) {
  const sourceInputs = options.sourceInputs ?? createPublishableSourceInputs(root);
  assertPublishableSourceInputsRoot(sourceInputs, root);
  const manifestPath = join(packageDirectory, 'package.json');
  const manifest = JSON.parse(sourceInputs.readFile(manifestPath));
  // `memo` (one Map per checkout read) lets a caller computing every package's provenance parse the
  // configuration and hash each shared input once.
  const memo = options.memo;
  if (memo && !memo.has('configuration')) memo.set('configuration', publishablePackageConfiguration(root, sourceInputs).files);
  const compilerConfigurationInputs = memo ? memo.get('configuration') : publishablePackageConfiguration(root, sourceInputs).files;
  const record = (base, path) => {
    if (!memo) return fileRecord(base, path, sourceInputs);
    const id = `${base}\0${path}`;
    if (!memo.has(id)) memo.set(id, fileRecord(base, path, sourceInputs));
    return memo.get(id);
  };
  const buildInputPaths = [
    ...sharedBuildInputs.map((path) => join(root, ...path.split('/'))),
    ...compilerConfigurationInputs,
    manifestPath,
  ];
  const buildInputs = await Promise.all(
    [...new Set(buildInputPaths.map((path) => resolve(path)))]
      .map(async (path) => record(root, path)),
  );
  buildInputs.sort(compareFileRecords);
  const provenance = {
    schemaVersion: 'archimancy.package-build-provenance/v1alpha1',
    package: {
      name: manifest.name,
      version: manifest.version,
    },
    source: await fileSetRecord(join(packageDirectory, 'src'), sourceInputs.filesUnder(join(packageDirectory, 'src')), sourceInputs),
    buildInputs,
    ...(options.withoutDist ? {} : { dist: await treeRecord(
      options.distDirectory ?? join(packageDirectory, 'dist'),
      new Set([publishablePackageProvenanceFile]),
    ) }),
  };
  if (options.sourceClosureFiles !== undefined) {
    provenance.sourceClosure = await fileSetRecord(root, options.sourceClosureFiles, sourceInputs);
  }
  // With a memo the caller reads many packages and asserts currentness once at the end.
  if (!memo) sourceInputs.assertCurrent();
  return provenance;
}

async function fileSetRecord(base, paths, sourceInputs) {
  const files = await Promise.all(
    [...new Set(paths.map((path) => resolve(path)))]
      .map((path) => fileRecord(base, path, sourceInputs)),
  );
  files.sort(compareFileRecords);
  return {
    digest: digest(JSON.stringify(files)),
    files,
  };
}

export async function publishableDistTreeRecord(directory) {
  return treeRecord(directory, new Set([publishablePackageProvenanceFile]));
}

async function treeRecord(directory, excluded = new Set()) {
  const files = [];
  const pending = [directory];
  while (pending.length > 0) {
    const current = pending.pop();
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!entry.isFile()) {
        throw new Error(`Publish provenance rejects non-file package content: ${path}`);
      }
      const relativePath = normalizePath(relative(directory, path));
      if (!excluded.has(relativePath)) files.push(await fileRecord(directory, path));
    }
  }
  files.sort(compareFileRecords);
  return {
    digest: digest(JSON.stringify(files)),
    files,
  };
}

async function fileRecord(base, path, sourceInputs) {
  const content = sourceInputs ? sourceInputs.bytes(path) : await readFile(path);
  if (!content) throw new Error('PUBLISHABLE_SOURCE_INPUT_INVALID check=missing');
  return {
    path: normalizePath(relative(base, path)),
    bytes: content.byteLength,
    sha256: digest(content),
  };
}

function digest(content) {
  return createHash('sha256').update(content).digest('hex');
}

function normalizePath(path) {
  return path.split(sep).join('/');
}

function compareFileRecords(left, right) {
  return left.path < right.path ? -1 : left.path > right.path ? 1 : 0;
}

#!/usr/bin/env node
// Canonical reproducible local cohort packer. It never publishes or edits locks.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { access, mkdir, readFile, readdir, realpath } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishOrderDirectories, publishablePackageNames, publishablePackageArchiveFilename } from './publishable-packages.mjs';
import {assertPublishableDistModes,assertPublishableManifestMode} from './publishable-package-modes.mjs';
import { parseCohortPackArguments } from './cohort-pack-arguments.mjs';

if (await realpath(process.cwd()) !== await realpath(fileURLToPath(new URL('../', import.meta.url)))) throw new Error('Canonical cohort must run from its own maintained repository root.');
const { output, portableCompilerUnit, proofDeadlineMs } = parseCohortPackArguments(process.argv.slice(2));
const outputRoot = resolve(output);
if (!outputRoot.includes('/cohort-pack-')) throw new Error('Output must use a uniquely named cohort-pack-* scratch root.');
try { await access(outputRoot); throw new Error(`Output already exists: ${outputRoot}`); } catch (error) { if (error?.code !== 'ENOENT') throw error; }
const manifest = JSON.parse(await readFile('package.json', 'utf8'));
if (manifest.packageManager !== 'bun@1.3.13') throw new Error('Canonical cohort requires packageManager bun@1.3.13.');
const packageCount = publishablePackageNames.length;
const bun = process.env.BUN_EXECUTABLE;
if (!bun) throw new Error('BUN_EXECUTABLE must point to the pinned Bun executable.');
const version = execFileSync(bun, ['--no-env-file', '--version'], { encoding: 'utf8' }).trim();
if (version !== '1.3.13') throw new Error(`Expected Bun 1.3.13, received ${version}.`);
const expected = new Set();
const archiveCatalog = [];
for (const directory of publishOrderDirectories) {
  await assertPublishableManifestMode(resolve(directory));
  const packageJson = JSON.parse(await readFile(resolve(directory, 'package.json'), 'utf8'));
  const packageName = packageJson.name;
  const filename = publishablePackageArchiveFilename(packageName, packageJson.version);
  expected.add(filename);
  archiveCatalog.push({ directory, filename, packageName, version: packageJson.version });
}
if (expected.size !== packageCount) throw new Error(`Package manifests do not derive ${packageCount} unique archive names.`);
execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
execFileSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
if ((execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' })).trim()) throw new Error('Source tree has untracked files.');
const sourceHead = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const sourceTree = execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim();
await access(dirname(outputRoot));
await mkdir(outputRoot, { recursive: true });
const assertSourceCurrent = () => {
  if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sourceHead
    || execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== sourceTree) throw new Error('Source changed during portable unit publication.');
  execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
  execFileSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
  if (execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim()) throw new Error('Source gained untracked files during portable unit publication.');
};
let portableUnitPublication;
if (portableCompilerUnit) {
  // static-import-exception: loads built package modules or sibling scripts only when this step runs.
  const { publishPortableCompilerUnit,compilerPortablePublicationBundleFailureObservation } = await import('./portable-compiler-unit-publication.mjs');
  // Qualification-only opt-in, NOT a default DEV/eligibility switch. Preliminary
  // archives prove exact Bun package.json bytes; final archives are packed TWICE
  // after the maintained producer writes data and refreshes provenance.
  const preliminary = resolve(outputRoot, 'preliminary-metadata');
  await mkdir(preliminary, { recursive: true });
  for (const row of archiveCatalog) {
    assertSourceCurrent();
    await assertPublishableDistModes(row.directory.slice('packages/'.length),resolve(row.directory,'dist'));
    execFileSync(bun, ['--no-env-file', 'pm', 'pack', '--destination', preliminary], { cwd: resolve(row.directory), stdio: 'ignore' });
  }
  const archives = [];
  for (const row of archiveCatalog) {
    const path = resolve(preliminary, row.filename), bytes = await readFile(path);
    archives.push({ path, packageName: row.packageName, version: row.version, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  }
  try { portableUnitPublication = await publishPortableCompilerUnit({ archives, beforeCommand: assertSourceCurrent, proofDeadlineMs }); }
  catch (cause) {
    try { const bundleFailure=compilerPortablePublicationBundleFailureObservation(cause); if(bundleFailure) console.log(JSON.stringify({protocol:'archimancy.portable-bundle-failure/v1',outcome:'failed',bundleFailure,diagnosticOnly:true,classificationAuthoritative:false})); } catch { /* Diagnostic output cannot replace the failed operation. */ }
    throw cause;
  }
  assertSourceCurrent();
}
const passes = [];
for (const pass of [1, 2]) {
  const destination = resolve(outputRoot, `pass-${pass}`);
  await mkdir(destination, { recursive: true });
  for (const directory of publishOrderDirectories) {
    await assertPublishableDistModes(directory.slice('packages/'.length),resolve(directory,'dist'));
    execFileSync(bun, ['--no-env-file', 'pm', 'pack', '--destination', destination], { cwd: resolve(directory), stdio: 'ignore' });
  }
  const names = (await readdir(destination)).filter((name) => name.endsWith('.tgz')).sort();
  if (names.length !== packageCount || names.some((name) => !expected.has(name))) throw new Error(`Archive inventory does not match the ${packageCount}-package catalog.`);
  passes.push(await Promise.all(names.map(async (name) => { const path = resolve(destination, name); const bytes = await readFile(path); const members = execFileSync('/usr/bin/tar', ['-tvzf', path], { encoding: 'utf8' }); return { name, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), memberSha256: createHash('sha256').update(members).digest('hex') }; })));
}
for (let i = 0; i < passes[0].length; i++) if (JSON.stringify(passes[0][i]) !== JSON.stringify(passes[1][i])) throw new Error(`Archive mismatch at ${passes[0][i].name}.`);
if (execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim() !== sourceHead
  || execFileSync('git', ['rev-parse', 'HEAD^{tree}'], { encoding: 'utf8' }).trim() !== sourceTree) {
  throw new Error('Source identity changed during cohort packing.');
}
execFileSync('git', ['diff', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
execFileSync('git', ['diff', '--cached', '--quiet', 'HEAD', '--'], { stdio: 'ignore' });
if ((execFileSync('git', ['ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' })).trim()) throw new Error('Source tree gained untracked files during packing.');
const lines = passes[0].map(({ name, sha256 }) => `${sha256}  ${name}`).join('\n') + '\n';
console.log(JSON.stringify({ sourceHead, sourceTree, packages: packageCount, toolchain: manifest.packageManager, aggregate: createHash('sha256').update(lines).digest('hex'), portableUnitPublication, archives: passes[0] }, null, 2));

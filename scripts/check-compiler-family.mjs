#!/usr/bin/env node
// Checks a package family before handoff: the compiler archive's portable
// publication must match every package archive it names, byte for byte. An
// installed compiler refuses to open its execution unit when a named
// package's package.json or a listed file differs (compiler-unit-layout or a
// seal refusal at startup). That happens when a family rebuilds a package
// without republishing the compiler over the new archives.
//
// Usage: node scripts/check-compiler-family.mjs <compatible-family.json>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const publicationPath = 'dist/compiler-execution-unit-portable.json';
const sha = bytes => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/**
 * Compares the compiler publication with the package archives. `archives` maps
 * a package name to a reader of its packed files (`read(path)` returns the
 * bytes of `package/<path>`, or undefined when absent). Returns the problems,
 * one per mismatching package, in plain words; an empty list means the family
 * is consistent. Packages outside the family (the external toolchain) are
 * sealed separately at install time and are not checked here.
 */
export function compilerFamilyProblems(archives) {
  const compiler = archives.get('@archimancy/compiler');
  if (!compiler) return ['the family has no @archimancy/compiler archive'];
  const raw = compiler.read(publicationPath);
  if (!raw) return [`the compiler archive has no ${publicationPath}`];
  const publication = JSON.parse(raw.toString('utf8'));
  if (!Array.isArray(publication?.packages)) return ['the compiler publication lists no packages'];
  const problems = [];
  for (const pkg of publication.packages) {
    const archive = archives.get(pkg.name);
    if (!archive) {
      if (pkg.name.startsWith('@archimancy/')) problems.push(`${pkg.name}: named by the compiler publication but not in the family`);
      continue;
    }
    const metadata = archive.read('package.json');
    const manifest = metadata && JSON.parse(metadata.toString('utf8'));
    if (manifest?.version !== pkg.version) {
      problems.push(`${pkg.name}: the archive is version ${manifest?.version}, the compiler publication expects ${pkg.version}`);
      continue;
    }
    if (!pkg.metadata.some(row => row.bytes === metadata.length && row.sha256 === sha(metadata))) {
      problems.push(`${pkg.name}: package.json differs from the one the compiler was published with; republish the compiler over this family`);
      continue;
    }
    const changed = pkg.files.filter(file => {
      const bytes = archive.read(file.path);
      return !bytes || bytes.length !== file.bytes || sha(bytes) !== file.sha256;
    });
    if (changed.length) {
      problems.push(`${pkg.name}: ${changed.length} file(s) differ from the compiler publication (first: ${changed[0].path}); republish the compiler over this family`);
    }
  }
  return problems;
}

/** Reads each archive by extracting it once into a private temporary folder. */
export function checkCompilerFamilyArchives(rows) {
  const root = mkdtempSync(join(tmpdir(), 'compiler-family-'));
  try {
    const archives = new Map();
    rows.forEach((row, index) => {
      const folder = join(root, String(index));
      execFileSync('/bin/mkdir', [folder]);
      execFileSync('/usr/bin/tar', ['-xzf', row.path, '-C', folder]);
      const base = resolve(folder, 'package');
      archives.set(row.packageName, {
        read(path) {
          const file = resolve(base, path);
          if (!file.startsWith(`${base}/`)) return undefined;
          try { return readFileSync(file); } catch { return undefined; }
        },
      });
    });
    return compilerFamilyProblems(archives);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const familyPath = process.argv[2];
  if (!familyPath) {
    console.error('usage: node scripts/check-compiler-family.mjs <compatible-family.json>');
    process.exit(2);
  }
  const family = JSON.parse(readFileSync(familyPath, 'utf8'));
  const problems = checkCompilerFamilyArchives(family.archives);
  if (problems.length) {
    console.error(`The compiler publication does not match this family (${problems.length}):`);
    for (const problem of problems) console.error(`- ${problem}`);
    process.exit(1);
  }
  console.log(`The compiler publication matches all ${family.archives.length} archives.`);
}

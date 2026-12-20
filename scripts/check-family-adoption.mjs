#!/usr/bin/env node
// Checks that a consumer can adopt a package family in one step, from
// whatever it has now. It compares the target family with the consumer's
// current bun.lock, never with a previous family, so no adoption order is
// needed. The family must be consistent (the compiler publication matches every
// archive), and after adoption no supplier package may stay on an archive from
// another family: a mixed family is refused, not adopted.
//
// Usage: node scripts/check-family-adoption.mjs <compatible-family.json> <consumer root> [cohort folder name]
// Prints the adoption plan as JSON (each package's current lock entry, its target
// archive and, with a cohort folder name, its target `file:./` specifier) and
// exits 1 when the family cannot be adopted as a whole.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCompilerFamilyArchives } from './check-compiler-family.mjs';

/** bun.lock is JSON with trailing commas; remove those outside strings. */
export function parseBunLock(text) {
  let out = '', inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inString) {
      out += char;
      if (char === '\\') { out += text[index + 1] ?? ''; index += 1; } else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') { inString = true; out += char; continue; }
    if (char === ',') {
      let next = index + 1;
      while (/\s/u.test(text[next] ?? '')) next += 1;
      if (text[next] === '}' || text[next] === ']') continue;
    }
    out += char;
  }
  return JSON.parse(out);
}

const supplierName = name => name.startsWith('@archimancy/') || name === 'create-archimancy';

/**
 * Pure comparison. `family` rows carry packageName, version, path and the
 * archive's sha512 integrity (`integrity`); `lock` is the parsed bun.lock.
 * Returns { adoptable, problems, packages }.
 */
export function familyAdoptionPlan(family, lock, cohortFolder) {
  const problems = [], packages = [];
  const names = new Set(family.map(row => row.packageName));
  const installed = new Map();
  for (const [key, entry] of Object.entries(lock?.packages ?? {})) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
    const at = entry[0].lastIndexOf('@');
    const name = at > 0 ? entry[0].slice(0, at) : entry[0];
    if (!supplierName(name) && !names.has(name)) continue;
    const integrity = entry.find(value => typeof value === 'string' && value.startsWith('sha512-'));
    const row = { key, resolution: entry[0].slice(at + 1), ...(integrity ? { integrity } : {}) };
    installed.set(name, [...(installed.get(name) ?? []), row]);
  }
  for (const row of family) {
    const current = installed.get(row.packageName) ?? [];
    const status = current.length === 0 ? 'added'
      : current.every(entry => entry.integrity === row.integrity) ? 'unchanged' : 'changed';
    packages.push({ packageName: row.packageName, version: row.version, status, archive: row.path, integrity: row.integrity,
      ...(cohortFolder ? { specifier: `file:./.cohort/${cohortFolder}/${basename(row.path)}` } : {}), current });
  }
  for (const [name, rows] of installed) {
    if (!names.has(name)) problems.push(`${name} is in the consumer's lock (${rows[0].resolution}) but not in the target family; remove it or adopt a family that has it`);
  }
  return { adoptable: problems.length === 0, problems, packages };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [familyPath, consumer, cohortFolder] = process.argv.slice(2);
  if (!familyPath || !consumer) {
    console.error('usage: node scripts/check-family-adoption.mjs <compatible-family.json> <consumer root> [cohort folder name]');
    process.exit(2);
  }
  if (cohortFolder !== undefined && !/^[A-Za-z0-9._-]+$/u.test(cohortFolder)) {
    console.error('The cohort folder name must be a single path segment.');
    process.exit(2);
  }
  const family = JSON.parse(readFileSync(familyPath, 'utf8')).archives.map(row => ({
    ...row, integrity: `sha512-${createHash('sha512').update(readFileSync(row.path)).digest('base64')}`,
  }));
  const consistency = checkCompilerFamilyArchives(family);
  const plan = familyAdoptionPlan(family, parseBunLock(readFileSync(join(consumer, 'bun.lock'), 'utf8')), cohortFolder);
  const problems = [...consistency.map(problem => `family: ${problem}`), ...plan.problems];
  const counts = Object.fromEntries(['unchanged', 'changed', 'added'].map(status => [status, plan.packages.filter(row => row.status === status).length]));
  console.log(JSON.stringify({ family: resolve(familyPath), consumer: resolve(consumer), adoptable: problems.length === 0, problems, counts, packages: plan.packages }, null, 2));
  process.exit(problems.length === 0 ? 0 : 1);
}

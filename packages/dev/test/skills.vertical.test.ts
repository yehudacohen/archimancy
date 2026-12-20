import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { archimancyDevelopmentSkills } from '../src/skills.js';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));
const repositoryRoot = resolve(packageRoot, '../..');
const skillRoot = resolve(packageRoot, 'skills/archimancy-authoring-review');
const coverageChecker = resolve(skillRoot, 'scripts/check-public-surface.mjs');

function coverageProbe(body: string): unknown {
  return JSON.parse(execFileSync('node', ['--input-type=module', '-e', `
    import { readFileSync } from 'node:fs';
    import { checkCoverage, lookupSurface, declarationShapesFromText, digest } from ${JSON.stringify(pathToFileURL(coverageChecker).href)};
    const repo = ${JSON.stringify(repositoryRoot)};
    const map = JSON.parse(readFileSync(${JSON.stringify(resolve(skillRoot, 'references/public-surface-map.json'))}, 'utf8'));
    ${body}
  `], { cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }));
}

// A manifest supplement for a subpath the inventory already lists, with one conditional implementation signature.
const valueDigestSupplement = "map.manifestSupplements = [{ package: '@archimancy/deployment-contract', name: './value-digest', source: 'packages/deployment-contract/src/value-digest.ts', "
  + "symbols: ['digestApplicationDeploymentValue'], declarationDigest: '', sourceDigest: '', conditions: [{ name: 'portable', source: 'packages/deployment-contract/src/serialization.ts', "
  + "symbols: ['digestApplicationDeploymentValue'], digest: '' }] }]";

describe('versioned authoring skill discovery', () => {
  it('keeps the default catalog release aligned with its owning package', async () => {
    const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'));
    expect(archimancyDevelopmentSkills().release).toBe(manifest.version);
    expect(archimancyDevelopmentSkills('0.1.0-custom').release).toBe('0.1.0-custom');
  });

  it('accounts for current public surfaces and routes exact common and excluded symbols', () => {
    expect(coverageProbe(`
      const report = checkCoverage(repo, map);
      const actor = lookupSurface(repo, '@archimancy/archimancy', '.', 'actor', map);
      const runtime = lookupSurface(repo, '@archimancy/archimancy', '.', 'installApplicationActorRuntimeResolver', map);
      const digestHelper = lookupSurface(repo, '@archimancy/deployment-contract', './value-digest', 'digestApplicationDeploymentValue', map);
      console.log(JSON.stringify({ errors: report.errors, accounted: report.counts.symbols === report.counts.coveredSymbols + report.counts.excludedSymbols,
        actor: actor.id, runtime: runtime.disposition, digestHelper: digestHelper.disposition }));
    `)).toEqual({ errors: [], accounted: true, actor: 'actors', runtime: 'excluded', digestHelper: 'excluded' });
  });

  it.each([
    ['package omission', 'map.packages.shift()', 'Unmapped package'],
    ['entrypoint omission', 'map.packages[0].entrypoints.shift()', 'Unmapped entrypoint'],
    ['root symbol omission', "map.rootSymbols.find(g => g.names.includes('actor')).names = map.rootSymbols.find(g => g.names.includes('actor')).names.filter(n => n !== 'actor')", 'Unmapped/stale umbrella symbols'],
    ['explicit root value omission', 'map.rootValues[0].names.shift()', 'Unmapped explicit umbrella value'],
    ['root star omission', 'map.rootStars.shift()', 'Unmapped/stale root star export'],
    ['command omission', 'map.packages.find(p => p.commands.length).commands = []', 'Unmapped/stale commands'],
    ['nested declaration omission', 'map.nestedSources[0].declarations.shift()', 'Unmapped nested declaration'],
    ['nested file omission', 'map.nestedSources.shift()', 'Unmapped/stale nested source files'],
    ['nested signature drift', "map.nestedSources[0].declarations[0].digest = 'changed-signature'", 'Nested signature/member drift'],
    ['conditional export drift', "map.packages[0].exportMapDigest = 'changed-condition'", 'Conditional export/bin map drift'],
    ['symbol inventory drift', "map.packages[0].entrypoints[0].digest = 'changed-export'", 'Symbol inventory drift'],
    ['guide destination drift', "map.topics[0].anchor = 'missing-section'", 'Invalid topic'],
    ['supplement for an inventoried entrypoint', valueDigestSupplement, 'Supplement is now in authoritative inventory'],
    ['portable implementation signature drift', `${valueDigestSupplement}; map.manifestSupplements[0].conditions[0].digest = 'changed-portable-signature'`, 'Conditional implementation signature drift'],
  ])('refuses %s', (_label, edit, expected) => {
    expect(coverageProbe(`${edit}; console.log(JSON.stringify(checkCoverage(repo, map).errors.some(error => error.includes(${JSON.stringify(expected)}))));`)).toBe(true);
  });

  it('does not invent dispositions for an unknown public symbol', () => {
    expect(coverageProbe(`
      let refused = false;
      try { lookupSurface(repo, '@archimancy/archimancy', '.', 'notAnArchimancyConstruct', map); }
      catch { refused = true; }
      console.log(JSON.stringify(refused));
    `)).toBe(true);
  });

  it('fingerprints generic constraints and defaults on interfaces, aliases and classes', () => {
    expect(coverageProbe(`
      const pairs = [
        ['export interface Box<T extends string = string> { value: T }', 'export interface Box<T extends number = number> { value: T }'],
        ['export type Box<T extends string = string> = { value: T }', 'export type Box<T extends number = number> = { value: T }'],
        ['export class Box<T extends string = string> { value!: T }', 'export class Box<T extends number = number> { value!: T }'],
        ["export interface Box<T extends string = 'a'> { value: T }", "export interface Box<T extends string = 'b'> { value: T }"],
        ["export type Box<T extends string = 'a'> = { value: T }", "export type Box<T extends string = 'b'> = { value: T }"],
        ["export class Box<T extends string = 'a'> { value!: T }", "export class Box<T extends string = 'b'> { value!: T }"],
      ];
      console.log(JSON.stringify(pairs.map(([before, after]) => digest(declarationShapesFromText('fixture.ts', before)) !== digest(declarationShapesFromText('fixture.ts', after)))));
    `)).toEqual([true, true, true, true, true, true]);
  });

  it('resolves catalog entrypoints and their local references inside packaged skill assets', async () => {
    const manifest = JSON.parse(await readFile(resolve(packageRoot, 'package.json'), 'utf8'));
    const skillsRoot = resolve(packageRoot, 'skills');
    const entries = archimancyDevelopmentSkills().topics.flatMap(topic => topic.entrypoint ? [topic.entrypoint] : []);
    expect(entries.length).toBeGreaterThan(0);
    expect(manifest.files).toContain('skills');
    for (const entry of entries) {
      const path = resolve(packageRoot, entry);
      expect(path.startsWith(`${skillsRoot}${sep}`)).toBe(true);
      expect((await stat(path)).isFile()).toBe(true);
      const text = await readFile(path, 'utf8');
      const references = [...text.matchAll(/\]\((references\/[^)#]+)(?:#[^)]*)?\)/gu)];
      for (const [, relative = ''] of references) {
        const target = resolve(dirname(path), relative);
        expect(target.startsWith(`${skillsRoot}${sep}`)).toBe(true);
        expect((await stat(target)).isFile()).toBe(true);
      }
    }
  });
});

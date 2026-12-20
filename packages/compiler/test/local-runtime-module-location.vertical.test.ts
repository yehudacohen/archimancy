// Closed syntax observations over labelled neutral modules; no generated source,
// import resolution, runtime execution or launch authority is claimed here.
import { generatedRuntimeBanner } from '../src/generated-runtime-banner.js';
import { expect, it } from 'vitest';
import { localRuntimeModuleLocationRefusal, observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';

it.each([
  ['export const value=1;', true, undefined],
  ["import { createServer } from 'node:http'; export { createServer };", true, undefined],
  ["export { randomBytes } from 'node:crypto';", true, undefined],
  ["await import('node:crypto');", true, undefined],
  ["console.log('__dirname and require are literal text');", true, undefined],
  ['console.log(process.env.NEUTRAL_VALUE);', true, undefined],
  ["globalThis[Symbol.for('neutral.registry')]=1;", true, undefined],
  ["const key=Symbol.for('neutral.registry'); const root=globalThis; root[key]=1;", true, undefined],
  ['globalThis.console.log(1);', true, undefined],
  ['console.log(import.meta.url);', false, 'import-meta'],
  ["import value from './relative.mjs';", false, 'module-resolution'],
  ["export { value } from '@neutral/fixture';", false, 'module-resolution'],
  ['await import(process.env.NEUTRAL_MODULE);', false, 'module-resolution'],
  ["import { readFile } from 'node:fs/promises';", false, 'location-builtin'],
  ["import path from 'node:path';", false, 'location-builtin'],
  ["import inspector from 'node:inspector'; inspector.open();", false, 'location-builtin'],
  ["await import('node:inspector/promises');", false, 'location-builtin'],
  ["export { start } from 'node:repl';", false, 'location-builtin'],
  ["import { writeHeapSnapshot } from 'node:v8';", false, 'location-builtin'],
  ["import { DatabaseSync } from 'node:sqlite';", false, 'location-builtin'],
  ["import { WASI } from 'node:wasi';", false, 'location-builtin'],
  ["import { run } from 'node:test';", false, 'location-builtin'],
  ["export { spawn } from 'node:child_process';", false, 'location-builtin'],
  ["await import('node:worker_threads');", false, 'location-builtin'],
  ["require('node:http');", false, 'require-or-dynamic-code'],
  ['console.log(__dirname);', false, 'require-or-dynamic-code'],
  ["new Function('return 1')();", false, 'require-or-dynamic-code'],
  ['console.log(global);', false, 'require-or-dynamic-code'],
  ['globalThis.process.cwd();', false, 'global-object-access'],
  ['const root=globalThis; root.process;', false, 'global-object-access'],
  ['console.log(process.cwd());', false, 'process-location-access'],
  ['console.log(process.argv);', false, 'process-location-access'],
  ["process.getBuiltinModule('fs').readFileSync('./asset');", false, 'process-location-access'],
  ["const loader=process.getBuiltinModule;", false, 'process-location-access'],
  ["process.binding('fs');", false, 'process-location-access'],
  ["process._linkedBinding('native');", false, 'process-location-access'],
  ["process.dlopen({}, './addon.node');", false, 'process-location-access'],
  ["process.loadEnvFile('./runtime.conf');", false, 'process-location-access'],
  ["process['getBuiltin'+'Module']('node:fs');", false, 'process-location-access'],
  ["const loader=process['getBuiltinModule'];", false, 'process-location-access'],
  ["console.log(process['env']);", false, 'process-location-access'],
])('retains the conservative location policy for %s', (source, independent, reason) => {
  if (typeof source !== 'string') throw new Error('Missing neutral syntax fixture');
  const observation = observeLocalRuntimeModuleLocation(source);
  expect(observation).toEqual(independent ? { independent: true } : { independent: false, reason });
  expect(Object.isFrozen(observation)).toBe(true);
});

it('exempts only the exact emitter unused require banner', () => {
  const banner = `${generatedRuntimeBanner}\n`;
  expect(observeLocalRuntimeModuleLocation(banner + 'export const value=1;')).toEqual({ independent: true });
  const refused = observeLocalRuntimeModuleLocation(banner + 'console.log(require);');
  expect(refused).toEqual({ independent: false, reason: 'require-or-dynamic-code' });
  expect(localRuntimeModuleLocationRefusal(refused)).toEqual({
    reason: 'require-or-dynamic-code', line: 2, column: 13,
  });
  expect(observeLocalRuntimeModuleLocation(' ' + banner + 'export const value=1;')).toEqual({ independent: false, reason: 'location-builtin' });
});

it('returns only the closed first class and no source, path or literal value', () => {
  const observation = observeLocalRuntimeModuleLocation("import value from '/private/neutral/path.mjs'; console.log(import.meta.url, process.cwd());");
  expect(observation).toEqual({ independent: false, reason: 'module-resolution' });
  expect(JSON.stringify(observation)).not.toMatch(/private|neutral|path|console|cwd/u);
});

it.each(['require', '__dirname', '__filename', 'eval', 'Function', 'global'])(
  'treats only a static object-literal %s key as data while refusing references', name => {
    expect(observeLocalRuntimeModuleLocation(`export const value = { ${name}: 1 };`)).toEqual({ independent: true });
    for (const source of [
      `export const value = { ${name} };`,
      `export const value = { [${name}]: 1 };`,
      `export const value = { ${name}: ${name} };`,
      `export const value = { ${name}() { return 1; } };`,
      `const { ${name} } = value;`,
      `console.log(value.${name});`,
    ]) expect(observeLocalRuntimeModuleLocation(source)).toEqual({ independent: false, reason: 'require-or-dynamic-code' });
  },
);

it('reuses only exact primitive text and immutable closed observations', () => {
  const allowed = 'export const cacheExactSource = 1;';
  const first = observeLocalRuntimeModuleLocation(allowed);
  expect(observeLocalRuntimeModuleLocation(allowed)).toBe(first);
  expect(Object.isFrozen(first)).toBe(true);
  const forbidden = `${allowed}\nrequire("node:fs");`;
  const refused = observeLocalRuntimeModuleLocation(forbidden);
  expect(refused).toEqual({ independent: false, reason: 'require-or-dynamic-code' });
  expect(observeLocalRuntimeModuleLocation(forbidden)).toBe(refused);
  expect(observeLocalRuntimeModuleLocation(allowed)).toBe(first);
});

it('bounds cached source observations to eight entries and recomputes evicted text', () => {
  const source = 'export const cacheEntryVictim = 1;', first = observeLocalRuntimeModuleLocation(source);
  for (let index = 0; index < 8; index++) observeLocalRuntimeModuleLocation(`export const cacheEntry${index} = ${index};`);
  const again = observeLocalRuntimeModuleLocation(source);
  expect(again).toEqual(first); expect(again).not.toBe(first);
});

it('also bounds retained UTF-16 source units independently of the entry count', () => {
  const padding = `/*${' '.repeat(600_000)}*/`, source = `${padding}export const cacheByteVictim = 1;`;
  const first = observeLocalRuntimeModuleLocation(source);
  for (let index = 0; index < 3; index++) observeLocalRuntimeModuleLocation(`${padding}export const cacheByte${index} = ${index};`);
  const again = observeLocalRuntimeModuleLocation(source);
  expect(again).toEqual(first); expect(again).not.toBe(first);
});

it('screens over-budget text without caching or bypassing a forbidden tail', () => {
  const source = `/*${' '.repeat(2 * 1024 * 1024)}*/\nexport const oversizedCacheControl = 1;`;
  const first = observeLocalRuntimeModuleLocation(source), again = observeLocalRuntimeModuleLocation(source);
  expect(first).toEqual({ independent: true }); expect(again).toEqual(first); expect(again).not.toBe(first);
  expect(observeLocalRuntimeModuleLocation(`${source}\nconsole.log(import.meta.url);`)).toEqual({ independent: false, reason: 'import-meta' });
});


it.skipIf(process.env.ARCHIMANCY_M2_MODULE_SCREEN_COST !== '1')('measures bounded generated-source misses versus exact-source hits without evaluating output', () => {
  const source = Array.from({ length: 12_000 }, (_, index) => `export const neutralCost${index} = ${index};`).join('\n');
  const iterations = 8, beforeCpu = process.cpuUsage(), before = performance.now();
  for (let index = 0; index < iterations; index++) {
    expect(observeLocalRuntimeModuleLocation(`${source}\n// neutral miss ${index}`)).toEqual({ independent: true });
  }
  const missesMs = performance.now() - before, missCpu = process.cpuUsage(beforeCpu);
  const baseline = observeLocalRuntimeModuleLocation(source), hitBeforeCpu = process.cpuUsage(), hitBefore = performance.now();
  for (let index = 0; index < iterations; index++) expect(observeLocalRuntimeModuleLocation(source)).toBe(baseline);
  const hitsMs = performance.now() - hitBefore, hitCpu = process.cpuUsage(hitBeforeCpu);
  console.log(JSON.stringify({ kind: 'pure-module-screen-cost', runtime: process.version, sourceBytes: Buffer.byteLength(source), iterations,
    missesMs, missCpuMs: (missCpu.user + missCpu.system) / 1000, hitsMs, hitCpuMs: (hitCpu.user + hitCpu.system) / 1000,
    scope: 'generated neutral source text only; miss inputs differ by harmless comment; hit priming excluded; no authored execution, filesystem currentness, compiler process or serving claim' }));
});

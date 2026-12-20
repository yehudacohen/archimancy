import { expect, it } from 'vitest';
import { observeLocalRuntimeModuleGraphLocation, observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';
const root = '/neutral/shared-runtime';
const entry = { path: root + '/runtime.mjs', source: "import { value } from './modules/shared.mjs'; export { value };\n" };
const shared = { path: root + '/modules/shared.mjs', source: "import { createHash } from 'node:crypto'; export let value = createHash;\n" };
it('screens every body while retaining genuine relative import/export/live-binding edges', () => {
  expect(observeLocalRuntimeModuleGraphLocation(root, [entry, shared])).toEqual({ independent: true });
  expect(observeLocalRuntimeModuleLocation(entry.source)).toEqual({ independent: false, reason: 'module-resolution' });
  // Graph success must never enter the old source-only lexical cache.
  expect(observeLocalRuntimeModuleLocation(entry.source).independent).toBe(false);
  const reexport = { ...entry, source: "export { value } from './modules/shared.mjs'; export const lazy = () => import('./modules/shared.mjs');" };
  expect(observeLocalRuntimeModuleGraphLocation(root, [reexport, shared]).independent).toBe(true);
});
it.each([
  "import fs from 'node:fs'; export const value = fs;",
  "export const value = import.meta.url;",
  "export const value = require('node:fs');",
  "export const value = process.cwd();",
  "export const value = eval('1');",
  "export const value = globalThis.process;",
  "export const value = () => import(process.env.MODULE);",
  "export { value } from './undeclared.mjs';",
])('does not hide an unsupported transitive body: %s', source => {
  expect(observeLocalRuntimeModuleGraphLocation(root, [entry, { ...shared, source }]).independent).toBe(false);
});
it('refuses outside, missing, duplicate and noncanonical module coordinates', () => {
  expect(observeLocalRuntimeModuleGraphLocation(root, [entry]).independent).toBe(false);
  expect(observeLocalRuntimeModuleGraphLocation(root, [entry, shared, shared]).independent).toBe(false);
  expect(observeLocalRuntimeModuleGraphLocation(root, [entry, { ...shared, path: '/foreign/shared.mjs' }]).independent).toBe(false);
  for (const name of ['../foreign.mjs', '/neutral/shared-runtime/modules/shared.mjs', 'file:///neutral/shared-runtime/modules/shared.mjs',
    './modules/shared.mjs?revision=1', './modules/shared.mjs#part']) {
    expect(observeLocalRuntimeModuleGraphLocation(root, [{ ...entry, source: `import ${JSON.stringify(name)};` }, shared]).independent).toBe(false);
  }
});

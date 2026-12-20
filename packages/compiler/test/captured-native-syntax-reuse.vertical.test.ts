import type * as TypeScript from 'typescript';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { installNativeFixture } from './fixtures/native-package.js';

const observation = vi.hoisted(() => ({ parses: 0 }));
vi.mock('typescript', async importOriginal => {
  const actual = await importOriginal<{ default: typeof TypeScript }>();
  return { ...actual, default: { ...actual.default,
    createSourceFile(...args: Parameters<typeof TypeScript.createSourceFile>) {
      observation.parses += 1;
      return actual.default.createSourceFile(...args);
    },
  } };
});
import { capturedServerRuntimeModules, captureNativeImportAnchors, rewriteCapturedNativeImports, type CapturedNativeImportAnchor } from '../src/application-host/native-external-imports.js';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'archimancy-neutral-capture-'));
  await installNativeFixture(root);
});
afterAll(async () => { await rm(root, { recursive: true, force: true }); });
beforeEach(() => { observation.parses = 0; });
const anchorsFor = (files: readonly { readonly content: Buffer }[]) => captureNativeImportAnchors(files, join(root, 'application.ts'));
const plan = (content: Buffer) => {
  const file = { path: 'server/index.mjs', content };
  const modules = capturedServerRuntimeModules([file], new Set([file.path]), new Set(), file.path);
  expect(modules).toEqual([file.path]);
  return file;
};

it('reuses unchanged decoded syntax without retaining a second AST or parsing the native pass again', async () => {
  const file = plan(Buffer.from("export const value = 'neutral'; throw new Error('MUST_NOT_EXECUTE');"));
  expect(observation.parses).toBe(1);
  await expect(anchorsFor([file])).resolves.toEqual([]);
  await expect(anchorsFor([file])).resolves.toEqual([]);
  expect(observation.parses).toBe(1);
});

it('reparses an in-place buffer mutation and selects the new native import', async () => {
  const content = Buffer.alloc(128, ' ');
  content.write('export const value = 1;');
  const file = plan(content);
  content.fill(' ');
  content.write("import '@neutral/platform-loader';");
  await expect(anchorsFor([file])).resolves.toContainEqual(expect.objectContaining({ specifier: '@neutral/platform-loader' }));
  expect(observation.parses).toBe(2);
});

it('defers cached unsupported require-style rejection to the original native phase', async () => {
  const content = Buffer.from("require('@neutral/platform-loader'); import '@neutral/unregistered';");
  const file = plan(content);
  expect(observation.parses).toBe(1);
  await expect(anchorsFor([file])).rejects.toThrow(
    'LOCAL_CAPTURED_NATIVE_IMPORT_STYLE_UNSUPPORTED: specifier=@neutral/platform-loader');
  expect(observation.parses).toBe(1);
  await expect(anchorsFor([{ ...file, content: Buffer.from(content) }])).rejects.toThrow(
    'LOCAL_CAPTURED_NATIVE_IMPORT_STYLE_UNSUPPORTED: specifier=@neutral/platform-loader');
  expect(observation.parses).toBe(2);
});

it('selects installed native imports written with escaped literals', async () => {
  const file = plan(Buffer.from(String.raw`import '\x40neutral/platform-loader';`));
  await expect(anchorsFor([file])).resolves.toContainEqual(expect.objectContaining({ specifier: '@neutral/platform-loader' }));
  expect(observation.parses).toBe(1);
});

it('does not promote comments, ordinary strings or unknown require names into supported native imports', async () => {
  const file = plan(Buffer.from("// import '@neutral/platform-loader';\nconst label='@neutral/platform-loader'; require('@neutral/unregistered');"));
  await expect(anchorsFor([file])).resolves.toEqual([]);
  expect(observation.parses).toBe(1);
});

const anchor = (kind: CapturedNativeImportAnchor['kind'] = 'import-statement') => ({
  specifier: '@neutral/platform-loader', kind, owner: 'neutral-application', ownerVersion: '0.1.0',
  version: '1.0.0', fileUrl: 'file:///neutral/native-api.mjs', digest: 'a'.repeat(64), moduleFormat: 'esm' as const,
});

it('reuses captured syntax through both rewrite phases without evaluating source', async () => {
  const source = "export const value='neutral'; throw new Error('MUST_NOT_EXECUTE');";
  const file = plan(Buffer.from(source));
  await expect(anchorsFor([file])).resolves.toEqual([]);
  expect(rewriteCapturedNativeImports(file.content, [])).toBe(source);
  expect(rewriteCapturedNativeImports(file.content, [])).toBe(source);
  expect(observation.parses).toBe(1);
});

it('keeps cached rewrite bytes equal to fresh string parsing for escaped and UTF16 literals', () => {
  const source = String.raw`const marker='💠'; // '@neutral/platform-loader' stays
import native from '\x40neutral/platform-loader';
export { value } from '@neutral/platform-loader';
const pending=import('@neutral/platform-loader'); require('@neutral/unregistered');`;
  const file = plan(Buffer.from(source)), anchors = [anchor(), anchor('dynamic-import')];
  const expected = rewriteCapturedNativeImports(source, anchors);
  expect(expected).toContain("// '@neutral/platform-loader' stays");
  expect(expected).toContain('file:///neutral/native-api.mjs');
  expect(expected).toContain("require('@neutral/unregistered')");
  expect(Buffer.from(rewriteCapturedNativeImports(file.content, anchors))).toEqual(Buffer.from(expected));
  expect(rewriteCapturedNativeImports(file.content, anchors)).toBe(expected);
  expect(observation.parses).toBe(2);
});

it('reparses changed capture bytes before rewriting an installed import', () => {
  const content = Buffer.alloc(128, ' '); content.write('export const neutral=1;');
  const file = plan(content);
  content.fill(' '); content.write("import '@neutral/platform-loader';");
  expect(rewriteCapturedNativeImports(file.content, [anchor()])).toContain('file:///neutral/native-api.mjs');
  expect(observation.parses).toBe(2);
});

it('does not reuse facts for an equal-byte Buffer with a different identity', () => {
  const file = plan(Buffer.from("import native from '@neutral/platform-loader';"));
  const clone = Buffer.from(file.content);
  expect(rewriteCapturedNativeImports(clone, [anchor()])).toContain('file:///neutral/native-api.mjs');
  expect(observation.parses).toBe(2);
});

it('rechecks current anchors on every cached rewrite', () => {
  const file = plan(Buffer.from("import currentAnchor from '@neutral/platform-loader';"));
  expect(rewriteCapturedNativeImports(file.content, [])).toBe(file.content.toString('utf8'));
  const selected = anchor();
  expect(rewriteCapturedNativeImports(file.content, [selected])).toContain('file:///neutral/native-api.mjs');
  selected.fileUrl = 'file:///neutral/current-api.mjs';
  expect(rewriteCapturedNativeImports(file.content, [selected])).toContain('file:///neutral/current-api.mjs');
  expect(observation.parses).toBe(1);
});

it('retains the require-style refusal when rewrite uses captured syntax facts', () => {
  const file = plan(Buffer.from("require('@neutral/platform-loader');"));
  expect(() => rewriteCapturedNativeImports(file.content, [anchor()])).toThrow(
    'LOCAL_CAPTURED_NATIVE_IMPORT_STYLE_UNSUPPORTED: specifier=@neutral/platform-loader');
  expect(observation.parses).toBe(1);
});

it('reuses syntax across fresh captures but rechecks actual module membership', async () => {
  const entry = 'server/recapture.mjs', peer = 'server/recapture-peer.mjs';
  const entryBytes = "export { value } from './recapture-peer';";
  const capture = (includePeer: boolean, source = entryBytes) => {
    const files = [{ path: entry, content: Buffer.from(source) }];
    if (includePeer) files.push({ path: peer, content: Buffer.from('export const value = 1;') });
    const paths = capturedServerRuntimeModules(files, new Set([entry]), new Set([peer]), entry);
    return { paths, entry: files[0] };
  };
  const original = capture(true);
  expect(original.paths).toEqual([peer, entry]);
  expect(observation.parses).toBe(2);

  expect(capture(false).paths).toEqual([entry]);
  expect(capture(true).paths).toEqual([peer, entry]);
  expect(observation.parses).toBe(2);

  const changed = capture(true, "import '@neutral/platform-loader';");
  expect(changed.paths).toEqual([entry]);
  expect(observation.parses).toBe(3);
  if (!changed.entry) throw new Error('NEUTRAL_ENTRY_MISSING');
  await expect(anchorsFor([changed.entry])).resolves.toContainEqual(expect.objectContaining({ specifier: '@neutral/platform-loader' }));
  expect(observation.parses).toBe(3);
});

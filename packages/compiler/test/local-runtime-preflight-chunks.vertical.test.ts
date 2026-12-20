import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { splitTopLevelJavaScriptChunks } from '../src/pipeline/local-runtime-preflight-chunks.js';
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';

const roots: string[] = [];
const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function writeEntry(source: string) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-preflight-chunks-'));
  roots.push(root);
  const file = join(root, 'bundle.mjs');
  await writeFile(file, source);
  return { workload: 'http:provider.neutral-chunks:bundle.mjs', source: file, digest: sha(source), importRoot: root };
}

it('splits canonical JavaScript cleanly across regexes, templates, comments, and divisions', () => {
  const source = [
    'const regex = /[;{}\\/]/gu; const div = 10 / 2 / 5;',
    'if (div > 0) /pattern;}/.test("pattern;}");',
    'const tpl = `outer ${`inner; ${1 + 2}`} tail;`;',
    '/* comment ; } */ function helper(x = 1) { return x + 1; }',
    'export const value = helper(div) + tpl.length + (regex.global ? 1 : 0);',
  ].join('\n');
  const chunks = splitTopLevelJavaScriptChunks(source, 48);
  expect(chunks).toBeDefined();
  expect(chunks?.length).toBeGreaterThan(2);
  expect(chunks?.map(chunk => source.slice(chunk.start, chunk.end)).join('')).toBe(source);
});

it('returns undefined on unbalanced delimiters or escaped identifiers so preflight falls back cleanly', () => {
  expect(splitTopLevelJavaScriptChunks('function broken() { const x = 1;'.repeat(10), 32)).toBeUndefined();
  expect(splitTopLevelJavaScriptChunks(`${'const a = 1;\n'.repeat(10)}const \\u006d = 1;\n`, 32)).toBeUndefined();
});

it('validates multi-chunk ESM bundles and still rejects unsafe markers in later chunks', async () => {
  const unit = (index: number) =>
    `function helper_${index}(a = 1, b = "neutral") { const r = /[;{}]/u; const t = \`v:\${a}:\${b}\`; return r.test(t) ? a / 2 : b.length; }\n`;
  const padding = Array.from({ length: 3500 }, (_, index) => unit(index)).join('');
  expect(Buffer.byteLength(padding)).toBeGreaterThan(350 * 1024);

  const safeBundle = [
    padding,
    'const freeExports = typeof exports === "object" && exports && exports;',
    'const freeModule = freeExports && typeof module === "object" && module && module;',
    'if (freeModule && freeModule.exports === freeExports) throw new Error("UNREACHABLE");',
    'export function deferred() { return require("node:path"); }',
    'export const result = helper_0();',
  ].join('\n');
  await expect(assertLocalRuntimeEntrypointInParser(await writeEntry(safeBundle))).resolves.toBeUndefined();

  const unsafeLaterChunk = [
    padding,
    'export const leaked = module.exports;',
  ].join('\n');
  await expect(assertLocalRuntimeEntrypointInParser(await writeEntry(unsafeLaterChunk)))
    .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED');

  const unsafeCrossChunkDefaultParam = [
    'function readLoader() { module; }\n',
    padding,
    'function emptyWithDefault(value = readLoader()) {}\nemptyWithDefault();\n',
  ].join('');
  await expect(assertLocalRuntimeEntrypointInParser(await writeEntry(unsafeCrossChunkDefaultParam)))
    .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED');
});

it('still rejects unbound generated startup bindings when loader globals are also present', async () => {
  const source = [
    'const hasModule = typeof module !== "undefined";',
    'export async function boot() { if (!hasModule) await waitForHatchetWorkerRegistration(); }',
  ].join('\n');
  await expect(assertLocalRuntimeEntrypointInParser(await writeEntry(source)))
    .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
});

import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Script } from 'node:vm';
import { afterEach, expect, it, vi } from 'vitest';

// Cache-boundary tests execute the real byte/descriptor/parser control flow.
// The parser/resolver facade avoids starting an esbuild helper outside the
// integration window. Real Node22 parser/resolver differential gates remain
// mandatory at CP1; this is not syntax or resolution qualification.
const parser = vi.hoisted((): { transforms: number; resolutions: number; unresolved: boolean; foldedParses: number;
  foldedMarker: 'absent' | 'literal' | 'escaped' | undefined; printerCalls: number; markInput: ((marker: string) => string) | undefined;
  foldInput: string | undefined; syntaxFailure: Error; resolutionFailure: Error;
  duringResolution: (() => Promise<void>) | undefined } => ({ transforms: 0, resolutions: 0, unresolved: false, foldedParses: 0,
    foldedMarker: undefined, printerCalls: 0, markInput: undefined, foldInput: undefined, syntaxFailure: new Error('NEUTRAL_PARSER_FAILURE'), resolutionFailure: new Error('NEUTRAL_RESOLUTION_CHANGED'),
    duringResolution: undefined }));
vi.mock('typescript', async importOriginal => {
  const original = await importOriginal<{ default: typeof import('typescript') }>();
  return { ...original, default: { ...original.default, createSourceFile(...args: Parameters<typeof original.default.createSourceFile>) {
    if (args[0] === 'folded.mjs') parser.foldedParses++;
    return original.default.createSourceFile(...args);
  }, createPrinter(...args: Parameters<typeof original.default.createPrinter>) {
    parser.printerCalls++;
    return original.default.createPrinter(...args);
  } } };
});
vi.mock('../src/bundling/compiler-esbuild-api.js', () => ({
  transform: async (source: string, options: { define?: Record<string, string>; treeShaking?: boolean }) => {
    parser.transforms++;
    if (source.includes('NEUTRAL_INVALID_SYNTAX')) throw parser.syntaxFailure;
    if (parser.foldedMarker !== undefined) {
      const marker = options.define?.module;
      if (marker) return { code: parser.markInput?.(marker) ?? `void ${marker};` };
      if (options.treeShaking) {
        parser.foldInput = source;
        const reference = /__ARCHIMANCY_ESM_UNBOUND_[a-f0-9]{32}_0/u.exec(source)?.[0];
        if (!reference) throw new Error('NEUTRAL_MARKER_MISSING');
        const name = parser.foldedMarker === 'escaped' ? '\\u005f' + reference.slice(1) : reference;
        return { code: parser.foldedMarker === 'absent' ? 'export const accepted = true;' : `void ${name};` };
      }
    }
    return { code: source };
  },
  build: async () => {
    parser.resolutions++;
    await parser.duringResolution?.();
    if (parser.unresolved) throw parser.resolutionFailure;
    return {};
  },
}));
import { assertLocalRuntimeEntrypointInParser } from '../src/pipeline/local-runtime-preflight-core.js';

const roots: string[] = [];
afterEach(async () => {
  parser.unresolved = false; parser.duringResolution = undefined; parser.foldedMarker = undefined;
  parser.markInput = undefined; parser.foldInput = undefined;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-lexical-proof-')); roots.push(root);
  const text = `export const value = ${JSON.stringify(randomUUID())};`;
  const source = join(root, 'runtime.mjs'); await writeFile(source, text);
  const input = { workload: 'http:provider.neutral', source, digest: 'sha256:' + createHash('sha256').update(text).digest('hex') };
  return { root, text, input };
}

it('skips only repeat lexical parsing while resolving and final-checking every entry', async () => {
  const { input } = await fixture(), before = { ...parser };
  const measured = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
  await assertLocalRuntimeEntrypointInParser(input, measured);
  const first = parser.transforms; expect(first).toBeGreaterThan(before.transforms);
  expect(measured.bytesMs).toBeGreaterThan(0);
  expect(measured.lexicalMs).toBeGreaterThan(0);
  expect(measured.importsMs).toBeGreaterThan(0);
  const cached = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
  await assertLocalRuntimeEntrypointInParser(input, cached);
  expect(cached.lexicalMs).toBe(0);
  expect(cached.bytesMs).toBeGreaterThan(0);
  expect(cached.importsMs).toBeGreaterThan(0);
  expect(parser.transforms).toBe(first);
  expect(parser.resolutions - before.resolutions).toBe(2);
  // Identical bytes cannot turn a newly unavailable dependency into success.
  parser.unresolved = true;
  await expect(assertLocalRuntimeEntrypointInParser(input)).rejects.toMatchObject({
    message: expect.stringContaining('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED'), cause: parser.resolutionFailure,
  });
  expect(parser.transforms).toBe(first);
  expect(parser.resolutions - before.resolutions).toBe(3);
});

it('separates lexical success from import paths, workload diagnostics and syntax-only mode', async () => {
  const { root, text, input } = await fixture();
  await assertLocalRuntimeEntrypointInParser({ ...input, validation: 'syntax-and-bytes' });
  const transforms = parser.transforms, resolutions = parser.resolutions;
  const source = join(root, 'another.mjs'); await writeFile(source, text);
  parser.unresolved = true;
  await expect(assertLocalRuntimeEntrypointInParser({ ...input, source, workload: 'http:provider.second' }))
    .rejects.toThrow('workload=http:provider.second');
  expect(parser.transforms).toBe(transforms);
  expect(parser.resolutions).toBe(resolutions + 1);
});

it('refuses stale bytes before a cache hit and a changed digest reparses', async () => {
  const { input } = await fixture();
  await assertLocalRuntimeEntrypointInParser(input);
  const transforms = parser.transforms, resolutions = parser.resolutions;
  await writeFile(input.source, 'NEUTRAL_INVALID_SYNTAX');
  await expect(assertLocalRuntimeEntrypointInParser(input)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  expect(parser.transforms).toBe(transforms); expect(parser.resolutions).toBe(resolutions);
  const digest = 'sha256:' + createHash('sha256').update('NEUTRAL_INVALID_SYNTAX').digest('hex');
  await expect(assertLocalRuntimeEntrypointInParser({ ...input, digest })).rejects.toMatchObject({
    message: expect.stringContaining('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID'), cause: parser.syntaxFailure,
  });
  expect(parser.transforms).toBeGreaterThan(transforms);
  const failed = parser.transforms;
  await expect(assertLocalRuntimeEntrypointInParser({ ...input, digest })).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
  expect(parser.transforms).toBeGreaterThan(failed); // Failed parses are never cached.
});

it('keys the genuine CommonJS wrapper independently of ESM checks', async () => {
  const { input } = await fixture();
  await assertLocalRuntimeEntrypointInParser(input);
  const transforms = parser.transforms;
  // A cached ESM success must not bypass the genuine CJS wrapper syntax check.
  await expect(assertLocalRuntimeEntrypointInParser({ ...input, moduleFormat: 'commonjs' }))
    .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
  expect(parser.transforms).toBe(transforms);
});

it('bounds positive lexical entries and evicts old proofs without caching resolution', async () => {
  const { text: original, input } = await fixture();
  await assertLocalRuntimeEntrypointInParser(input);
  for (let index = 0; index < 256; index++) {
    const text = `export const another = ${JSON.stringify(input.digest + index)};`;
    await writeFile(input.source, text);
    await assertLocalRuntimeEntrypointInParser({ ...input, digest: 'sha256:' + createHash('sha256').update(text).digest('hex') });
  }
  await writeFile(input.source, original);
  const transforms = parser.transforms;
  await assertLocalRuntimeEntrypointInParser(input);
  expect(parser.transforms).toBeGreaterThan(transforms);
});


it('avoids the loader-marker transform for canonical text without candidate names but resolves every time', async () => {
  const { input } = await fixture(), transforms = parser.transforms, resolutions = parser.resolutions;
  await assertLocalRuntimeEntrypointInParser(input);
  expect(parser.transforms - transforms).toBe(1); // Ordinary parse still runs; the old path used two transforms.
  expect(parser.resolutions - resolutions).toBe(1);
  parser.unresolved = true;
  await expect(assertLocalRuntimeEntrypointInParser(input)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
  expect(parser.resolutions - resolutions).toBe(2);
});

it.each(['module', 'exports', 'require', '__dirname', '__filename'])(
  'keeps loader marking for canonical candidate %s even when it is only string data', async name => {
    const { input } = await fixture();
    const text = `export const data = ${JSON.stringify(`${name}:${input.digest}`)};`;
    await writeFile(input.source, text);
    const transforms = parser.transforms;
    await assertLocalRuntimeEntrypointInParser({ ...input, digest: 'sha256:' + createHash('sha256').update(text).digest('hex') });
    expect(parser.transforms - transforms).toBe(2);
  });

it('avoids marking loader names embedded in unrelated canonical identifiers', async () => {
  const { input, text } = await fixture();
  const body = `${text}\nexport const moduleName = 1, exportsTable = 2, required = 3, old__dirname = 4, __filename_hint = 5;`;
  await writeFile(input.source, body);
  const transforms = parser.transforms, resolutions = parser.resolutions;
  await assertLocalRuntimeEntrypointInParser({ ...input, digest: `sha256:${createHash('sha256').update(body).digest('hex')}` });
  expect(parser.transforms - transforms).toBe(1);
  expect(parser.resolutions - resolutions).toBe(1);
});

const foldedMarkers: NonNullable<typeof parser.foldedMarker>[] = ['absent', 'literal', 'escaped'];
it.each(foldedMarkers)('scans folded output only when it can contain a marker (%s)', async marker => {
  const { input, text } = await fixture();
  const source = text + '\nif (typeof module !== "undefined") void module;';
  await writeFile(input.source, source);
  const parses = parser.foldedParses, resolutions = parser.resolutions;
  parser.foldedMarker = marker;
  const validated = assertLocalRuntimeEntrypointInParser({ ...input, digest: 'sha256:' + createHash('sha256').update(source).digest('hex') });
  if (marker === 'absent') {
    await expect(validated).resolves.toBeUndefined();
    expect(parser.foldedParses).toBe(parses);
    expect(parser.resolutions).toBe(resolutions + 1);
  } else {
    await expect(validated).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED');
    expect(parser.foldedParses).toBe(parses + 1);
    expect(parser.resolutions).toBe(resolutions);
  }
});

it('uses the marked esbuild text directly when no analysis rewrite changes it', async () => {
  const { input, text } = await fixture();
  const source = `${text}\nvoid module;`;
  await writeFile(input.source, source);
  const printerCalls = parser.printerCalls, resolutions = parser.resolutions;
  parser.foldedMarker = 'literal';
  await expect(assertLocalRuntimeEntrypointInParser({ ...input, digest: `sha256:${createHash('sha256').update(source).digest('hex')}` }))
    .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED');
  expect(parser.printerCalls).toBe(printerCalls);
  expect(parser.foldInput).toMatch(/^void __ARCHIMANCY_ESM_UNBOUND_[a-f0-9]{32}_0;$/u);
  expect(parser.resolutions).toBe(resolutions);
});

it('rewrites feature detection and default-parameter bodies without printing the module', async () => {
  const { input, text } = await fixture();
  const source = `${text}\nif (typeof module !== "undefined") (function(value = module) {})();`;
  await writeFile(input.source, source);
  const printerCalls = parser.printerCalls, resolutions = parser.resolutions;
  parser.foldedMarker = 'absent';
  parser.markInput = marker => `if (typeof ${marker} !== "undefined") (function(value = ${marker}) {
    (function(inner = ${marker}) { return inner // preserve the statement boundary
    })();
  })();`;
  await assertLocalRuntimeEntrypointInParser({ ...input, digest: `sha256:${createHash('sha256').update(source).digest('hex')}` });
  expect(parser.printerCalls).toBe(printerCalls);
  expect(parser.foldInput).toContain('"undefined" !== "undefined"');
  expect(parser.foldInput).toMatch(/return inner \/\/ preserve the statement boundary\n\s*;__ARCHIMANCY_ESM_UNBOUND_[a-f0-9]{32}_parameter_effect\(\)/u);
  expect(parser.foldInput?.match(/__ARCHIMANCY_ESM_UNBOUND_[a-f0-9]{32}_parameter_effect\(\)/gu)).toHaveLength(2);
  const foldInput = parser.foldInput;
  if (!foldInput) throw Error('MISSING_FOLDED_INPUT');
  expect(() => new Script(foldInput)).not.toThrow();
  expect(parser.resolutions - resolutions).toBe(1);
});

it.each(['last byte', 'growth'] as const)('rechecks the complete executable after resolution (%s)', async change => {
  const { input } = await fixture();
  const text = 'export const neutral = true;\n//' + 'a'.repeat(128 * 1024) + change;
  await writeFile(input.source, text);
  const digest = 'sha256:' + createHash('sha256').update(text).digest('hex');
  const candidate = { ...input, digest };
  await assertLocalRuntimeEntrypointInParser(candidate);
  parser.duringResolution = () => writeFile(input.source, change === 'growth' ? text + '!' : text.slice(0, -1) + '!');
  const transforms = parser.transforms;
  await expect(assertLocalRuntimeEntrypointInParser(candidate)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
  expect(parser.transforms).toBe(transforms);
});

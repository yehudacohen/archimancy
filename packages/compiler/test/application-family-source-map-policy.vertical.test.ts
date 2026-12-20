import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  applyGeneratedApplicationSourceMapPolicy,
  emitGeneratedApplicationFamilyWithSourceMapPolicy,
} from '../src/generated-application-source-map-policy.js';

const roots: string[] = [];
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-family-finalization-'));
  roots.push(root);
  return root;
}
async function emitFiles(root: string, family: string, mapBytes = 4096) {
  const directory = join(root, family, 'neutral');
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'runtime.mjs'), 'export const answer = 42;\n');
  await writeFile(join(directory, 'runtime.mjs.map'), 'm'.repeat(mapBytes));
  await writeFile(join(directory, 'Dockerfile'), 'FROM scratch\nCOPY runtime.mjs /runtime.mjs\n');
  await writeFile(join(directory, 'runtime.manifest.json'), JSON.stringify({
    metadata: { sourceMap: 'authored-metadata' },
    spec: { runtime: { entrypoint: 'runtime.mjs', sourceMap: 'runtime.mjs.map', digest: 'unchanged' } },
  }));
  return directory;
}
async function snapshot(root: string) {
  const files: Record<string, string> = {};
  for (const entry of await readdir(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) {
      const path = join(entry.parentPath, entry.name);
      files[path.slice(root.length + 1)] = await readFile(path, 'utf8');
    }
  }
  return files;
}
const bytes = (files: Record<string, string>) => Object.values(files).reduce((total, body) => total + Buffer.byteLength(body), 0);
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

describe('completed application family source-map policy', () => {
  it('discriminates final-only retention from family finalization with equivalent final bytes', async () => {
    const baseline = await fixture();
    const early = await fixture();
    await emitFiles(baseline, 'http');
    await emitFiles(baseline, 'workflows');
    const baselineFiles = await snapshot(baseline);
    const baselineBeforeFinal = bytes(baselineFiles);
    const initialManifest = baselineFiles['http/neutral/runtime.manifest.json'];
    if (initialManifest === undefined) throw new Error('Expected emitted manifest.');
    await applyGeneratedApplicationSourceMapPolicy(baseline, { emit: false });

    const observations: number[] = [];
    const first = Object.freeze({ issued: 'first' });
    const result = await emitGeneratedApplicationFamilyWithSourceMapPolicy(early, 'http', { emit: false }, async () => {
      await emitFiles(early, 'http');
      observations.push(bytes(await snapshot(early)));
      return first;
    });
    expect(result).toBe(first);
    const betweenFamilies = bytes(await snapshot(early));
    await emitGeneratedApplicationFamilyWithSourceMapPolicy(early, 'workflows', { emit: false }, async () => {
      await emitFiles(early, 'workflows');
      observations.push(bytes(await snapshot(early)));
    });
    expect(Math.max(...observations)).toBeLessThan(baselineBeforeFinal);
    const finalizedManifest = await readFile(join(baseline, 'http/neutral/runtime.manifest.json'), 'utf8');
    const expectedReduction = 4096 + Buffer.byteLength(initialManifest) - Buffer.byteLength(finalizedManifest);
    expect(baselineBeforeFinal - Math.max(...observations)).toBe(expectedReduction);
    expect(expectedReduction).toBeGreaterThan(0);
    const firstCompletion = observations[0];
    if (firstCompletion === undefined) throw new Error('Expected first producer observation.');
    expect(betweenFamilies).toBeLessThan(firstCompletion);
    expect(await snapshot(early)).toEqual(await snapshot(baseline));
    const beforeFinal = await snapshot(early);
    await applyGeneratedApplicationSourceMapPolicy(early, { emit: false });
    expect(await snapshot(early)).toEqual(beforeFinal);
    console.info(JSON.stringify({ kind: 'synthetic-family-retention/v1', baselineBeforeFinal, earlyMaximumAtProducerCompletion: Math.max(...observations), betweenFamilies, finalBytes: bytes(beforeFinal), scope: 'Two fixed synthetic families; not a real application peak or serving measurement.' }));
  });

  it('touches only the completed family and preserves runtime, Dockerfile and user metadata', async () => {
    const root = await fixture();
    const future = await emitFiles(root, 'workflows');
    const before = await snapshot(root);
    await emitGeneratedApplicationFamilyWithSourceMapPolicy(root, 'http', { emit: false }, () => emitFiles(root, 'http'));
    expect(await readFile(join(future, 'runtime.mjs.map'), 'utf8')).toBe(before['workflows/neutral/runtime.mjs.map']);
    const files = await snapshot(root);
    expect(files['http/neutral/runtime.mjs']).toBe('export const answer = 42;\n');
    expect(files['http/neutral/Dockerfile']).toBe('FROM scratch\nCOPY runtime.mjs /runtime.mjs\n');
    const manifest = files['http/neutral/runtime.manifest.json'];
    if (manifest === undefined) throw new Error('Expected finalized manifest.');
    expect(JSON.parse(manifest)).toEqual({
      metadata: { sourceMap: 'authored-metadata' },
      spec: { runtime: { entrypoint: 'runtime.mjs', digest: 'unchanged' } },
    });
  });

  it('does not finalize a pending producer', async () => {
    const root = await fixture();
    const directory = await emitFiles(root, 'http');
    let release: (() => void) | undefined;
    const pending = new Promise<void>(resolve => { release = resolve; });
    const operation = emitGeneratedApplicationFamilyWithSourceMapPolicy(root, 'http', { emit: false }, () => pending);
    expect(await readFile(join(directory, 'runtime.mjs.map'), 'utf8')).toHaveLength(4096);
    release?.();
    await operation;
    await expect(stat(join(directory, 'runtime.mjs.map'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('preserves failed-producer evidence and the original error', async () => {
    const root = await fixture();
    await emitFiles(root, 'http');
    const before = await snapshot(root);
    const failure = new Error('neutral producer failed');
    await expect(emitGeneratedApplicationFamilyWithSourceMapPolicy(root, 'http', { emit: false }, async () => { throw failure; })).rejects.toBe(failure);
    expect(await snapshot(root)).toEqual(before);
  });

  it('keeps enabled diagnostics byte-for-byte and snapshots policy before awaiting', async () => {
    const root = await fixture();
    const policy = { emit: true };
    let before: Record<string, string> = {};
    await emitGeneratedApplicationFamilyWithSourceMapPolicy(root, 'http', policy, async () => {
      await emitFiles(root, 'http');
      before = await snapshot(root);
      policy.emit = false;
    });
    expect(await snapshot(root)).toEqual(before);
  });

  it('does not let mutation re-enable maps selected for removal', async () => {
    const root = await fixture();
    const policy = { emit: false };
    await emitGeneratedApplicationFamilyWithSourceMapPolicy(root, 'http', policy, async () => {
      await emitFiles(root, 'http');
      policy.emit = true;
    });
    await expect(stat(join(root, 'http/neutral/runtime.mjs.map'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses unknown families before invoking a producer', async () => {
    const root = await fixture();
    let called = false;
    await expect(Reflect.apply(emitGeneratedApplicationFamilyWithSourceMapPolicy, undefined, [
      root, '../outside', { emit: false }, async () => { called = true; },
    ])).rejects.toThrow('known family');
    expect(called).toBe(false);
  });

  it('refuses a nonboolean policy before invoking a producer', async () => {
    const root = await fixture();
    let called = false;
    await expect(Reflect.apply(emitGeneratedApplicationFamilyWithSourceMapPolicy, undefined, [
      root, 'http', { emit: 'false' }, async () => { called = true; },
    ])).rejects.toThrow('boolean policy');
    expect(called).toBe(false);
  });

  it('refuses a non-directory output root without touching an unrelated map', async () => {
    const root = await fixture();
    const output = join(root, 'not-a-directory');
    const outside = join(root, 'outside.map');
    await writeFile(output, 'fixed');
    await writeFile(outside, 'must remain');
    await expect(emitGeneratedApplicationFamilyWithSourceMapPolicy(output, 'http', { emit: false }, async () => undefined)).rejects.toThrow('non-symlink output root');
    expect(await readFile(outside, 'utf8')).toBe('must remain');
  });

  it('accepts an empty completed family without inventing output', async () => {
    const root = await fixture();
    const result = await emitGeneratedApplicationFamilyWithSourceMapPolicy(join(root, 'missing'), 'http', { emit: false }, async () => 42);
    expect(result).toBe(42);
    expect(await readdir(root)).toEqual([]);
  });

  it('keeps every production runtime family inside its existing phase observation', async () => {
    const source = await readFile(new URL('../src/pipeline/composition-emission.ts', import.meta.url), 'utf8');
    const mappings = [...source.matchAll(/observeCompilationPhase\('(emit-[a-z-]+)', \(\) => emitGeneratedApplicationFamilyWithSourceMapPolicy\(request.outDir, '([a-z-]+)', request.sourceMaps,/g)].map(match => [match[1], match[2]]);
    expect(mappings).toEqual([
      ['emit-agents', 'agents'], ['emit-http', 'http'], ['emit-mcp', 'mcp'],
      ['emit-processors', 'processors'], ['emit-jobs', 'jobs'],
      ['emit-managed-models', 'managed-models'], ['emit-lakehouse', 'lakehouse-publishers'],
      ['emit-workflows', 'workflows'], ['emit-reactive', 'reactive'], ['emit-satellites', 'satellite-hubs'],
      ['emit-host', 'application-host'], ['emit-host', 'application-host'],
    ]);
    // Static wiring control only; behavioral tests above exercise the actual helper.
    expect(source).toContain('withGeneratedExecutionFileFinalization(request.outDir, request.sourceMaps');
    expect(source).toContain('await applyGeneratedApplicationSourceMapPolicy(request.outDir, request.sourceMaps)');
  });
});

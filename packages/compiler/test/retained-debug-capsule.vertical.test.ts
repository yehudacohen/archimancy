// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createRetainedDebugCapsuleWriter, packRetainedDebugCapsule, recoverRetainedDebugMember } from '../src/artifacts/retained-debug-capsule.js';
import { emitGeneratedApplicationFamilyWithSourceMapPolicy } from '../src/generated-application-source-map-policy.js';
import { writeArtifactInventory } from '../src/artifacts/storage.js';

it('makes completed family metafiles recoverable before later families emit and preserves final capsule bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-debug-capsule-families-'));
  try {
    const early = join(root, 'early');
    const baseline = join(root, 'baseline');
    const meta = 'http/one/runtime.esbuild-meta.json';
    const worker = 'workflows/one/workflow-worker.generated.ts';
    const metadata = JSON.stringify({ inputs: ['neutral.ts'], output: 'neutral output'.repeat(4000) });
    const source = 'export const answer = 42;\n';
    for (const output of [early, baseline]) {
      await mkdir(join(output, 'http/one'), { recursive: true });
      await mkdir(join(output, 'workflows/one'), { recursive: true });
      await writeFile(join(output, meta), metadata);
      await writeFile(join(output, worker), source);
    }
    const writer = createRetainedDebugCapsuleWriter(early);
    const result = await emitGeneratedApplicationFamilyWithSourceMapPolicy(early, 'http', { emit: false }, async () => 42, writer);
    expect(result).toBe(42);
    await expect(readFile(join(early, meta))).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await recoverRetainedDebugMember(early, meta)).toString()).toBe(metadata);
    expect(await readFile(join(early, worker), 'utf8')).toBe(source);
    const failure = new Error('neutral later emission failed');
    await expect(emitGeneratedApplicationFamilyWithSourceMapPolicy(early, 'workflows', { emit: false },
      async () => { throw failure; }, writer)).rejects.toBe(failure);
    expect((await recoverRetainedDebugMember(early, meta)).toString()).toBe(metadata);

    expect(await writer.finish()).toEqual(await packRetainedDebugCapsule(baseline));
    for (const path of [meta, worker]) {
      expect(await readFile(join(early, `${path}.gz`))).toEqual(await readFile(join(baseline, `${path}.gz`)));
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('preserves the original metafile and propagates a failed capsule publication', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-debug-capsule-publication-'));
  try {
    const dir = join(root, 'http', 'one');
    await mkdir(dir, { recursive: true });
    const metafile = join(dir, 'runtime.esbuild-meta.json');
    await writeFile(metafile, '{"inputs":{}}');
    await mkdir(join(root, 'retained-debug-capsule.json'));
    const writer = createRetainedDebugCapsuleWriter(root);
    await expect(writer.packFamilyMetafiles('http')).rejects.toThrow('RETAINED_GENERATED_TARGET_INVALID');
    expect(await readFile(metafile, 'utf8')).toBe('{"inputs":{}}');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('lets an empty first Local family finish before the output root exists', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-debug-capsule-empty-family-'));
  try {
    const output = join(root, 'typekro');
    const writer = createRetainedDebugCapsuleWriter(output);
    const empty = Object.freeze([]);
    await expect(emitGeneratedApplicationFamilyWithSourceMapPolicy(output, 'agents', { emit: false },
      async () => empty, writer)).resolves.toBe(empty);
    await expect(readFile(join(output, 'retained-debug-capsule.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    await mkdir(join(output, 'http'), { recursive: true });
    const member = 'http/runtime.esbuild-meta.json';
    await emitGeneratedApplicationFamilyWithSourceMapPolicy(output, 'http', { emit: false },
      () => writeFile(join(output, member), '{}'), writer);
    expect((await recoverRetainedDebugMember(output, member)).toString()).toBe('{}');
    expect((await writer.finish()).members.map(({ path }) => path)).toEqual([member]);
    await expect(createRetainedDebugCapsuleWriter(join(output, member + '.gz')).packFamilyMetafiles('agents'))
      .rejects.toThrow('RETAINED_CAPSULE_INVALID_ROOT');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('retains independently recoverable workflow/reactive/HTTP/agent/MCP diagnostics under unchanged logical accounting', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-debug-capsule-'));
  try {
    const families = ['workflows', 'reactive', 'http', 'agents', 'mcp'];
    const originals = new Map<string, string>();
    for (const family of families) {
      const dir = join(root, family, 'one');
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'runtime.mjs'), `console.log(${JSON.stringify(family)});\n`);
      for (const [name, content] of [
        ['runtime.mjs.map', JSON.stringify({ version: 3, sources: [`${family}.generated.ts`], mappings: 'AAAA'.repeat(1000) })],
        [`${family}.generated.ts`, `${family} operation role authority\n`.repeat(1000)],
        ['runtime.esbuild-meta.json', JSON.stringify({ inputs: [family], output: `${family}`.repeat(5000) })],
      ] as const) {
        await writeFile(join(dir, name), content);
        originals.set(`${family}/one/${name}`, content);
      }
    }
    const capsule = await packRetainedDebugCapsule(root);
    expect(capsule.members).toHaveLength(15);
    const inventory = await writeArtifactInventory(root);
    expect(inventory.logicalBytes).toBeLessThan(30_000);
    expect(inventory.entries.filter(entry => entry.path.endsWith('.gz'))).toHaveLength(15);
    for (const [path, text] of originals) {
      expect((await recoverRetainedDebugMember(root, path)).toString('utf8')).toBe(text);
      await expect(readFile(join(root, path))).rejects.toMatchObject({ code: 'ENOENT' });
    }
    const selected = capsule.members[0]!;
    const encoded = join(root, selected.packedPath);
    const bytes = await readFile(encoded);
    await writeFile(encoded, bytes.subarray(0, 10));
    await expect(recoverRetainedDebugMember(root, selected.path)).rejects.toThrow();
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('refuses a symlink before packaging or recovery and preserves explicit runtime-included maps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-debug-capsule-negative-'));
  try {
    const dir = join(root, 'workflows', 'one');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'Dockerfile'), 'COPY --chown=1000:1000 runtime.mjs.map /app/runtime.mjs.map\n');
    await writeFile(join(dir, 'runtime.mjs.map'), '{"version":3}\n');
    await writeFile(join(dir, 'worker.generated.ts'), 'worker source\n'.repeat(100));
    const capsule = await packRetainedDebugCapsule(root);
    expect(capsule.members.map(item => item.path)).toEqual(['workflows/one/worker.generated.ts']);
    expect(await readFile(join(dir, 'runtime.mjs.map'), 'utf8')).toBe('{"version":3}\n');
    await symlink(join(root, 'outside'), join(dir, 'attacker.generated.ts'));
    await expect(packRetainedDebugCapsule(root)).rejects.toThrow('SYMLINK_REJECTED');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('replaces retained diagnostic archives and index after a failed build is regenerated', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-debug-capsule-retry-'));
  try {
    const dir = join(root, 'agents', 'one');
    await mkdir(dir, { recursive: true });
    const source = join(dir, 'agent.generated.ts');
    await writeFile(source, 'first generated source');
    await packRetainedDebugCapsule(root);
    await writeFile(source, 'second generated source');
    const next = await packRetainedDebugCapsule(root);
    expect(next.members).toHaveLength(1);
    if (!next.members[0]) throw new Error('Missing retained diagnostic member');
    expect((await recoverRetainedDebugMember(root, 'agents/one/agent.generated.ts')).toString('utf8'))
      .toBe('second generated source');
    expect((await readFile(join(root, 'retained-debug-capsule.json'), 'utf8'))).toContain(next.members[0].digest);
  } finally { await rm(root, { recursive: true, force: true }); }
});

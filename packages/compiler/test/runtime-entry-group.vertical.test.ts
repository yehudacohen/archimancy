// One bundling pass over several workload programs. Code they share, and every lazily imported module, is
// emitted once under the family's shared chunk directory; each workload runs from its entry plus exactly the
// chunks its closure names, copied alone into a clean directory.
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { type BuildOptions, stop } from 'esbuild';
import { afterAll, expect, it } from 'vitest';
import {
  localDevWorkflowQualificationSelectionActive,
  withLocalDevWorkflowQualificationSelection,
} from '../src/application-workflows/local-dev-emission.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { writeArtifactInventory } from '../src/artifacts/storage.js';
import {
  buildRuntimeEntryGroup,
  pruneOtherSharedChunkPasses,
  runtimeSharedChunkPass,
  runtimeSharedChunkPathPattern,
} from '../src/bundling/runtime-entry-group.js';
import { collectFrameworkCredentialsFromSources } from '../src/bundling/worker-artifact-finalizer.js';

afterAll(() => stop());
const run = promisify(execFile);
const options: BuildOptions = { bundle: true, platform: 'node', target: 'node22', mainFields: ['main'], logLevel: 'silent',
  tsconfigRaw: { compilerOptions: {} }, sourcemap: 'external', sourcesContent: false, minify: true };

async function files(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await files(path)); else found.push(path);
  }
  return found;
}

it('emits shared and lazy code once and runs each workload from its own closure alone', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-')));
  try {
    const source = join(home, 'source'), out = join(home, 'out');
    await mkdir(source);
    // A large shared module every program reaches, forty lazily loaded modules
    // one program reaches, and a module only one program reaches.
    await writeFile(join(source, 'common.ts'), `export const table = ${JSON.stringify(Array.from({ length: 4000 }, (_, index) => `row-${index}`))};\n`
      + 'export function describe(name: string) { return name + ":" + table.length; }\n');
    const cases: string[] = [];
    for (let index = 0; index < 40; index++) {
      await writeFile(join(source, `lazy-${index}.ts`), `export const value = ${index};\n`);
      cases.push(`case ${index}: return import('./lazy-${index}.ts');`);
    }
    await writeFile(join(source, 'lazy.ts'), `export function load(index: number) { switch (index) { ${cases.join(' ')} default: return undefined; } }\n`);
    await writeFile(join(source, 'only-gamma.ts'), 'export const gammaOnly = "gamma";\n');
    const programs = {
      alpha: 'import { describe } from "./common.ts"; import { load } from "./lazy.ts"; const lazy = await load(39); console.log(describe("alpha"), lazy?.value);',
      beta: 'import { describe } from "./common.ts"; console.log(describe("beta"));',
      gamma: 'import { describe } from "./common.ts"; import { gammaOnly } from "./only-gamma.ts"; console.log(describe("gamma"), gammaOnly);',
    };
    for (const [name, text] of Object.entries(programs)) await writeFile(join(source, `${name}.generated.ts`), text);
    const entries = Object.keys(programs).map(name => ({ input: join(source, `${name}.generated.ts`), output: join(out, name, 'runtime.mjs') }));
    const { members } = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, entries);

    // Shared and lazy code lives under shared/, never inside a workload's own directory.
    const emitted = (await files(out)).filter(path => path.endsWith('.mjs'));
    const shared = emitted.filter(path => relative(out, path).startsWith('shared/'));
    expect(emitted.filter(path => !shared.includes(path)).map(path => relative(out, path)).sort())
      .toEqual(['alpha/runtime.mjs', 'beta/runtime.mjs', 'gamma/runtime.mjs']);
    expect(shared.length).toBeGreaterThan(40);
    // The shared table is emitted once: the family is far smaller than three standalone copies of it.
    const sizes = await Promise.all(emitted.map(async path => (await stat(path)).size));
    const total = sizes.reduce((sum, size) => sum + size, 0);
    const closures = await Promise.all(members.map(async member => (await Promise.all([member.output, ...member.modules]
      .map(async path => (await stat(path)).size))).reduce((sum, size) => sum + size, 0)));
    expect(total).toBeLessThan(1.5 * Math.max(...closures));

    // Each closure names only the chunks that program can load.
    const byName = new Map(members.map(member => [relative(out, member.output).split('/')[0] ?? '', member]));
    expect(byName.get('alpha')?.modules.length).toBeGreaterThan(40);
    expect(byName.get('beta')?.modules.length).toBeLessThan(5);
    for (const member of members) {
      expect(member.modules.every(path => relative(out, path).startsWith('shared/'))).toBe(true);
      expect(Object.keys(member.metafile.outputs).some(path => path.endsWith('.map'))).toBe(true);
      expect(Object.keys(member.metafile.inputs).some(path => path.endsWith('common.ts'))).toBe(true);
    }
    expect(Object.keys(byName.get('beta')?.metafile.inputs ?? {}).some(path => path.endsWith('only-gamma.ts'))).toBe(false);

    // Copy each workload's closure alone, as its image does, and run it with the source tree gone.
    await rm(source, { recursive: true });
    for (const [name, member] of byName) {
      const clean = join(home, `run-${name}`);
      for (const path of [member.output, ...member.modules]) {
        await mkdir(join(clean, relative(out, path), '..'), { recursive: true });
        await cp(path, join(clean, relative(out, path)));
      }
      const { stdout } = await run(process.execPath, [join(clean, name, 'runtime.mjs')], { cwd: clean });
      expect(stdout.trim()).toBe(new Map([['alpha', 'alpha:4000 39'], ['beta', 'beta:4000'], ['gamma', 'gamma:4000 gamma']]).get(name));
    }
  } finally { await rm(home, { recursive: true, force: true }); }
}, 120_000);

it('refuses a workload output inside the shared chunk directory or outside the family', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-layout-')));
  try {
    await writeFile(join(home, 'a.ts'), 'console.log(1);');
    for (const output of [join(home, 'out', 'shared', 'runtime.mjs'), join(home, 'elsewhere', 'runtime.mjs'), join(home, 'out', 'a', 'runtime.js')]) {
      await expect(buildRuntimeEntryGroup(options, join(home, 'out'), [{ input: join(home, 'a.ts'), output }]))
        .rejects.toThrow('RUNTIME_ENTRY_GROUP_LAYOUT_INVALID');
    }
    await expect(buildRuntimeEntryGroup(options, join(home, 'out'), [])).rejects.toThrow('RUNTIME_ENTRY_GROUP_EMPTY');
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('keeps each bundling pass into one family in its own chunk directory, so a later pass never rewrites an earlier pass\'s chunk', async () => {
  // esbuild names a chunk only within one build. Two passes into the same family root (a family's gateways, then its
  // stream processors) can name a chunk identically with different bytes; the earlier pass's workloads load and have
  // digested the earlier bytes. This bundler stands in for that: every pass emits `chunk-SAME` with its own bytes.
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-passes-')));
  try {
    const out = join(home, 'out');
    const colliding = (label: string) => async (build: BuildOptions & { readonly metafile: true }) => {
      const chunk = `${String(build.chunkNames).replace('[hash]', 'SAME')}.mjs`;
      const outputs: Record<string, unknown> = {}, inputs: Record<string, unknown> = {};
      await mkdir(join(out, chunk, '..'), { recursive: true });
      await writeFile(join(out, chunk), `export const pass = ${JSON.stringify(label)};\n`);
      outputs[relative(home, join(out, chunk))] = { imports: [], exports: ['pass'], inputs: {}, bytes: 1 };
      // typecast: the group bundler always passes { in, out } entry points.
      for (const entry of build.entryPoints as { in: string; out: string }[]) {
        const file = join(out, `${entry.out}.mjs`);
        await mkdir(join(file, '..'), { recursive: true });
        const specifier = relative(join(file, '..'), join(out, chunk)).split('\\').join('/');
        await writeFile(file, `import { pass } from "./${specifier}"; console.log(pass);\n`);
        const input = relative(home, entry.in);
        inputs[input] = { bytes: 1, imports: [] };
        outputs[relative(home, file)] = { imports: [{ path: relative(home, join(out, chunk)), kind: 'import-statement' }], exports: [],
          entryPoint: input, inputs: { [input]: { bytesInOutput: 1 } }, bytes: 1 };
      }
      // typecast: a minimal metafile holding only the fields the group bundler reads.
      return { metafile: { inputs, outputs } as never };
    };
    for (const name of ['gateway', 'processor']) await writeFile(join(home, `${name}.generated.ts`), 'export {};\n');
    const first = await buildRuntimeEntryGroup({ absWorkingDir: home }, out,
      [{ input: join(home, 'gateway.generated.ts'), output: join(out, 'gateway', 'runtime.mjs') }], colliding('gateways'));
    const second = await buildRuntimeEntryGroup({ absWorkingDir: home }, out,
      [{ input: join(home, 'processor.generated.ts'), output: join(out, 'processor', 'runtime.mjs') }], colliding('processors'));
    const [gateway] = first.members, [processor] = second.members;
    if (!gateway || !processor) throw new Error('missing members');
    expect(gateway.modules).toHaveLength(1);
    expect(gateway.modules[0]).not.toBe(processor.modules[0]);
    for (const module of [...gateway.modules, ...processor.modules]) expect(relative(out, module)).toMatch(runtimeSharedChunkPathPattern);
    const { stdout } = await run(process.execPath, [gateway.output], { cwd: out });
    expect(stdout.trim()).toBe('gateways');
    expect((await run(process.execPath, [processor.output], { cwd: out })).stdout.trim()).toBe('processors');
  } finally { await rm(home, { recursive: true, force: true }); }
});

it('keeps pure runtime gateways isolated from sibling deployment emission and internal-operation credentials', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-credentials-')));
  try {
    const source = join(home, 'source'), out = join(home, 'out');
    await mkdir(source);
    // Pure runtime workloads import only focused runtime subpaths; a sibling gateway in the same
    // splitting pass imports the authoring package root (which references deployment emission).
    await writeFile(
      join(source, 'internal-gateway.generated.ts'),
      'import { applicationPostgresSqlModelReadClients, createApplicationQueryGateway } from "@archimancy/archimancy/query-runtime";\n'
        + 'export const runtime = { readClients: applicationPostgresSqlModelReadClients, gateway: createApplicationQueryGateway };\n',
    );
    await writeFile(
      join(source, 'stream-worker.generated.ts'),
      'import { applicationPostgresModelReadClients } from "@archimancy/archimancy/stream-worker-runtime";\n'
        + 'export const runtime = { readClients: applicationPostgresModelReadClients };\n',
    );
    await writeFile(
      join(source, 'processor-worker.generated.ts'),
      'import { executePostgresModelCommand } from "@archimancy/archimancy/processor-runtime";\n'
        + 'export const runtime = { execute: executePostgresModelCommand };\n',
    );
    await writeFile(
      join(source, 'sibling-gateway.generated.ts'),
      'import { app } from "@archimancy/archimancy";\n'
        + 'import { applicationPostgresSqlModelReadClients, createApplicationQueryGateway } from "@archimancy/archimancy/query-runtime";\n'
        + 'export const runtime = { app, readClients: applicationPostgresSqlModelReadClients, gateway: createApplicationQueryGateway };\n',
    );
    const { members } = await buildRuntimeEntryGroup(
      {
        ...options,
        absWorkingDir: process.cwd(),
        plugins: [archimancyWorkspaceSourcePlugin()],
      },
      out,
      [
        { input: join(source, 'internal-gateway.generated.ts'), output: join(out, 'internal-gateway', 'runtime.mjs') },
        { input: join(source, 'stream-worker.generated.ts'), output: join(out, 'stream-worker', 'runtime.mjs') },
        { input: join(source, 'processor-worker.generated.ts'), output: join(out, 'processor-worker', 'runtime.mjs') },
        { input: join(source, 'sibling-gateway.generated.ts'), output: join(out, 'sibling-gateway', 'runtime.mjs') },
      ],
    );
    for (const name of ['internal-gateway', 'stream-worker', 'processor-worker']) {
      const member = members.find(candidate => relative(out, candidate.output).startsWith(`${name}/`));
      expect(member).toBeDefined();
      if (!member) throw new Error(`missing ${name} member`);

      const closureInputs = Object.keys(member.metafile.inputs);
      expect(
        closureInputs.filter(input => /application-deployment-typekro|application-builder|packages\/runtime-kubernetes\//u.test(input)),
      ).toEqual([]);

      const closureSources = await Promise.all([member.output, ...member.modules].map(path => readFile(path, 'utf8')));
      const credentials = collectFrameworkCredentialsFromSources(closureSources);
      expect(credentials.map(credential => credential.kind)).not.toContain('internal-operation');
    }
  } finally { await rm(home, { recursive: true, force: true }); }
}, 120_000);

it('keeps unchanged sibling entries byte-identical when another entry in the split group changes', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-stable-')));
  try {
    const source = join(home, 'source');
    const out1 = join(home, 'out-1');
    const out2 = join(home, 'out-2');
    await mkdir(source);
    await writeFile(
      join(source, 'shared.ts'),
      'export function formatMetric(label: string, count: number): string { return [label, String(count)].join("="); }\n'
        + 'export function computeDelta(left: number, right: number): number { return left - right; }\n',
    );
    await writeFile(
      join(source, 'alpha.ts'),
      'import { formatMetric, computeDelta } from "./shared.ts";\n'
        + 'export function runAlpha(a: number, b: number) { const d = computeDelta(a, b); return formatMetric("alpha", d); }\n'
        + 'console.log(runAlpha(10, 3));\n',
    );
    const betaV1 = 'import { formatMetric } from "./shared.ts";\n'
      + 'export function runBeta(x: number) { return formatMetric("beta-v1", x * 2); }\n'
      + 'console.log(runBeta(5));\n';
    const betaV2 = 'import { formatMetric, computeDelta } from "./shared.ts";\n'
      + 'const extraTable = Array.from({ length: 40 }, (_, i) => "item_" + i + "_" + (i * 3));\n'
      + 'export function helperOne(v: number) { return v + extraTable.length; }\n'
      + 'export function helperTwo(v: number) { return computeDelta(helperOne(v), 1); }\n'
      + 'export function runBeta(x: number) { return formatMetric("beta-v2", helperTwo(x) * 3); }\n'
      + 'console.log(runBeta(9));\n';

    await writeFile(join(source, 'beta.ts'), betaV1);
    const first = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out1, [
      { input: join(source, 'alpha.ts'), output: join(out1, 'alpha', 'runtime.mjs') },
      { input: join(source, 'beta.ts'), output: join(out1, 'beta', 'runtime.mjs') },
    ]);

    await writeFile(join(source, 'beta.ts'), betaV2);
    const second = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out2, [
      { input: join(source, 'alpha.ts'), output: join(out2, 'alpha', 'runtime.mjs') },
      { input: join(source, 'beta.ts'), output: join(out2, 'beta', 'runtime.mjs') },
    ]);

    const alpha1 = first.members.find(member => relative(out1, member.output) === 'alpha/runtime.mjs');
    const alpha2 = second.members.find(member => relative(out2, member.output) === 'alpha/runtime.mjs');
    expect(alpha1).toBeDefined();
    expect(alpha2).toBeDefined();
    if (!alpha1 || !alpha2) throw new Error('missing alpha member');

    expect(await readFile(alpha1.output, 'utf8')).toBe(await readFile(alpha2.output, 'utf8'));
    expect(alpha1.modules.map(path => relative(out1, path))).toEqual(alpha2.modules.map(path => relative(out2, path)));
    for (let index = 0; index < alpha1.modules.length; index += 1) {
      const m1 = alpha1.modules[index];
      const m2 = alpha2.modules[index];
      if (!m1 || !m2) continue;
      expect(await readFile(m1, 'utf8')).toBe(await readFile(m2, 'utf8'));
    }
  } finally { await rm(home, { recursive: true, force: true }); }
}, 60_000);

it('retains the latest two generations of shared chunks and pass directories before pruning older ones', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-prune-')));
  try {
    const source = join(home, 'source');
    const out = join(home, 'out');
    await mkdir(source);
    await writeFile(
      join(source, 'common.ts'),
      'export const table = Array.from({ length: 500 }, (_, i) => "v1-row-" + i);\n'
        + 'export function describe(name: string) { return name + ":" + table.length + ":" + table[0]; }\n',
    );
    await writeFile(join(source, 'alpha.ts'), 'import { describe } from "./common.ts"; console.log(describe("alpha"));\n');
    await writeFile(join(source, 'beta.ts'), 'import { describe } from "./common.ts"; console.log(describe("beta"));\n');
    await writeFile(join(source, 'gamma.ts'), 'console.log("gamma-standalone");\n');
    await writeFile(join(source, 'delta.ts'), 'console.log("delta-standalone");\n');

    const pairEntries = [
      { input: join(source, 'alpha.ts'), output: join(out, 'alpha', 'runtime.mjs') },
      { input: join(source, 'beta.ts'), output: join(out, 'beta', 'runtime.mjs') },
    ];
    const first = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pairEntries);
    const firstChunks = [...new Set(first.members.flatMap(member => member.modules.map(path => relative(out, path))))].sort();
    expect(firstChunks.length).toBeGreaterThan(0);

    const passName = runtimeSharedChunkPass(out, pairEntries.map(entry => entry.output));
    const passDir = join(out, 'shared', passName);
    await writeFile(join(passDir, 'chunk-STALE000000.mjs.renaming'), '// leftover temp\n');

    // Generation 2: modify shared module so canonical content-hashed chunk names change.
    // Both gen1 and gen2 chunks must remain readable on disk; untracked temp files are pruned immediately.
    await writeFile(
      join(source, 'common.ts'),
      'export const table = Array.from({ length: 500 }, (_, i) => "v2-updated-row-" + i);\n'
        + 'export function describe(name: string) { return name + "=" + table.length + "=" + table[0]; }\n',
    );
    const second = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pairEntries);
    const secondChunks = [...new Set(second.members.flatMap(member => member.modules.map(path => relative(out, path))))].sort();
    expect(secondChunks.length).toBeGreaterThan(0);
    expect(secondChunks).not.toEqual(firstChunks);

    const sharedFilesAfterSecond = (await files(join(out, 'shared')))
      .map(path => relative(out, path))
      .filter(path => !path.endsWith('/.generations.json'))
      .sort();
    expect(sharedFilesAfterSecond).toEqual(
      [...firstChunks, ...secondChunks].flatMap(chunk => [chunk, `${chunk}.map`]).sort(),
    );
    expect(sharedFilesAfterSecond).not.toContain(`shared/${passName}/chunk-STALE000000.mjs.renaming`);

    // A no-op rebuild of gen2 must NOT evict gen1.
    await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pairEntries);
    const sharedFilesAfterNoOp = (await files(join(out, 'shared')))
      .map(path => relative(out, path))
      .filter(path => !path.endsWith('/.generations.json'))
      .sort();
    expect(sharedFilesAfterNoOp).toEqual(
      [...firstChunks, ...secondChunks].flatMap(chunk => [chunk, `${chunk}.map`]).sort(),
    );

    // Generation 3: gen2 and gen3 remain on disk while gen1 chunks and maps are pruned.
    await writeFile(
      join(source, 'common.ts'),
      'export const table = Array.from({ length: 500 }, (_, i) => "v3-final-row-" + i);\n'
        + 'export function describe(name: string) { return name + "#" + table.length + "#" + table[0]; }\n',
    );
    const third = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pairEntries);
    const thirdChunks = [...new Set(third.members.flatMap(member => member.modules.map(path => relative(out, path))))].sort();
    expect(thirdChunks.length).toBeGreaterThan(0);
    expect(thirdChunks).not.toEqual(secondChunks);

    const sharedFilesAfterThird = (await files(join(out, 'shared')))
      .map(path => relative(out, path))
      .filter(path => !path.endsWith('/.generations.json'))
      .sort();
    expect(sharedFilesAfterThird).toEqual(
      [...secondChunks, ...thirdChunks].flatMap(chunk => [chunk, `${chunk}.map`]).sort(),
    );
    for (const prunedChunk of firstChunks) {
      expect(sharedFilesAfterThird).not.toContain(prunedChunk);
      expect(sharedFilesAfterThird).not.toContain(`${prunedChunk}.map`);
    }

    const inventory = await writeArtifactInventory(out);
    const expectedSharedBytes = (await Promise.all(
      (await files(join(out, 'shared'))).map(async path => (await stat(path)).size),
    )).reduce((sum, size) => sum + size, 0);
    const nonSharedBytes = (await Promise.all((await files(out))
      .map(path => relative(out, path))
      .filter(path => !path.startsWith('shared/') && path !== 'artifact-inventory.json')
      .map(async path => (await stat(join(out, path))).size)))
      .reduce((sum, size) => sum + size, 0);
    expect(inventory.logicalBytes).toBe(expectedSharedBytes + nonSharedBytes);

    // Two consecutive zero-shared-chunk rebuilds remove the pass directory completely
    // (the first keeps gen3 as previous; the second drains it).
    await writeFile(join(source, 'alpha.ts'), 'console.log("alpha-standalone");\n');
    await writeFile(join(source, 'beta.ts'), 'console.log("beta-standalone");\n');
    const emptyFirst = await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pairEntries);
    expect(emptyFirst.members.flatMap(member => member.modules)).toEqual([]);
    const keptAfterFirstEmpty = (await files(join(out, 'shared')))
      .map(path => relative(out, path))
      .filter(path => !path.endsWith('/.generations.json'))
      .sort();
    expect(keptAfterFirstEmpty).toEqual(thirdChunks.flatMap(chunk => [chunk, `${chunk}.map`]).sort());
    await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pairEntries);
    expect(await readdir(join(out, 'shared'))).toEqual([]);

    // Full-family pass pruning retains the current pass and immediate previous pass,
    // then drops the oldest pass when a third pass arrives.
    await writeFile(join(source, 'alpha.ts'), 'import { describe } from "./common.ts"; console.log(describe("alpha"));\n');
    await writeFile(join(source, 'beta.ts'), 'import { describe } from "./common.ts"; console.log(describe("beta"));\n');
    const pass1Entries = pairEntries;
    const pass2Entries = [
      ...pairEntries,
      { input: join(source, 'gamma.ts'), output: join(out, 'gamma', 'runtime.mjs') },
    ];
    const pass3Entries = [
      ...pass2Entries,
      { input: join(source, 'delta.ts'), output: join(out, 'delta', 'runtime.mjs') },
    ];
    await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pass1Entries);
    const pass1 = runtimeSharedChunkPass(out, pass1Entries.map(entry => entry.output));
    await pruneOtherSharedChunkPasses(out, new Set([pass1]));
    expect((await readdir(join(out, 'shared'))).filter(name => !name.startsWith('.'))).toEqual([pass1]);

    await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pass2Entries);
    const pass2 = runtimeSharedChunkPass(out, pass2Entries.map(entry => entry.output));
    await pruneOtherSharedChunkPasses(out, new Set([pass2]));
    expect((await readdir(join(out, 'shared'))).filter(name => !name.startsWith('.')).sort()).toEqual([pass1, pass2].sort());

    // Calling pass pruning again with the unchanged pass2 must NOT evict pass1.
    await pruneOtherSharedChunkPasses(out, new Set([pass2]));
    expect((await readdir(join(out, 'shared'))).filter(name => !name.startsWith('.')).sort()).toEqual([pass1, pass2].sort());

    await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, pass3Entries);
    const pass3 = runtimeSharedChunkPass(out, pass3Entries.map(entry => entry.output));
    expect(new Set([pass1, pass2, pass3]).size).toBe(3);
    await pruneOtherSharedChunkPasses(out, new Set([pass3]));
    expect((await readdir(join(out, 'shared'))).filter(name => !name.startsWith('.')).sort()).toEqual([pass2, pass3].sort());
  } finally { await rm(home, { recursive: true, force: true }); }
}, 60_000);

it('preserves both passes when concurrent buildRuntimeEntryGroup calls emit disjoint workloads into one root', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-concurrent-')));
  try {
    const source = join(home, 'source');
    const out = join(home, 'out');
    await mkdir(source);
    await writeFile(join(source, 'shared-a.ts'), 'export const valueA = Array.from({ length: 300 }, (_, i) => "a-" + i);\n');
    await writeFile(join(source, 'shared-b.ts'), 'export const valueB = Array.from({ length: 300 }, (_, i) => "b-" + i);\n');
    await writeFile(join(source, 'alpha.ts'), 'import { valueA } from "./shared-a.ts"; console.log("alpha", valueA.length);\n');
    await writeFile(join(source, 'beta.ts'), 'import { valueA } from "./shared-a.ts"; console.log("beta", valueA.length);\n');
    await writeFile(join(source, 'gamma.ts'), 'import { valueB } from "./shared-b.ts"; console.log("gamma", valueB.length);\n');
    await writeFile(join(source, 'delta.ts'), 'import { valueB } from "./shared-b.ts"; console.log("delta", valueB.length);\n');

    const groupA = [
      { input: join(source, 'alpha.ts'), output: join(out, 'alpha', 'runtime.mjs') },
      { input: join(source, 'beta.ts'), output: join(out, 'beta', 'runtime.mjs') },
    ];
    const groupB = [
      { input: join(source, 'gamma.ts'), output: join(out, 'gamma', 'runtime.mjs') },
      { input: join(source, 'delta.ts'), output: join(out, 'delta', 'runtime.mjs') },
    ];
    const [resultA, resultB] = await Promise.all([
      buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, groupA),
      buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, groupB),
    ]);

    const chunksA = [...new Set(resultA.members.flatMap(member => member.modules))];
    const chunksB = [...new Set(resultB.members.flatMap(member => member.modules))];
    expect(chunksA.length).toBeGreaterThan(0);
    expect(chunksB.length).toBeGreaterThan(0);
    for (const chunk of [...chunksA, ...chunksB]) {
      expect((await stat(chunk)).isFile()).toBe(true);
    }
    const passA = runtimeSharedChunkPass(out, groupA.map(entry => entry.output));
    const passB = runtimeSharedChunkPass(out, groupB.map(entry => entry.output));
    expect((await readdir(join(out, 'shared'))).sort()).toEqual([passA, passB].sort());
  } finally { await rm(home, { recursive: true, force: true }); }
}, 60_000);

it('skips sibling pass pruning while a local workflow qualification selection scope is active', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-entry-group-qual-')));
  try {
    const source = join(home, 'source');
    const out = join(home, 'out');
    await mkdir(source);
    await writeFile(join(source, 'shared.ts'), 'export const payload = Array.from({ length: 300 }, (_, i) => "item-" + i);\n');
    for (const name of ['alpha', 'beta', 'gamma']) {
      await writeFile(join(source, `${name}.ts`), `import { payload } from "./shared.ts"; console.log(${JSON.stringify(name)}, payload.length);\n`);
    }

    const allEntries = ['alpha', 'beta', 'gamma'].map(name => ({
      input: join(source, `${name}.ts`),
      output: join(out, name, 'workflow-worker.mjs'),
    }));
    const restEntries = allEntries.filter(entry => !entry.output.includes('/beta/'));
    const restPass = runtimeSharedChunkPass(out, restEntries.map(entry => entry.output));
    const allPass = runtimeSharedChunkPass(out, allEntries.map(entry => entry.output));
    expect(restPass).not.toBe(allPass);

    expect(localDevWorkflowQualificationSelectionActive()).toBe(false);
    let capturedSelectionActive = false;
    await withLocalDevWorkflowQualificationSelection('beta', async () => {
      capturedSelectionActive = localDevWorkflowQualificationSelectionActive();
      // Mirrors emitSelectedLocalDevWorkflowEntries: `beta` builds standalone,
      // while `rest` (`alpha`, `gamma`) builds via buildRuntimeEntryGroup.
      await buildRuntimeEntryGroup({ ...options, absWorkingDir: home }, out, restEntries);
      if (!localDevWorkflowQualificationSelectionActive()) {
        await pruneOtherSharedChunkPasses(out, new Set([allPass]));
      }
      // Exit before inner qualification-candidate assertion without mocking the full compiler child.
      throw new Error('QUALIFICATION_SENTINEL');
    }).catch(error => {
      if (!(error instanceof Error) || error.message !== 'QUALIFICATION_SENTINEL') throw error;
    });
    expect(capturedSelectionActive).toBe(true);
    expect(localDevWorkflowQualificationSelectionActive()).toBe(false);
    // `rest`'s live shared chunk directory must survive even though hash(all) !== hash(rest).
    expect(await readdir(join(out, 'shared'))).toEqual([restPass]);
    expect((await readdir(join(out, 'shared', restPass))).some(name => name.endsWith('.mjs'))).toBe(true);
  } finally { await rm(home, { recursive: true, force: true }); }
}, 60_000);

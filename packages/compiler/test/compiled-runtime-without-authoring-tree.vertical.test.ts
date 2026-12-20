// A packed worker runs where its authoring tree never existed: a container image on another host. Compile the
// neutral fixture (fixtures/compiled-runtime-workers) with retained output, park the authoring tree, copy each
// container's files into a clean root exactly as its Dockerfile and dockerignore select them, and start it. Every
// worker kind must evaluate its whole program, entry and shared chunks (reach `main-module-entered`), without
// reading the authoring tree. A family's workers share one copy of their common code: the family's runtime bytes
// stay within twice its largest workload's closure.
import { execFile } from 'node:child_process';
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, posix, relative } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const run = promisify(execFile);
const fixtures = new URL('./fixtures/', import.meta.url).pathname;

async function dockerfiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') found.push(...await dockerfiles(path));
    else if (entry.isFile() && entry.name === 'Dockerfile') found.push(path);
  }
  return found;
}

async function files(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...await files(path)); else if (entry.isFile()) found.push(path);
  }
  return found;
}

/** The files a Dockerfile copies, as context paths mapped to image paths. A closure Dockerfile's context is the
 * family directory, and its dockerignore admits exactly the workload's files. */
async function imageFiles(dockerfile: string): Promise<{ readonly context: string; readonly files: ReadonlyMap<string, string> }> {
  const recipe = await readFile(dockerfile, 'utf8');
  const ignore = await readFile(`${dockerfile}.dockerignore`, 'utf8').catch(() => undefined);
  const admitted = ignore?.split('\n').filter(line => line.startsWith('!') && !line.endsWith('/')).map(line => line.slice(1));
  const control = admitted?.find(path => path.endsWith('/Dockerfile'));
  const context = control ? dockerfile.slice(0, -control.length) : dirname(dockerfile);
  const selected = new Map<string, string>();
  for (const [, from, to] of recipe.matchAll(/^COPY (?:--chown=\S+ )?(\S+) (\/\S+)$/gmu)) {
    if (!from || !to) continue;
    if (!from.endsWith('/')) { selected.set(from, to); continue; }
    for (const path of admitted ?? []) if (path.startsWith(from)) selected.set(path, posix.join(to, path.slice(from.length)));
  }
  return { context, files: selected };
}

// Records each startup phase the generated entry reports; `main-module-entered` follows every module evaluation.
const probe = `data:text/javascript,${encodeURIComponent(`import { appendFileSync } from 'node:fs';
globalThis[Symbol.for('archimancy.internal.startup-phase/v1')] = phase => appendFileSync(process.env.NEUTRAL_PHASES, phase + '\\n');`)}`;

describe('packed generated workers', () => {
  it('start every worker kind from a clean directory without the authoring tree', async () => {
    // The authoring copy sits beside the other fixtures so it resolves the workspace packages as they do.
    const work = await mkdtemp(join(fixtures, '.compiled-runtime-'));
    const source = join(work, 'application');
    const parked = join(work, 'parked');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-compiled-runtime-out-'));
    const clean = await mkdtemp(join(tmpdir(), 'archimancy-compiled-runtime-run-'));
    try {
      await cp(join(fixtures, 'compiled-runtime-workers'), source, { recursive: true });
      const compiled = await compileTypeKroComposition({
        entrypoint: join(source, 'app.ts'), compositionName: 'composition', profile: 'local',
        outDir, executionTarget: 'local', operationCatalogPolicy: 'development', runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent', artifactStorage: { retention: 'retained' },
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
          allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: true } },
      });
      expect(compiled.ok, compiled.ok ? undefined : compiled.error.message).toBe(true);
      const containers = (await dockerfiles(outDir)).filter(path => !relative(outDir, path).includes('application-host'));
      // Every worker kind is present, so the check below is not vacuous.
      const kinds = await Promise.all(containers.map(async path => /CMD \["node","\/app\/([^"]+)"\]/u.exec(await readFile(path, 'utf8'))?.[1]));
      for (const entry of ['http.mjs', 'processor.mjs', 'runtime.mjs', 'workflow-worker.mjs']) {
        expect(kinds, entry).toContain(entry);
      }
      // Shared code is emitted once per family, not once per workload.
      for (const family of ['http', 'reactive', 'workflows']) {
        const members = containers.filter(path => relative(outDir, path).split('/').includes(family));
        expect(members.length, family).toBeGreaterThanOrEqual(3);
        const segments = relative(outDir, members[0] ?? '').split('/');
        const root = join(outDir, ...segments.slice(0, segments.indexOf(family) + 1));
        const programs = (await files(root)).filter(path => path.endsWith('.mjs'));
        const total = (await Promise.all(programs.map(async path => (await stat(path)).size))).reduce((sum, size) => sum + size, 0);
        const closures = await Promise.all(members.map(async dockerfile => {
          const { context, files: selected } = await imageFiles(dockerfile);
          return (await Promise.all([...selected.keys()].filter(path => path.endsWith('.mjs'))
            .map(async path => (await stat(join(context, path))).size))).reduce((sum, size) => sum + size, 0);
        }));
        expect(total, family).toBeLessThanOrEqual(2 * Math.max(...closures));
      }
      expect(containers.some(path => path.includes('schedule-control')), 'schedule control').toBe(true);
      expect(containers.some(path => path.includes('-feed-') || path.includes('feed')), 'feed worker').toBe(true);

      await rename(source, parked);
      const started: Record<string, { readonly phases: readonly string[]; readonly authoringRead: boolean }> = {};
      for (const dockerfile of containers) {
        const recipe = await readFile(dockerfile, 'utf8');
        const entry = /CMD \["node","\/app\/([^"]+)"\]/u.exec(recipe)?.[1];
        if (!entry) throw new Error(`NEUTRAL_CONTAINER_WITHOUT_NODE_ENTRY ${dockerfile}`);
        // The image root: every copied file lands at its image path below it.
        const root = await mkdtemp(join(clean, `${basename(dirname(dockerfile))}-`));
        const { context, files: selected } = await imageFiles(dockerfile);
        for (const [from, to] of selected) {
          await mkdir(dirname(join(root, to)), { recursive: true });
          await cp(join(context, from), join(root, to));
        }
        const app = join(root, 'app');
        const phases = join(app, '.phases');
        const result = await run(process.execPath, ['--import', probe, join(app, entry)],
          { cwd: app, env: { PATH: process.env.PATH ?? '', NEUTRAL_PHASES: phases }, timeout: 60_000, maxBuffer: 16 * 1024 * 1024 })
          .then(({ stdout, stderr }) => stdout + stderr, (failure: { stdout?: string; stderr?: string }) => `${failure.stdout ?? ''}${failure.stderr ?? ''}`);
        started[relative(outDir, dirname(dockerfile))] = {
          phases: await readFile(phases, 'utf8').then(text => text.split('\n').filter(Boolean), () => []),
          authoringRead: result.includes(source) || result.includes('ENOENT'),
        };
      }
      const evaluated = { phases: expect.arrayContaining(['main-module-entered']), authoringRead: false };
      expect(started).toEqual(Object.fromEntries(Object.keys(started).map(container => [container, evaluated])));
    } finally {
      await rm(work, { recursive: true, force: true });
      await rm(outDir, { recursive: true, force: true });
      await rm(clean, { recursive: true, force: true });
    }
  }, 900_000);
});

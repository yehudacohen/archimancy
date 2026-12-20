// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// C1435: multi-server function-native HTTP emission fans out concurrently into
// one shared compiler run directory. Emission must settle every server before the
// call returns or rejects, and ephemeral run cleanup must be deterministic, or the
// teardown races in-flight writes with EINVAL/ENOTEMPTY/ENOENT on macOS.

import { access, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  app,
  applicationGraphFor,
  IdentityProvider,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { type ApplicationGraph } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { cleanupCompilerOutputRun, createCompilerOutputRun, withCompilerOutputRun } from '../src/output-lifecycle.js';

const compilerTestEntrypoint = new URL('./application-http-run-dir-cleanup.vertical.test.ts', import.meta.url).pathname;
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

async function exists(path: string): Promise<boolean> {
  try { await access(path); return true; } catch { return false; }
}

function graphWithHttpServers(name: string, serverNames: readonly string[]): ApplicationGraph {
  const application = app(name, { namespace: name });
  application.provide(IdentityProvider, IdentityProvider.deterministic({
    mode: 'starter', application: name, subject: 'reader', audience: [name],
    catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
  }));
  const entries = pgTable(`${name}_entries`, { id: text('id').primaryKey() });
  const database = application.database.postgres('main', { schema: { entries } });
  application.model(entries, { name: 'Entry', database });
  for (const serverName of serverNames) {
    const api = application.http(serverName);
    api.post('health', `/${serverName}/health`, {
      input: type({}), output: type({ ok: 'boolean' }),
    }, async () => ({ ok: true })).public();
  }
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('No application graph');
  return graph;
}

describe('shared run-dir HTTP emission race (C1435)', () => {
  it('emits every server into one shared run directory deterministically and cleans the ephemeral run', async () => {
    const serverNames = ['administration', 'billing', 'artifact-downloads'];
    const root = await mkdtemp(join(tmpdir(), 'archimancy-http-run-dir-race-'));
    directories.push(root);
    for (let iteration = 1; iteration <= 3; iteration += 1) {
      const runRoot = join(root, `runs-${iteration}`);
      await withCompilerOutputRun({ root: runRoot, runId: `emit-${iteration}`, retention: 'ephemeral' }, async (run) => {
        const outDir = join(run.path, 'typekro', 'http');
        const artifacts = await emitGeneratedApplicationHttpServers({
          graph: graphWithHttpServers('run-dir-race', serverNames),
          outDir,
          entrypoint: compilerTestEntrypoint,
          executionTarget: 'local',
        });
        // Emission keeps graph-node order; the contract is that every server
        // settled into the shared run directory, so compare as sets.
        expect(artifacts.map((artifact) => artifact.name).sort()).toEqual([...serverNames].sort());
        for (const artifact of artifacts) {
          for (const path of [artifact.sourcePath, artifact.sourceMapPath, artifact.manifestPath, artifact.metafilePath]) {
            expect(await exists(path), `${path} (iteration ${iteration})`).toBe(true);
          }
        }
      });
      expect(await exists(join(runRoot, `emit-${iteration}`))).toBe(false);
    }
  }, 240_000);

  it('settles every sibling emission before rejecting so ephemeral cleanup cannot race in-flight writes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-http-run-dir-settle-'));
    directories.push(root);
    const run = await createCompilerOutputRun({ root, runId: 'failure-settles', retention: 'ephemeral' });
    const outDir = join(run.path, 'typekro', 'http');
    const graph = structuredClone(graphWithHttpServers('run-dir-settle', ['administration', 'billing'])) as ApplicationGraph;
    // Fail the first server inside its bundle build so its own subdirectory has
    // already been created and the sibling is still writing when the fan-out
    // rejects. A non-exhaustive settlement here reproduces the observed
    // ENOTEMPTY/ENOENT teardown races.
    const brokenServer = graph.nodes.find((node) => node.kind === 'server' && node.id === 'server.administration');
    if (!brokenServer || brokenServer.kind !== 'server') throw new Error('Missing administration server');
    // typecast-boundary: the authored route is proven function-native by the
    // graph shape below before its handler source is broken on purpose.
    const brokenRoute = (brokenServer.routes as unknown as readonly { readonly functionNative?: { readonly handler: { source: string } } }[])[0];
    if (!brokenRoute?.functionNative) throw new Error('Administration route is not function-native');
    brokenRoute.functionNative.handler.source = 'function broken((((';
    await expect(emitGeneratedApplicationHttpServers({
      graph,
      outDir,
      entrypoint: compilerTestEntrypoint,
      executionTarget: 'local',
    })).rejects.toThrow();
    // Every server's filesystem work has settled by now, so owned cleanup is
    // deterministic: it removes the tree exactly and reports nothing pending.
    await cleanupCompilerOutputRun(run);
    expect(await exists(run.path)).toBe(false);
  }, 240_000);
});

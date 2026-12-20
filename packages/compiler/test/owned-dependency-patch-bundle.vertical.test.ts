// A generated runtime bundles the application's own installed copy of a dependency, so the native runtime
// installation's patch entry never reaches it. An application whose install carries a pristine copy of an
// Archimancy-owned `name@version` still runs the owned patch: the bundle applies it to the files it reads.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build, type Plugin, type PluginBuild } from 'esbuild';
import type postgres from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';
import { closedQueryPostgresPlugin } from '../src/bundling/closed-query-postgres.js';
import { applyOwnedDependencyPatchHunks, parseOwnedDependencyPatch } from '../src/bundling/owned-dependency-patch-source.js';
import { ownedDependencyPatches } from '../src/bundling/owned-dependency-patches.js';
import { handlerSourceMetadataPlugin } from '../src/pipeline/entrypoint-handler-instrumentation.js';
import { startScriptedPostgresServer } from '../../runtime-postgres/test/fixtures/scripted-postgres-server.mjs';

const sharedPool = new URL('../../runtime-postgres/src/shared-pool.ts', import.meta.url).pathname;
const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A neutral application whose install holds the driver's pristine 3.4.9 files, whatever this repository installs. */
async function consumerWithPristineDriver() {
  const owned = ownedDependencyPatches.get('postgres@3.4.9');
  if (!owned) throw new Error('missing owned patch');
  const resolved = createRequire(import.meta.url).resolve('postgres');
  const installed = resolved.slice(0, resolved.lastIndexOf(sep + 'node_modules' + sep + 'postgres' + sep) + '/node_modules/postgres'.length);
  const root = await mkdtemp(join(await workspaceScratchRoot(), 'owned-patch-bundle-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const driver = join(root, 'node_modules', 'postgres');
  await mkdir(driver, { recursive: true });
  for (const member of ['package.json', 'src', 'cjs', 'cf']) await cp(join(installed, member), join(driver, member), { recursive: true });
  for (const [file, hunks] of parseOwnedDependencyPatch(owned)) {
    const current = await readFile(join(driver, file), 'utf8');
    // The repository's own install may already carry the owned patch; undo it to get the published bytes.
    const pristine = applyOwnedDependencyPatchHunks(current, hunks, true) ?? current;
    if (applyOwnedDependencyPatchHunks(pristine, hunks) === undefined) throw new Error('not the published driver: ' + file);
    await writeFile(join(driver, file), pristine);
  }
  const index = await readFile(join(driver, 'src', 'index.js'), 'utf8');
  expect(index).toContain('open.shift()');
  expect(index).not.toContain('archimancyQueryCodecs');
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-consumer', type: 'module', dependencies: { postgres: '3.4.9' } }));
  await writeFile(join(root, 'application.ts'), 'export {};\n');
  return root;
}

async function bundle(root: string, plugins: Plugin[], contents: string) {
  const outfile = join(root, 'out', `bundle-${cleanups.length}.mjs`), entry = join(root, `entry-${cleanups.length}.ts`);
  await writeFile(entry, contents);
  await build({
    entryPoints: [entry], outfile, bundle: true, format: 'esm', platform: 'node', target: 'node22',
    logLevel: 'silent', plugins,
  });
  return { source: await readFile(outfile, 'utf8'), outfile };
}

function expectPatchedDriver(source: string) {
  expect(source).toContain('archimancyQueryCodecs = true');
  expect(source).toContain('open.pop()');
  expect(source).not.toContain('open.shift()');
  expect(source).toContain('options.shared.typesFetched = true');
  expect(source).toMatch(/if \(!socket\)\s*return queryError\(q, Errors\.connection\("CONNECTION_CLOSED"/u);
}

describe('Archimancy-owned dependency patches in a generated runtime bundle', () => {
  it('bundles the patched driver from a pristine install, so a relational lease shares the one pool', async () => {
    const root = await consumerWithPristineDriver();
    const { source, outfile } = await bundle(root, [handlerSourceMetadataPlugin(join(root, 'application.ts'), { includeMaintainedPackages: false })],
      `export { default as driver } from 'postgres';\nexport { leaseApplicationPostgresPool } from ${JSON.stringify(sharedPool)};\n`);
    expectPatchedDriver(source);

    // static-import-exception: the bundle this test built is the module under test.
    // typecast: it exports the driver and the shared pool lease; static-import-exception: as above.
    const loaded = await import(pathToFileURL(outfile).href) as {
      driver: typeof postgres;
      leaseApplicationPostgresPool: typeof import('../../runtime-postgres/src/shared-pool.js').leaseApplicationPostgresPool;
    };
    const server = await startScriptedPostgresServer();
    cleanups.push(() => server.close());
    const url = `postgres://probe@127.0.0.1:${server.port}/probe`;
    const lease = (codecs: 'native' | 'relational') => {
      const client = loaded.leaseApplicationPostgresPool(loaded.driver, url, {
        codecs, connectionKey: 'bundled', connection: { max: 1, fetch_types: false, onnotice: () => {} },
      });
      cleanups.push(() => client.end({ timeout: 1 }));
      return client;
    };
    const native = lease('native');
    const relational = lease('relational');
    const [relationalRow] = await relational.unsafe('select now() as stamp');
    const [nativeRow] = await native.unsafe('select now() as stamp');

    expect(relationalRow?.stamp).toBe('2026-01-02 03:04:05+00');
    expect(nativeRow?.stamp).toBeInstanceOf(Date);
    expect(server.sessions).toHaveLength(1);
  });

  it('bundles the patched driver a query runtime selects for its own queries', async () => {
    const root = await consumerWithPristineDriver();
    // As in an application's install, the query runtime's driver import resolves to the application's copy.
    const installed = { name: 'neutral-install', setup(context: PluginBuild) {
      context.onResolve({ filter: /^postgres$/ }, () => ({ path: join(root, 'node_modules', 'postgres', 'src', 'index.js') }));
    } };
    const { source } = await bundle(root, [closedQueryPostgresPlugin(), installed],
      `import { createApplicationPostgresQueryRuntime } from '@archimancy/runtime-postgres/query-runtime';\nexport default createApplicationPostgresQueryRuntime;\n`);
    expectPatchedDriver(source);
  });

  it('keeps a copy whose bytes are not the published ones, as the application\'s own patch wins', async () => {
    const root = await consumerWithPristineDriver();
    const index = join(root, 'node_modules', 'postgres', 'src', 'index.js');
    await writeFile(index, (await readFile(index, 'utf8')).replace('open.shift()', 'open.shift() /* own */'));
    const { source } = await bundle(root, [handlerSourceMetadataPlugin(join(root, 'application.ts'), { includeMaintainedPackages: false })],
      `export { default } from 'postgres';\n`);
    expect(source).not.toContain('archimancyQueryCodecs');
    expect(source).toContain('open.shift()');
  });

  it('fetches pg_catalog.pg_type at most once per pool across connection closes and reconnects', async () => {
    const root = await consumerWithPristineDriver();
    const { source, outfile } = await bundle(root, [handlerSourceMetadataPlugin(join(root, 'application.ts'), { includeMaintainedPackages: false })],
      `export { default as driver } from 'postgres';\n`);
    expectPatchedDriver(source);

    // typecast: dynamically imported test bundle exports the patched postgres driver; static-import-exception: the bundle this test built is the module under test.
    const loaded = await import(pathToFileURL(outfile).href) as { driver: typeof postgres };
    const server = await startScriptedPostgresServer();
    cleanups.push(() => server.close());
    const client = loaded.driver(`postgres://probe@127.0.0.1:${server.port}/probe`, {
      max: 1,
      fetch_types: true,
      prepare: false,
      onnotice: () => {},
    });
    cleanups.push(() => client.end({ timeout: 1 }));

    await client.unsafe('select 1');
    expect(server.sessions).toHaveLength(1);
    expect(server.sessions[0]?.statements.filter(s => s.includes('pg_catalog.pg_type'))).toHaveLength(1);

    // Simulate idle close / backend recycle and reconnect twice on the same pool.
    server.sessions[0]?.socket.end();
    await new Promise(resolve => setTimeout(resolve, 40));
    await client.unsafe('select 2');

    server.sessions[1]?.socket.end();
    await new Promise(resolve => setTimeout(resolve, 40));
    await client.unsafe('select 3');

    expect(server.sessions.length).toBeGreaterThanOrEqual(3);
    const totalTypeFetches = server.sessions
      .flatMap(session => session.statements)
      .filter(statement => statement.includes('pg_catalog.pg_type'));
    expect(totalTypeFetches).toHaveLength(1);
  });
});

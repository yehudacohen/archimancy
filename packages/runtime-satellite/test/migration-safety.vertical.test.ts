// Design 3.3 and 9 P1: the supervisor's pre-migration snapshot, the restore after a
// failed start, and the export-and-replay import behind a signed rollback.
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { localApplicationMigrationSteps } from '@archimancy/compiler/local-framework-schema';
import { afterEach, describe, expect, test } from 'vitest';
import { composeSatelliteRuntime, type SatelliteRuntime } from '../src/compose.js';
import { createSatelliteDataSnapshots, createSatelliteMigrationSafety } from '../src/data-snapshots.js';
import { openSatelliteReleaseChannel, satelliteReleaseSourceFromStorage } from '../src/release-channel.js';
import { issueSatelliteRollbackInstruction } from '../src/release-repository.js';
import { createSatelliteUpdater, type SatelliteInstalledRelease } from '../src/release-updater.js';
import { pipeline, satellite } from './release-support.js';
import { closeAll, credentials, dataDirectory, installIdentity, notedIds, rows, setCounter } from './support.js';

const pgliteTimeout = { timeout: 60_000 };

type Steps = Awaited<ReturnType<typeof localApplicationMigrationSteps>>;

const base = () => readFile(new URL('./fixtures/neutral-ledger/migrations/0000.sql', import.meta.url), 'utf8');

/** Each release's migration steps: 1.0.0 is the fixture; later releases add steps. */
async function releaseSteps(added: Record<string, readonly { key: string; sql: string }[]>): Promise<Record<string, Steps>> {
  const sql = await base();
  const steps: Record<string, Steps> = { '1.0.0': localApplicationMigrationSteps([{ key: '0000', sql }]) };
  for (const [version, extra] of Object.entries(added)) steps[version] = localApplicationMigrationSteps([{ key: '0000', sql }, ...extra]);
  return steps;
}

let running: SatelliteRuntime | undefined;
afterEach(async () => {
  await running?.close();
  running = undefined;
  await closeAll();
});

/** A supervised install: the release's binary is "started" by composing the runtime on the install's data directory. */
async function supervised(p: Awaited<ReturnType<typeof pipeline>>, steps: Record<string, Steps>, options: { readonly safety?: boolean; readonly freeBytes?: () => number } = {}) {
  const home = await dataDirectory();
  const data = join(home, 'data');
  const binary = join(home, 'installed', 'field');
  await mkdir(join(home, 'installed'), { recursive: true });
  await writeFile(binary, 'satellite binary 1.0.0');
  const started: string[] = [];
  const snapshots = createSatelliteDataSnapshots({
    dataDirectory: join(data, 'pglite'), directory: join(home, 'snapshots'),
    ...(options.freeBytes ? { freeBytes: async () => options.freeBytes?.() ?? 0 } : {}),
  });
  const safety = createSatelliteMigrationSafety({ snapshots, dataDirectory: join(data, 'pglite') });
  const start = async (release: SatelliteInstalledRelease) => {
    started.push(release.version);
    const migrations = steps[release.version];
    if (!migrations) throw new Error(`no steps for ${release.version}`);
    running = await composeSatelliteRuntime({
      applicationId: 'neutral-satellite-ledger', install: installIdentity, credentials: credentials(),
      uses: { models: true, events: true }, dataDirectory: data, migrations,
    });
    return true;
  };
  const stop = async () => {
    await running?.close();
    running = undefined;
  };
  const channel = await openSatelliteReleaseChannel({ source: satelliteReleaseSourceFromStorage(p.store, satellite), metadataDir: join(home, 'trust'), trustedRoot: p.root });
  const updater = createSatelliteUpdater({
    channel, platform: 'linux-x64', releaseChannel: 'stable', installDir: join(home, 'install'),
    installed: { version: '1.0.0', path: binary }, start, stop,
    ...(options.safety === false ? {} : { beforeUpgrade: safety.beforeUpgrade, beforeDowngrade: safety.beforeDowngrade }),
  });
  await start({ version: '1.0.0', path: binary });
  started.splice(0);
  return { updater, started, snapshots, current: () => {
    if (!running) throw new Error('no release is running');
    return running;
  } };
}

const history = (runtime: SatelliteRuntime) => rows(runtime, 'SELECT kind, key FROM archimancy_satellite_migrations ORDER BY position');
const tables = async (runtime: SatelliteRuntime) => (await rows(runtime, "SELECT table_name FROM information_schema.tables WHERE table_schema = current_schema() ORDER BY 1")).map(row => String(row.table_name));

describe('migration safety on the supervisor (design 3.3)', pgliteTimeout, () => {
  test('a migration that fails midway restores the snapshot, and the previous release runs on its own data', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    // 1.1.0's first new step commits, its second fails: the directory is half migrated.
    const steps = await releaseSteps({ '1.1.0': [{ key: '0001', sql: 'CREATE TABLE neutral_added (id text PRIMARY KEY);' }, { key: '0002', sql: 'SELECT 1 / 0;' }] });
    const install = await supervised(p, steps);
    await setCounter(install.current(), 'op-1', { counterId: 'c-1', value: 1 });
    const before = await history(install.current());
    const outbox = await notedIds(install.current());

    expect(await install.updater.run()).toEqual({ outcome: 'start-failed', version: '1.1.0', restored: '1.0.0' });
    expect(install.started).toEqual(['1.1.0', '1.0.0']);
    // Back on 1.0.0's data exactly: no half-applied step, the same rows and events.
    expect(await history(install.current())).toEqual(before);
    expect(await tables(install.current())).not.toContain('neutral_added');
    expect(await rows(install.current(), 'SELECT id, value FROM neutral_counters')).toEqual([{ id: 'c-1', value: 1 }]);
    expect(await notedIds(install.current())).toEqual(outbox);
    expect(await install.snapshots.list()).toMatchObject([{ version: '1.0.0' }]);
  });

  test('control: without the snapshot, the previous release refuses the half-migrated directory', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    const steps = await releaseSteps({ '1.1.0': [{ key: '0001', sql: 'CREATE TABLE neutral_added (id text PRIMARY KEY);' }, { key: '0002', sql: 'SELECT 1 / 0;' }] });
    const install = await supervised(p, steps, { safety: false });
    expect(await install.updater.run()).toEqual({ outcome: 'start-failed-unrecovered', version: '1.1.0', previous: '1.0.0' });
  });

  test('a signed rollback restores the older release\'s snapshot and replays the newer release\'s rows, keeping every envelope id', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    // 1.1.0 changes no table shape (an index), so 1.0.0's tables hold its rows unchanged.
    const steps = await releaseSteps({ '1.1.0': [{ key: '0001', sql: 'CREATE INDEX neutral_counter_changes_operated_at ON neutral_counter_changes (operated_at);' }] });
    const install = await supervised(p, steps);
    await setCounter(install.current(), 'op-1', { counterId: 'c-1', value: 1 });
    expect(await install.updater.run()).toEqual({ outcome: 'updated', from: '1.0.0', to: '1.1.0' });
    await setCounter(install.current(), 'op-2', { counterId: 'c-1', value: 2 });
    await setCounter(install.current(), 'op-3', { counterId: 'c-1', value: 3 });
    const ids = await notedIds(install.current());
    expect(ids).toHaveLength(3);

    await issueSatelliteRollbackInstruction({ storage: p.store, satellite, signers: p.signers, channel: 'stable', platform: 'linux-x64', toVersion: '1.0.0', reason: '1.1.0 misbehaves', now: p.now });
    expect(await install.updater.run()).toEqual({ outcome: 'rolled-back-by-instruction', from: '1.1.0', to: '1.0.0' });

    const restored = install.current();
    expect((await history(restored)).map(row => row.key)).not.toContain('0001');
    expect(await rows(restored, "SELECT indexname FROM pg_indexes WHERE indexname = 'neutral_counter_changes_operated_at'")).toEqual([]);
    // Rows written on 1.1.0 came back as written; nothing was re-executed.
    expect(await notedIds(restored)).toEqual(ids);
    expect(await rows(restored, 'SELECT value FROM neutral_counters')).toEqual([{ value: 3 }]);
    expect(await setCounter(restored, 'op-3', { counterId: 'c-1', value: 3 })).toMatchObject({ replayed: true });
  });

  test('a rollback the older tables can\'t hold is refused and undone: the newer release keeps its rows, and the fix is forward', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    const steps = await releaseSteps({ '1.1.0': [{ key: '0001', sql: 'ALTER TABLE neutral_counters ADD COLUMN label text;' }] });
    const install = await supervised(p, steps);
    expect(await install.updater.run()).toMatchObject({ outcome: 'updated', to: '1.1.0' });
    await setCounter(install.current(), 'op-1', { counterId: 'c-1', value: 1 });
    const ids = await notedIds(install.current());

    await issueSatelliteRollbackInstruction({ storage: p.store, satellite, signers: p.signers, channel: 'stable', platform: 'linux-x64', toVersion: '1.0.0', reason: 'try it', now: p.now });
    expect(await install.updater.run()).toEqual({ outcome: 'rollback-refused', version: '1.0.0', reason: 'SATELLITE_ROW_IMPORT_REFUSED' });
    expect(install.started.at(-1)).toBe('1.1.0');
    expect((await history(install.current())).map(row => row.key)).toContain('0001');
    expect(await notedIds(install.current())).toEqual(ids);
    // The instruction is spent: no retry loop.
    expect(await install.updater.run()).toEqual({ outcome: 'current', version: '1.1.0' });
  });

  test('no room for the snapshot defers the update: the current release serves again and the next pass retries', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    let free = 0;
    const steps = await releaseSteps({ '1.1.0': [{ key: '0001', sql: 'CREATE INDEX neutral_counters_value ON neutral_counters (value);' }] });
    const install = await supervised(p, steps, { freeBytes: () => free });
    await setCounter(install.current(), 'op-1', { counterId: 'c-1', value: 1 });

    expect(await install.updater.run()).toEqual({ outcome: 'update-deferred', version: '1.1.0', reason: 'SATELLITE_SNAPSHOT_DISK_SPACE' });
    expect(install.started).toEqual(['1.0.0']);
    expect(await install.updater.state()).toMatchObject({ current: { version: '1.0.0' }, staged: { version: '1.1.0' } });
    expect(await install.snapshots.list()).toEqual([]);
    expect(await rows(install.current(), 'SELECT value FROM neutral_counters')).toEqual([{ value: 1 }]);

    free = Number.MAX_SAFE_INTEGER;
    expect(await install.updater.run()).toEqual({ outcome: 'updated', from: '1.0.0', to: '1.1.0' });
  });

  test('keeps the newest snapshots only, refuses an empty data directory, and survives a crash mid-restore', async () => {
    const home = await dataDirectory();
    const data = join(home, 'pglite');
    const snapshots = createSatelliteDataSnapshots({ dataDirectory: data, directory: join(home, 'snapshots'), keep: 2 });
    await expect(snapshots.take({ version: '1.0.0' })).rejects.toMatchObject({ code: 'SATELLITE_SNAPSHOT_NO_DATA' });
    await mkdir(data);
    for (const version of ['1.0.0', '1.1.0', '1.2.0', '1.3.0']) {
      await writeFile(join(data, 'marker'), version);
      await snapshots.take({ version });
    }
    expect((await snapshots.list()).map(snapshot => snapshot.version)).toEqual(['1.3.0', '1.2.0']);
    expect(await readdir(join(home, 'snapshots'))).toHaveLength(2);

    // A restore left uncommitted (a crash before `commit`) is undone by the next snapshot call.
    const older = await snapshots.latestFor('1.2.0');
    if (!older) throw new Error('expected the 1.2.0 snapshot');
    await writeFile(join(data, 'marker'), 'live');
    await snapshots.restore(older);
    expect(await readFile(join(data, 'marker'), 'utf8')).toBe('1.2.0');
    await snapshots.take({ version: '1.4.0' });
    expect(await readFile(join(data, 'marker'), 'utf8')).toBe('live');
  });

  test('a crash between a restore\'s two renames is reversed before the next store opens, so it never starts on empty data', async () => {
    const home = await dataDirectory();
    const migrations = localApplicationMigrationSteps([{ key: '0000', sql: await base() }]);
    const open = () => composeSatelliteRuntime({
      applicationId: 'neutral-satellite-ledger', install: installIdentity, credentials: credentials(),
      uses: { models: true, events: true }, dataDirectory: home, migrations,
    });
    running = await open();
    await setCounter(running, 'op-1', { counterId: 'c-1', value: 7 });
    await running.close();
    // The restore moved the data aside, then the process died before the restored copy moved in.
    await rename(join(home, 'pglite'), join(home, 'pglite.replaced'));
    await mkdir(join(home, 'pglite.restoring'));
    running = await open();
    expect(await rows(running, 'SELECT id, value FROM neutral_counters')).toEqual([{ id: 'c-1', value: 7 }]);
    expect((await readdir(home)).sort()).toEqual(['pglite']);
  });
});

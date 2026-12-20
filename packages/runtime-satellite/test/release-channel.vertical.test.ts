import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { satelliteReleaseSbom, satelliteSbomComponentsFromBunLock, sha256Hex } from '../src/release-attestation.js';
import { createSatelliteReleaseCatalog, SatelliteReleaseNotDownloadable } from '../src/release-catalog.js';
import { openSatelliteReleaseChannel, SatelliteReleaseChannelError, satelliteReleaseSourceFromStorage } from '../src/release-channel.js';
import {
  createSatelliteReleaseDevSigner,
  issueSatelliteRollbackInstruction,
  refreshSatelliteReleaseTimestamp,
  satelliteReleasePrefix,
} from '../src/release-repository.js';
import { createSatelliteUpdater, type SatelliteInstalledRelease } from '../src/release-updater.js';
import { compareSatelliteVersions } from '../src/release-version.js';
import { days, pipeline, satellite } from './release-support.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

async function directory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-release-'));
  roots.push(root);
  return root;
}

/** An install: the trusted root it shipped with, its update loop and a supervisor that "starts" binaries. */
async function install(p: Awaited<ReturnType<typeof pipeline>>, options: { readonly approval?: 'automatic' | 'manual'; readonly failToStart?: readonly string[] } = {}) {
  const home = await directory();
  const binary = join(home, 'installed', 'field');
  await mkdir(join(home, 'installed'), { recursive: true });
  await writeFile(binary, 'satellite binary 1.0.0');
  const started: string[] = [];
  const downgrades: { from: string; to: string; reason: string }[] = [];
  const channel = await openSatelliteReleaseChannel({ source: satelliteReleaseSourceFromStorage(p.store, satellite), metadataDir: join(home, 'trust'), trustedRoot: p.root });
  const updater = createSatelliteUpdater({
    channel, platform: 'linux-x64', releaseChannel: 'stable', installDir: join(home, 'install'),
    installed: { version: '1.0.0', path: binary },
    ...(options.approval ? { approval: options.approval } : {}),
    async start(release: SatelliteInstalledRelease) {
      started.push(release.version);
      // The supervisor runs the binary; here it must be the signed bytes for that version.
      expect(await readFile(release.path, 'utf8')).toBe(`satellite binary ${release.version}`);
      return !options.failToStart?.includes(release.version);
    },
    async beforeDowngrade(change) { downgrades.push({ from: change.from.version, to: change.to.version, reason: change.reason }); },
  });
  return { home, updater, started, downgrades, channel };
}

async function code(promise: Promise<unknown>): Promise<string | undefined> {
  const error = await promise.then(() => undefined, (caught: unknown) => caught);
  return error instanceof SatelliteReleaseChannelError ? error.code : String(error);
}

describe('satellite releases and updates (G17, design 2.4, 3.3, 3.7)', () => {
  test('the hub lists the newest verified release and signs a short-lived download with the store\'s own signer', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    const published = await p.publish('1.1.0');
    await p.publish('1.0.5', { platform: 'macos-arm64' });
    const catalog = await createSatelliteReleaseCatalog({ satellite, storage: p.store, trustedRoot: p.root, metadataDir: await directory() });
    const release = await catalog.latest({ platform: 'linux-x64', channel: 'stable' });
    expect(release).toMatchObject({ satellite, version: '1.1.0', platform: 'linux-x64', channel: 'stable', fileName: 'field', sha256: published.sha256, distribution: 'download' });
    expect(await catalog.latest({ platform: 'windows-x64', channel: 'stable' })).toBeUndefined();
    const download = await release?.signDownload({ expiresInSeconds: 900 });
    expect(download?.url).toContain(`${satelliteReleasePrefix(satellite)}/targets/stable/linux-x64/1.1.0/${published.sha256}.field`);
    expect(p.store.signed).toEqual([{ key: expect.stringContaining('/1.1.0/'), ttlSeconds: 900 }]);
    // The hub holds no release key: nothing it reads lets it sign, and it wrote nothing.
    expect([...p.store.objects.keys()].some(key => key.includes('key'))).toBe(false);

    await p.publish('1.2.0', { distribution: 'app-store' });
    const appStore = await catalog.latest({ platform: 'linux-x64', channel: 'stable' });
    expect(appStore).toMatchObject({ version: '1.2.0', distribution: 'app-store', storeUrl: 'https://apps.example.test/field' });
    await expect(appStore?.signDownload({ expiresInSeconds: 900 })).rejects.toBeInstanceOf(SatelliteReleaseNotDownloadable);
  });

  test('each release carries a signed SBOM and build provenance naming the artifact', async () => {
    const p = await pipeline();
    const published = await p.publish('1.0.0');
    const view = await (await openSatelliteReleaseChannel({ source: satelliteReleaseSourceFromStorage(p.store, satellite), metadataDir: await directory(), trustedRoot: p.root })).refresh();
    const [release] = view.releases;
    if (!release) throw new Error('expected a release');
    const sbom = await view.attachment(release.info.sbom);
    expect(sbom).toMatchObject({ bomFormat: 'CycloneDX', specVersion: '1.6', metadata: { component: { name: satellite, version: '1.0.0', hashes: [{ alg: 'SHA-256', content: published.sha256 }] } } });
    const provenance = await view.attachment(release.info.provenance);
    expect(provenance).toMatchObject({
      _type: 'https://in-toto.io/Statement/v1', predicateType: 'https://slsa.dev/provenance/v1',
      subject: [{ name: 'field', digest: { sha256: published.sha256 } }],
      predicate: { runDetails: { byproducts: [{ digest: { sha256: sha256Hex(JSON.stringify(sbom)) } }] } },
    });
  });

  test('the SBOM covers the satellite package\'s whole dependency closure from the lockfile', async () => {
    const lock = await readFile(new URL('../../../bun.lock', import.meta.url), 'utf8');
    const components = satelliteSbomComponentsFromBunLock(lock, 'packages/runtime-satellite');
    const names = components.map(component => component.name);
    for (const name of ['tuf-js', '@tufjs/models', 'make-fetch-happen', 'hash-wasm', '@archimancy/core', '@archimancy/identity']) expect(names).toContain(name);
    expect(components.find(component => component.name === 'tuf-js')).toMatchObject({ version: '4.1.0', source: 'registry', integrity: expect.stringMatching(/^sha512-/u) });
    expect(components.find(component => component.name === '@archimancy/core')).toMatchObject({ source: 'workspace' });
    const sbom = satelliteReleaseSbom({ satellite, version: '1.0.0', artifact: { fileName: 'field', sha256: 'c'.repeat(64) }, components, createdAt: new Date('2026-12-06T00:00:00.000Z') });
    expect(JSON.stringify(sbom)).toContain('pkg:npm/%40tufjs/models@4.1.0');
  });

  test('an install updates to a newer signed release, and a channel only moves forward', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    const i = await install(p);
    expect(await i.updater.run()).toEqual({ outcome: 'current', version: '1.0.0' });
    await p.publish('1.1.0');
    expect(await i.updater.run()).toEqual({ outcome: 'updated', from: '1.0.0', to: '1.1.0' });
    expect(i.started).toEqual(['1.1.0']);
    expect(await i.updater.state()).toMatchObject({ current: { version: '1.1.0' }, previous: { version: '1.0.0' } });
    await expect(p.publish('1.1.0')).rejects.toThrow('not newer');
    await expect(p.publish('1.0.9')).rejects.toThrow('not newer');
  });

  test('the supervisor checks on a schedule and reports each pass', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    const i = await install(p);
    const controller = new AbortController();
    const results: unknown[] = [];
    await i.updater.schedule({
      intervalMs: 5,
      signal: controller.signal,
      random: () => 0,
      onResult: result => {
        results.push(result);
        if (results.length === 2) controller.abort();
      },
      onError: error => { throw error; },
    });
    expect(results).toEqual([{ outcome: 'updated', from: '1.0.0', to: '1.1.0' }, { outcome: 'current', version: '1.1.0' }]);
  });

  test('a tampered artifact is refused and nothing is installed', async () => {
    const p = await pipeline();
    const published = await p.publish('1.1.0');
    const key = [...p.store.objects.keys()].find(candidate => candidate.endsWith(`${published.sha256}.field`));
    if (!key) throw new Error('expected the artifact');
    const i = await install(p);
    // Longer than signed, or the same length with other bytes: both refused.
    p.store.objects.set(key, Buffer.from('satellite binary 1.1.0 with a backdoor'));
    expect(await code(i.updater.run())).toBe('SATELLITE_RELEASE_TARGET_INVALID');
    p.store.objects.set(key, Buffer.from('satellite binary 6.6.6'));
    expect(await code(i.updater.run())).toBe('SATELLITE_RELEASE_TARGET_INVALID');
    expect(await i.updater.state()).toMatchObject({ current: { version: '1.0.0' } });
    expect(i.started).toEqual([]);
  });

  test('metadata not signed by the release role, rolled-back metadata and frozen metadata are refused', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    const i = await install(p);
    await i.updater.run();
    const before = new Map(p.store.objects);

    // A compromised hub (or anyone without the targets key) signs a release itself.
    await p.publish('6.6.6', { signers: { ...p.signers, targets: createSatelliteReleaseDevSigner() } });
    expect(await code(i.updater.run())).toBe('SATELLITE_RELEASE_SIGNATURE_INVALID');
    p.store.objects.clear();
    for (const [key, value] of before) p.store.objects.set(key, value);

    // The install trusted a newer timestamp; serving the older one again is a rollback attack.
    await p.publish('1.1.0');
    expect(await i.updater.check()).toMatchObject({ outcome: 'staged', version: '1.1.0' });
    p.store.objects.clear();
    for (const [key, value] of before) p.store.objects.set(key, value);
    expect(await code(i.updater.check())).toBe('SATELLITE_RELEASE_METADATA_ROLLBACK');

    // A freeze: the repository stops at metadata whose timestamp has expired.
    const frozen = await pipeline({ now: new Date(Date.now() - days(10)) });
    await frozen.publish('1.0.0', { now: new Date(Date.now() - days(3)) });
    const stuck = await install(frozen);
    expect(await code(stuck.updater.run())).toBe('SATELLITE_RELEASE_METADATA_EXPIRED');
    // The pipeline's scheduled timestamp refresh ends the freeze.
    await refreshSatelliteReleaseTimestamp({ storage: frozen.store, satellite, signer: frozen.signers.timestamp, now: new Date() });
    expect(await stuck.updater.run()).toEqual({ outcome: 'current', version: '1.0.0' });
  });

  test('a release that fails to start is rolled back and never retried; a newer one still updates', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    const i = await install(p, { failToStart: ['1.1.0'] });
    expect(await i.updater.run()).toEqual({ outcome: 'start-failed', version: '1.1.0', restored: '1.0.0' });
    expect(i.started).toEqual(['1.1.0', '1.0.0']);
    expect(i.downgrades).toEqual([{ from: '1.1.0', to: '1.0.0', reason: 'failed-start' }]);
    expect(await i.updater.state()).toMatchObject({ current: { version: '1.0.0' }, failed: ['1.1.0'] });
    expect(await i.updater.run()).toEqual({ outcome: 'current', version: '1.0.0' });
    await p.publish('1.2.0');
    expect(await i.updater.run()).toEqual({ outcome: 'updated', from: '1.0.0', to: '1.2.0' });
  });

  test('an install goes back to an older release only on a signed rollback instruction', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    const i = await install(p);
    expect(await i.updater.run()).toMatchObject({ outcome: 'updated', to: '1.1.0' });
    // An instruction for a version never published is refused by the pipeline.
    await expect(issueSatelliteRollbackInstruction({ storage: p.store, satellite, signers: p.signers, channel: 'stable', platform: 'linux-x64', toVersion: '0.1.0', reason: 'bad', now: p.now })).rejects.toThrow('never published');

    const instruction = await issueSatelliteRollbackInstruction({ storage: p.store, satellite, signers: p.signers, channel: 'stable', platform: 'linux-x64', toVersion: '1.0.0', reason: '1.1.0 corrupts receipts', now: p.now });
    // An edited instruction (unsigned bytes) is refused.
    const key = [...p.store.objects.keys()].find(candidate => candidate.endsWith('.rollback.json'));
    if (!key) throw new Error('expected the instruction');
    const genuine = p.store.objects.get(key);
    p.store.objects.set(key, Buffer.from(JSON.stringify({ ...instruction, toVersion: '0.1.0' })));
    expect(await code(i.updater.run())).toBe('SATELLITE_RELEASE_TARGET_INVALID');
    if (genuine) p.store.objects.set(key, genuine);

    expect(await i.updater.run()).toEqual({ outcome: 'rolled-back-by-instruction', from: '1.1.0', to: '1.0.0' });
    expect(i.downgrades).toEqual([{ from: '1.1.0', to: '1.0.0', reason: 'instruction' }]);
    // 1.1.0 stays held back; the instruction is honoured once.
    expect(await i.updater.run()).toEqual({ outcome: 'current', version: '1.0.0' });
    await p.publish('1.2.0');
    expect(await i.updater.run()).toEqual({ outcome: 'updated', from: '1.0.0', to: '1.2.0' });
  });

  test('with manual approval, a staged update waits for the local admin', async () => {
    const p = await pipeline();
    await p.publish('1.0.0');
    await p.publish('1.1.0');
    const i = await install(p, { approval: 'manual' });
    expect(await i.updater.run()).toEqual({ outcome: 'awaiting-approval', version: '1.1.0', kind: 'update' });
    expect(await i.updater.apply()).toEqual({ outcome: 'awaiting-approval', version: '1.1.0', kind: 'update' });
    expect(i.started).toEqual([]);
    await expect(i.updater.approve('9.9.9')).rejects.toThrow('No staged release');
    await i.updater.approve('1.1.0');
    expect(await i.updater.apply()).toEqual({ outcome: 'updated', from: '1.0.0', to: '1.1.0' });
  });

  test('release versions order by semver, prereleases first', () => {
    const versions = ['1.10.0', '1.2.0', '1.2.0-rc.10', '1.2.0-rc.2', '0.9.9', '1.2.0-beta'];
    expect([...versions].sort(compareSatelliteVersions)).toEqual(['0.9.9', '1.2.0-beta', '1.2.0-rc.2', '1.2.0-rc.10', '1.2.0', '1.10.0']);
    expect(() => compareSatelliteVersions('1.2', '1.2.0')).toThrow('Unexpected release version');
  });
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from 'vitest';
import { readSatelliteInstallConfig, satelliteInstallConfigPath } from '../src/install-main.js';

const directories: string[] = [];
afterAll(async () => {
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

async function configFile(value: unknown): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-install-config-'));
  directories.push(directory);
  const path = join(directory, 'satellite.json');
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  return path;
}

describe('the install config of a satellite binary', () => {
  test('resolves relative directories from the config file and keeps only declared fields', async () => {
    const path = await configFile({ hub: 'https://hub.example.test', dataDirectory: 'data', credentials: { kind: 'file', directory: 'keys' }, labels: { register: 'front' } });
    const directory = join(path, '..');
    expect(await readSatelliteInstallConfig(path)).toEqual({
      hub: 'https://hub.example.test', dataDirectory: join(directory, 'data'), credentials: { kind: 'file', directory: join(directory, 'keys') }, labels: { register: 'front' },
    });
    expect(await readSatelliteInstallConfig(await configFile({ hub: 'https://hub.example.test', dataDirectory: '/var/lib/install', basePath: '/edge', credentials: { kind: 'keychain', service: 'neutral-install' } })))
      .toEqual({ hub: 'https://hub.example.test', basePath: '/edge', dataDirectory: '/var/lib/install', credentials: { kind: 'keychain', service: 'neutral-install' } });
  });

  test.each([
    ['an unknown field', { hub: 'https://hub.example.test', dataDirectory: 'data', token: 'x' }],
    ['a hub that is not a URL', { hub: 'hub', dataDirectory: 'data' }],
    ['a relative base path', { hub: 'https://hub.example.test', dataDirectory: 'data', basePath: 'edge' }],
    ['an unknown credential store', { hub: 'https://hub.example.test', dataDirectory: 'data', credentials: { kind: 'env' } }],
    ['a section that is not an object', { hub: 'https://hub.example.test', dataDirectory: 'data', devices: ['receipt'] }],
    ['text that is not JSON', 'hub='],
  ])('refuses %s', async (_label, value) => {
    await expect(readSatelliteInstallConfig(await configFile(value))).rejects.toMatchObject({ code: 'SATELLITE_INSTALL_CONFIG_INVALID' });
  });

  test("keeps the sections a release's host pieces read, as written; each piece validates its own at start", async () => {
    const devices = { receipt: { category: 'receipt-printer', transport: { kind: 'tcp', host: '192.0.2.10', port: 9100 }, columns: 48 } };
    const config = await readSatelliteInstallConfig(await configFile({ hub: 'https://hub.example.test', dataDirectory: '/var/lib/install', devices }));
    expect(config.sections).toEqual({ devices });
  });

  test('takes --config, then ARCHIMANCY_SATELLITE_CONFIG, then satellite.json beside the binary', () => {
    expect(satelliteInstallConfigPath(['--config', '/etc/install.json'], {}, '/opt/install/satellite')).toBe('/etc/install.json');
    expect(satelliteInstallConfigPath([], { ARCHIMANCY_SATELLITE_CONFIG: '/etc/other.json' }, '/opt/install/satellite')).toBe('/etc/other.json');
    expect(satelliteInstallConfigPath([], {}, '/opt/install/satellite')).toBe('/opt/install/satellite.json');
  });
});

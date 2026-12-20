// G8: the satellite's CredentialStore backends pass the framework conformance suite.
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { inspectApplicationCredentialStoreConformance } from '../../testing/src/credential-store-conformance.js';
import { createFileCredentialStore, createKeychainCredentialStore } from '../src/credentials.js';
import { createMemorySatelliteCredentialStore } from '../src/testing.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });

function failures(report: { checks: readonly { passed: boolean; id: string; message: string }[] }) {
  return report.checks.filter(check => !check.passed).map(check => `${check.id}: ${check.message}`).join('\n');
}

describe('satellite credential stores', () => {
  test('the in-memory store passes the CredentialStore contract', async () => {
    const store = createMemorySatelliteCredentialStore();
    const report = await inspectApplicationCredentialStoreConformance({ name: 'memory', createStore: () => store });
    expect(report.ok, failures(report)).toBe(true);
  });

  test('the file store passes the contract and keeps its directory and files private to the user', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-credentials-'));
    roots.push(root);
    const directory = join(root, 'credentials');
    const report = await inspectApplicationCredentialStoreConformance({ name: 'file', createStore: () => createFileCredentialStore({ directory }) });
    expect(report.ok, failures(report)).toBe(true);
    const store = createFileCredentialStore({ directory });
    await store.set('archimancy.satellite/install-key', 'k'.repeat(32));
    expect((await stat(directory)).mode & 0o777).toBe(0o700);
    const [file] = await readdir(directory);
    expect((await stat(join(directory, file ?? ''))).mode & 0o777).toBe(0o600);
    // A systemd-creds or mounted directory is read-only to the satellite.
    const provisioned = createFileCredentialStore({ directory, readOnly: true });
    await expect(provisioned.resolve('archimancy.satellite/install-key')).resolves.toBe('k'.repeat(32));
    await expect(provisioned.set('archimancy.satellite/install-key', 'x')).rejects.toThrow('read-only');
  });

  // The real login keychain; opt in, since it writes (and then deletes) items there.
  test.runIf(process.env.ARCHIMANCY_KEYCHAIN_TEST === '1')('the OS keychain store passes the contract', async () => {
    const report = await inspectApplicationCredentialStoreConformance({
      name: 'keychain', createStore: () => createKeychainCredentialStore({ service: 'archimancy-credential-conformance' }),
    });
    expect(report.ok, failures(report)).toBe(true);
  });
});

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { canonicalSatelliteWit, emitSatelliteWasmComponentArtifact } from '../src/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

const sha256 = (bytes: string | Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

const satelliteEntrypoint = `import { get as keyringGet } from 'archimancy:satellite/host-keyring';
import { kvGet, kvSet } from 'archimancy:satellite/host-storage';
import { close as closeDevice, open as openDevice, write as writeDevice } from 'archimancy:satellite/host-devices';
import { request } from 'archimancy:satellite/host-tls';
import { close as closeTunnel, open as openTunnel } from 'archimancy:satellite/host-tunnel';
import { log } from 'archimancy:satellite/host-runtime';

export function handle(inputJson: string): string {
  const input = JSON.parse(inputJson) as { readonly url?: string; readonly host?: string; readonly port?: number; readonly device?: string };
  log('info', 'invocation started', JSON.stringify({ hasUrl: Boolean(input.url) }));
  const encoder = new TextEncoder();
  kvSet('state', encoder.encode('ready'));
  const state = kvGet('state');
  const token = keyringGet('install/token');
  if (input.device) {
    const handle = openDevice(input.device);
    writeDevice(handle, encoder.encode('ping'));
    closeDevice(handle);
  }
  const status = input.url ? request({ method: 'GET', url: input.url, headers: [] }).status : undefined;
  if (input.host && input.port) closeTunnel(openTunnel({ host: input.host, port: input.port }).id);
  return JSON.stringify({ state: state ? new TextDecoder().decode(state) : null, hasToken: token !== undefined, status });
}
`;

describe('Satellite WASM component target (archimancy:satellite)', () => {
  it('builds a TypeScript satellite into a component against the canonical satellite WIT', async () => {
    const dir = await mkdtemp(join(await workspaceScratchRoot(), '.archimancy-satellite-wasm-'));

    try {
      const entrypoint = join(dir, 'satellite-entry.ts');
      await writeFile(entrypoint, satelliteEntrypoint);

      const first = await emitSatelliteWasmComponentArtifact({ entrypoint, outDir: join(dir, 'first') });
      expect(first.ok).toBe(true);
      if (!first.ok) return;

      const wit = await readFile(first.value.witPath, 'utf8');
      expect(wit).toBe(canonicalSatelliteWit());
      expect(first.value.witDigest).toBe(sha256(wit));
      expect(first.value.backend).toBe('componentize-js');
      const bytes = await readFile(first.value.path);
      expect([...bytes.subarray(0, 4)]).toEqual([0x00, 0x61, 0x73, 0x6d]);
      expect(first.value.digest).toBe(sha256(bytes));
      // The satellite interfaces stay imports of the component, not bundled code.
      const bundle = await readFile(first.value.javascriptBundlePath, 'utf8');
      for (const specifier of ['host-keyring', 'host-storage', 'host-devices', 'host-tls', 'host-tunnel', 'host-runtime']) {
        expect(bundle).toContain(`archimancy:satellite/${specifier}`);
      }
      // A rebuild produces the same bundle and WIT, and a component whose digest
      // names its own bytes. The component bytes themselves differ per build:
      // ComponentizeJS 0.21 bakes its random temporary directory into the Wizer
      // snapshot, so equal digests across builds are not a property it has.
      const second = await emitSatelliteWasmComponentArtifact({ entrypoint, outDir: join(dir, 'second') });
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(await readFile(second.value.javascriptBundlePath, 'utf8')).toBe(bundle);
      expect(second.value.witDigest).toBe(first.value.witDigest);
      expect(second.value.digest).toBe(sha256(await readFile(second.value.path)));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 180_000);

  it('rejects ambient filesystem imports in satellite entrypoints at bundle time', async () => {
    const dir = await mkdtemp(join(await workspaceScratchRoot(), '.archimancy-satellite-portability-'));

    try {
      const entrypoint = join(dir, 'unsafe-satellite.ts');
      await writeFile(
        entrypoint,
        `import { readFileSync } from 'node:fs';

export function handle(): string {
  return readFileSync('/etc/hosts', 'utf8');
}
`,
      );

      const result = await emitSatelliteWasmComponentArtifact({ entrypoint, outDir: join(dir, 'wasm') });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('BUNDLE_INVALID');
        expect(result.error.message).toContain('Filesystem access');
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

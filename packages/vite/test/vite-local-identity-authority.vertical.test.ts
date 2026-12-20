import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { archimancyVite } from '../src/index.js';

it.each([
  { kind: 'callback', file: 'local-native-http-application.ts', configuration: undefined },
  { kind: 'private', file: 'local-native-api-nested-identity-host-app.ts', configuration: {
    NEUTRAL_BROWSER_ISSUER: 'https://issuer.example.invalid', NEUTRAL_BROWSER_PUBLIC: 'https://public.example.invalid',
    NEUTRAL_BROWSER_ADMIN: 'https://admin.example.invalid', NEUTRAL_EVIDENCE_ISSUER: 'https://evidence.example.invalid',
  } },
])('emits the actual selected $kind identity closure through public Local Vite build hooks', async ({ kind, file, configuration }) => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-vite-identity-'));
  try {
    const plugin = archimancyVite({ application: resolve('packages/server/test/fixtures/' + file), compositionName: 'composition', profile: 'local', ...(configuration === undefined ? {} : { configuration }) });
    plugin.config({}, { command: 'build' });
    await plugin.configResolved({ root, build: { outDir: 'dist' } });
    await expect(plugin.buildStart()).resolves.toBeUndefined();
    const generated = join(root, '.archimancy/generated');
    const files: string[] = JSON.parse(await readFile(join(generated, 'archimancy-vite-files.json'), 'utf8'));
    const sources = await Promise.all(files.map(file => readFile(join(generated, file), 'utf8')));
    expect(sources.join('\n')).toContain(kind === 'callback' ? 'x-native-test-identity' : 'runtime.providers.browser.authenticate');
    expect(sources.some(source => source.includes('export function createConstructor'))).toBe(true);
    expect(sources.some(source => source.includes('export function createValidator'))).toBe(true);
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);

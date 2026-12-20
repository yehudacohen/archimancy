import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { archimancyVite } from '../src/index.js';

const fixtureRoot = new URL('./fixtures/', import.meta.url).pathname;
// The 'configured' profile needs VITE_FIXTURE_REGISTRY_ORIGIN; no value is supplied here.
const application = join(fixtureRoot, 'configured-application.ts');

it('a development server in front of a running application discovers the selected profile without its configuration values', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-forwarding-'));
  try {
    const serve = async (command: 'serve' | 'build', developmentApplicationOrigin?: string) => {
      const plugin = archimancyVite({ application, profile: 'configured',
        ...(developmentApplicationOrigin ? { developmentApplicationOrigin } : {}) });
      plugin.config({}, { command });
      await plugin.configResolved({ root, build: { outDir: 'dist/forwarding-client' } });
      if (command === 'build') await plugin.buildStart();
    };
    const missing = /Required application configuration VITE_FIXTURE_REGISTRY_ORIGIN is not set/u;
    await expect(serve('serve')).rejects.toThrow(missing);
    // A build embeds the gateway and runs handlers, so it still needs every value.
    await expect(serve('build', 'http://127.0.0.1:4100')).rejects.toThrow(missing);
    await expect(serve('serve', 'http://127.0.0.1:4100')).resolves.toBeUndefined();
    const facade = await readFile(join(root, '.archimancy/application-facade.json'), 'utf8');
    expect(facade).toContain('GuestBookEntry');
    expect(facade).not.toContain('configuration.invalid');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 180_000);

import { expect, test } from 'vitest';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

test('selected discovery rejects an unbound model despite an unrelated valid provider', async () => {
  const entrypoint = new URL('./fixtures/selected-runtime-connection-app.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'developer' });
  expect(discovered.ok).toBe(false);
  if (!discovered.ok) expect(discovered.error.message).toContain('CONNECTION_PROVIDER_BINDING_MISSING');
}, 30_000);

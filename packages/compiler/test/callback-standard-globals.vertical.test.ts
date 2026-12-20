import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

// A model view handler (any captured callback) may use standard runtime globals
// such as performance, structuredClone and queueMicrotask beside module helpers,
// and a capture failure names only the identifier no module declares (0w2).
async function emitViews(fixture: string): Promise<string> {
  const entrypoint = new URL(`./fixtures/${fixture}`, import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) return discovered.error.message;
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-callback-globals-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph: discovered.value.graph, outDir, entrypoint, executionTarget: 'local' });
    return artifacts.length > 0 ? 'emitted' : 'no artifacts';
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

it('emits a view handler that uses standard runtime globals beside a module helper', async () => {
  expect(await emitViews('callback-standard-globals.ts')).toBe('emitted');
}, 240_000);

it('names only the identifier no module declares', async () => {
  const failure = await emitViews('callback-unresolved-identifier.ts');
  expect(failure).toContain('captures unresolved local identifier(s): "ambientCounter".');
}, 240_000);

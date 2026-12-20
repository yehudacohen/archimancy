import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { processActorRuntimeConformance } from '../src/process-actor-runtime-conformance.js';
import { createLocalProcessActorRuntime } from '../src/process-actor-runtime-local.js';

const root = await mkdtemp(join(tmpdir(), 'archimancy-process-host-'));

processActorRuntimeConformance({ describe, it, afterAll }, () => ({
  runtime: createLocalProcessActorRuntime({ root, terminationGraceMs: 500 }),
  nodeCommand: source => [process.execPath, '-e', source],
  processAlive(pid) {
    try { process.kill(pid, 0); return true; } catch { return false; }
  },
  async cleanup() {
    // Every conformance actor was destroyed, so the host left nothing behind.
    expect(await readdir(root)).toEqual([]);
    await rm(root, { recursive: true, force: true });
  },
}));

describe('local process host', () => {
  it('is labelled as not isolated and without egress enforcement', async () => {
    const runtime = createLocalProcessActorRuntime({ root: join(root, 'labels') });
    expect(runtime.capabilities).toEqual({ isolation: 'none', snapshots: [], egressEnforced: false, secretInjection: ['environment'] });
    expect(runtime.kind).toBe('local-process');
    await runtime.close();
  });
});

import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

// A workflow that calls its own handle is refused ("callback dependency identifier
// … resolves to multiple values"); continueAsNew needs no self-capture. The real
// Local Hatchet chain runs in packages/server/test/local-native-application-lifetime.e2e.test.ts
// (ARCHIMANCY_LOCAL_NATIVE_HATCHET_CONTINUE_LIVE=1).
it('compiles orchestrated and single-step workflows that continue as new into one keyed fresh run of their own declaration', async () => {
  const entrypoint = new URL('./fixtures/workflow-continue-as-new.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-continue-as-new-'));
  try {
    const artifacts = await emitGeneratedApplicationWorkflows({ graph: discovered.value.graph, entrypoint, outDir: directory, executionTarget: 'local' });
    expect(artifacts.map(artifact => artifact.name)).toEqual(['continue-worker']);
    // typecast: The emitted artifact count is asserted immediately above.
    const worker = await readFile(artifacts[0]!.sourcePath, 'utf8');
    expect(worker).toContain('.runNoWaitChild(');
    expect(worker).toContain('":continue"');
    expect(worker).toContain('"continued-as-new"');
    expect(worker).toContain('continues at most once per run');
    // The single-step workflow's task continues the workflow, keyed by the workflow's run.
    expect(worker.match(/\.runNoWaitChild\(/g)?.length).toBe(1);
    expect(worker).toContain('"archimancy.idempotency-key"]??');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 240_000);

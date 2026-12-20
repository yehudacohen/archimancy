import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

// `emitSignal` belongs to the application's workflow registrar however the
// author reaches it: an alias, the member chain itself, or any other name.
it('compiles signals emitted through the workflow registrar however it is named', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-signal-receiver-'));
  try {
    const compiled = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/native-workflow-signal-member-receiver.ts', import.meta.url).pathname,
      compositionName: 'composition', profile: 'local', outDir: root, executionTarget: 'local', artifactStorage: { retention: 'ephemeral' },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
        allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
    });
    if (!compiled.ok) throw new Error(compiled.error.message);
    const bundle = JSON.parse(await readFile(join(root, 'typekro/typekro-composition.json'), 'utf8'));
    for (const group of ['neutral-member-worker', 'neutral-alias-worker']) {
      const entry = bundle.spec.workflows.find((value: { name: string }) => value.name.includes(group));
      expect(entry?.requiredNativeEnvironment?.environmentNames, group).toEqual(['ARCHIMANCY_SIGNAL_DATABASE_URL']);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);

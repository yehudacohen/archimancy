import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it, vi } from 'vitest';
import { emitGeneratedApplicationHost } from '../src/application-host/index.js';
import { cleanupCompilerOutputRun, createCompilerOutputRun } from '../src/output-lifecycle.js';

const copyGate = vi.hoisted((): {
  wait?: Promise<void>;
  started?: () => void;
  finished?: () => void;
  brokenRead?: () => void;
} => ({}));

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return {
    ...original,
    readFile: async (...args: Parameters<typeof original.readFile>) => {
      const content = await original.readFile(...args);
      if (typeof args[0] === 'string' && args[0].endsWith('/dist/server/server/broken.mjs')) {
        copyGate.brokenRead?.();
      }
      return content;
    },
    copyFile: async (...args: Parameters<typeof original.copyFile>) => {
      if (copyGate.wait && typeof args[1] === 'string' && args[1].endsWith('/context/server/index.mjs')) {
        copyGate.started?.();
        await copyGate.wait;
      }
      try {
        return await original.copyFile(...args);
      } finally {
        copyGate.finished?.();
      }
    },
  };
});

const graph: ApplicationGraph = {
  apiVersion: 'archimancy.appGraph/v1alpha1',
  kind: 'ApplicationGraph',
  metadata: { name: 'host-settlement', namespace: 'host-settlement' },
  nodes: [{
    id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost',
    stability: 'stable', interface: 'ApplicationHost',
    implementation: 'kubernetes-application-host',
    config: { host: { kind: 'kubernetes-application-host', namespace: 'host-settlement' } },
  }],
  edges: [], providerRequirements: [], providerBindings: [],
  compatibility: {
    stablePublicApis: [], documentedInternalContracts: [],
    experimentalSurfaces: [], postV3Surfaces: [], labels: [],
  },
};

it('finishes a sibling host asset copy before failure cleanup of its owned run', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-host-settlement-'));
  const entrypoint = join(root, 'src/application.ts');
  const artifactRoot = join(root, 'dist/server/server');
  await mkdir(artifactRoot, { recursive: true });
  await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
  const source = 'export default true;\n';
  await writeFile(join(artifactRoot, 'index.mjs'), source);
  await writeFile(join(artifactRoot, 'broken.mjs'), source);
  await writeFile(join(root, '.archimancy/web-artifacts/server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
    apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'src/application.ts',
    output: 'dist/server', target: 'server', digest: `sha256:${'a'.repeat(64)}`,
    entrypoint: 'server/index.mjs', artifacts: [
      { path: 'server/index.mjs', bytes: source.length, digest: createHash('sha256').update(source).digest('hex') },
      { path: 'server/broken.mjs', bytes: source.length, digest: 'f'.repeat(64) },
    ],
  }));

  let signalStarted!: () => void;
  const started = new Promise<void>(resolve => { signalStarted = resolve; });
  let signalFinished!: () => void;
  const finished = new Promise<void>(resolve => { signalFinished = resolve; });
  let signalBrokenRead!: () => void;
  const brokenRead = new Promise<void>(resolve => { signalBrokenRead = resolve; });
  let release!: () => void;
  let copyStarted = false;
  copyGate.wait = new Promise<void>(resolve => { release = resolve; });
  copyGate.started = () => { copyStarted = true; signalStarted(); };
  copyGate.finished = signalFinished;
  copyGate.brokenRead = signalBrokenRead;
  const runRoot = join(root, 'runs');
  const run = await createCompilerOutputRun({ root: runRoot, runId: 'asset-failure', retention: 'ephemeral' });
  let cleaned = false;
  try {
    const emission = emitGeneratedApplicationHost({ graph, entrypoint, outDir: join(run.path, 'host') });
    const outcome = emission.then(() => 'fulfilled', () => 'rejected');
    await started;
    await brokenRead;
    expect(await Promise.race([
      outcome,
      new Promise<'pending'>(resolve => setImmediate(() => resolve('pending'))),
    ])).toBe('pending');
    release();
    await expect(emission).rejects.toThrow(/digest does not match/);
    await finished;
    await cleanupCompilerOutputRun(run);
    cleaned = true;
    await expect(access(join(runRoot, 'asset-failure'))).rejects.toThrow();
  } finally {
    release();
    if (copyStarted) await finished;
    if (!cleaned) await cleanupCompilerOutputRun(run);
    delete copyGate.wait;
    delete copyGate.started;
    delete copyGate.finished;
    delete copyGate.brokenRead;
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);

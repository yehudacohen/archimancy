import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Metafile } from 'esbuild';
import { describe, expect, it } from 'vitest';
import {
  buildGeneratedNodeBundle,
  emittedJavaScriptOutputs,
  finalizeGeneratedWorkerArtifact,
} from '../src/bundling/worker-artifact-finalizer.js';

const PINNED_NODE_IMAGE =
  'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

function emptyMetafile(entryPath: string, bytes: number, extraModules: readonly string[] = []): Metafile {
  return {
    inputs: {},
    outputs: Object.fromEntries([
      [entryPath, { imports: [], exports: [], inputs: {}, bytes }],
      ...extraModules.map(path => [path, { imports: [], exports: [], inputs: {}, bytes: 32 }] as const),
    ]),
  };
}

describe('shared worker artifact finalizer', () => {
  it('bundles a Node ESM worker, packs retained runtime payload, and persists manifest and metafile', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-worker-finalizer-'));
    try {
      const entryInput = join(root, 'worker.generated.ts');
      const sourcePath = join(root, 'runtime.mjs');
      const sourceMapPath = `${sourcePath}.map`;
      const manifestPath = join(root, 'runtime.manifest.json');
      const metafilePath = join(root, 'runtime.esbuild-meta.json');
      await writeFile(
        entryInput,
        `export const secretKey = process.env.ARCHIMANCY_CONTEXT_SECRET ?? process.env.ARCHIMANCY_CUSTOM_CURSOR_KEY ?? '';\n`,
      );
      const built = await buildGeneratedNodeBundle({
        entryPoint: entryInput,
        outfile: sourcePath,
        lineLimit: 120,
        disableTemplateLiterals: true,
        plugins: [],
      });
      expect(emittedJavaScriptOutputs(built.metafile)).toContain(sourcePath);

      const finalized = await finalizeGeneratedWorkerArtifact({
        graphName: 'neutral-app',
        workloadName: 'neutral-worker',
        role: 'typed-http',
        artifactDir: root,
        sourcePath,
        sourceMapPath,
        entrypoint: '/app/runtime.mjs',
        baseImage: PINNED_NODE_IMAGE,
        metafile: built.metafile,
        manifestPath,
        metafilePath,
        verifyBindingsClosed: true,
        packRetainedRuntime: true,
        credentialKindOverrides: { ARCHIMANCY_CUSTOM_CURSOR_KEY: 'cursor' },
        buildResources: ({ container, digest }) => [{ kind: 'Deployment', image: container.image, digest }],
        buildManifest: ({ container, digest, sizeBytes, resources }) => ({
          kind: 'GeneratedNeutralWorker',
          digest,
          sizeBytes,
          image: container.image,
          resourceCount: resources.length,
        }),
      });

      expect(finalized.digest).toMatch(/^sha256:[a-f0-9]{64}$/u);
      expect(finalized.sizeBytes).toBeGreaterThan(0);
      expect(finalized.container.retainedPayload).toBeDefined();
      expect(finalized.frameworkCredentials).toEqual([
        { kind: 'context', environmentName: 'ARCHIMANCY_CONTEXT_SECRET' },
        { kind: 'cursor', environmentName: 'ARCHIMANCY_CUSTOM_CURSOR_KEY' },
      ]);
      expect(finalized.resources).toEqual([
        { kind: 'Deployment', image: finalized.container.image, digest: finalized.digest },
      ]);

      const writtenManifest = JSON.parse(await readFile(manifestPath, 'utf8'));
      expect(writtenManifest).toEqual({
        kind: 'GeneratedNeutralWorker',
        digest: finalized.digest,
        sizeBytes: finalized.sizeBytes,
        image: finalized.container.image,
        resourceCount: 1,
      });
      const writtenMetafile = JSON.parse(await readFile(metafilePath, 'utf8'));
      expect(writtenMetafile).toEqual(built.metafile);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('captures multi-file module closures and scans framework credentials across shared chunks', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-worker-closure-'));
    try {
      const sourcePath = join(root, 'runtime.mjs');
      const chunkPath = join(root, 'shared-chunk.mjs');
      await writeFile(chunkPath, `export const sharedSecret = process.env.ARCHIMANCY_CURSOR_SECRET ?? '';\n`);
      await writeFile(
        sourcePath,
        `import { sharedSecret } from './shared-chunk.mjs';\nexport const combined = (process.env.ARCHIMANCY_HTTP_CONTEXT_SECRET ?? '') + sharedSecret;\n`,
      );
      const entryBytes = Buffer.byteLength(await readFile(sourcePath, 'utf8'));
      const chunkBytes = Buffer.byteLength(await readFile(chunkPath, 'utf8'));
      const metafile = emptyMetafile(sourcePath, entryBytes, [chunkPath]);

      const finalized = await finalizeGeneratedWorkerArtifact({
        graphName: 'neutral-app',
        workloadName: 'neutral-mcp',
        role: 'mcp-server',
        artifactDir: root,
        sourcePath,
        entrypoint: '/app/runtime.mjs',
        baseImage: PINNED_NODE_IMAGE,
        metafile,
        moduleClosure: { root, modules: emittedJavaScriptOutputs(metafile) },
        buildResources: () => [],
      });

      expect(finalized.moduleClosure).toBeDefined();
      expect(finalized.sizeBytes).toBe(entryBytes + chunkBytes);
      expect(finalized.frameworkCredentials).toEqual([
        { kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' },
        { kind: 'http-context', environmentName: 'ARCHIMANCY_HTTP_CONTEXT_SECRET' },
      ]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('refuses unbound supplier startup bindings when verifyBindingsClosed is enabled', async () => {
    const root = await mkdtemp(join(tmpdir(), 'neutral-worker-unbound-'));
    try {
      const sourcePath = join(root, 'http.mjs');
      const body = `export async function boot() { return waitForHatchetWorkerRegistration(); }\n`;
      await writeFile(sourcePath, body);
      const metafile = emptyMetafile(sourcePath, Buffer.byteLength(body));

      await expect(finalizeGeneratedWorkerArtifact({
        graphName: 'neutral-app',
        workloadName: 'neutral-http',
        role: 'typed-http',
        artifactDir: root,
        sourcePath,
        entrypoint: '/app/http.mjs',
        baseImage: PINNED_NODE_IMAGE,
        metafile,
        verifyBindingsClosed: true,
        buildResources: () => [],
      })).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

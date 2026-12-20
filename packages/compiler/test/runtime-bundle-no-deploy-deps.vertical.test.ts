// typecast-file-boundary: esbuild metafile JSON is inspected after parsing to audit bundled module inputs and output sizes.
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { build as esbuild } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { type as arkType } from 'arktype';
import { canonicalJsonV1String } from '@archimancy/core';
import { toRuntimeSchema } from '@archimancy/sdk/schema-runtime';
import { generatedNodeBundleOptions } from '../src/bundling/worker-artifact-finalizer.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

interface EsbuildMetafile {
  readonly inputs: Readonly<Record<string, { readonly bytes: number }>>;
  readonly outputs: Readonly<Record<string, { readonly bytes: number }>>;
}

async function inspectEmittedBundle(sourcePath: string) {
  const dir = dirname(sourcePath);
  const stem = basename(sourcePath, '.mjs');
  const metafilePath = join(dir, `${stem}.esbuild-meta.json`);
  const [source, metaText] = await Promise.all([
    readFile(sourcePath, 'utf8'),
    readFile(metafilePath, 'utf8'),
  ]);
  const meta = JSON.parse(metaText) as EsbuildMetafile;
  const inputPaths = Object.keys(meta.inputs);
  const typekroInputs = inputPaths.filter((path) =>
    /(?:^|\/)(?:node_modules\/typekro|packages\/typekro-adapter)(?:\/|$)|application-deployment-typekro|packages\/archimancy\/src\/typekro\.ts/.test(path),
  );
  const kubernetesInputs = inputPaths.filter((path) =>
    /@kubernetes\/client-node|(?:^|\/)(?:node_modules\/@archimancy\/runtime-kubernetes|packages\/runtime-kubernetes)(?:\/|$)/.test(path),
  );
  const outputBytes = Object.entries(meta.outputs)
    .filter(([path]) => path.endsWith('.mjs'))
    .reduce((sum, [, entry]) => sum + entry.bytes, 0);
  const totalBytes = Buffer.byteLength(source, 'utf8');
  return {
    sourcePath,
    totalBytes,
    outputBytes,
    inputCount: inputPaths.length,
    typekroInputs,
    kubernetesInputs,
    hasTypekroSourceRef: /from\s*["']typekro|application-deployment-typekro|typekro\/kubernetes|typekro\/cnpg|typekro\/valkey/.test(source),
    hasKubernetesClientSourceRef: /@kubernetes\/client-node|KubeConfig\.prototype|loadFromCluster/.test(source),
  };
}

describe('runtime worker and HTTP bundle hygiene', () => {
  it('excludes deploy-time typekro and @kubernetes/client-node from emitted HTTP and workflow worker bundles', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-slim-runtime-bundles-'));
    try {
      await mkdir(join(dir, 'node_modules', '@archimancy'), { recursive: true });
      await symlink(new URL('../../archimancy', import.meta.url).pathname, join(dir, 'node_modules', '@archimancy', 'archimancy'), 'dir');
      await mkdir(join(dir, 'migrations'));
      await writeFile(join(dir, 'migrations/0001_notes.sql'), 'CREATE TABLE neutral_notes (id text PRIMARY KEY, body text NOT NULL);\n');
      await writeFile(join(dir, 'helpers.mjs'), `
import * as archimancy from '@archimancy/archimancy';

export function normalizeBody(raw) {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new archimancy.ApplicationRequestError(400, 'empty_body', 'Body must not be empty');
  }
  return trimmed;
}

export function isDurableFailure(error) {
  return archimancy.isApplicationDurableError(error);
}
`);
      const entrypoint = join(dir, 'application.mjs');
      await writeFile(entrypoint, `
import {
  app,
  IdentityProvider,
  WorkflowEngine,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { isDurableFailure, normalizeBody } from './helpers.mjs';

const platform = app('neutral-slim-bundle', { namespace: 'neutral-slim-bundle' });
platform.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'neutral-slim-bundle',
  subject: 'reader',
  audience: ['neutral-slim-bundle'],
  catalogRevision: 'catalog-v1',
  authorityRevision: 'authority-v1',
}));
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({
  provision: false,
  namespace: 'neutral-slim-bundle',
  hostPort: 'hatchet:7070',
  apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'neutral-slim-bundle' },
}));
const notes = pgTable('neutral_notes', { id: text('id').primaryKey(), body: text('body').notNull() });
const database = platform.database.postgres('notes', { schema: { notes }, migrations: { path: './migrations' } });
const Note = platform.model(notes, { name: 'Note', database });
const writer = platform.serviceIdentity('writer');
writer.can(Note.update.all());

export const echo = platform.http('api').post('echo', '/echo', {
  input: type({ body: 'string' }),
  output: type({ body: 'string' }),
}, async ({ input }) => ({ body: normalizeBody(input.body) })).public();

platform.workflow('notes.normalize.v1', {
  input: type({ id: 'string', body: 'string' }),
  output: type({ id: 'string', body: 'string' }),
}, { identity: writer }, async (input) => {
  try {
    const body = normalizeBody(input.body);
    await Note.edit(input.id, async (note) => { await note.update({ body }); });
    return { id: input.id, body };
  } catch (error) {
    if (isDurableFailure(error)) throw error;
    throw error;
  }
});

export const neutralSlimBundle = platform.composition;
`);

      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'neutralSlimBundle',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.7.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
        },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;

      const httpArtifacts = result.value.artifacts.httpArtifacts;
      const workflowArtifacts = result.value.artifacts.workflowArtifacts;
      expect(httpArtifacts.length).toBeGreaterThan(0);
      expect(workflowArtifacts.length).toBeGreaterThan(0);

      const audits = await Promise.all([...httpArtifacts, ...workflowArtifacts].map(async (artifact) => ({
        name: artifact.name,
        sizeBytes: artifact.sizeBytes,
        audit: await inspectEmittedBundle(artifact.sourcePath),
      })));
      for (const { name, audit } of audits) {
        expect(audit.typekroInputs, `${name} bundled deploy-time typekro`).toEqual([]);
        expect(audit.kubernetesInputs, `${name} bundled deploy-time @kubernetes/client-node`).toEqual([]);
        expect(audit.hasTypekroSourceRef, `${name} emitted typekro reference`).toBe(false);
        expect(audit.hasKubernetesClientSourceRef, `${name} emitted @kubernetes/client-node reference`).toBe(false);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('compiles schemas lazily on first use and caches schema checks across repeated validations', () => {
    const raw = arkType({ id: 'string', count: 'number' });
    const toJsonSchemaSpy = vi.spyOn(raw, 'toJsonSchema');
    const runtimeSchema = toRuntimeSchema({
      kind: 'arktype',
      ref: { kind: 'arktype', exportName: 'LazyCheckInput' },
      arktype: raw,
    });

    // Constructing the RuntimeSchema at boot must not eagerly emit JSON Schema or contract metadata.
    expect(toJsonSchemaSpy).toHaveBeenCalledTimes(0);

    // First validation compiles and caches the structural JSON Schema once.
    const first = runtimeSchema.validate({ id: 'note-1', count: 3 });
    expect(first.ok).toBe(true);
    expect(toJsonSchemaSpy).toHaveBeenCalledTimes(1);

    // Subsequent validations reuse the cached JSON Schema & diagnostics without re-emitting.
    const second = runtimeSchema.validate({ id: 'note-2', count: 7 });
    expect(second.ok).toBe(true);
    const invalid = runtimeSchema.validate({ id: 'note-3', count: 'bad' });
    expect(invalid.ok).toBe(false);
    expect(toJsonSchemaSpy).toHaveBeenCalledTimes(1);

    // Accessing `.contract` lazily computes and caches the schema contract, reusing the cached JSON Schema.
    expect(runtimeSchema.contract.equivalence.typeScriptRuntimeAligned).toBe(true);
    expect(runtimeSchema.contract.runtimeValidation.mode).toBe('structuralSubset');
    expect(toJsonSchemaSpy).toHaveBeenCalledTimes(1);
  });

  it('boots an archimancy-runtime bundle using @archimancy/start-agentic, application.select, database.postgres, and applicationGraphFor without noDeploymentEmission while still stripping typekro and @kubernetes/client-node', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-runtime-boot-agentic-'));
    try {
      const appFile = join(dir, 'application.ts');
      const bundleFile = join(dir, 'runtime-boot.mjs');
      await writeFile(appFile, `
import {
  ActorRuntime,
  app,
  ApplicationHost,
  applicationGraphFor,
  Database,
  EventLog,
  Observability,
  ObjectStorage,
  type,
  WorkflowEngine,
} from '@archimancy/archimancy';
import { AgenticStarter, agenticProfilesWith } from '@archimancy/start-agentic';

export const application = app('neutral-runtime-boot', {
  spec: type({
    name: 'string',
    profile: "'starter' | 'developer' | 'dedicated' | 'external'",
  }),
  status: type({ ready: 'boolean' }),
});

const actors = ActorRuntime.rivet({ namespace: 'neutral-runtime', pool: 'actors' });
const db = Database.postgres.local();

// Exercises start-agentic -> agenticCapacity -> chooseNumber -> application.select -> Cel.expr at module import time!
application.include(agenticProfilesWith({
  localProviders: {
    database: db,
    events: EventLog.rivet({ actorRuntime: actors }),
    objects: ObjectStorage.s3({ bucket: 'neutral-objects', region: 'us-east-1', endpoint: 'http://127.0.0.1:9000' }),
    workflows: WorkflowEngine.rivet({ actorRuntime: actors }),
    actorRuntime: actors,
    observability: Observability.local(),
    identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: 'neutral-runtime-boot', namespace: 'neutral-runtime-boot' }),
    host: ApplicationHost.managed({ name: 'neutral-runtime-boot-app', namespace: 'neutral-runtime-boot' }),
  },
}));

export const selectedReplicas = application.select(application.profile, {
  starter: 1,
  developer: 2,
  dedicated: 3,
  external: 3,
  default: 1,
});

// Exercise generatedResources carrying a Cel.expr name so strict canonicalJsonV1String walks it!
application.secret('runtime-signing', {
  secretName: application.select(application.profile, {
    starter: 'neutral-signing-starter',
    developer: 'neutral-signing-dev',
    dedicated: 'neutral-signing-dedicated',
    external: 'neutral-signing-external',
    default: 'neutral-signing-default',
  }),
  key: 'key',
  ownership: 'generated',
});

export const composition = application.composition;
export const graph = applicationGraphFor(composition);
export const graphName = graph?.metadata.name ?? 'missing';
export const hasCompositionToYaml = typeof (composition as { toYaml?: unknown }).toYaml === 'function';
`);

      const result = await esbuild({
        ...generatedNodeBundleOptions({ applicationEntrypoint: appFile, sourcemap: false }),
        format: 'esm',
        entryPoints: [appFile],
        outfile: bundleFile,
        nodePaths: [join(process.cwd(), 'node_modules')],
        tsconfigRaw: '{}',
        metafile: true,
        logLevel: 'silent',
      });
      const inputPaths = Object.keys(result.metafile?.inputs ?? {});
      const typekroInputs = inputPaths.filter((path) =>
        /(?:^|\/)(?:node_modules\/typekro|packages\/typekro-adapter)(?:\/|$)|application-deployment-typekro|packages\/archimancy\/src\/typekro\.ts/.test(path),
      );
      const kubernetesInputs = inputPaths.filter((path) =>
        /@kubernetes\/client-node|(?:^|\/)(?:node_modules\/@archimancy\/runtime-kubernetes|packages\/runtime-kubernetes)(?:\/|$)/.test(path),
      );
      expect(typekroInputs).toEqual([]);
      expect(kubernetesInputs).toEqual([]);

      // Actually import and execute the bundled runtime module!
      // static-import-exception: executing the freshly bundled archimancy-runtime artifact verifies zero startup crash.
      const loaded = await import(pathToFileURL(bundleFile).href) as {
        readonly selectedReplicas: unknown;
        readonly composition: { readonly toYaml: () => string };
        readonly graph: unknown;
        readonly graphName: string;
        readonly hasCompositionToYaml: boolean;
      };
      expect(loaded.selectedReplicas).toBeDefined();
      expect(loaded.graphName).toBe('neutral-runtime-boot');
      expect(loaded.hasCompositionToYaml).toBe(true);
      // Strict canonical JSON serialization of the runtime application graph (including Cel.expr resource names) must never throw CanonicalJsonV1Error!
      expect(() => canonicalJsonV1String(loaded.graph)).not.toThrow();
      expect(() => canonicalJsonV1String(loaded.selectedReplicas)).not.toThrow();
      // Actual deployment emission remains fail-closed under archimancy-runtime.
      expect(() => loaded.composition.toYaml()).toThrow(/no deployment emission is installed/u);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 60_000);
});

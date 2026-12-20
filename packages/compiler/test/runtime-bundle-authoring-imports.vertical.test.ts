// typecast-file-boundary: esbuild metafiles are read as their documented JSON shape.
// Generated runtime bundles must not carry authoring code: the application builder, the provider catalog, TypeKro,
// the Kubernetes client or the compiler. A handler-safe value imported from the authoring entrypoint
// (fixtures/runtime-bundle-imports) is bound to its narrow runtime module instead.
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { applicationCallbackRuntimeImports } from '../src/application-callback-module.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const authoringInputs = [
  /(?:^|\/)node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?typekro\//u,
  /(?:^|\/)node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?@kubernetes\/client-node\//u,
  /(?:^|\/)node_modules\/(?:\.bun\/[^/]+\/node_modules\/)?typescript\//u,
  /packages\/archimancy\/(?:src|dist)\/(?:index|application|application-builder|application-providers|typekro)\.[jt]s$/u,
  /@archimancy\/archimancy\/dist\/(?:index|application|application-builder|application-providers|typekro)\.js$/u,
  /packages\/(?:compiler|deployment-compiler)\/(?:src|dist)\//u,
];

async function metafiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules') found.push(...await metafiles(path));
    else if (entry.isFile() && entry.name.endsWith('esbuild-meta.json')) found.push(path);
  }
  return found;
}

describe('generated runtime bundles', () => {
  it('bind each mapped handler-safe value to the same value its authoring specifier exports', async () => {
    for (const [authoring, names] of Object.entries(applicationCallbackRuntimeImports)) {
      // static-import-exception: each authoring specifier and its narrow modules are loaded by name.
      const source = await import(authoring) as Record<string, unknown>;
      for (const [name, narrow] of Object.entries(names)) {
        // static-import-exception: the narrow runtime module named by the map.
        const target = await import(narrow) as Record<string, unknown>;
        expect(target[name], `${name} from ${narrow}`).toBeDefined();
        expect(target[name], `${name} from ${narrow}`).toBe(source[name]);
      }
    }
  });

  it('carry no authoring module, TypeKro, Kubernetes client or compiler input', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-runtime-bundle-imports-'));
    try {
      const compiled = await compileTypeKroComposition({
        entrypoint: new URL('./fixtures/runtime-bundle-imports/app.ts', import.meta.url).pathname, compositionName: 'composition', profile: 'local',
        outDir, executionTarget: 'local', operationCatalogPolicy: 'development', runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
          allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
      });
      expect(compiled.ok, compiled.ok ? undefined : compiled.error.message).toBe(true);
      const bundles: { readonly bundle: string; readonly authoring?: string }[] = [];
      for (const path of await metafiles(outDir)) {
        const metafile = JSON.parse(await readFile(path, 'utf8')) as {
          readonly inputs: Readonly<Record<string, { readonly imports: readonly { readonly path: string; readonly external?: boolean }[] }>>;
          readonly outputs: Readonly<Record<string, { readonly entryPoint?: string; readonly inputs: Readonly<Record<string, unknown>> }>>;
        };
        for (const [output, { entryPoint, inputs }] of Object.entries(metafile.outputs)) {
          if (!output.endsWith('.mjs') && !output.endsWith('.js')) continue;
          // The shortest import chain from the entry to an authoring input names the import to fix.
          const previous = new Map<string, string | undefined>(entryPoint ? [[entryPoint, undefined]] : []);
          const queue = entryPoint ? [entryPoint] : [];
          let found: string | undefined;
          while (queue.length > 0 && !found) {
            const at = queue.shift() as string;
            for (const edge of metafile.inputs[at]?.imports ?? []) {
              if (edge.external || previous.has(edge.path) || !Object.hasOwn(inputs, edge.path)) continue;
              previous.set(edge.path, at);
              if (authoringInputs.some(pattern => pattern.test(edge.path))) { found = edge.path; break; }
              queue.push(edge.path);
            }
          }
          const chain: string[] = [];
          for (let at = found; at; at = previous.get(at)) chain.unshift(at.replace(/^.*node_modules\//u, ''));
          bundles.push({ bundle: `${path.slice(outDir.length)} ${output.split('/').at(-1)}`, ...(found ? { authoring: chain.join(' > ') } : {}) });
        }
      }
      // Every runtime kind of the fixture was bundled, so the check below is not vacuous.
      for (const kind of ['http.esbuild-meta.json', 'processor.esbuild-meta.json', 'runtime.esbuild-meta.json']) {
        expect(bundles.some(({ bundle }) => bundle.includes(kind)), kind).toBe(true);
      }
      expect(bundles.some(({ bundle }) => bundle.includes('schedule-control')), 'schedule control').toBe(true);
      expect(bundles.some(({ bundle }) => bundle.includes('-feed-')), 'feed worker').toBe(true);
      expect(bundles.filter(({ authoring }) => authoring).map(({ bundle, authoring }) => `${bundle}: ${authoring}`)).toEqual([]);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 600_000);
});

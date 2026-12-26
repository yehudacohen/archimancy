import ts from 'typescript';
import { generatedCloseServerSource, generatedHttpServerTimeoutsSource, generatedListenerBoundSource, generatedMainModuleEnteredSource, generatedSignalHandlersSource } from '../generated-worker-prelude.js';
import { generatedRuntimeBundleFrame } from '../generated-runtime-banner.js';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { recordLocalCapturedValidation } from './local-captured-validation-scope.js';

export { takeLocalCapturedApplicationHostModules } from './local-captured-validation-scope.js';

import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import type { ApplicationRuntimeEndpointDependency } from '@archimancy/deployment-contract';
import { generatedApplicationFetchGatewayModules } from '../application-fetch-gateway/index.js';
import { localOutputMetafile } from '../artifacts/local-output-paths.js';
import { writeGeneratedBuildInput } from '../bundling/generated-build-input.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { buildGeneratedApplicationArtifact } from '../bundling/local-artifact-build-memo.js';
import { generatedEsmGlobalDefinitions, generatedNodeRuntimeMainFields, generatedRuntimeNodePaths } from '../node-module-resolution.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { assertLocalRuntimeEntrypoint } from '../pipeline/local-runtime-entrypoint-validation.js';
import { declaredWebArtifactSourceRoot, findStartArtifactManifest } from './index.js';
import { type CapturedLocalApplicationWebArtifact, compilationLocalApplicationWebArtifact } from './local-web-artifact.js';
import { generatedLocalWebAuthorityBinding, localWebAuthorityBindingInvalid, localWebAuthorityDeclarationDigest, localWebAuthorityManifestFile } from './local-web-authority.js';
import { rewriteCapturedNativeImports } from './native-external-imports.js';

/** One compiler-emitted API host, owned by the selected application lifecycle. */
export async function emitGeneratedLocalApplicationHost(options: {
  readonly graph: ApplicationGraph;
  readonly entrypoint: string;
  readonly outDir: string;
  readonly profile?: Pick<ApplicationImplementationPlan['profile'], 'id' | 'digest'>;
  /** Exact authored exports from the same discovery that supplied this graph. */
  readonly modelExports?: readonly { readonly name: string; readonly modelName: string }[];
}): Promise<{ readonly source: string; readonly digest: string;
  readonly readiness: { readonly path: string; readonly port: number };
  readonly runtimeEndpoints: readonly ApplicationRuntimeEndpointDependency[];
  readonly executionNodeIds: readonly string[];
  readonly listenerHandoff?: 'loopback-http';
  readonly privateConfigurationDelivery?: 'environment' } | undefined> {
  const host = options.graph.nodes.find((node) => node.kind === 'provider' && node.interface === 'ApplicationHost');
  if (host?.kind !== 'provider') return undefined;
  if (await findStartArtifactManifest(dirname(resolve(options.entrypoint)))) {
    const captured = await compilationLocalApplicationWebArtifact(options.entrypoint);
    if (!captured) throw new Error('Local web artifact disappeared during compilation.');
    const declaration = localWebAuthorityDeclarationDigest(options.graph, options.profile);
    const selectedAuthority = captured.localWebAuthorityDeclaration;
    if ((selectedAuthority || declaredWebArtifactSourceRoot()) && selectedAuthority !== declaration) {
      throw new Error(localWebAuthorityBindingInvalid);
    }
    const outDir = resolve(options.outDir);
    await rm(join(outDir, 'context'), { recursive: true, force: true });
    const derivedFiles = captured.files.map(file => {
      const content = captured.runtimeModules.includes(file.path)
        ? Buffer.from(rewriteCapturedNativeImports(file.content, captured.nativeImportAnchors)) : file.content;
      return { path: file.path, content, bytes: content.byteLength, digest: createHash('sha256').update(content).digest('hex') };
    });
    for (const file of derivedFiles) {
      const target = join(outDir, 'context', file.path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content);
    }
    const inventory = derivedFiles.map(({ path, bytes, digest }) => ({ path, bytes, digest }));
    let authorityBinding = '';
    if (selectedAuthority) {
      const node = options.graph.nodes.find(candidate => candidate.kind === 'authorityManifest');
      if (!node) throw new Error(localWebAuthorityBindingInvalid);
      const body = Buffer.from(JSON.stringify(node.manifest));
      await writeFile(join(outDir, localWebAuthorityManifestFile), body, { mode: 0o600 });
      authorityBinding = generatedLocalWebAuthorityBinding(selectedAuthority, createHash('sha256').update(body).digest('hex'), body.byteLength);
    }
    const validated = capturedValidationEntries(captured, host.id, outDir, derivedFiles);
    for (const entry of validated) await assertLocalRuntimeEntrypoint(entry);
    const source = join(outDir, 'host.mjs');
    const code = `${generatedMainModuleEnteredSource}
import { open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
if (!['127.0.0.1', '::1', 'localhost'].includes(process.env.HOST)
  || !/^\\d+$/.test(process.env.PORT ?? '') || Number(process.env.PORT) < 1 || Number(process.env.PORT) > 65535) {
  throw new Error('Local web ApplicationHost requires explicit loopback HOST and valid PORT.');
}
const root = await realpath(fileURLToPath(new URL('./context/', import.meta.url)));
const files = ${JSON.stringify(inventory)};
for (const file of files) {
  const path = fileURLToPath(new URL('./context/' + file.path.split('/').map(encodeURIComponent).join('/'), import.meta.url));
  const child = relative(root, await realpath(path));
  if (isAbsolute(child) || child === '..' || child.startsWith('..' + sep)) throw new Error('Local web artifact escapes its captured root.');
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== file.bytes) throw new Error('Local web artifact byte size changed: ' + file.path);
    const bytes = await handle.readFile();
    if (bytes.byteLength !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.digest) {
      throw new Error('Local web artifact changed before application startup: ' + file.path);
    }
  } finally { await handle.close(); }
}
${authorityBinding}
await import(${JSON.stringify(`./context/${captured.entrypoint.split('/').map(encodeURIComponent).join('/')}`)});
`;
    await writeFile(source, code);
    const configuration = host.config?.host;
    const port = configuration && typeof configuration === 'object' && !Array.isArray(configuration)
      ? Reflect.get(configuration, 'port') ?? 3000 : 3000;
    if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
      throw new Error('Local ApplicationHost requires a concrete declared listener port.');
    }
    const gateway = generatedApplicationFetchGatewayModules(options.graph, { localDevelopmentSchedules: false, executionTarget: 'local', nativeCredentialArtifact: null,
      ...(selectedAuthority ? { localWebAuthorityDeclaration: selectedAuthority } : {}),
      ...(options.modelExports ? { modelExports: options.modelExports } : {}) });
    recordLocalCapturedValidation(source, validated);
    return { source, digest: `sha256:${createHash('sha256').update(code).digest('hex')}`,
      privateConfigurationDelivery: 'environment',
      ...(captured.listenerHandoff ? { listenerHandoff: captured.listenerHandoff } : {}),
      readiness: { path: '/__archimancy/v1/readyz', port },
      runtimeEndpoints: gateway?.runtimeEndpoints ?? [], executionNodeIds: gateway?.executionNodeIds ?? [] };
  }
  if (host.implementation !== 'managed-application-host') {
    throw new Error(`Local standalone ApplicationHost requires managed-application-host; received ${host.implementation}.`);
  }
  const modules = generatedApplicationFetchGatewayModules(options.graph, {
    localDevelopmentSchedules: false,
    executionTarget: 'local',
    nativeCredentialArtifact: { role: 'http', nodeId: host.id },
  });
  // An application with no HTTP surface (only workflows, jobs or processors) gives the host nothing to serve.
  if (!modules) return undefined;
  const outDir = resolve(options.outDir);
  await mkdir(outDir, { recursive: true });
  const entrypoint = join(outDir, 'host.generated.ts');
  const source = join(outDir, 'host.mjs');
  const metadataPlugin = handlerSourceMetadataPlugin(options.entrypoint, { includeMaintainedPackages: false, runtimeGraph: options.graph });
  const compiled = await buildGeneratedApplicationArtifact({
    entrypoint: options.entrypoint, executionTarget: 'local', target: host.name, metadataPlugin,
    layout: { family: 'application-host', generatedEntry: 'host.generated.ts' },
    async prepare() {
      for (const [name, source] of Object.entries(modules.files)) {
        const path = join(outDir, name);
        await mkdir(dirname(path), { recursive: true });
        await writeGeneratedBuildInput(path, source);
      }
      await writeGeneratedBuildInput(entrypoint, generatedLocalApplicationHostSource(modules.entrypoint));
    },
    options: {
      entryPoints: [entrypoint],
      outfile: source,
      bundle: true,
      platform: 'node', mainFields: generatedNodeRuntimeMainFields(), define: generatedEsmGlobalDefinitions(),
      format: 'esm',
      target: 'node22',
      // Every .mjs bundle is unconditionally strict under ECMAScript ESM rules;
      // disabling TS alwaysStrict prevents esbuild's nondeterministic "use strict";
      // directive emission inside __esm lazy-init thunks across parallel builds.
      tsconfigRaw: { compilerOptions: { alwaysStrict: false, jsx: 'react-jsx' } },
      legalComments: 'none',
      // The SDK's per-module comments include output coordinates.
      minifyWhitespace: true,
      keepNames: true,
      sourcemap: 'external',
      sourcesContent: false,
      metafile: true,
      nodePaths: [...generatedRuntimeNodePaths(dirname(resolve(options.entrypoint)))],
      ...generatedRuntimeBundleFrame,
      plugins: [metadataPlugin, nativeRuntimePackagePlugin('local', options.entrypoint), archimancyWorkspaceSourcePlugin()],
    },
  });
  await writeFile(join(outDir, 'host.esbuild-meta.json'), JSON.stringify(localOutputMetafile(dirname(outDir), compiled.metafile, false)));
  const bytes = await readFile(source);
  const configuration = host.config?.host;
  const port = configuration && typeof configuration === 'object' && !Array.isArray(configuration)
    ? Reflect.get(configuration, 'port') ?? 3000 : 3000;
  if (typeof port !== 'number' || !Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Local ApplicationHost requires a concrete declared listener port.');
  }
  return { source, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}`,
    listenerHandoff: 'loopback-http',
    readiness: { path: '/__archimancy/v1/readyz', port }, runtimeEndpoints: modules.runtimeEndpoints ?? [], executionNodeIds: modules.executionNodeIds };
}

export function generatedLocalApplicationHostSource(gatewayEntrypoint: string): string {
  return `${generatedMainModuleEnteredSource}
import { serve } from '@hono/node-server';
import { handleArchimancyRequest, closeArchimancyGateway } from ${JSON.stringify(`./${gatewayEntrypoint}`)};

const hostname = process.env.HOST;
const portText = process.env.PORT;
if (!['127.0.0.1', '::1', 'localhost'].includes(hostname)) {
  throw new Error('Local ApplicationHost requires an explicit loopback HOST.');
}
if (!portText || !/^\\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) {
  throw new Error('Local ApplicationHost requires an explicit PORT from 1 through 65535.');
}
let closing = false;
const server = serve({
  hostname,
  port: Number(portText),
  fetch: async (request) => {
    if (closing) return new Response('Shutting down', { status: 503 });
    const url = new URL(request.url);
    if (url.pathname === '/-/healthz') {
      return Response.json({ live: true });
    }
    return await handleArchimancyRequest(request) ?? new Response('Not found', { status: 404 });
  },
});
${generatedHttpServerTimeoutsSource('server')}
${generatedListenerBoundSource('server')}
server.on('error', () => {
  console.error('Local ApplicationHost could not serve requests.');
  void shutdown(1);
});
async function shutdown(code = 0) {
  if (closing) return;
  closing = true;
  const deadline = setTimeout(() => process.exit(1), 10_000);
  deadline.unref();
  try {
    ${generatedCloseServerSource('server', { rejectOnError: true })}
    await closeArchimancyGateway();
    process.exitCode = code;
  } catch {
    console.error('Local ApplicationHost shutdown failed.');
    process.exitCode = 1;
  } finally {
    clearTimeout(deadline);
    // This is the application-owned executable, not an embedded server. Provider
    // clients may retain sockets/timers after all admitted requests have drained.
    // End the process only after gateway disposal, without waiting on such handles.
    process.exit(process.exitCode ?? code);
  }
}
${generatedSignalHandlersSource('shutdown')}
`;
}


function capturedModuleFormat(path: string, files: readonly { readonly path: string; readonly content: Buffer }[]): 'esm' | 'commonjs' {
  if (path.endsWith('.mjs')) return 'esm';
  if (path.endsWith('.cjs')) return 'commonjs';
  let parent = dirname(path);
  for (;;) {
    const manifest = files.find(file => file.path === (parent === '.' ? 'package.json' : parent + '/package.json'));
    if (manifest) {
      const metadata: unknown = JSON.parse(manifest.content.toString('utf8'));
      return metadata && typeof metadata === 'object' && Reflect.get(metadata, 'type') === 'module' ? 'esm' : 'commonjs';
    }
    const next = dirname(parent);
    if (next === parent) {
      const content = files.find(file => file.path === path)?.content.toString('utf8') ?? '';
      const parsed = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
      return parsed.statements.some(node => ts.isImportDeclaration(node) || ts.isExportDeclaration(node)
        || ts.canHaveModifiers(node) && ts.getModifiers(node)?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) ? 'esm' : 'commonjs';
    }
    parent = next;
  }
}

/** @internal Derive the original capture's exact validation inventory; child
 * returned paths, module names and digests never select parent inventory. */
export function capturedLocalApplicationHostValidationEntries(captured: CapturedLocalApplicationWebArtifact, hostId: string, outDir: string): Parameters<typeof assertLocalRuntimeEntrypoint>[0][] {
  const files = captured.files.map(file => {
    const content = captured.runtimeModules.includes(file.path)
      ? Buffer.from(rewriteCapturedNativeImports(file.content, captured.nativeImportAnchors)) : file.content;
    return { path: file.path, content, bytes: content.byteLength, digest: createHash('sha256').update(content).digest('hex') };
  });
  return capturedValidationEntries(captured, hostId, outDir, files);
}
function capturedValidationEntries(captured: CapturedLocalApplicationWebArtifact, hostId: string, outDir: string,
  derivedFiles: readonly { readonly path: string; readonly bytes: number; readonly digest: string }[]): Parameters<typeof assertLocalRuntimeEntrypoint>[0][] {
  const validated: Parameters<typeof assertLocalRuntimeEntrypoint>[0][] = captured.runtimeModules.map(path => {
      const file = derivedFiles.find(value => value.path === path); if (!file) throw new Error('LOCAL_CAPTURED_RUNTIME_MODULE_MISSING');
      return { workload: 'http:' + hostId + ':' + path, source: join(outDir, 'context', path), digest: 'sha256:' + file.digest,
        moduleFormat: capturedModuleFormat(path, captured.files), importRoot: join(outDir, 'context'),
        allowedExternalFiles: captured.nativeImportAnchors.map(anchor => fileURLToPath(anchor.fileUrl)) };
    });
    // Cache reuse must re-prove the complete derived inventory, including JSON,
    // package metadata and browser assets, even when the host child is unchanged.
  validated.push(...derivedFiles.map((file): Parameters<typeof assertLocalRuntimeEntrypoint>[0] => ({
      workload: 'http:' + hostId + ':' + file.path, source: join(outDir, 'context', file.path),
      digest: 'sha256:' + file.digest, validation: 'bytes-only', expectedBytes: file.bytes, importRoot: join(outDir, 'context') })));
  validated.push(...captured.nativeImportAnchors.map((anchor): Parameters<typeof assertLocalRuntimeEntrypoint>[0] => {
    const source = fileURLToPath(anchor.fileUrl);
    if (anchor.moduleFormat === 'native-addon') {
      if (anchor.bytes === undefined) throw new Error('LOCAL_CAPTURED_NATIVE_ADDON_BYTES_MISSING');
      return {
        workload: 'http:' + hostId + ':native:' + anchor.specifier,
        source,
        digest: 'sha256:' + anchor.digest,
        validation: 'bytes-only',
        expectedBytes: anchor.bytes,
        importRoot: dirname(source),
      };
    }
    return {
      workload: 'http:' + hostId + ':native:' + anchor.specifier,
      source,
      digest: 'sha256:' + anchor.digest,
      moduleFormat: anchor.moduleFormat,
      validation: 'syntax-and-bytes',
    };
  }));
  return validated;
}

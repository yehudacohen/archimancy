// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
// Captured-host emit + real resolver/inventory/Node. The installed native-style
// packages load an inert file from their own installed tree.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { ApplicationGraph } from '@archimancy/core';
import { expect, it } from 'vitest';
import { installNativeFixture, nativeFixtureName, nativeFixtureValue } from './fixtures/native-package.js';

import { emitGeneratedLocalApplicationHost, takeLocalCapturedApplicationHostModules } from '../src/application-host/local.js';
import { withLocalCapturedValidationScope } from '../src/application-host/local-captured-validation-scope.js';
import { captureLocalApplicationWebArtifact } from '../src/application-host/local-web-artifact.js';
import { assertLocalRuntimeEntrypoint } from '../src/pipeline/local-runtime-entrypoint-validation.js';

const sha = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const graph: ApplicationGraph = { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-captured-native' },
  nodes: [{ id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', interface: 'ApplicationHost',
    implementation: 'managed-application-host', stability: 'stable', config: { host: { kind: 'managed-application-host', port: 3000 } } }],
  edges: [], providerRequirements: [], providerBindings: [],
  compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-captured-native-'));
  const { loader, payload } = await installNativeFixture(root);
  const modules = join(root, 'node_modules');
  const api = join(modules, '@neutral/facade');
  await mkdir(api, { recursive: true });
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'neutral-application', dependencies: { '@neutral/facade': '1.0.0' } }));
  const writeFacadeManifest = async (version: string) => writeFile(join(api, 'package.json'), JSON.stringify({
    name: '@neutral/facade', version, main: 'index.cjs', dependencies: { [nativeFixtureName]: '1.0.0' },
  }));
  await writeFacadeManifest('1.0.0');
  const marker = join(root, 'native-executed');
  await writeFile(join(api, 'index.cjs'), `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'loaded'); exports.value = require(${JSON.stringify(nativeFixtureName)}).value;`);
  const entrypoint = join(root, 'application.ts'), output = join(root, 'compiled/application-host');
  const source = "import { value } from './_libs/native.mjs'; console.log(value);";
  const native = "// '@neutral/facade' in a comment stays intact\nimport { value } from '@neutral/facade'; export { value };";
  const publish = async (extra: readonly { path: string; content: string }[] = []) => {
    const files = [{ path: 'server/index.mjs', content: source }, { path: 'server/_libs/native.mjs', content: native }, ...extra];
    for (const file of files) { const target = join(root, 'built', file.path); await mkdir(join(target, '..'), { recursive: true }); await writeFile(target, file.content); }
    const artifacts = files.map(file => ({ path: file.path, bytes: Buffer.byteLength(file.content), digest: sha(file.content) }));
    await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
    const manifest = join(root, '.archimancy/web-artifacts/server.json');
    await writeFile(manifest, JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol, apiVersion: 'archimancy.webArtifact/v1alpha1', application: 'application.ts', target: 'server', output: 'built', entrypoint: 'server/index.mjs',
      digest: 'sha256:' + sha(JSON.stringify(artifacts)), artifacts }));
    return manifest;
  };
  return { root, api, loader, payload, marker, entrypoint, output, publish, native, writeFacadeManifest };
}

it('anchors nested native imports, preserves producer bytes, validates without execution and runs the derived host', async () => {
  await withLocalCapturedValidationScope(async () => {
  const f = await fixture();
  try {
    const manifest = await f.publish(), originalManifest = await readFile(manifest);
    const before = await captureLocalApplicationWebArtifact(f.entrypoint); if (!before) throw new Error('Missing verified capture');
    const host = await emitGeneratedLocalApplicationHost({ graph, entrypoint: f.entrypoint, outDir: f.output }); if (!host) throw new Error('Missing host');
    await expect(access(f.marker)).rejects.toThrow();
    expect(await readFile(manifest)).toEqual(originalManifest);
    expect(await readFile(join(f.root, 'built/server/_libs/native.mjs'), 'utf8')).toBe(f.native);
    const derived = await readFile(join(f.output, 'context/server/_libs/native.mjs'), 'utf8');
    expect(derived).toContain('from "file:'); expect(derived).toContain("// '@neutral/facade' in a comment stays intact");
    const validation = takeLocalCapturedApplicationHostModules(host.source);
    expect(validation.map(value => value.source)).toContain(join(f.output, 'context/server/_libs/native.mjs'));
    expect(validation.find(value => value.source.endsWith('/@neutral/facade/index.cjs'))?.moduleFormat).toBe('commonjs');
    for (const entry of validation) await assertLocalRuntimeEntrypoint(entry);
    await expect(access(f.marker)).rejects.toThrow();
    const child = await promisify(execFile)(process.execPath, [host.source], { env: { HOST: '127.0.0.1', PORT: '3000' }, timeout: 5000 });
    expect(child.stdout.trim()).toBe(nativeFixtureValue); expect(await readFile(f.marker, 'utf8')).toBe('loaded');
    await writeFile(join(f.api, 'index.cjs'), 'exports.value = \'changed\';');
    const nativeValidation = validation.find(value => value.source.endsWith('/@neutral/facade/index.cjs'));
    if (!nativeValidation) throw new Error('Missing native cache-replay validation');
    await expect(assertLocalRuntimeEntrypoint(nativeValidation)).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    expect((await captureLocalApplicationWebArtifact(f.entrypoint))?.identity).not.toBe(before.identity);
  } finally { await rm(f.root, { recursive: true, force: true }); }
  });
});

it('refuses an unresolved nested declared module before host issuance, including an unreferenced chunk', async () => {
  const f = await fixture();
  try {
    await f.publish([{ path: 'server/_libs/unreferenced.mjs', content: "import '@neutral/not-installed'; throw new Error('MUST_NOT_EXECUTE');" }]);
    await expect(emitGeneratedLocalApplicationHost({ graph, entrypoint: f.entrypoint, outDir: f.output }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED: workload=http:provider.ApplicationHost:server/_libs/unreferenced.mjs specifier=@neutral/not-installed');
    await expect(access(f.marker)).rejects.toThrow();
    // The loader has an independent native signal, so a missing required
    // dependency is refused before issuing a host.
    await writeFile(join(f.loader, 'binding.gyp'), '{}');
    await writeFile(join(f.api, 'package.json'), JSON.stringify({ name: '@neutral/facade', version: '1.0.0', main: 'index.cjs',
      dependencies: { [nativeFixtureName]: '1.0.0', '@neutral/missing-required': '1.0.0' } }));
    await expect(captureLocalApplicationWebArtifact(f.entrypoint)).rejects.toThrow('LOCAL_CAPTURED_NATIVE_IMPORT_UNRESOLVED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});


it('validates genuine captured CommonJS without executing it and refuses ESM syntax declared CommonJS', async () => {
  await withLocalCapturedValidationScope(async () => {
  const f = await fixture();
  try {
    await f.publish([{ path: 'server/legacy.cjs', content: "module.exports={value:'commonjs'}; throw new Error('MUST_NOT_EXECUTE');" }]);
    const host = await emitGeneratedLocalApplicationHost({ graph, entrypoint: f.entrypoint, outDir: f.output });
    if (!host) throw new Error('Missing captured host');
    const validations = takeLocalCapturedApplicationHostModules(host.source);
    expect(validations.find(value => value.source.endsWith('/legacy.cjs'))?.moduleFormat).toBe('commonjs');
    await expect(access(f.marker)).rejects.toThrow();
    await f.publish([{ path: 'server/legacy.cjs', content: "import 'node:fs';" }]);
    await expect(emitGeneratedLocalApplicationHost({ graph, entrypoint: f.entrypoint, outDir: f.output }))
      .rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID');
  } finally { await rm(f.root, { recursive: true, force: true }); }
  });
});


it('refuses changed owner-declared dependency versions and unsupported native loader styles', async () => {
  const f = await fixture();
  try {
    await f.publish();
    await f.writeFacadeManifest('2.0.0');
    await expect(captureLocalApplicationWebArtifact(f.entrypoint)).rejects.toThrow('LOCAL_CAPTURED_NATIVE_DEPENDENCY_VERSION_UNSUPPORTED');
    await f.writeFacadeManifest('1.0.0');
    await f.publish([{ path: 'server/unknown.mjs', content: "import '@neutral/unregistered';" }]);
    await expect(emitGeneratedLocalApplicationHost({ graph, entrypoint: f.entrypoint, outDir: f.output })).rejects.toThrow('LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED');
    await f.publish([{ path: 'server/shadowed.mjs', content: "function require(value){return value}; require('@neutral/facade');" }]);
    await expect(captureLocalApplicationWebArtifact(f.entrypoint)).rejects.toThrow('LOCAL_CAPTURED_NATIVE_IMPORT_STYLE_UNSUPPORTED');
    await expect(access(f.marker)).rejects.toThrow();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('permits same-major newer pure-JS transitive overrides while refusing major mismatches', async () => {
  const f = await fixture();
  try {
    const pureJs = join(f.root, 'node_modules/@neutral/pure-helper');
    await mkdir(pureJs, { recursive: true });
    await writeFile(join(pureJs, 'index.cjs'), 'exports.ok = true;');
    await writeFile(join(pureJs, 'package.json'), JSON.stringify({ name: '@neutral/pure-helper', version: '2.11.0', main: 'index.cjs' }));
    await writeFile(join(f.api, 'package.json'), JSON.stringify({
      name: '@neutral/facade', version: '1.0.0', main: 'index.cjs',
      dependencies: { [nativeFixtureName]: '1.0.0', '@neutral/pure-helper': '2.8.6' },
    }));
    await f.publish();
    expect(await captureLocalApplicationWebArtifact(f.entrypoint)).toBeDefined();
    await writeFile(join(pureJs, 'package.json'), JSON.stringify({ name: '@neutral/pure-helper', version: '3.0.0', main: 'index.cjs' }));
    await expect(captureLocalApplicationWebArtifact(f.entrypoint)).rejects.toThrow('LOCAL_CAPTURED_NATIVE_DEPENDENCY_VERSION_UNSUPPORTED');
    await writeFile(join(f.api, 'package.json'), JSON.stringify({
      name: '@neutral/facade', version: '1.0.0', main: 'index.cjs',
      dependencies: { [nativeFixtureName]: '1.0.0' },
      peerDependencies: { '@neutral/pure-helper': '1.0.0-rc.1' },
      peerDependenciesMeta: { '@neutral/pure-helper': { optional: true } },
    }));
    expect(await captureLocalApplicationWebArtifact(f.entrypoint)).toBeDefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('anchors server dependencies that are also inventoried by the browser without parsing browser-only entries', async () => {
  const f = await fixture();
  try {
    const manifest = await f.publish();
    const server = JSON.parse(await readFile(manifest, 'utf8'));
    const shared = server.artifacts.find((file: { path: string }) => file.path === 'server/_libs/native.mjs');
    const browserOnly = { path: 'browser-only.mjs', content: "import '@neutral/browser-only-not-installed';" };
    await writeFile(join(f.root, 'built', browserOnly.path), browserOnly.content);
    const artifacts = [shared, { path: browserOnly.path, bytes: Buffer.byteLength(browserOnly.content), digest: sha(browserOnly.content) }];
    await writeFile(join(f.root, '.archimancy/web-artifacts/browser.json'), JSON.stringify({ ...server, target: 'browser', artifacts, digest: 'sha256:' + sha(JSON.stringify(artifacts)), entrypoint: browserOnly.path }));
    const captured = await captureLocalApplicationWebArtifact(f.entrypoint);
    expect(captured?.runtimeModules).toContain('server/_libs/native.mjs');
    expect(captured?.runtimeModules).not.toContain(browserOnly.path);
    const host = await emitGeneratedLocalApplicationHost({ graph, entrypoint: f.entrypoint, outDir: f.output });
    if (!host) throw new Error('Missing captured host');
    const child = await promisify(execFile)(process.execPath, [host.source], { env: { HOST: '127.0.0.1', PORT: '3000' }, timeout: 5000 });
    expect(child.stdout.trim()).toBe(nativeFixtureValue);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

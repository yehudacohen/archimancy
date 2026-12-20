import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationGraph } from '@archimancy/core';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it, vi } from 'vitest';
import { applicationGraphWithInferredApplicationHost, emitGeneratedApplicationHost } from '../src/application-host/index.js';
import { captureLocalApplicationWebArtifact, withCapturedLocalApplicationWebArtifact } from '../src/application-host/local-web-artifact.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import * as migrationSources from '../src/application-migrations/script.js';
import { localApplicationMigrationSourceIdentity, localApplicationRuntimeSourceSnapshot } from '../src/pipeline/local-application-runtime.js';
import { digestLocalRuntimeValue } from '../src/pipeline/local-runtime-value-digest.js';
import { nativeMigrationGraph } from './fixtures/native-migration-graph.js';

// Real producer-shaped manifests and files; no application imports, esbuild,
// server, SDK lifetime, provider, credential or cluster effects.
const sha = (text: string) => createHash('sha256').update(text).digest('hex');
function graph(host: boolean): ApplicationGraph {
  return { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'neutral-web-input' },
    nodes: host ? [{ id: 'provider.ApplicationHost', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
      interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { kind: 'managed-application-host', port: 3000 } } }] : [],
    edges: [], providerRequirements: [], providerBindings: [],
    compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } };
}
async function fixture(application: unknown = 'app.ts', executable = false, legacy = false) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-web-input-'));
  await mkdir(join(root, '.archimancy/web-artifacts'), { recursive: true });
  await mkdir(join(root, 'out/context'), { recursive: true });
  await writeFile(join(root, 'out/context/sentinel'), 'untouched');
  await writeFile(join(root, 'app.ts'), '// never evaluated');
  await writeFile(join(root, 'other.ts'), '// different selected application');
  const source = 'export const neutral=true;', artifacts = [{ path: 'server.mjs', bytes: Buffer.byteLength(source), digest: sha(source) }];
  if (executable) { await mkdir(join(root, 'dist')); await writeFile(join(root, 'dist/server.mjs'), source); }
  const manifest = { apiVersion: 'archimancy.webArtifact/v1alpha1', queryValidationProtocol: jsonSchemaCallableValidationProtocol,
    application, output: 'dist', target: 'server', entrypoint: 'server.mjs', artifacts, digest: 'sha256:' + sha(JSON.stringify(artifacts)) };
  const path = join(root, '.archimancy', legacy ? 'web-artifact.json' : 'web-artifacts/server.json');
  await writeFile(path, JSON.stringify(manifest));
  return { root, path, manifest, entrypoint: join(root, 'app.ts'), close: () => rm(root, { recursive: true, force: true }) };
}

it.each([undefined, null, '', '\n', 12, 'app\0.ts', 'other.ts'])('refuses an invalid or different declared application before executable access/output mutation (%s)', async application => {
  const f = await fixture(application === undefined ? null : application);
  try {
    if (application === undefined) await writeFile(f.path, JSON.stringify({ ...f.manifest, application: undefined }));
    const code = application === 'other.ts' ? 'APPLICATION_WEB_ARTIFACT_APPLICATION_MISMATCH' : 'APPLICATION_WEB_ARTIFACT_APPLICATION_INVALID';
    for (const run of [() => applicationGraphWithInferredApplicationHost(graph(false), f.entrypoint),
      () => emitGeneratedApplicationHost({ graph: graph(true), entrypoint: f.entrypoint, outDir: join(f.root, 'out') }),
      () => captureLocalApplicationWebArtifact(f.entrypoint, { requireQueryValidationProtocol: true })]) {
      await expect(run()).rejects.toMatchObject({ code, message: code });
    }
    expect(await readFile(join(f.root, 'out/context/sentinel'), 'utf8')).toBe('untouched');
  } finally { await f.close(); }
});

it.each([false, true])('accepts a matching normal or legacy producer input (legacy=%s)', async legacy => {
  const f = await fixture('app.ts', true, legacy);
  try {
    expect((await applicationGraphWithInferredApplicationHost(graph(false), f.entrypoint)).nodes).toHaveLength(1);
    expect((await emitGeneratedApplicationHost({ graph: graph(true), entrypoint: f.entrypoint, outDir: join(f.root, 'out') })).length).toBeGreaterThan(0);
    expect((await captureLocalApplicationWebArtifact(f.entrypoint))?.application).toBe(f.entrypoint);
  } finally { await f.close(); }
});

it('checks the browser producer input before reading either executable inventory', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, '.archimancy/web-artifacts/browser.json'), JSON.stringify({ ...f.manifest, application: 'other.ts', target: 'browser' }));
    await expect(captureLocalApplicationWebArtifact(f.entrypoint)).rejects.toMatchObject({ code: 'APPLICATION_WEB_ARTIFACT_APPLICATION_MISMATCH' });
  } finally { await f.close(); }
});

it('binds a capture identity and scope to the selected application even for identical output bytes', async () => {
  const f = await fixture('app.ts', true);
  try {
    const first = await captureLocalApplicationWebArtifact(f.entrypoint);
    if (!first) throw new Error('MISSING_NEUTRAL_CAPTURE');
    let invoked = false;
    await expect(withCapturedLocalApplicationWebArtifact(join(f.root, 'other.ts'), first, async () => { invoked = true; }))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_SOURCE_REPROOF_WEB_CAPTURE_ENTRYPOINT_MISMATCH' });
    expect(invoked).toBe(false);
    await writeFile(f.path, JSON.stringify({ ...f.manifest, application: 'other.ts' }));
    const second = await captureLocalApplicationWebArtifact(join(f.root, 'other.ts'));
    expect(second?.identity).not.toBe(first.identity);
  } finally { await f.close(); }
});

it('accepts a same-file physical alias without substituting another application', async () => {
  const f = await fixture('app-alias.ts', true);
  try {
    await symlink('app.ts', join(f.root, 'app-alias.ts'));
    expect((await captureLocalApplicationWebArtifact(f.entrypoint))?.application).toBe(f.entrypoint);
  } finally { await f.close(); }
});

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('preserves an actual nearest-manifest access failure instead of falling back to absence', async () => {
  const f = await fixture('app.ts', true);
  try {
    await chmod(f.path, 0);
    await expect(applicationGraphWithInferredApplicationHost(graph(false), f.entrypoint)).rejects.toMatchObject({ code: 'EACCES' });
  } finally { await f.close(); }
});

// Actual source snapshot/capture over neutral files, never executing their JS.
// Shared closed phase vocabulary flows through the real process/request codecs.
it('attributes real web capture, module analysis and migration inventory without changing the captured result', async () => {
  const f = await fixture('app.ts', true);
  try {
    const direct = await captureLocalApplicationWebArtifact(f.entrypoint);
    const observed = createCompilationObservation();
    const snapshot = await observed.run(() => localApplicationRuntimeSourceSnapshot(graph(true), f.entrypoint));
    expect(snapshot.web?.identity).toBe(direct?.identity);
    expect(snapshot.web?.files.map(file => file.content.toString())).toEqual(['export const neutral=true;']);
    const rows = observed.snapshot().phases;
    for (const name of ['source-inventory', 'source-web-capture', 'source-migration-inventory', 'source-web-module-analysis', 'source-web-native-imports']) {
      expect(rows.find(row => row.phase === name)).toMatchObject({ calls: 1, active: 0, failures: 0 });
    }
    const encoded = JSON.stringify(observed.snapshot());
    expect(encoded).not.toContain(f.root);
    expect(encoded).not.toContain('export const neutral');
  } finally { await f.close(); }
});

it('keeps the real invalid-web refusal and records failure before migration or import analysis', async () => {
  const f = await fixture('other.ts', true);
  try {
    const observed = createCompilationObservation();
    await expect(observed.run(() => localApplicationRuntimeSourceSnapshot(graph(true), f.entrypoint)))
      .rejects.toMatchObject({ code: 'APPLICATION_WEB_ARTIFACT_APPLICATION_MISMATCH' });
    expect(observed.snapshot().phases.map(row => [row.phase, row.failures, row.active]))
      .toEqual([['source-inventory', 1, 0], ['source-web-capture', 1, 0]]);
    expect(JSON.stringify(observed.snapshot())).not.toContain(f.root);
  } finally { await f.close(); }
});

it('does not invent web capture or analysis work when the graph has no application host', async () => {
  const f = await fixture('app.ts', true);
  try {
    const observed = createCompilationObservation();
    const result = await observed.run(() => localApplicationRuntimeSourceSnapshot(graph(false), f.entrypoint));
    expect(result.web).toBeUndefined();
    expect(observed.snapshot().phases.map(row => row.phase)).toEqual(['source-inventory', 'source-migration-inventory']);
  } finally { await f.close(); }
});

it('reads each shared migration source once per exact phase and rechecks it on the next snapshot', async () => {
  const f = await fixture();
  const beforeRead = vi.spyOn(migrationSources, 'applicationMigrationSourceSet');
  const afterRead = vi.spyOn(migrationSources, 'applicationMigrationSources');
  try {
    await mkdir(join(f.root, 'migrations/meta'), { recursive: true });
    const journal = join(f.root, 'migrations/meta/_journal.json');
    await writeFile(journal, JSON.stringify({ version: '7', dialect: 'postgresql',
      entries: [{ idx: 0, version: '7', when: 1, tag: '0000', breakpoints: false }] }));
    // The models' table comes from this migration; admission refuses a model table no migration creates.
    await writeFile(join(f.root, 'migrations/0000.sql'), 'CREATE TABLE "cards" (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);');
    const afterPath = './migrations/0000.sql';
    const base = nativeMigrationGraph('./migrations');
    const [model] = base.nodes;
    if (model?.kind !== 'model' || !model.native?.artifact.migrations) throw new Error('Missing fixture model.');
    const declaration = { ...model.native.artifact.migrations, afterFramework: { path: afterPath } };
    const first = { ...model, native: { ...model.native, artifact: { ...model.native.artifact, migrations: declaration } } };
    const second = { ...first, id: 'model.second', name: 'Second' };
    const selected = { ...base, nodes: [first, second] };
    const before = await migrationSources.applicationMigrationSourceSet(declaration.path, f.entrypoint, 'before-framework', 'declared-root-order');
    const after = await migrationSources.applicationMigrationSources(afterPath, f.entrypoint, 'after-framework');
    beforeRead.mockClear();
    afterRead.mockClear();
    const project = ({ key, digest }: { key: string; digest: string }) => ({ key, digest });
    expect(before.sources[0]?.digest).not.toBe(after[0]?.digest);
    const expected = digestLocalRuntimeValue(selected.nodes.map(node => ({ modelId: node.id, declaration,
      sources: before.sources.map(project), sourceHistory: before.sourceHistory, after: after.map(project) })));
    expect(await localApplicationMigrationSourceIdentity(selected, f.entrypoint)).toBe(expected);
    expect(beforeRead).toHaveBeenCalledExactlyOnceWith(declaration.path, f.entrypoint, 'before-framework', 'declared-root-order');
    expect(afterRead).toHaveBeenCalledExactlyOnceWith(afterPath, f.entrypoint, 'after-framework');

    await writeFile(join(f.root, 'migrations/0000.sql'), 'CREATE TABLE "cards" (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL, note text);');
    expect(await localApplicationMigrationSourceIdentity(selected, f.entrypoint)).not.toBe(expected);
    expect(beforeRead).toHaveBeenCalledTimes(2);
    expect(afterRead).toHaveBeenCalledTimes(2);
    await writeFile(journal, '{}');
    await expect(localApplicationMigrationSourceIdentity(selected, f.entrypoint)).rejects.toThrow('journal owner/version is unsupported');
  } finally {
    beforeRead.mockRestore();
    afterRead.mockRestore();
    await f.close();
  }
});

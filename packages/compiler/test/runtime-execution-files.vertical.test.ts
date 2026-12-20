import { createApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
// Source/filesystem tests. Real container emitter and bundle/native inventory;
// native preflight alone is inert to avoid compiler/parser children on this lane.
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { captureGeneratedRuntimeModuleClosure } from '../src/application-containers/module-closure.js';
import { assertGeneratedRuntimeExecutionFilesCurrent, captureGeneratedRuntimeExecutionFiles, captureOptionalGeneratedRuntimeExecutionFiles } from '../src/application-containers/execution-files.js';
import { typeKroContainerArtifactReference } from '../src/pipeline/application-artifacts.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
import { applyGeneratedApplicationSourceMapPolicy } from '../src/pipeline/index.js';
import { packRetainedDebugCapsule } from '../src/artifacts/retained-debug-capsule.js';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';

const preflight = vi.hoisted(() => ({ run: vi.fn(async () => {}) }));
const readBoundary = vi.hoisted(() => ({ afterRead: async (_bytes: number) => {} }));
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, visitArtifactCacheWire: async (...args: Parameters<typeof actual.visitArtifactCacheWire>) => {
    await actual.visitArtifactCacheWire(...args); await readBoundary.afterRead(args[0]);
  } };
});
const preflightInputs = vi.hoisted((): { rows: unknown[] } => ({ rows: [] }));
vi.mock('../src/pipeline/local-runtime-entrypoint-validation.js', () => ({ assertLocalRuntimeEntrypoint: preflight.run,
  assertLocalRuntimeEntrypoints: async (inputs: readonly unknown[]) => { preflightInputs.rows.push(...inputs); for (const _input of inputs) await preflight.run(); } }));
afterEach(() => preflight.run.mockClear());
const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-execution-files-')));
  const emit = async (name: string, options: { map?: boolean; includeMap?: boolean; packed?: boolean; sql?: boolean; record?: boolean } = {}) => {
    const directory = join(root, name); await mkdir(directory, { mode: 0o700 });
    const source = join(directory, 'runtime.mjs'), text = "import fs from 'node:fs'; export const result=fs;";
    await writeFile(source, text, { mode: 0o600 });
    const map = join(directory, 'runtime.mjs.map');
    if (options.map) await writeFile(map, '{"version":3,"sources":["authored.ts"],"mappings":""}', { mode: 0o600 });
    const sql = join(directory, 'schema.sql'); if (options.sql) await writeFile(sql, 'select 1;', { mode: 0o600 });
    const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-file-contract', workloadName: 'receiver',
      role: options.sql ? 'migration' : 'queryGateway', artifactDir: directory, sourcePath: source, sourceDigest: hash(text),
      ...(options.map ? { sourceMapPath: map, includeSourceMap: options.includeMap ?? true } : {}), recordExecutionFiles: options.record ?? true,
      packRetainedRuntime: options.packed ?? false, entrypoint: '/app/runtime.mjs',
      baseImage: `${options.sql ? 'postgres:17' : 'node:22'}-alpine@sha256:${'a'.repeat(64)}`,
      ...(options.sql ? { migrationRuntime: { nodeImage: `node:22-alpine@sha256:${'b'.repeat(64)}`, sqlSourcePath: sql, sqlDigest: hash('select 1;') } } : {}),
    });
    const manifest = join(root, name + '.bundle.json');
    const save = async (value: unknown = typeKroContainerArtifactReference(container)) => writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, reactive: [{ name: 'receiver', nodeId: 'gateway.receiver',
        source, digest: hash(await readFile(source, 'utf8')), executionNodeIds: ['gateway.receiver'], databaseConsumerNodeIds: [], container: value }] },
    }));
    await save(); return { directory, source, map, sql, container, manifest, save };
  };
  return { root, emit, close: () => rm(root, { recursive: true, force: true }) };
}
it('records exact selected files across fresh producer paths while build metadata changes independently', async () => {
  const f = await fixture();
  try {
    const before = await f.emit('before', { map: true }), after = await f.emit('after', { map: true });
    await writeFile(join(before.directory, 'runtime.manifest.json'), JSON.stringify({ root: before.directory }));
    await writeFile(join(after.directory, 'runtime.manifest.json'), JSON.stringify({ root: after.directory }));
    expect(before.container.executionFiles).toEqual(after.container.executionFiles);
    expect(before.container.executionFiles?.files.map(value => value.path)).toEqual(['.dockerignore', 'Dockerfile', 'runtime.mjs', 'runtime.mjs.map']);
    expect(await readFile(join(before.directory, '.dockerignore'), 'utf8')).toContain('!runtime.mjs.map');
    const contract = before.container.executionFiles; if (!contract) throw new Error('MISSING_CONTRACT');
    await assertGeneratedRuntimeExecutionFilesCurrent(before.directory, f.root, contract);
    expect(observeLocalRuntimeModuleLocation(await readFile(before.source, 'utf8'))).toEqual({ independent: false, reason: 'location-builtin' });
    const reference = typeKroContainerArtifactReference(before.container);
    expect(reference.executionFiles).toEqual(contract);
    const [cloud] = await readLocalRuntimeArtifacts(before.manifest, f.root, 'kubernetes');
    expect(cloud?.container?.executionFiles).toEqual(contract); expect(preflight.run).not.toHaveBeenCalled();
    const [native] = await readLocalRuntimeArtifacts(before.manifest, f.root);
    expect(native?.container?.executionFiles).toEqual(contract); expect(preflight.run).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});
it.each(['entry', 'map', 'mode', 'dockerfile', 'ignore'])('refuses changed %s before native preflight', async change => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation', { map: true });
    if (change === 'entry') await writeFile(emitted.source, 'changed entry');
    else if (change === 'map') await writeFile(emitted.map, 'x'.repeat((await readFile(emitted.map)).length));
    else if (change === 'mode') await chmod(emitted.map, 0o644);
    else if (change === 'dockerfile') await writeFile(emitted.container.dockerfilePath, 'changed dockerfile');
    else await writeFile(join(emitted.directory, '.dockerignore'), 'changed ignore');
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow(change === 'entry' ? 'digest mismatch' : 'EXECUTION_FILES_INVALID');
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
it('refuses malformed present contracts and links before preflight, without converting them to legacy omission', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation', { map: true }), reference = typeKroContainerArtifactReference(emitted.container);
    await emitted.save({ ...reference, executionFiles: { ...reference.executionFiles, coverage: 'invented-native-proof' } });
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
    await emitted.save(); await rm(emitted.map); await symlink(emitted.source, emitted.map);
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('EXECUTION_FILES_INVALID');
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
it('includes retained payload/map and migration SQL bytes without executing either', async () => {
  const f = await fixture();
  try {
    const packed = await f.emit('packed', { map: true, packed: true });
    expect(packed.container.executionFiles?.files.map(value => value.kind).sort())
      .toEqual(['dockerfile', 'dockerignore', 'entrypoint', 'payload', 'source-map']);
    const packedFiles = packed.container.executionFiles; if (!packedFiles) throw new Error('MISSING_CONTRACT');
    await assertGeneratedRuntimeExecutionFilesCurrent(packed.directory, f.root, packedFiles);
    await writeFile(join(packed.directory, 'runtime.mjs.gz'), 'bad payload');
    await expect(assertGeneratedRuntimeExecutionFilesCurrent(packed.directory, f.root, packedFiles)).rejects.toThrow('EXECUTION_FILES_INVALID');
    const migration = await f.emit('migration', { sql: true });
    expect(migration.container.executionFiles?.files.map(value => value.kind).sort())
      .toEqual(['dockerfile', 'dockerignore', 'entrypoint', 'migration-sql']);
    const sqlFiles = migration.container.executionFiles; if (!sqlFiles) throw new Error('MISSING_CONTRACT');
    await writeFile(migration.sql, 'select 2;');
    await expect(assertGeneratedRuntimeExecutionFilesCurrent(migration.directory, f.root, sqlFiles)).rejects.toThrow('EXECUTION_FILES_INVALID');
  } finally { await f.close(); }
});
it('keeps legacy emission and reading compatible when the producer does not opt in', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('legacy', { record: false });
    expect(emitted.container.executionFiles).toBeUndefined();
    expect((await readLocalRuntimeArtifacts(emitted.manifest, f.root, 'kubernetes'))[0]?.container?.executionFiles).toBeUndefined();
  } finally { await f.close(); }
});


it('binds the selected entry and Dockerfile paths instead of accepting a genuine contract for other files', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation');
    const contract = emitted.container.executionFiles; if (!contract) throw new Error('MISSING_CONTRACT');
    const reference = typeKroContainerArtifactReference(emitted.container);
    await writeFile(join(emitted.directory, 'other.mjs'), await readFile(emitted.source), { mode: 0o600 });
    const retargeted = createApplicationRuntimeExecutionFiles(contract.files.map(file =>
      file.kind === 'entrypoint' ? { ...file, path: 'other.mjs' } : file));
    await emitted.save({ ...reference, executionFiles: retargeted });
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
    const otherDockerfile = join(emitted.directory, 'OtherDockerfile');
    await writeFile(otherDockerfile, await readFile(emitted.container.dockerfilePath));
    await emitted.save({ ...reference, dockerfilePath: otherDockerfile });
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});


it.each(['group-file', 'world-file', 'special-file', 'group-directory', 'world-directory', 'special-directory'])('refuses %s permissions when recording and rechecking the selected bytes', async change => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation', { map: true });
    const contract = emitted.container.executionFiles; if (!contract) throw new Error('MISSING_CONTRACT');
    const directory = change.endsWith('directory');
    const mode = change.startsWith('group') ? 0o720 : change.startsWith('world') ? 0o702 : 0o4700;
    await chmod(directory ? emitted.directory : emitted.map, mode);
    await expect(captureGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('EXECUTION_FILES_INVALID');
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});
it('refuses an owner mismatch against the effective reader uid without changing filesystem ownership', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation');
    const contract = emitted.container.executionFiles; if (!contract || !process.geteuid) throw new Error('MISSING_UID_FIXTURE');
    // Real owned files; change only the reader identity seam, never chown or sudo.
    const uid = process.geteuid(); const reader = vi.spyOn(process, 'geteuid').mockReturnValue(uid + 1);
    try {
      await expect(captureGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
      await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('EXECUTION_FILES_INVALID');
      expect(preflight.run).not.toHaveBeenCalled();
    } finally { reader.mockRestore(); }
  } finally { await f.close(); }
});
it('refuses hard-linked selected files even when bytes and permissions match', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation', { map: true });
    const contract = emitted.container.executionFiles; if (!contract) throw new Error('MISSING_CONTRACT');
    await link(emitted.map, join(f.root, 'same-map'));
    await expect(captureGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
    await expect(readLocalRuntimeArtifacts(emitted.manifest, f.root)).rejects.toThrow('EXECUTION_FILES_INVALID');
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('refuses a real same-size file mutation after descriptor reading and before final stat', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation');
    const contract = emitted.container.executionFiles; if (!contract) throw new Error('MISSING_CONTRACT');
    const first = contract.files[0]; if (!first) throw new Error('MISSING_FIRST_FILE');
    const path = join(emitted.directory, first.path), bytes = await readFile(path);
    readBoundary.afterRead = async () => {
      readBoundary.afterRead = async () => {};
      const changed = Buffer.from(bytes); changed[0] = changed[0] === 120 ? 121 : 120;
      await writeFile(path, changed);
    };
    // Capture has no expected digest to rescue a missing final-stat check.
    await expect(captureGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
  } finally { readBoundary.afterRead = async () => {}; await f.close(); }
});

it('omits optional metadata under umask 002 without changing producer bytes or chmod of emitter files', async () => {
  const f = await fixture(), previous = process.umask(0o002);
  try {
    const recorded = await f.emit('recorded'); const legacy = await f.emit('legacy', { record: false });
    expect(recorded.container.executionFiles).toBeUndefined();
    expect((await stat(recorded.container.dockerfilePath)).mode & 0o022).toBe(0o020);
    expect(recorded.container.image).toBe(legacy.container.image);
    expect(await readFile(recorded.source)).toEqual(await readFile(legacy.source));
    const [artifact] = await readLocalRuntimeArtifacts(recorded.manifest, f.root, 'kubernetes');
    expect(artifact?.container?.executionFiles).toBeUndefined();
  } finally { process.umask(previous); await f.close(); }
});
it('omits metadata for an existing shared writable context but never accepts a present contract there', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('shared'); const contract = emitted.container.executionFiles;
    if (!contract) throw new Error('MISSING_CONTRACT');
    await chmod(emitted.directory, 0o770);
    expect(await captureOptionalGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).toBeUndefined();
    await expect(assertGeneratedRuntimeExecutionFilesCurrent(emitted.directory, f.root, contract)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
    const repeated = await f.emit('shared-again'); await chmod(repeated.directory, 0o770);
    const reemitted = await emitGeneratedApplicationContainer({ graphName: 'neutral-shared', workloadName: 'query', role: 'queryGateway',
      artifactDir: repeated.directory, sourcePath: repeated.source, sourceDigest: hash(await readFile(repeated.source, 'utf8')),
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}`, recordExecutionFiles: true });
    expect(reemitted.executionFiles).toBeUndefined(); expect((await stat(repeated.directory)).mode & 0o777).toBe(0o770);
  } finally { await f.close(); }
});
it('does not turn links, changed files or I/O failures into optional omission', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation', { map: true }); const contract = emitted.container.executionFiles;
    if (!contract) throw new Error('MISSING_CONTRACT');
    await rm(emitted.map); await symlink(emitted.source, emitted.map);
    await expect(captureOptionalGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
    await rm(emitted.map);
    await expect(captureOptionalGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
    const first = contract.files[0]; if (!first) throw new Error('MISSING_FIRST_FILE');
    readBoundary.afterRead = async () => { readBoundary.afterRead = async () => {}; await writeFile(join(emitted.directory, first.path), 'changed'); };
    await expect(captureOptionalGeneratedRuntimeExecutionFiles(emitted.directory, contract.files)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
  } finally { readBoundary.afterRead = async () => {}; await f.close(); }
});

// Real producer -> source-map policy -> retained packing -> native inventory.
// Only native parser preflight is inert; no generated bytes or contract patched.
it.each(['disabled', 'retained-diagnostic', 'retained-runtime'] as const)('keeps execution contracts current after %s map policy', async policy => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'reactive'));
    const emitted = await f.emit('reactive/gateway', { map: true, includeMap: false, packed: policy === 'retained-runtime' });
    const contract = emitted.container.executionFiles;
    if (!contract) throw new Error('MISSING_CONTRACT');
    await applyGeneratedApplicationSourceMapPolicy(f.root, { emit: policy !== 'disabled' });
    const capsule = await packRetainedDebugCapsule(f.root);
    if (policy === 'retained-diagnostic') expect(capsule.members.map(member => member.path)).toContain('reactive/gateway/runtime.mjs.map');
    else expect(capsule.members.filter(member => member.path.endsWith('.map'))).toEqual([]);
    await expect(readFile(emitted.map)).rejects.toMatchObject({ code: 'ENOENT' });
    await assertGeneratedRuntimeExecutionFilesCurrent(emitted.directory, f.root, contract);
    expect(contract.files.filter(file => file.kind === 'source-map').map(file => file.path))
      .toEqual(policy === 'retained-runtime' ? ['runtime.mjs.map.gz'] : []);
    const [native] = await readLocalRuntimeArtifacts(emitted.manifest, f.root);
    expect(native?.container?.executionFiles).toEqual(contract);
    expect(preflight.run).toHaveBeenCalledTimes(1);
    // Execution inputs remain strict after legitimate diagnostic removal.
    const selected = contract.files.find(file => file.kind === (policy === 'retained-runtime' ? 'source-map' : 'entrypoint'));
    if (!selected) throw new Error('MISSING_SELECTED_INPUT');
    await rm(join(emitted.directory, selected.path));
    await expect(assertGeneratedRuntimeExecutionFilesCurrent(emitted.directory, f.root, contract)).rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
  } finally { await f.close(); }
});

it.each(['absent', 'digest', 'layout'] as const)('names a closed source-map %s check and inventory member without exposing paths', async change => {
  const f = await fixture();
  try {
    const emitted = await f.emit('generation', { map: true });
    if (change === 'absent') await rm(emitted.map);
    else if (change === 'digest') await writeFile(emitted.map, 'x'.repeat((await readFile(emitted.map)).length));
    else await chmod(emitted.map, 0o644);
    const failure: unknown = await readLocalRuntimeArtifacts(emitted.manifest, f.root).then(() => undefined, cause => cause);
    expect(failure).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID',
      context: { family: 'reactive', index: 0, memberKind: 'source-map', check: 'file-' + change } });
    expect(failure).not.toHaveProperty('cause');
    expect(String(failure)).not.toContain(f.root);
    expect(JSON.stringify(failure)).not.toContain(f.root);
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});


async function sharedContainerFixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-shared-container-inventory-')));
  try {
    const directory = join(root, 'entry'), chunks = join(root, 'chunks');
    await mkdir(directory, { mode: 0o700 }); await mkdir(chunks, { mode: 0o700 });
    const source = join(directory, 'runtime.mjs'), shared = join(chunks, 'common.mjs');
    await writeFile(source, "export { value } from '../chunks/common.mjs';", { mode: 0o600 });
    await writeFile(shared, 'export const value=1;', { mode: 0o600 });
    const closure = await captureGeneratedRuntimeModuleClosure(root, source, [source, shared]);
    const container = await emitGeneratedApplicationContainer({ graphName: 'neutral', workloadName: 'entry', role: 'queryGateway',
      artifactDir: directory, sourcePath: source, sourceDigest: closure.digest, entrypoint: '/app/runtime.mjs',
      baseImage: 'node:22-alpine@sha256:' + 'a'.repeat(64), moduleClosure: closure });
    const manifest = join(root, 'bundle.json');
    const save = async (reference: unknown = typeKroContainerArtifactReference(container)) => writeFile(manifest, JSON.stringify({
      apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: {
        runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol,
        reactive: [{ name: 'entry', nodeId: 'gateway.entry', source, digest: hash(await readFile(source, 'utf8')),
          executionNodeIds: ['gateway.entry'], databaseConsumerNodeIds: [], container: reference }] },
    }));
    await save(); return { root, directory, source, shared, container, manifest, save, emitted: async (entrypoint: string) => writeFile(manifest,
      JSON.stringify({ ...JSON.parse(await readFile(manifest, 'utf8')), spec: { ...JSON.parse(await readFile(manifest, 'utf8')).spec, entrypoint } })), close: () => rm(root, { recursive: true, force: true }) };
  } catch (cause) { await rm(root, { recursive: true, force: true }); throw cause; }
}

it('joins independent selected reads before returning a shared-module refusal', async () => {
  const f = await sharedContainerFixture();
  let releaseEntry = () => {};
  const holdEntry = new Promise<void>(resolve => { releaseEntry = resolve; });
  let proof: Promise<unknown> | undefined;
  try {
    const contract = f.container.executionFiles;
    const entry = contract?.files.find(file => file.kind === 'entrypoint');
    const module = contract?.files.find(file => file.kind === 'module');
    if (!contract || !entry || !module || entry.bytes === module.bytes) throw Error('NEUTRAL_READ_LENGTHS_REQUIRED');
    expect(contract.files.filter(file => file.bytes === module.bytes || file.bytes === entry.bytes)).toHaveLength(2);
    let entryReading = false, entryFinished = false, moduleEdited = false;
    readBoundary.afterRead = async bytes => {
      if (bytes === entry.bytes) {
        entryReading = true;
        await holdEntry;
        entryFinished = true;
      }
      if (bytes === module.bytes) {
        await writeFile(f.shared, 'export const value=2;');
        moduleEdited = true;
      }
    };
    let joinedAtRefusal = false;
    proof = assertGeneratedRuntimeExecutionFilesCurrent(f.root, f.root, contract).catch(cause => {
      joinedAtRefusal = entryFinished;
      return cause;
    });
    await vi.waitFor(() => expect([entryReading, moduleEdited]).toEqual([true, true]));
    releaseEntry();
    expect(await proof).toMatchObject({ context: { check: 'file-currentness', memberKind: 'module' } });
    expect(joinedAtRefusal).toBe(true);
  } finally {
    releaseEntry();
    await proof;
    readBoundary.afterRead = async () => {};
    await f.close();
  }
});

it('reproves shared file closures and preflights every selected Local module', async () => {
  const f = await sharedContainerFixture();
  try {
    const containerTargets: readonly ('kubernetes' | 'aws')[] = ['kubernetes', 'aws'];
    for (const target of containerTargets) {
      const artifacts = await readLocalRuntimeArtifacts(f.manifest, f.root, target);
      expect(artifacts).toHaveLength(1); expect(artifacts[0]?.digest).toBe(hash(await readFile(f.source, 'utf8')));
      expect(artifacts[0]?.container?.dockerfilePath).toBe(f.container.dockerfilePath);
      expect(artifacts[0]?.container?.executionFiles).toEqual(f.container.executionFiles);
      expect(artifacts[0]?.container?.executionFiles?.files.find(row => row.kind === 'module')?.path).toBe('chunks/common.mjs');
    }
    expect(preflight.run).not.toHaveBeenCalled();
    const local = await readLocalRuntimeArtifacts(f.manifest, f.root, 'local');
    expect(local[0]?.container?.executionFiles).toEqual(f.container.executionFiles);
    expect(preflight.run).toHaveBeenCalledTimes(2);
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'aws-local')).rejects.toThrow('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
    expect(preflight.run).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});

it('rejects retargeted shared entry or Dockerfile metadata before a container inventory can be returned', async () => {
  const f = await sharedContainerFixture();
  try {
    const reference = typeKroContainerArtifactReference(f.container), files = f.container.executionFiles;
    if (!files) throw new Error('MISSING_SHARED_CONTRACT');
    const other = join(f.root, 'Dockerfile'); await writeFile(other, await readFile(f.container.dockerfilePath), { mode: 0o600 });
    await f.save({ ...reference, dockerfilePath: other });
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
    await writeFile(join(f.directory, 'other.mjs'), await readFile(f.source), { mode: 0o600 });
    const retargeted = createApplicationRuntimeExecutionFiles(files.files.map(row => row.kind === 'entrypoint' ? { ...row, path: 'entry/other.mjs' } : row));
    await f.save({ ...reference, executionFiles: retargeted });
    await expect(readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes')).rejects.toThrow('COMPILER_RUNTIME_EXECUTION_FILES_INVALID');
    expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it.each(['changed', 'missing'])('refuses an actual %s shared module before returning deployment inventory', async change => {
  const f = await sharedContainerFixture();
  try {
    if (change === 'changed') await writeFile(f.shared, 'export const value=2;'); else await rm(f.shared);
    const cause = await readLocalRuntimeArtifacts(f.manifest, f.root, 'kubernetes').then(() => undefined, cause => cause);
    expect(cause).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context: {
      family: 'reactive', index: 0, check: change === 'changed' ? 'file-digest' : 'file-absent', memberKind: 'module' } });
    expect(String(cause)).not.toContain(f.root); expect(preflight.run).not.toHaveBeenCalled();
  } finally { await f.close(); }
});

it('lets a shared module table import host-native files owned by the application the bundle names', async () => {
  const f = await sharedContainerFixture();
  try {
    const application = join(f.root, 'application.ts');
    await f.emitted(application);
    preflightInputs.rows.length = 0;
    await readLocalRuntimeArtifacts(f.manifest, f.root);
    // Without a caller-supplied entrypoint the inventory reads the owner from the bundle.
    expect(preflightInputs.rows.length).toBeGreaterThan(0);
    expect(preflightInputs.rows.every(row => typeof row === 'object' && row !== null
      && Reflect.get(row, 'nativePackageOwner') === application)).toBe(true);
  } finally { await f.close(); }
});

it('reuses stat-verified digests for large unchanged execution files and still fails closed when bytes change', async () => {
  const f = await fixture();
  try {
    const emitted = await f.emit('stat-reuse');
    const largePayload = `export const pad = ${JSON.stringify('a'.repeat(300 * 1024))};\n`;
    await writeFile(emitted.source, largePayload, { mode: 0o600 });
    const contract = await captureGeneratedRuntimeExecutionFiles(emitted.directory, [
      { path: 'runtime.mjs', kind: 'entrypoint' },
      { path: 'Dockerfile', kind: 'dockerfile' },
      { path: '.dockerignore', kind: 'dockerignore' },
    ]);
    let reads = 0;
    readBoundary.afterRead = async () => { reads++; };
    await assertGeneratedRuntimeExecutionFilesCurrent(emitted.directory, f.root, contract);
    // Only the two small files (< 256 KiB) read; the 300 KiB entrypoint reuses its verified stat digest.
    expect(reads).toBe(2);
    reads = 0;
    await writeFile(emitted.source, largePayload.replace('export const pad', 'export const mod'), { mode: 0o600 });
    await expect(assertGeneratedRuntimeExecutionFilesCurrent(emitted.directory, f.root, contract))
      .rejects.toThrow('LOCAL_RUNTIME_EXECUTION_FILES_INVALID');
    expect(reads).toBeGreaterThan(0);
  } finally { readBoundary.afterRead = async () => {}; await f.close(); }
});

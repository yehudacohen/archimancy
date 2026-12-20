// Real emitter -> actual immutable publisher/pin -> strict read-only metadata.
// No mocks, compiler, parser, Worker, authoring import, provider or process runs.
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { createPrivateArtifactOutputPublisher } from '../src/bundling/artifact-output-publisher.js';
import { deriveLocalDevQueryArtifactMetadata } from '../src/pipeline/local-dev-query-artifact-metadata.js';
import { observeLocalRuntimeStagedArtifactFiles } from '../src/pipeline/local-runtime-generation-inventory.js';

const hash = (text: string): `sha256:${string}` => `sha256:${createHash('sha256').update(text).digest('hex')}`;
const graphName = 'neutral-query-metadata';
const bounds = { maximumEntries: 64, maximumBytes: 131072, maximumDepth: 8 };
async function fixture(options: { map?: boolean; includeMap?: boolean; packed?: boolean; record?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-metadata-')));
  const emit = async (name: string, text: string) => {
    const directory = join(root, name); await mkdir(directory, { mode: 0o700 });
    const source = join(directory, 'runtime.mjs'), sourceMapPath = join(directory, 'runtime.mjs.map'); await writeFile(source, text, { mode: 0o600 });
    if (options.map) await writeFile(sourceMapPath, '{"version":3,"mappings":""}', { mode: 0o600 });
    await writeFile(join(directory, 'runtime.manifest.json'), JSON.stringify({ root: directory }), { mode: 0o600 });
    const container = await emitGeneratedApplicationContainer({ graphName, workloadName: 'receiver', role: 'queryGateway', artifactDir: directory,
      sourcePath: source, sourceDigest: hash(text), entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}`,
      recordExecutionFiles: options.record ?? true, packRetainedRuntime: options.packed ?? false,
      ...(options.map ? { sourceMapPath, includeSourceMap: options.includeMap ?? false } : {}) });
    const sourceDigest: `sha256:${string}` = `sha256:${container.sourceDigest.slice(7)}`;
    if (sourceDigest !== container.sourceDigest) throw Error('NEUTRAL_CONTAINER_DIGEST_REQUIRED');
    const artifact: ApplicationRuntimeArtifact = { nodeId: 'gateway.receiver', name: 'receiver', role: 'reactive', source, digest: hash(text),
      container: { ...container, sourceDigest }, executionNodeIds: ['gateway.receiver'], databaseConsumerNodeIds: ['query.read'], readiness: { path: '/ready', port: 8080 },
      frameworkCredentials: [{ kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' }] };
    return { directory, artifact };
  };
  const before = await emit('before', 'export const value="before";'), changed = await emit('changed', 'export const value="after";');
  const publisher = await createPrivateArtifactOutputPublisher(join(root, 'publisher'));
  const inventory = await observeLocalRuntimeStagedArtifactFiles(root, changed.directory, bounds);
  const outputs = await Promise.all(inventory.files.map(async file => ({ path: join(changed.directory, file.path), mode: file.mode, contents: await readFile(join(changed.directory, file.path)) })));
  const placement = await publisher.publish(changed.directory, changed.artifact.source, outputs), pin = await publisher.pin(placement);
  const files = await observeLocalRuntimeStagedArtifactFiles(root, placement.directory, bounds);
  const publication = Object.freeze({ nodeId: before.artifact.nodeId, placement, files });
  return { root, before, changed, publication, pin,
    derive: () => deriveLocalDevQueryArtifactMetadata(graphName, before.artifact, publication),
    close: async () => { pin.release(); await publisher.close(); await rm(root, { recursive: true, force: true }); } };
}
it.each([false, true])('matches the actual changed cold emitter with excluded debug map=%s without modifying any bytes', async map => {
  const f = await fixture({ map });
  try {
    const before = await observeLocalRuntimeStagedArtifactFiles(f.root, f.publication.placement.directory, bounds), result = await f.derive();
    const expected = f.changed.artifact.container;
    expect(result).toEqual({ ...f.before.artifact, source: f.publication.placement.entrypoint, digest: f.changed.artifact.digest,
      container: { ...expected, contextPath: f.publication.placement.directory, dockerfilePath: join(f.publication.placement.directory, 'Dockerfile') } });
    expect(result.container?.image).not.toBe(f.before.artifact.container?.image); expect(result.source).not.toBe(f.before.artifact.source);
    expect(result.frameworkCredentials).toBe(f.before.artifact.frameworkCredentials);
    expect(result.container?.executionFiles?.files.map(row => row.kind).sort()).toEqual(['dockerfile', 'dockerignore', 'entrypoint']);
    expect(await observeLocalRuntimeStagedArtifactFiles(f.root, f.publication.placement.directory, bounds)).toEqual(before);
    await f.pin.assertCurrent(); expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.container)).toBe(true);
  } finally { await f.close(); }
});
it.each(['imageName', 'image', 'tag', 'sourceDigest', 'baseImage'] as const)('refuses stale or substituted baseline %s', async field => {
  const f = await fixture();
  try {
    const container = f.before.artifact.container; if (!container) throw Error('NEUTRAL_CONTAINER_REQUIRED');
    const bad = { ...container, [field]: field === 'baseImage' ? `node:22-alpine@sha256:${'b'.repeat(64)}` : field === 'sourceDigest' ? hash('foreign') : 'foreign' };
    await expect(deriveLocalDevQueryArtifactMetadata(graphName, { ...f.before.artifact, container: bad }, f.publication)).rejects.toThrow('check=container');
  } finally { await f.close(); }
});
it.each(['source', 'entrypoint', 'command', 'dockerfile'] as const)('refuses an unsupported %s layout', async field => {
  const f = await fixture();
  try {
    const container = f.before.artifact.container; if (!container) throw Error('NEUTRAL_CONTAINER_REQUIRED');
    const artifact = field === 'source' ? { ...f.before.artifact, source: join(f.root, 'foreign.mjs') } : { ...f.before.artifact, container: {
      ...container, ...(field === 'entrypoint' ? { entrypoint: '/other/runtime.mjs' } : field === 'command' ? { command: ['bun', container.entrypoint] } : { dockerfilePath: join(f.root, 'Dockerfile') }),
    } };
    await expect(deriveLocalDevQueryArtifactMetadata(graphName, artifact, f.publication)).rejects.toThrow('check=layout');
  } finally { await f.close(); }
});
it.each([{ name: 'missing', record: false }, { name: 'included-map', map: true, includeMap: true }, { name: 'payload', packed: true }])('refuses $name contracts instead of inventing a supported footprint', async options => {
  const f = await fixture(options);
  try { await expect(f.derive()).rejects.toThrow('check=contract'); }
  finally { await f.close(); }
});
it.each(['entry', 'dockerfile', 'ignore', 'mode', 'symlink'] as const)('refuses actual changed-publication %s drift with a value-free diagnostic', async change => {
  const f = await fixture();
  try {
    const directory = f.publication.placement.directory;
    if (change === 'entry') await writeFile(f.publication.placement.entrypoint, 'changed', { mode: 0o600 });
    else if (change === 'dockerfile') await writeFile(join(directory, 'Dockerfile'), 'FROM unselected\n');
    else if (change === 'ignore') await writeFile(join(directory, '.dockerignore'), '!**\n');
    else if (change === 'mode') await chmod(f.publication.placement.entrypoint, 0o620);
    else { await rm(f.publication.placement.entrypoint); await symlink(f.before.artifact.source, f.publication.placement.entrypoint); }
    const error = await f.derive().then(() => undefined, cause => cause);
    expect(String(error)).toMatch(/LOCAL_DEV_QUERY_METADATA_CHECKPOINT_REQUIRED check=(publication|container|bytes)/u);
    expect(String(error)).not.toContain(f.root); expect(error).not.toHaveProperty('cause');
  } finally { await f.close(); }
});
it('does not trust a stale publication data table even when the actual entry is valid', async () => {
  const f = await fixture();
  try {
    const publication = { ...f.publication, files: { ...f.publication.files, files: f.publication.files.files.map(row => row.path === 'runtime.mjs' ? { ...row, digest: hash('foreign') } : row) } };
    await expect(deriveLocalDevQueryArtifactMetadata(graphName, f.before.artifact, publication)).rejects.toThrow('check=publication');
  } finally { await f.close(); }
});
it('rechecks the actual baseline execution files before deriving metadata', async () => {
  const f = await fixture();
  try { await writeFile(f.before.artifact.source, 'changed'); await expect(f.derive()).rejects.toThrow('check=bytes'); }
  finally { await f.close(); }
});
it('rejects a changed Dockerfile even when its independently observed table matches those bytes', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.publication.placement.directory, 'Dockerfile'), 'FROM unselected\n');
    const files = await observeLocalRuntimeStagedArtifactFiles(f.root, f.publication.placement.directory, bounds);
    await expect(deriveLocalDevQueryArtifactMetadata(graphName, f.before.artifact, { ...f.publication, files })).rejects.toThrow('check=container');
  } finally { await f.close(); }
});
it.each(['node', 'entrypoint'] as const)('refuses a publication retargeted to another %s', async change => {
  const f = await fixture();
  try {
    const publication = change === 'node' ? { ...f.publication, nodeId: 'gateway.foreign' }
      : { ...f.publication, placement: { ...f.publication.placement, entrypoint: join(f.publication.placement.directory, 'foreign.mjs') } };
    await expect(deriveLocalDevQueryArtifactMetadata(graphName, f.before.artifact, publication)).rejects.toThrow('check=publication');
  } finally { await f.close(); }
});

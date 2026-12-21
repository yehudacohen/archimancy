// Private files and the maintained emitter only; no generated code or child runs.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';

const rows = [
  { kind: 'ordinary', source: 'export const ready=true;', payload: false, map: false, sql: false },
  { kind: 'source-map', source: 'export const ready=true;', payload: false, map: true, sql: false },
  { kind: 'retained', source: 'export const ready=true;', payload: true, map: true, sql: false },
  { kind: 'migration', source: 'export const ready=true;', payload: false, map: false, sql: true },
];
// Updated for ARG ARCHIMANCY_BASE_IMAGE / FROM ${ARCHIMANCY_BASE_IMAGE} and canonical gzip OS byte (0x03).
const expected: Readonly<Record<string, string>> = {
  "ordinary": "archimancy/neutral-app-query-gateway-receiver:sha-301b34e2ab2118a45c8cb3cae16c5cf580aa1009abe57476955c8f3534f5d7f1",
  "source-map": "archimancy/neutral-app-query-gateway-receiver:sha-8952a4de5cbde3ec56ceeeb2db6c94d11792a503861b73e745ba358c33afe9b2",
  "retained": "archimancy/neutral-app-query-gateway-receiver:sha-0f441d962f13f22828d0194fa1ef88218cfafaafc1f0e8ebdee84e3fde2ef182",
  "migration": "archimancy/neutral-app-migration-receiver:sha-167d72cf7247228fe19077dd57e47d2a385897046d2efbcc077f6840ba77f55e"
};
it.each(rows)('preserves the pre-refactor $kind OCI identity', async row => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-build-identity-')));
  try {
    const dir = join(root, 'context'); await mkdir(dir, { mode: 0o700 });
    const sourcePath = join(dir, 'runtime.mjs'), sourceMapPath = join(dir, 'runtime.mjs.map'), sqlSourcePath = join(dir, 'schema.sql');
    await writeFile(sourcePath, row.source, { mode: 0o600 });
    if (row.map) await writeFile(sourceMapPath, '{"version":3,"mappings":""}', { mode: 0o600 });
    if (row.sql) await writeFile(sqlSourcePath, 'SELECT 1;', { mode: 0o600 });
    const artifact = await emitGeneratedApplicationContainer({ graphName: 'Neutral App', workloadName: 'Receiver', role: row.sql ? 'migration' : 'queryGateway',
      artifactDir: dir, sourcePath, sourceDigest: `sha256:${createHash('sha256').update(row.source).digest('hex')}`,
      ...(row.map ? { sourceMapPath, includeSourceMap: true } : {}), packRetainedRuntime: row.payload,
      entrypoint: '/app/runtime.mjs', baseImage: `${row.sql ? 'postgres:17' : 'node:22'}-alpine@sha256:${'a'.repeat(64)}`,
      ...(row.sql ? { migrationRuntime: { nodeImage: `node:22-alpine@sha256:${'b'.repeat(64)}`, sqlSourcePath, sqlDigest: `sha256:${createHash('sha256').update('SELECT 1;').digest('hex')}` } } : {}) });
    expect(Object.keys(artifact).slice(0, 9)).toEqual(['image', 'imageName', 'tag', 'baseImage', 'contextPath', 'dockerfilePath', 'entrypoint', 'command', 'sourceDigest']);
    expect(artifact.image).toBe(expected[row.kind]);
    expect(artifact.sourceDigest).toBe(`sha256:${artifact.tag.slice(4)}`);
  } finally { await rm(root, { recursive: true, force: true }); }
});

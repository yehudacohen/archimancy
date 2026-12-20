// typecast-file-boundary: compiler fixtures inspect erased generated-resource metadata after asserting resource kinds.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';

describe('generated application OCI artifacts', () => {
  it('retains payload metadata without inventing source-map members when none was emitted', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-retained-no-map-'));
    try {
      const sourcePath = join(artifactDir, 'runtime.mjs');
      const source = 'console.log("owned-no-map");\n';
      await writeFile(sourcePath, source);
      const sourceDigest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
      const artifact = await emitGeneratedApplicationContainer({
        graphName: 'no-map', workloadName: 'worker', role: 'workflow', artifactDir,
        sourcePath, sourceDigest, packRetainedRuntime: true, entrypoint: '/app/runtime.mjs',
        baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`,
      });
      expect(artifact.retainedPayload).toEqual({
        sourcePath: 'runtime.mjs.gz', originalBytes: Buffer.byteLength(source), originalDigest: sourceDigest,
      });
      expect(await readFile(artifact.dockerfilePath, 'utf8')).not.toContain('.map');
      expect(execFileSync(process.execPath, [sourcePath], { encoding: 'utf8' }).trim()).toBe('owned-no-map');
    } finally { await rm(artifactDir, { recursive: true, force: true }); }
  });

  it('uses the validated source-map input name instead of rereading caller options', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-map-capture-'));
    try {
      const sourcePath = join(artifactDir, 'runtime.mjs');
      const mapPath = `${sourcePath}.map`;
      await writeFile(sourcePath, 'console.log("ready");\n//# sourceMappingURL=runtime.mjs.map\n');
      await writeFile(mapPath, '{"version":3,"sources":["runtime.ts"],"mappings":""}\n');
      let reads = 0;
      const options: Parameters<typeof emitGeneratedApplicationContainer>[0] = {
        graphName: 'map-capture', workloadName: 'worker', role: 'processor', artifactDir,
        sourcePath, includeSourceMap: true, entrypoint: '/app/runtime.mjs',
        baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`,
        sourceDigest: `sha256:${'a'.repeat(64)}`,
        get sourceMapPath() {
          reads += 1;
          return reads <= 2 ? mapPath : join(artifactDir, 'substituted.mjs.map');
        },
      };
      const artifact = await emitGeneratedApplicationContainer(options);
      const dockerfile = await readFile(artifact.dockerfilePath, 'utf8');
      expect(dockerfile).toContain('runtime.mjs.map');
      expect(dockerfile).not.toContain('substituted.mjs.map');
      expect(reads).toBe(2);
    } finally { await rm(artifactDir, { recursive: true, force: true }); }
  });

  it('covers the migration Node/psql closure with pinned images, owned SQL and actual executable bytes', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-migration-dual-runtime-'));
    try {
      const sourcePath = join(artifactDir, 'participant.mjs');
      const sqlSourcePath = join(artifactDir, 'preparation.sql');
      await writeFile(sourcePath, 'export const participant = true;\n');
      const sql = 'SELECT 1;\n';
      await writeFile(sqlSourcePath, sql);
      const sqlDigest = `sha256:${createHash('sha256').update(sql).digest('hex')}`;
      const options = { graphName: 'records', workloadName: 'recovery', role: 'migration', artifactDir,
        sourcePath, entrypoint: '/migrations/participant.mjs', destinationDirectory: '/migrations',
        baseImage: `postgres:17-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
        migrationRuntime: { nodeImage: `node:22-alpine@sha256:${'2'.repeat(64)}`, sqlSourcePath, sqlDigest } };
      const first = await emitGeneratedApplicationContainer(options);
      expect(await emitGeneratedApplicationContainer(options)).toEqual(first);
      expect(first.migrationRuntime).toEqual({ nodeImage: options.migrationRuntime.nodeImage, sqlFile: 'preparation.sql', sqlDigest });
      const dockerfile = await readFile(first.dockerfilePath, 'utf8');
      expect(dockerfile).toContain(`FROM --platform=$TARGETPLATFORM ${options.migrationRuntime.nodeImage} AS node-runtime`);
      expect(dockerfile).toContain(`FROM --platform=$TARGETPLATFORM ${options.baseImage}`);
      expect(dockerfile).toContain('COPY --from=node-runtime /usr/local/bin/node /usr/local/bin/node');
      expect(dockerfile).toContain('RUN node --version && psql --version');
      expect(dockerfile).toContain('COPY --chown=1000:1000 preparation.sql /migrations/preparation.sql');
      expect(dockerfile).not.toMatch(/apk add|npm install|bun install/u);
      expect(await readFile(join(first.contextPath, '.dockerignore'), 'utf8')).toContain('!preparation.sql');
      await writeFile(sourcePath, 'export const participant = false;\n');
      const changedCode = await emitGeneratedApplicationContainer(options);
      expect(changedCode.tag).not.toBe(first.tag);
      const changedNode = await emitGeneratedApplicationContainer({ ...options,
        migrationRuntime: { ...options.migrationRuntime, nodeImage: `node:22-alpine@sha256:${'3'.repeat(64)}` } });
      expect(changedNode.tag).not.toBe(changedCode.tag);
      const changedPostgres = await emitGeneratedApplicationContainer({ ...options, baseImage: `postgres:17-alpine@sha256:${'4'.repeat(64)}` });
      expect(changedPostgres.tag).not.toBe(changedCode.tag);
      await writeFile(sqlSourcePath, 'SELECT 2;\n');
      await expect(emitGeneratedApplicationContainer(options)).rejects.toThrow('SQL digest');
      const changedSql = await emitGeneratedApplicationContainer({ ...options,
        migrationRuntime: { ...options.migrationRuntime, sqlDigest: `sha256:${createHash('sha256').update('SELECT 2;\n').digest('hex')}` } });
      expect(changedSql.tag).not.toBe(changedCode.tag);
    } finally { await rm(artifactDir, { recursive: true, force: true }); }
  });

  it('refuses mutable/incompatible migration image inputs and SQL alias escapes without a bootstrap', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-migration-closure-denial-'));
    const externalDir = await mkdtemp(join(tmpdir(), 'archimancy-migration-closure-external-'));
    try {
      const sourcePath = join(artifactDir, 'participant.mjs');
      const sqlSourcePath = join(externalDir, 'preparation.sql');
      await writeFile(sourcePath, 'export const participant = true;\n');
      await writeFile(sqlSourcePath, 'SELECT 1;\n');
      const options = { graphName: 'records', workloadName: 'recovery', role: 'migration', artifactDir,
        sourcePath, entrypoint: '/migrations/participant.mjs', baseImage: `postgres:17-alpine@sha256:${'1'.repeat(64)}`,
        sourceDigest: `sha256:${'a'.repeat(64)}`, migrationRuntime: { nodeImage: `node:22-alpine@sha256:${'2'.repeat(64)}`,
          sqlSourcePath, sqlDigest: `sha256:${createHash('sha256').update('SELECT 1;\n').digest('hex')}` } };
      for (const nodeImage of ['node:22-alpine', `node:22-bookworm@sha256:${'2'.repeat(64)}`]) {
        await expect(emitGeneratedApplicationContainer({ ...options, migrationRuntime: { ...options.migrationRuntime, nodeImage } }))
          .rejects.toThrow('pinned Node22/Postgres17 Alpine');
      }
      await expect(emitGeneratedApplicationContainer({ ...options, role: 'queryGateway' })).rejects.toThrow('pinned Node22/Postgres17 Alpine');
      const escaped = join(artifactDir, 'linked.sql');
      await symlink(sqlSourcePath, escaped);
      await expect(emitGeneratedApplicationContainer({ ...options, migrationRuntime: { ...options.migrationRuntime, sqlSourcePath: escaped } }))
        .rejects.toThrow('symlink escapes');
      const container = await emitGeneratedApplicationContainer(options);
      expect(container.contextPath).toBe(join(artifactDir, 'container'));
      expect(await readFile(join(container.contextPath, 'preparation.sql'), 'utf8')).toBe('SELECT 1;\n');
      expect(await readFile(join(container.contextPath, 'participant.mjs'), 'utf8')).toBe('export const participant = true;\n');
    } finally { await rm(artifactDir, { recursive: true, force: true }); await rm(externalDir, { recursive: true, force: true }); }
  });

  it('keeps a lossless retained runtime, map and independent offline cold-start inside its OCI closure', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-retained-oci-'));
    try {
      const sourcePath = join(artifactDir, 'runtime.mjs');
      const sourceMapPath = `${sourcePath}.map`;
      const source = `import { createRequire } from 'node:module';\nconsole.log(createRequire(import.meta.url)('node:path').basename(import.meta.url));\n/*${'operation-role '.repeat(10_000)}*/\n`;
      await writeFile(sourcePath, source);
      await writeFile(sourceMapPath, '{"version":3,"sources":["runtime.generated.ts"],"mappings":""}\n');
      const artifact = await emitGeneratedApplicationContainer({
        graphName: 'neutral', workloadName: 'one', role: 'workflow', artifactDir, sourcePath, sourceMapPath,
        entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`,
        sourceDigest: `sha256:${createHash('sha256').update(source).digest('hex')}`, packRetainedRuntime: true,
      });
      expect(artifact.retainedPayload).toMatchObject({ sourcePath: 'runtime.mjs.gz', sourceMapPath: 'runtime.mjs.map.gz', originalBytes: Buffer.byteLength(source), originalDigest: `sha256:${createHash('sha256').update(source).digest('hex')}` });
      expect(execFileSync(process.execPath, [sourcePath], { encoding: 'utf8' }).trim()).toBe('runtime.mjs.unpacked');
      const dockerfile = await readFile(artifact.dockerfilePath, 'utf8');
      expect(dockerfile).toContain('COPY --chown=1000:1000 runtime.mjs.gz /app/runtime.mjs.gz');
      expect(dockerfile).toContain('COPY --chown=1000:1000 runtime.mjs.map.gz /app/runtime.mjs.map.gz');
      expect(await readFile(join(artifactDir, '.dockerignore'), 'utf8')).toContain('!runtime.mjs.gz');
      expect((await readFile(sourcePath)).byteLength + (await readFile(`${sourcePath}.gz`)).byteLength)
        .toBeLessThan(Buffer.byteLength(source) / 2);
    } finally { await rm(artifactDir, { recursive: true, force: true }); }
  });

  it('emits deterministic container() inputs without a Kubernetes source payload', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-'));
    const sourcePath = join(artifactDir, 'runtime.mjs');
    const sourceMapPath = `${sourcePath}.map`;
    await writeFile(sourcePath, 'console.log("ready");\n//# sourceMappingURL=runtime.mjs.map\n');
    await writeFile(sourceMapPath, '{"version":3,"sources":["runtime.ts"],"mappings":""}\n');

    const first = await emitGeneratedApplicationContainer({
      graphName: 'Flagship App', workloadName: 'Public Gateway', role: 'queryGateway', artifactDir,
      sourcePath, sourceMapPath, entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    const repeated = await emitGeneratedApplicationContainer({
      graphName: 'Flagship App', workloadName: 'Public Gateway', role: 'queryGateway', artifactDir,
      sourcePath, sourceMapPath, entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });

    expect(first).toEqual(repeated);
    expect(first).toMatchObject({
      imageName: 'archimancy/flagship-app-query-gateway-public-gateway',
      image: expect.stringMatching(/^archimancy\/flagship-app-query-gateway-public-gateway:sha-[0-9a-f]{64}$/),
      tag: expect.stringMatching(/^sha-[0-9a-f]{64}$/),
      entrypoint: '/app/runtime.mjs',
      contextPath: artifactDir,
    });
    await expect(readFile(join(artifactDir, 'container', 'runtime.mjs'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(join(first.contextPath, 'runtime.mjs'), 'utf8')).resolves.toContain('console.log("ready")');
    const dockerfile = await readFile(first.dockerfilePath, 'utf8');
    expect(dockerfile).toContain(`ARG ARCHIMANCY_BASE_IMAGE=node:22-alpine@sha256:${'1'.repeat(64)}`);
    expect(dockerfile).toContain('COPY --chown=1000:1000 runtime.mjs /app/runtime.mjs');
    expect(dockerfile).not.toContain('runtime.mjs.map');
    expect(dockerfile).toContain('CMD ["node","/app/runtime.mjs"]');
  });

  it('can explicitly include provenance-bearing source maps in the image and content tag', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-provenance-'));
    const sourcePath = join(artifactDir, 'worker.mjs');
    const sourceMapPath = `${sourcePath}.map`;
    await writeFile(sourcePath, 'export const ready = true;\n');
    await writeFile(sourceMapPath, '{"version":3,"mappings":"first"}\n');
    const options = { graphName: 'app', workloadName: 'worker', role: 'processor', artifactDir, sourcePath, sourceMapPath, includeSourceMap: true, entrypoint: '/app/worker.mjs', sourceDigest: `sha256:${'b'.repeat(64)}` } as const;
    const first = await emitGeneratedApplicationContainer({ ...options, baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}` });
    await writeFile(sourceMapPath, '{"version":3,"mappings":"second"}\n');
    const changedMap = await emitGeneratedApplicationContainer({ ...options, baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}` });
    const changedBase = await emitGeneratedApplicationContainer({ ...options, baseImage: `node:22-alpine@sha256:${'2'.repeat(64)}` });

    expect(changedMap.tag).not.toBe(first.tag);
    expect(changedBase.tag).not.toBe(changedMap.tag);
    expect(await readFile(first.dockerfilePath, 'utf8')).toContain('COPY --chown=1000:1000 worker.mjs.map /app/worker.mjs.map');

    const withoutMap = await emitGeneratedApplicationContainer({ ...options, includeSourceMap: false, baseImage: `node:22-alpine@sha256:${'2'.repeat(64)}` });
    expect(await readFile(withoutMap.dockerfilePath, 'utf8')).not.toContain('worker.mjs.map');
    await expect(readFile(join(withoutMap.contextPath, 'worker.mjs.map'), 'utf8')).resolves.toContain('second');
  });

  it('retains an isolated context when the source is outside the artifact directory', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-external-source-'));
    const sourceDir = await mkdtemp(join(tmpdir(), 'archimancy-container-external-input-'));
    const sourcePath = join(sourceDir, 'migration.sql');
    const sourceMapPath = `${sourcePath}.map`;
    await writeFile(sourcePath, 'select 1;\n');
    await writeFile(sourceMapPath, '{"version":3,"mappings":""}\n');
    await mkdir(join(artifactDir, 'container'));
    await writeFile(join(artifactDir, 'container', 'stale.txt'), 'stale');

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'migration', role: 'migration', artifactDir,
      sourcePath, sourceMapPath, includeSourceMap: true, destinationFileName: 'migration.sql',
      entrypoint: '/migrations/migration.sql', destinationDirectory: '/migrations',
      baseImage: `postgres:17-alpine@sha256:${'3'.repeat(64)}`, sourceDigest: `sha256:${'c'.repeat(64)}`,
    });

    expect(artifact.contextPath).toBe(join(artifactDir, 'container'));
    await expect(readFile(join(artifact.contextPath, 'migration.sql'), 'utf8')).resolves.toBe('select 1;\n');
    await expect(readFile(join(artifact.contextPath, 'stale.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(readFile(artifact.dockerfilePath, 'utf8')).resolves.toContain('COPY --chown=1000:1000 migration.sql /migrations/migration.sql');
  });

  it('fails closed before writing a context when a generated base image is mutable', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-mutable-base-'));
    const sourcePath = join(artifactDir, 'runtime.mjs');
    await writeFile(sourcePath, 'console.log("ready");\n');
    await expect(emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir,
      sourcePath, entrypoint: '/app/runtime.mjs', baseImage: 'node:22-alpine', sourceDigest: `sha256:${'a'.repeat(64)}`,
    })).rejects.toThrow(/must be pinned by a full sha256 digest/);
  });

  it('rejects source symlinks that escape the artifact directory', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-symlink-source-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'archimancy-container-symlink-outside-'));
    const outside = join(outsideDir, 'runtime.mjs');
    await writeFile(outside, 'console.log("outside");\n');
    const sourcePath = join(artifactDir, 'runtime.mjs');
    await symlink(outside, sourcePath);

    await expect(emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    })).rejects.toThrow(/source symlink escapes/);
  });

  it('rejects a selected source map symlink that escapes the artifact directory', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-symlink-map-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'archimancy-container-symlink-map-outside-'));
    const sourcePath = join(artifactDir, 'runtime.mjs');
    const sourceMapPath = join(artifactDir, 'runtime.mjs.map');
    await writeFile(sourcePath, 'console.log("inside");\n');
    const outsideMap = join(outsideDir, 'runtime.mjs.map');
    await writeFile(outsideMap, '{"version":3}\n');
    await symlink(outsideMap, sourceMapPath);

    await expect(emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath, sourceMapPath,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    })).rejects.toThrow(/source map symlink escapes/);
  });

  it('permits source and map symlinks whose canonical targets remain inside the artifact directory', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-symlink-inside-'));
    const sourceTarget = join(artifactDir, 'generated-runtime.mjs');
    const mapTarget = join(artifactDir, 'generated-runtime.mjs.map');
    const sourcePath = join(artifactDir, 'runtime.mjs');
    const sourceMapPath = join(artifactDir, 'runtime.mjs.map');
    await writeFile(sourceTarget, 'console.log("inside");\n');
    await writeFile(mapTarget, '{"version":3}\n');
    await symlink(sourceTarget, sourcePath);
    await symlink(mapTarget, sourceMapPath);

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath, sourceMapPath, includeSourceMap: true,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(join(artifactDir, 'container'));
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs'), 'utf8')).resolves.toContain('inside');
    await expect(readFile(artifact.dockerfilePath, 'utf8')).resolves.toContain('runtime.mjs.map');
  });

  it('keeps a regular sibling-prefix source in its private context', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'archimancy-container-sibling-parent-'));
    const artifactDir = join(parent, 'artifact');
    const siblingDir = join(parent, 'artifact-sibling');
    await mkdir(artifactDir);
    await mkdir(siblingDir);
    const sourcePath = join(siblingDir, 'migration.sql');
    await writeFile(sourcePath, 'select 1;\n');

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'migration', role: 'migration', artifactDir, sourcePath,
      destinationFileName: 'migration.sql', entrypoint: '/migrations/migration.sql', destinationDirectory: '/migrations',
      baseImage: `postgres:17-alpine@sha256:${'3'.repeat(64)}`, sourceDigest: `sha256:${'c'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(join(artifactDir, 'container'));
    await expect(readFile(join(artifact.contextPath, 'migration.sql'), 'utf8')).resolves.toBe('select 1;\n');
  });

  it('does not classify macOS /tmp aliasing as a source symlink', async () => {
    const artifactDir = await mkdtemp(join('/tmp', 'archimancy-container-tmp-alias-'));
    const sourcePath = join(artifactDir, 'runtime.mjs');
    await writeFile(sourcePath, 'console.log("tmp alias");\n');

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(artifactDir);
  });

  it('rejects a source path through an outside directory symlink', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-dir-symlink-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'archimancy-container-dir-outside-'));
    await writeFile(join(outsideDir, 'runtime.mjs'), 'outside directory;\n');
    const linkedDir = join(artifactDir, 'generated');
    await symlink(outsideDir, linkedDir);

    await expect(emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath: join(linkedDir, 'runtime.mjs'),
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    })).rejects.toThrow(/source symlink escapes/);
  });

  it('fails closed for dangling and replaced source links', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-dangling-'));
    const sourcePath = join(artifactDir, 'runtime.mjs');
    await symlink(join(artifactDir, 'missing.mjs'), sourcePath);
    await expect(emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    })).rejects.toThrow(/must resolve to an existing file/);

    const outsideDir = await mkdtemp(join(tmpdir(), 'archimancy-container-replaced-'));
    const replacedPath = join(artifactDir, 'replaced.mjs');
    const outsidePath = join(outsideDir, 'replaced.mjs');
    await writeFile(outsidePath, 'outside after replacement;\n');
    await writeFile(replacedPath, 'before replacement;\n');
    await rm(replacedPath);
    await symlink(outsidePath, replacedPath);
    await expect(emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath: replacedPath,
      entrypoint: '/app/replaced.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    })).rejects.toThrow(/source symlink escapes/);
  });

  it('materializes a source path through an in-root directory symlink', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-dir-symlink-inside-'));
    const targetDir = join(artifactDir, 'targets');
    await mkdir(targetDir);
    await writeFile(join(targetDir, 'runtime.mjs'), 'inside directory;\n');
    const linkedDir = join(artifactDir, 'generated');
    await symlink(targetDir, linkedDir);

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath: join(linkedDir, 'runtime.mjs'),
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(join(artifactDir, 'container'));
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs'), 'utf8')).resolves.toContain('inside directory');
  });

  it('anchors private context outside a symlinked artifact root', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'archimancy-container-root-link-'));
    const artifactTarget = join(parent, 'artifact-target');
    const artifactDir = join(parent, 'artifact');
    await mkdir(artifactTarget);
    await symlink(artifactTarget, artifactDir);
    const sourcePath = join(artifactDir, 'runtime.mjs');
    await writeFile(sourcePath, 'console.log("root link");\n');

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(join(await realpath(artifactTarget), 'container'));
    await rm(artifactDir);
    await symlink(join(parent, 'replacement'), artifactDir);
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs'), 'utf8')).resolves.toContain('root link');
  });

  it('uses a private context when an inside source selects an external map', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-external-map-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'archimancy-container-external-map-source-'));
    const sourcePath = join(artifactDir, 'runtime.mjs');
    const sourceMapPath = join(outsideDir, 'runtime.mjs.map');
    await writeFile(sourcePath, 'console.log("inside source");\n');
    await writeFile(sourceMapPath, '{"version":3,"mappings":"external"}\n');

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath, sourceMapPath, includeSourceMap: true,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(join(artifactDir, 'container'));
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs'), 'utf8')).resolves.toContain('inside source');
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs.map'), 'utf8')).resolves.toContain('external');
    await expect(readFile(artifact.dockerfilePath, 'utf8')).resolves.toContain('COPY --chown=1000:1000 runtime.mjs.map /app/runtime.mjs.map');
  });

  it('copies an inside map when the source is external', async () => {
    const artifactDir = await mkdtemp(join(tmpdir(), 'archimancy-container-external-source-map-inside-'));
    const outsideDir = await mkdtemp(join(tmpdir(), 'archimancy-container-external-source-map-outside-'));
    const sourcePath = join(outsideDir, 'runtime.mjs');
    const sourceMapPath = join(artifactDir, 'runtime.mjs.map');
    await writeFile(sourcePath, 'console.log("external source");\n');
    await writeFile(sourceMapPath, '{"version":3,"mappings":"inside"}\n');

    const artifact = await emitGeneratedApplicationContainer({
      graphName: 'app', workloadName: 'gateway', role: 'queryGateway', artifactDir, sourcePath, sourceMapPath, includeSourceMap: true,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'1'.repeat(64)}`, sourceDigest: `sha256:${'a'.repeat(64)}`,
    });
    expect(artifact.contextPath).toBe(join(artifactDir, 'container'));
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs'), 'utf8')).resolves.toContain('external source');
    await expect(readFile(join(artifact.contextPath, 'runtime.mjs.map'), 'utf8')).resolves.toContain('inside');
  });
});

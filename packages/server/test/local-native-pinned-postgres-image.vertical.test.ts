import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { openApiLocalNativeOperationController } from '@archimancy/server/local-native-operation-api';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';

it.each([false, true])('diagnoses shorthand or admits the explicit official repository through the public controller; explicit=%s', async explicit => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-native-official-image-')));
  const sourceRoot = await mkdtemp(resolve('packages/e2e/test/fixtures/.native-official-image-'));
  let controller: Awaited<ReturnType<typeof openApiLocalNativeOperationController>> | undefined;
  let inspector: Awaited<ReturnType<typeof openLocalNativeAtomicOperationStore>> | undefined;
  try {
    const original = await readFile(resolve('packages/server/test/fixtures/local-native-api-issuer-app.ts'), 'utf8');
    if (!original.includes('registry.example/postgres@sha256:')) throw new Error('Existing public image fixture seam changed');
    const entrypoint = join(sourceRoot, 'application.ts');
    await writeFile(entrypoint, original.replace('registry.example/postgres@sha256:', explicit ? 'docker.io/library/postgres@sha256:' : 'postgres@sha256:'), { flag: 'wx', mode: 0o600 });
    const stateRoot = join(root, 'authority');
    const input: Parameters<typeof openApiLocalNativeOperationController>[0] = { operationId: 'development', application: 'trusted-native-api', entrypoint, compositionName: 'composition',
      profile: 'local', stateRoot, privateArtifactRoot: join(root, 'artifacts'), releasedSnapshotRoot: join(root, 'released'),
      configurationEnvironment: { C1791_CONTEXT: 'neutral-daemon' }, environment: 'fresh',
      genericSupervisorRecordPaths: [join(root, 'legacy.json')], apiOwner: 'neutral-official-image-api' };
    controller = await openApiLocalNativeOperationController(input);
    if (explicit) {
      expect(await controller.admit()).toMatchObject({ revision: 1, phase: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' });
    } else {
      await expect(controller.admit()).rejects.toThrow('check=postgres-image-reference; member=');
      await expect(controller.admit()).rejects.toThrow('official=docker.io/library/<name>@sha256');
    }
    inspector = await openLocalNativeAtomicOperationStore(stateRoot, { application: input.application,
      operationId: input.operationId, apiOwner: 'neutral-official-image-inspector' });
    const record = await inspector.read(input.operationId);
    if (!explicit) { expect(record).toBeUndefined(); return; }
    const image = `docker.io/library/postgres@sha256:${'a'.repeat(64)}`;
    if (!record?.selection.members.length) throw new Error('Missing real issuer-selected native members');
    expect(record.selection.members.every(member => member.physical.image === image)).toBe(true);
    expect(record.epoch).toBeUndefined();
    expect(record.pending).toBeUndefined();
    expect(record.execution).toBeUndefined();
    expect(record.applicationExecution).toBeUndefined();
    // No startApplication/executeFresh, Docker or SQL call is issued.
  } finally {
    await controller?.close(); inspector?.close();
    await rm(root, { recursive: true, force: true });
    await rm(sourceRoot, { recursive: true, force: true });
  }
}, 90_000);

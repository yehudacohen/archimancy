import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { expect, it } from 'vitest';
import { localRuntimeManifestSnapshotValue, readLocalRuntimeArtifactManifestSnapshot } from '../src/pipeline/local-runtime-manifest-snapshot.js';
import { readLocalApplicationHostArtifact, readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';

const digest = (text: string) => 'sha256:' + createHash('sha256').update(text).digest('hex');

it('uses one immutable verified manifest for every inventory even after the named file is replaced', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-manifest-'))), path = join(root, 'manifest.json');
  const initial = JSON.stringify({ apiVersion: 'archimancy.com/v1alpha1', kind: 'TypeKroCompositionBundle', spec: { runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol, migrations: [], processors: [] } });
  try {
    await writeFile(path, initial);
    const snapshot = await readLocalRuntimeArtifactManifestSnapshot(path, path, digest(initial));
    const manifest = localRuntimeManifestSnapshotValue(snapshot, path);
    expect(Object.isFrozen(manifest)).toBe(true);
    await writeFile(path, '{"apiVersion":"foreign","kind":"InvalidBundle"}');
    expect(await readLocalRuntimeArtifacts(path, root, 'local', snapshot)).toEqual([]);
    expect(await readLocalApplicationHostArtifact(path, root, snapshot)).toBeUndefined();
    expect(localRuntimeManifestSnapshotValue(snapshot, path)).toBe(manifest);
    await expect(readLocalRuntimeArtifacts(path, root, 'local')).rejects.toThrow('unsupported schema');
    await expect(readLocalRuntimeArtifactManifestSnapshot(path, path, snapshot.digest)).rejects.toThrow('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects copied receipts, other paths, wrong bytes and symlinks without granting an inventory snapshot', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-runtime-manifest-refuse-'))), path = join(root, 'manifest.json'), link = join(root, 'link.json');
  const text = '{"spec":{}}';
  try {
    await writeFile(path, text); await symlink(path, link);
    const snapshot = await readLocalRuntimeArtifactManifestSnapshot(path, path, digest(text));
    expect(() => localRuntimeManifestSnapshotValue({ ...snapshot }, path)).toThrow('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    expect(() => localRuntimeManifestSnapshotValue(snapshot, link)).toThrow('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    await expect(readLocalRuntimeArtifactManifestSnapshot(path, link, digest(text))).rejects.toThrow('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    await expect(readLocalRuntimeArtifactManifestSnapshot(link, link, digest(text))).rejects.toThrow('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    await expect(readLocalRuntimeArtifactManifestSnapshot(path, path, 'sha256:' + 'f'.repeat(64))).rejects.toThrow('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    expect(await readFile(path, 'utf8')).toBe(text);
  } finally { await rm(root, { recursive: true, force: true }); }
});

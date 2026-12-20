import { chmod, lstat, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { captureApiLocalNativeProtectedCredentialSource, openApiLocalNativeOperationController } from '../src/local-native-operation-api.js';
import { snapshotApiLocalNativeProtectedCredentialSources } from '../src/local-native-compiler-issuer.js';

it('rejects cloned, duplicate and accessor source inputs before controller storage writes', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-api-source-origin-')));
  try {
    await chmod(root, 0o700); const path = join(root, 'token');
    await writeFile(path, 'neutral-source-input', { mode: 0o600, flag: 'wx' });
    const source = await captureApiLocalNativeProtectedCredentialSource({ path,
      reference: { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-system', name: 'neutral-source', key: 'token' } });
    expect(snapshotApiLocalNativeProtectedCredentialSources([source])[0]).toBe(source);
    let getters = 0; const accessor = [source];
    Object.defineProperty(accessor, '0', { get() { getters++; return source; } });
    for (const [index, sources] of [[structuredClone(source)], [source, source], accessor].entries()) {
      const privateArtifactRoot = join(root, `artifacts-${index}`), stateRoot = join(root, `state-${index}`);
      await expect(openApiLocalNativeOperationController({ operationId: 'neutral-operation', application: 'neutral-source-app',
        entrypoint: join(root, 'missing-application.ts'), compositionName: 'composition', profile: 'local',
        privateArtifactRoot, stateRoot, releasedSnapshotRoot: join(root, 'released'), configurationEnvironment: {},
        environment: 'fresh', genericSupervisorRecordPaths: [join(root, 'legacy.json')], apiOwner: 'neutral-test',
        protectedCredentialSources: sources,
      })).rejects.toThrow('LOCAL_PRIVATE_CREDENTIAL_SOURCE_');
      await expect(lstat(privateArtifactRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(lstat(stateRoot)).rejects.toMatchObject({ code: 'ENOENT' });
    }
    expect(getters).toBe(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

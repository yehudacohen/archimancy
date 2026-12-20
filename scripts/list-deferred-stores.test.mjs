import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compositionManifests, deferredStoreLines } from './list-deferred-stores.mjs';

const root = mkdtempSync(join(tmpdir(), 'list-deferred-stores-'));
try {
  const typekro = join(root, 'admit', 'artifacts', 'runtime', 'generation', 'typekro');
  mkdirSync(typekro, { recursive: true });
  mkdirSync(join(root, 'node_modules', 'pkg', 'typekro'), { recursive: true });
  writeFileSync(join(root, 'node_modules', 'pkg', 'typekro', 'typekro-composition.json'), '{}');
  writeFileSync(join(typekro, 'typekro-composition.json'), JSON.stringify({ spec: { selectedProfile: 'local' } }));

  // Finds compile outputs, never inside node_modules.
  assert.deepEqual(compositionManifests(root), [join(typekro, 'typekro-composition.json')]);

  // One line per connection, then each deferred store with the workloads that keep the runtime role.
  assert.deepEqual(deferredStoreLines([
    { workloadIdentity: 'runtime:b', connectionEnvName: 'DB_URL', deferredStores: ['provider:Neutral.slot'] },
    { workloadIdentity: 'runtime:a', connectionEnvName: 'DB_URL', deferredStores: [] },
    { workloadIdentity: 'runtime:a', connectionEnvName: 'OTHER_URL', deferredStores: ['provider:Neutral.slot'] },
  ]), [
    'runtime:b DB_URL deferred=provider:Neutral.slot',
    'runtime:a DB_URL deferred=-',
    'runtime:a OTHER_URL deferred=provider:Neutral.slot',
    'store provider:Neutral.slot workloads=runtime:a,runtime:b',
    'connections 3 deferred-stores 1',
  ]);
} finally {
  rmSync(root, { recursive: true, force: true });
}

import { expect, it } from 'vitest';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { ApplicationOperationCatalogManager, InMemoryApplicationOperationCatalogRepository } from '../src/index.js';
const catalog: ApplicationOperationCatalog = { apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'neutral-snapshot-fallback', revision: 'r1', digest: `sha256:${'1'.repeat(64)}`, state: 'proposed', operations: [] };
class SnapshotFailureRepository extends InMemoryApplicationOperationCatalogRepository {
  locked = false; locks = 0; reads = 0; writes = 0;
  async preparationSnapshot(): Promise<readonly ApplicationOperationCatalog[]> { throw new Error('NEUTRAL_OPTIONAL_READ_UNAVAILABLE'); }
  override async list(application: string) { expect(this.locked).toBe(true); this.reads += 1; return super.list(application); }
  override async put(value: ApplicationOperationCatalog) { expect(this.locked).toBe(true); this.writes += 1; return super.put(value); }
  override transaction<T>(application: string, work: () => Promise<T>) {
    return super.transaction(application, async () => { this.locks += 1; this.locked = true; try { return await work(); } finally { this.locked = false; } });
  }
}
it('falls back once to canonical locked stage and activation when only the optional read fails', async () => {
  const repository = new SnapshotFailureRepository(); const manager = new ApplicationOperationCatalogManager(repository);
  expect((await manager.stage(catalog)).catalog.state).toBe('staged');
  expect((await manager.activate(catalog.application, catalog.revision)).catalog.state).toBe('active');
  expect(repository.locks).toBe(2); expect(repository.reads).toBe(2); expect(repository.writes).toBe(2);
});
it('never hides a conflict or the authoritative locked-read failure', async () => {
  const repository = new SnapshotFailureRepository(); const manager = new ApplicationOperationCatalogManager(repository);
  await manager.stage(catalog); const writes = repository.writes;
  await expect(manager.stage({ ...catalog, digest: `sha256:${'2'.repeat(64)}` })).rejects.toMatchObject({ code: 'CATALOG_REVISION_CONFLICT' });
  expect(repository.writes).toBe(writes);
  const primary = new Error('NEUTRAL_AUTHORITATIVE_READ_FAILURE');
  repository.list = async () => { throw primary; };
  await expect(manager.stage(catalog)).rejects.toBe(primary); expect(repository.writes).toBe(writes);
});
it('also falls back when a later follower snapshot fails, before any mutation', async () => {
  const repository = new SnapshotFailureRepository(); let snapshots = 0, polls = 0;
  repository.preparationSnapshot = async () => { if (++snapshots === 1) return []; throw new Error('NEUTRAL_POLL_READ_UNAVAILABLE'); };
  const coordinated = Object.assign(repository, {
    async preparationTransaction<T>(_application: string, ready: () => Promise<T | undefined>, _work: () => Promise<T>): Promise<T> {
      polls += 1; expect(repository.writes).toBe(0); await ready(); throw new Error('SHOULD_NOT_REACH');
    },
  });
  expect((await new ApplicationOperationCatalogManager(coordinated).stage(catalog)).catalog.state).toBe('staged');
  expect(polls).toBe(1); expect(repository.locks).toBe(1); expect(repository.writes).toBe(1);
});

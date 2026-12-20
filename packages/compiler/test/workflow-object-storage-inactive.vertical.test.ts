// typecast-file-boundary: Generated JavaScript fragments execute with controlled non-storage dependencies to prove storage initialization and denial boundaries.
import { ApplicationHost, app, applicationGraphFor, event, IndexStore, ObjectStorage, WorkflowEngine, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
import { workflowObjectEnabledEnvironment } from '../src/application-workflows/utilities.js';

function authoredWorker(purpose: 'task' | 'rebuild') {
  const application = app(`storage-${purpose}`, { namespace: 'storage-proof' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'storage-proof' }));
  application.provide(ApplicationHost, ApplicationHost.managed());
  application.provide(ObjectStorage, ObjectStorage.s3({ name: 'objects', bucket: 'declared-objects', region: 'eu-west-1', ownership: 'external', credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'declared-credentials', namespace: 'storage-proof' } }));
  const objects = application.objectStore('documents', { maxObjectBytes: 4000000, contentTypes: ['text/plain', 'application/vnd.archimancy.projection-segment+json', 'application/vnd.archimancy.projection-rebuild+json'], mode: 'immutable' });
  if (purpose === 'task') {
    const Read = workflow('storage.read.v1', { input: type({ key: 'string' }), output: type({ bytes: 'number' }) });
    application.workflow(Read, { objects: { documents: objects.allow('get', 'head') } }, async ({ key }, context) => ({ bytes: (await context.objects.documents.get(key))?.byteLength ?? 0 }));
  } else {
    application.provide(IndexStore, IndexStore.valkey({ name: 'online', namespace: 'storage-proof' }));
    const records = pgTable('storage_records', { id: text('id').primaryKey() });
    const database = application.database.postgres('records', { schema: { records }, migrations: { path: '/compile-only/migrations' } });
    const Record = application.model(records, { name: 'Record', database });
    const Changed = event('storage.changed.v1', { payload: type({ id: 'string', score: 'number' }) });
    const stream = application.stream(Changed, { database, retention: { maxAgeSeconds: 86400 }, partitionBy: ({ id }) => id, authorize: () => false });
    const timeline = stream.project('timeline', { store: IndexStore, output: type({ id: 'string', score: 'number' }), map: payload => payload, partitionBy: () => 'all', key: ({ id }) => id, score: ({ score }) => score, value: row => row, retention: { maxItemsPerPartition: 1000 }, generationScoped: true, rebuild: { source: Record, map: record => ({ id: record.id, score: 0 }), checkpoint: 'durable' } });
    const Rebuild = workflow('storage.rebuild.v1', { input: type({ generation: 'string' }), output: type({ watermark: 'number' }) });
    application.workflow(Rebuild, { projections: { timeline: { projection: timeline, artifacts: objects, bounds: { batchSize: 10, maxSegments: 100 } } } }, async (input, context) => ({ watermark: (await context.projections.timeline.rebuild(input)).publishedWatermark }));
  }
  const graph = applicationGraphFor(application.composition);
  const worker = graph?.nodes.find(node => node.kind === 'workflowWorker');
  if (!graph || worker?.kind !== 'workflowWorker') throw new Error('Authored storage worker is missing.');
  const contract = workflowContract(graph, worker);
  return { contract, source: generatedWorkerSource(contract) };
}

function executeStorageInitializer(purpose: 'task' | 'rebuild', active: boolean) {
  const { contract, source } = authoredWorker(purpose);
  const environment: Record<string, string> = {};
  const prefix = purpose === 'task' ? 'ARCHIMANCY_TASK_OBJECT' : 'ARCHIMANCY_REBUILD_OBJECT';
  let enabledName = `${prefix}_ENABLED`;
  if (purpose === 'task') {
    const effect = contract.objectEffects?.objects[0];
    if (!effect) throw new Error('Authored task storage effect is missing.');
    enabledName = workflowObjectEnabledEnvironment(effect.store.id);
  }
  environment[enabledName] = String(active);
  if (active) { environment[`${prefix}_BUCKET`] = 'declared-objects'; environment[`${prefix}_REGION`] = 'eu-west-1'; }
  const storage = { head: vi.fn(async () => undefined), get: vi.fn(async () => undefined), put: vi.fn(), delete: vi.fn() };
  const createStorage = vi.fn((_options: unknown) => storage);
  const requiredEnv = (name: string) => {
    if (name.startsWith(prefix) && !environment[name]) throw new Error(`Missing ${name}`);
    return environment[name] ?? 'controlled-non-storage-binding';
  };
  const start = source.indexOf(purpose === 'task' ? 'const objectRuntimes = Object.create(null);' : 'const projectionRuntimes = Object.create(null);');
  const end = source.indexOf(purpose === 'task' ? 'const providerAccountingStores' : 'const objectRuntimes', start + 1);
  if (start < 0 || end <= start) throw new Error('Generated storage initializer boundary is missing.');
  // The worker hoists repeated JSON before the storage initializer.
  const constants = source.slice(0, start).match(/^const __archimancyJson\d+ = .*;$/gmu) ?? [];
  const fragment = [...constants, source.slice(start, end)].join('\n');
  const names = ['process', 'requiredEnv', 'createS3ApplicationObjectStorageRuntime'];
  const values: unknown[] = [{ env: environment }, requiredEnv, createStorage];
  if (purpose === 'rebuild') {
    const callbacks = [...source.matchAll(/^import \{ callback as (\w+) \} from /gm)].flatMap(match => typeof match[1] === 'string' ? [match[1]] : []);
    names.push('createPostgresApplicationStream', 'createPostgresApplicationProjectionSnapshotSource', 'createValkeyOnlineProjectionWriter', 'runApplicationOnlineProjectionRebuild', 'retireApplicationOnlineProjectionGeneration', ...callbacks);
    values.push(() => ({}), () => ({}), () => ({}), () => ({ publishedWatermark: 1 }), () => undefined, ...callbacks.map(() => () => undefined));
  }
  const runtimes = new Function(...names, `${fragment}\nreturn ${purpose === 'task' ? 'objectRuntimes' : 'projectionRuntimes'};`)(...values) as Record<string, Record<string, (...args: unknown[]) => unknown>>;
  const runtime = Object.values(runtimes)[0];
  if (!runtime) throw new Error('Generated storage runtime is missing.');
  return { runtime, createStorage, storage, environment, enabledName };
}

function invoke(runtime: Record<string, (...args: unknown[]) => unknown>, method: string, input: unknown): unknown {
  const operation = runtime[method];
  if (!operation) throw new Error(`Generated storage method ${method} is missing.`);
  return operation(input);
}

describe('generated workflow object storage activation', () => {
  it('starts a disabled task without storage configuration and denies reads before S3 construction', async () => {
    const { runtime, createStorage, storage } = executeStorageInitializer('task', false);
    expect(createStorage).not.toHaveBeenCalled();
    await expect(invoke(runtime, 'head', 'document')).rejects.toThrow('disabled');
    await expect(invoke(runtime, 'get', 'document')).rejects.toThrow('disabled');
    expect(createStorage).not.toHaveBeenCalled();
    expect(storage.head).not.toHaveBeenCalled();
  });

  it('constructs one enabled task runtime with optional fields omitted and rechecks disablement', async () => {
    const { runtime, createStorage, environment, enabledName } = executeStorageInitializer('task', true);
    expect(createStorage).not.toHaveBeenCalled();
    await invoke(runtime, 'head', 'document');
    await invoke(runtime, 'head', 'document');
    expect(createStorage).toHaveBeenCalledTimes(1);
    expect(createStorage.mock.calls[0]?.[0]).toMatchObject({ provider: { bucket: 'declared-objects', region: 'eu-west-1', forcePathStyle: false } });
    environment[enabledName] = 'false';
    await expect(invoke(runtime, 'head', 'document')).rejects.toThrow('disabled');
    expect(createStorage).toHaveBeenCalledTimes(1);
  });

  it('starts a disabled rebuild without storage configuration and denies rebuild/retirement before S3 construction', () => {
    const { runtime, createStorage } = executeStorageInitializer('rebuild', false);
    expect(createStorage).not.toHaveBeenCalled();
    expect(() => invoke(runtime, 'rebuild', { generation: 'next' })).toThrow('disabled');
    expect(() => invoke(runtime, 'retire', { generation: 'old' })).toThrow('disabled');
    expect(createStorage).not.toHaveBeenCalled();
  });

  it('constructs one enabled rebuild runtime on first effect with optional fields omitted', () => {
    const { runtime, createStorage } = executeStorageInitializer('rebuild', true);
    expect(createStorage).not.toHaveBeenCalled();
    expect(invoke(runtime, 'rebuild', { generation: 'next' })).toEqual({ publishedWatermark: 1 });
    invoke(runtime, 'retire', { generation: 'old' });
    expect(createStorage).toHaveBeenCalledTimes(1);
  });
});

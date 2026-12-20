import { module } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { bindApplicationCallableDependencies } from '@archimancy/archimancy/provider-extension-runtime';

function normalizeRecord(value) {
  return { id: value.id, revision: String(Number(value.revision) + 1) };
}

const records = model('installed_records', {
  id: field.text('id').primaryKey(),
  revision: field.text('revision').notNull(),
}, { name: 'InstalledRecord', revision: false });

function installRecordProjection() {
  function commitRecord(value) {
    return records.edit({
      identity: value.id,
      patch: normalizeRecord(value),
    });
  }
  async function projectRecord(created) {
    return commitRecord(created.value);
  }
  bindApplicationCallableDependencies(projectRecord, [
    { identifier: 'commitRecord', value: commitRecord },
    { identifier: 'records.edit', value: records.edit },
  ]);
  records.on.create(
    { processor: { replicas: 1, concurrency: 1 } },
    projectRecord,
  );
  return Object.freeze({ InstalledRecord: records });
}

export const installedCallbacks = module(
  'installed-callbacks',
  { schema: { records } },
  installRecordProjection,
);

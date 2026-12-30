// typecast-file-boundary: minimal synthetic graph node fixtures for unit testing compiler recordSnapshot propagation helpers.
import type { ApplicationGraph, ApplicationModelNode } from '@archimancy/core';
import type { ApplicationModelOperationOptions } from '@archimancy/archimancy';
import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  nativeModelWriteRecordSnapshotOptions,
  nativeWriteModels,
} from '../src/application-native-edit-lifecycle.js';

function makeLifecycleGraph(options: {
  createRecordSnapshot?: boolean;
  updateRecordSnapshot?: boolean;
  recoverCreate?: boolean;
  recoverUpdate?: boolean;
}) {
  const model = {
    kind: 'model',
    id: 'model:Note',
    name: 'Note',
    runtime: {
      name: 'Note',
      tableName: 'notes',
      storageShape: 'native-relational',
      database: 'app',
      connectionEnvName: 'APP_DB',
    },
    ...(options.recoverCreate || options.recoverUpdate
      ? {
          native: {
            kind: 'drizzle-table',
            authority: 'postgres',
            artifact: {
              name: 'notes',
              migrations: {
                path: 'migrations/0001.sql',
                recovery: {
                  schemaVersion: 'archimancy.nativeMigrationRecovery/v1alpha2',
                  key: 'note-recovery',
                  mapping: { path: 'migrations/map.json', digest: `sha256:${'0'.repeat(64)}` },
                  operations: [
                    ...(options.recoverCreate ? [{ handler: { nodeId: 'commandHandler:Note.create' } }] : []),
                    ...(options.recoverUpdate ? [{ handler: { nodeId: 'commandHandler:Note.update' } }] : []),
                  ],
                  admission: { token: { nodeId: 's:t' }, verification: { nodeId: 's:v' }, context: { nodeId: 's:c' } },
                },
              },
            },
          },
        }
      : {}),
  } as unknown as ApplicationModelNode;

  const nodes = new Map<string, ApplicationGraph['nodes'][number]>([
    [model.id, model],
    [
      'command:models.Note.create.v1',
      { kind: 'command', id: 'command:models.Note.create.v1', contract: { name: 'models.Note.create', version: 'v1' } } as unknown as ApplicationGraph['nodes'][number],
    ],
    [
      'command:models.Note.update.v1',
      { kind: 'command', id: 'command:models.Note.update.v1', contract: { name: 'models.Note.update', version: 'v1' } } as unknown as ApplicationGraph['nodes'][number],
    ],
    [
      'commandHandler:Note.create',
      {
        kind: 'commandHandler',
        id: 'commandHandler:Note.create',
        model: { nodeId: model.id },
        command: { nodeId: 'command:models.Note.create.v1' },
        ...(options.createRecordSnapshot === false ? { recordSnapshot: false } : {}),
      } as unknown as ApplicationGraph['nodes'][number],
    ],
    [
      'commandHandler:Note.update',
      {
        kind: 'commandHandler',
        id: 'commandHandler:Note.update',
        model: { nodeId: model.id },
        command: { nodeId: 'command:models.Note.update.v1' },
        ...(options.updateRecordSnapshot === false ? { recordSnapshot: false } : {}),
      } as unknown as ApplicationGraph['nodes'][number],
    ],
    [
      'event:created',
      { kind: 'event', id: 'event:created', contract: { name: 'models.Note.created', version: 'v1', payload: { jsonSchema: {} } } } as unknown as ApplicationGraph['nodes'][number],
    ],
    [
      'event:updated',
      { kind: 'event', id: 'event:updated', contract: { name: 'models.Note.updated', version: 'v1', payload: { jsonSchema: {} } } } as unknown as ApplicationGraph['nodes'][number],
    ],
    [
      'event:deleted',
      { kind: 'event', id: 'event:deleted', contract: { name: 'models.Note.deleted', version: 'v1', payload: { jsonSchema: {} } } } as unknown as ApplicationGraph['nodes'][number],
    ],
  ]);

  return { model, nodes };
}

describe('recordSnapshot: false propagation across compiler contracts', () => {
  it('allows recordSnapshot on ApplicationModelOperationOptions', () => {
    expectTypeOf<ApplicationModelOperationOptions<never, never, string>['recordSnapshot']>().toEqualTypeOf<boolean | undefined>();
  });

  it('derives recordSnapshot and insertRecordSnapshot cleanly in nativeModelWriteRecordSnapshotOptions and nativeWriteModels', () => {
    const bothDefault = makeLifecycleGraph({});
    expect(nativeModelWriteRecordSnapshotOptions(bothDefault.nodes, bothDefault.model)).toEqual({});
    const defaultWriteModels = nativeWriteModels(bothDefault.nodes, {
      mode: 'write',
      primaryModel: { nodeId: bothDefault.model.id },
      modelBindings: [],
    });
    expect(defaultWriteModels.Note?.recordSnapshot).toBeUndefined();
    expect(defaultWriteModels.Note?.insertRecordSnapshot).toBeUndefined();

    const bothLean = makeLifecycleGraph({ createRecordSnapshot: false, updateRecordSnapshot: false });
    expect(nativeModelWriteRecordSnapshotOptions(bothLean.nodes, bothLean.model)).toEqual({ recordSnapshot: false });
    const leanWriteModels = nativeWriteModels(bothLean.nodes, {
      mode: 'write',
      primaryModel: { nodeId: bothLean.model.id },
      modelBindings: [],
    });
    expect(leanWriteModels.Note?.recordSnapshot).toBe(false);
    expect(leanWriteModels.Note?.insertRecordSnapshot).toBeUndefined();

    const onlyCreateLean = makeLifecycleGraph({ createRecordSnapshot: false });
    expect(nativeModelWriteRecordSnapshotOptions(onlyCreateLean.nodes, onlyCreateLean.model)).toEqual({ insertRecordSnapshot: false });

    const onlyUpdateLean = makeLifecycleGraph({ updateRecordSnapshot: false });
    expect(nativeModelWriteRecordSnapshotOptions(onlyUpdateLean.nodes, onlyUpdateLean.model)).toEqual({
      recordSnapshot: false,
      insertRecordSnapshot: true,
    });
  });

  it('never disables model_snapshot for handlers bound by migration recovery', () => {
    const createRecovered = makeLifecycleGraph({
      createRecordSnapshot: false,
      updateRecordSnapshot: false,
      recoverCreate: true,
    });
    expect(nativeModelWriteRecordSnapshotOptions(createRecovered.nodes, createRecovered.model)).toEqual({
      recordSnapshot: false,
      insertRecordSnapshot: true,
    });

    const updateRecovered = makeLifecycleGraph({
      createRecordSnapshot: false,
      updateRecordSnapshot: false,
      recoverUpdate: true,
    });
    expect(nativeModelWriteRecordSnapshotOptions(updateRecovered.nodes, updateRecovered.model)).toEqual({
      insertRecordSnapshot: false,
    });
  });
});

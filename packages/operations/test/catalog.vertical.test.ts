// typecast-file-boundary: catalog fixtures deliberately assemble erased operation artifacts to test activation and compatibility validation.
import { describe, expect, it } from 'vitest';
import type {
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationOperationId,
  ApplicationSchemaDescriptor,
} from '@archimancy/core';
import {
  ApplicationCatalogError,
  ApplicationOperationCatalogManager,
  InMemoryApplicationOperationCatalogRepository,
  compareApplicationOperationCatalogs,
} from '../src/index.js';

const schema = {
  digest: 'sha256:schema',
  schema: { type: 'object', additionalProperties: false },
} as const;

function operation(
  id: ApplicationOperationId = 'archimancy://models/Post/operations/create',
  input: ApplicationSchemaDescriptor = schema,
  replaces?: ApplicationOperationDescriptor['replaces'],
): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id,
    version: '1',
    name: 'create',
    kind: 'model.create',
    input,
    output: schema,
    errors: {},
    authority: {
      classification: 'assigned',
      grantable: true,
      delegable: false,
      checks: ['execution', 'pre-commit'],
      defaultScope: { kind: 'all' },
    },
    transports: [],
    placement: { nodeId: 'command-handler.post-create', runtime: 'command-processor' },
    ...(replaces ? { replaces } : {}),
  };
}

function catalog(
  revision: string,
  operations: readonly ApplicationOperationDescriptor[],
  predecessor?: string,
): ApplicationOperationCatalog {
  return {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application: 'chirp',
    revision,
    digest: `sha256:${revision}`,
    state: 'proposed',
    operations,
    ...(predecessor ? { predecessor } : {}),
  };
}

describe('operation catalog lifecycle', () => {
  it('stages, activates, drains, and retires compatible revisions', async () => {
    const repository = new InMemoryApplicationOperationCatalogRepository();
    const manager = new ApplicationOperationCatalogManager(repository, {
      now: () => '2026-07-29T00:00:00.000Z',
    });
    await manager.stage(catalog('r1', [operation()]));
    await manager.activate('chirp', 'r1');
    await manager.stage(catalog('r2', [
      operation(),
      operation('archimancy://queries/Timeline/operations/read'),
    ], 'r1'));
    await manager.activate('chirp', 'r2');

    expect((await repository.get('chirp', 'r1'))?.state).toBe('draining');
    expect((await repository.get('chirp', 'r2'))?.state).toBe('active');
    expect((await manager.resolve('chirp', operation().id)).id).toBe(operation().id);

    repository.setReferences('chirp', 'r1', {
      grantIds: ['grant-1'],
      envelopeIds: [],
      workflowIds: [],
      sessionIds: [],
    });
    await expect(manager.retire('chirp', 'r1')).rejects.toMatchObject({
      code: 'CATALOG_REFERENCED',
    } satisfies Partial<ApplicationCatalogError>);
    repository.setReferences('chirp', 'r1', {
      grantIds: [],
      envelopeIds: [],
      workflowIds: [],
      sessionIds: [],
    });
    expect((await manager.retire('chirp', 'r1')).state).toBe('retired');
  });

  it('retires the drained revisions older than the one a deploy demotes, unless work still holds them', async () => {
    const repository = new InMemoryApplicationOperationCatalogRepository();
    const manager = new ApplicationOperationCatalogManager(repository, { now: () => '2026-12-12T00:00:00.000Z' });
    for (const revision of ['r1', 'r2', 'r3', 'r4']) {
      await manager.stage(catalog(revision, [operation()]));
      await manager.activate('chirp', revision);
    }
    repository.setReferences('chirp', 'r2', { grantIds: [], envelopeIds: ['command-1'], workflowIds: [], sessionIds: [] });
    expect(await manager.retireDrained('chirp', ['r4', 'r3'])).toEqual(['r1']);
    expect((await repository.list('chirp')).map((entry) => [entry.revision, entry.state])).toEqual([
      ['r1', 'retired'], ['r2', 'draining'], ['r3', 'draining'], ['r4', 'active'],
    ]);
  });

  it('fails closed when a rolling catalog changes operation schemas', async () => {
    const repository = new InMemoryApplicationOperationCatalogRepository();
    const manager = new ApplicationOperationCatalogManager(repository);
    const first = catalog('r1', [operation()]);
    const next = catalog('r2', [operation(operation().id, {
      ...schema,
      digest: 'sha256:breaking-input',
    })], 'r1');
    await manager.stage(first);
    await manager.activate('chirp', 'r1');
    const transition = await manager.stage(next);

    expect(transition.compatibility?.compatible).toBe(false);
    await repository.putReference('chirp', 'r1', 'envelope', 'command:r1');
    await expect(manager.activate('chirp', 'r2')).rejects.toMatchObject({
      code: 'CATALOG_INCOMPATIBLE',
    } satisfies Partial<ApplicationCatalogError>);
    await repository.removeReference('chirp', 'r1', 'envelope', 'command:r1');
    await expect(manager.activate('chirp', 'r2')).resolves.toMatchObject({
      catalog: { state: 'active', revision: 'r2' },
    });
    expect(compareApplicationOperationCatalogs(
      { ...first, state: 'active' },
      next,
    ).changes).toContainEqual(expect.objectContaining({
      operationId: operation().id,
      kind: 'incompatible',
    }));
  });

  it('blocks only durable references that carry an incompatible operation', async () => {
    const repository = new InMemoryApplicationOperationCatalogRepository();
    const manager = new ApplicationOperationCatalogManager(repository);
    const createId = operation().id;
    const readId = 'archimancy://queries/Timeline/operations/read' as const;
    await manager.stage(catalog('r1', [operation(createId), operation(readId)]));
    await manager.activate('chirp', 'r1');
    await manager.stage(catalog('r2', [
      operation(createId, { ...schema, digest: 'sha256:breaking-input' }),
      operation(readId),
    ], 'r1'));
    await repository.putReference('chirp', 'r1', 'envelope', 'read-command', [readId]);

    await expect(manager.activate('chirp', 'r2')).resolves.toMatchObject({
      catalog: { state: 'active', revision: 'r2' },
    });
  });

  it('recognizes replacement metadata on the successor operation', () => {
    const priorId = operation().id;
    const successorId = 'archimancy://models/Post/operations/publish' as ApplicationOperationId;
    const report = compareApplicationOperationCatalogs(
      { ...catalog('r1', [operation(priorId)]), state: 'active' },
      catalog('r2', [
        operation(successorId, schema, {
          operationId: priorId,
          compatible: true,
          migration: 'post.create-to-publish.v1',
        }),
      ], 'r1'),
    );

    expect(report.compatible).toBe(true);
    expect(report.changes).toContainEqual({
      operationId: priorId,
      kind: 'replaced',
      message: `Operation ${priorId} is replaced by ${successorId}.`,
      replacement: {
        operationId: successorId,
        compatible: true,
        migration: 'post.create-to-publish.v1',
      },
    });
    expect(report.changes).not.toContainEqual(expect.objectContaining({
      operationId: successorId,
      kind: 'added',
    }));
  });
});


it('an atomic equal-active snapshot can precede an overlapping replacement, then refuses the draining revision', async () => {
  let release = () => {}, entered = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const arrived = new Promise<void>(resolve => { entered = resolve; });
  class AtomicRepository extends InMemoryApplicationOperationCatalogRepository {
    held = false;
    preparationSnapshot(application: string) { return this.list(application); }
    override transaction<T>(application: string, work: () => Promise<T>): Promise<T> {
      return super.transaction(application, async () => { if (this.held) { entered(); await gate; } return work(); });
    }
  }
  const repository = new AtomicRepository();
  const manager = new ApplicationOperationCatalogManager(repository);
  const first = { ...catalog('r1', [operation()]), application: 'neutral-snapshot-overlap' };
  const next = { ...catalog('r2', [operation()], 'r1'), application: first.application };
  await manager.stage(first); await manager.activate(first.application, first.revision); await manager.stage(next);
  repository.held = true;
  const replacing = manager.activate(next.application, next.revision);
  try {
    await arrived;
    expect(await manager.activate(first.application, first.revision)).toMatchObject({ catalog: { state: 'active', revision: 'r1' } });
    expect((await manager.stage(first)).predecessor?.revision).toBe('r1');
    repository.held = false; release(); await replacing;
    await expect(manager.activate(first.application, first.revision)).rejects.toMatchObject({ code: 'CATALOG_INVALID_STATE' });
  } finally { repository.held = false; release(); await replacing; }
});

it('re-stages a draining or retired catalog revision with matching operations across a new predecessor digest and rejects mismatched content fail-closed', async () => {
  const repository = new InMemoryApplicationOperationCatalogRepository();
  const manager = new ApplicationOperationCatalogManager(repository);
  const createOp = operation('archimancy://models/Post/operations/create');
  const createOpMoved: ApplicationOperationDescriptor = {
    ...createOp,
    sourceLocation: { file: '/workspace/rebuilt/app.ts', line: 42, column: 1 },
  };
  const archiveOp = operation('archimancy://models/Post/operations/archive');
  const first = catalog('r1', [createOp]);
  const second = catalog('r2', [createOp, archiveOp], 'r1');

  await manager.stage(first);
  await manager.activate('chirp', 'r1');
  await manager.stage(second);
  await manager.activate('chirp', 'r2');

  expect((await repository.get('chirp', 'r1'))?.state).toBe('draining');

  // Re-staging the draining revision onto the new active predecessor r2 changes catalog.digest
  // (which hashes predecessor) and diagnostic sourceLocation while keeping executable operations identical.
  const firstWithNewPredecessor: ApplicationOperationCatalog = {
    ...first,
    digest: 'sha256:r1-after-r2',
    predecessor: 'r2',
    operations: [createOpMoved],
  };
  const restagedFromDraining = await manager.stage(firstWithNewPredecessor);
  expect(restagedFromDraining.catalog.state).toBe('staged');
  expect(restagedFromDraining.catalog.digest).toBe('sha256:r1-after-r2');
  expect(restagedFromDraining.catalog.drainingAt).toBeUndefined();
  expect(restagedFromDraining.catalog.predecessor).toBe('r2');
  expect(restagedFromDraining.predecessor?.revision).toBe('r2');

  const reactivated = await manager.activate('chirp', 'r1');
  expect(reactivated.catalog.state).toBe('active');
  expect(reactivated.catalog.digest).toBe('sha256:r1-after-r2');
  expect((await repository.get('chirp', 'r2'))?.state).toBe('draining');

  // Retiring r2 and re-staging it with a new predecessor digest also transitions retired -> staged -> active cleanly.
  await manager.retire('chirp', 'r2');
  expect((await repository.get('chirp', 'r2'))?.state).toBe('retired');
  const restagedFromRetired = await manager.stage({
    ...second,
    digest: 'sha256:r2-after-r1',
    predecessor: 'r1',
  });
  expect(restagedFromRetired.catalog.state).toBe('staged');
  expect(restagedFromRetired.catalog.digest).toBe('sha256:r2-after-r1');
  expect(restagedFromRetired.catalog.retiredAt).toBeUndefined();
  expect(restagedFromRetired.catalog.predecessor).toBe('r1');
  expect((await manager.activate('chirp', 'r2')).catalog.state).toBe('active');
  expect((await repository.get('chirp', 'r1'))?.state).toBe('draining');

  // Mismatched operations for a draining revision still fails closed (whether digest matches or differs).
  await expect(manager.stage({
    ...firstWithNewPredecessor,
    operations: [createOp, archiveOp],
  })).rejects.toMatchObject({ code: 'CATALOG_REVISION_CONFLICT' });
  expect((await repository.get('chirp', 'r1'))?.state).toBe('draining');

  // Already-active revisions still fail closed on digest mismatch even if operations match.
  await expect(manager.stage({
    ...second,
    digest: 'sha256:tampered-active-digest',
  })).rejects.toMatchObject({ code: 'CATALOG_REVISION_CONFLICT' });
});

describe('operation catalog additive schema evolution compatibility', () => {
  const baseRowDefinition = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      status: { type: 'string' },
    },
    required: ['id', 'status'],
    additionalProperties: false,
  };

  const extendedRowWithNullableField = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      status: { type: 'string' },
      detail: { anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] },
      note: { type: ['string', 'null'] },
    },
    required: ['id', 'status', 'detail', 'note'],
    additionalProperties: false,
  };

  it('treats additive optional input and nullable output model fields (including via $defs) as compatible even with active references', async () => {
    const repository = new InMemoryApplicationOperationCatalogRepository();
    const manager = new ApplicationOperationCatalogManager(repository);
    const updateId = 'archimancy://models/Run/operations/update' as ApplicationOperationId;
    const createId = 'archimancy://models/Run/operations/create' as ApplicationOperationId;
    const readId = 'archimancy://models/Run/operations/get' as ApplicationOperationId;
    const listId = 'archimancy://models/Run/operations/list' as ApplicationOperationId;

    const r1Ops: ApplicationOperationDescriptor[] = [
      {
        ...operation(updateId, {
          digest: 'sha256:update-in-v1',
          schema: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string' },
            },
            required: ['id'],
            additionalProperties: false,
          },
        }),
        kind: 'model.update',
        name: 'update',
        output: {
          digest: 'sha256:row-out-v1',
          schema: {
            $ref: '#/$defs/definition1',
            $defs: { definition1: baseRowDefinition },
          },
        },
      },
      {
        ...operation(createId, {
          digest: 'sha256:create-in-v1',
          schema: {
            type: 'object',
            properties: { id: { type: 'string' }, status: { type: 'string' } },
            required: ['id', 'status'],
            additionalProperties: false,
          },
        }),
        kind: 'model.create',
        name: 'create',
        output: { digest: 'sha256:row-out-v1', schema: baseRowDefinition },
      },
      {
        ...operation(readId, schema),
        kind: 'model.read',
        name: 'get',
        output: {
          digest: 'sha256:get-out-v1',
          schema: {
            anyOf: [{ $ref: '#/$defs/definition0' }, { type: 'null' }],
            $defs: { definition0: baseRowDefinition },
          },
        },
      },
      {
        ...operation(listId, schema),
        kind: 'model.query',
        name: 'list',
        output: {
          digest: 'sha256:list-out-v1',
          schema: {
            type: 'object',
            properties: { items: { type: 'array', items: { $ref: '#/$defs/definition0' } } },
            required: ['items'],
            additionalProperties: false,
            $defs: { definition0: baseRowDefinition },
          },
        },
      },
    ];

    const r2Ops: ApplicationOperationDescriptor[] = [
      {
        ...r1Ops[0]!,
        input: {
          digest: 'sha256:update-in-v2',
          schema: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string' },
              detail: { anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] },
              note: { type: ['string', 'null'] },
            },
            required: ['id'],
            additionalProperties: false,
          },
        },
        output: {
          digest: 'sha256:row-out-v2',
          schema: {
            $ref: '#/$defs/definition2',
            $defs: { definition2: extendedRowWithNullableField },
          },
        },
      },
      {
        ...r1Ops[1]!,
        input: {
          digest: 'sha256:create-in-v2',
          schema: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              status: { type: 'string' },
              detail: { anyOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] },
            },
            required: ['id', 'status'],
            additionalProperties: false,
          },
        },
        output: { digest: 'sha256:row-out-v2', schema: extendedRowWithNullableField },
      },
      {
        ...r1Ops[2]!,
        output: {
          digest: 'sha256:get-out-v2',
          schema: {
            anyOf: [{ $ref: '#/$defs/definition1' }, { type: 'null' }],
            $defs: { definition1: extendedRowWithNullableField },
          },
        },
      },
      {
        ...r1Ops[3]!,
        output: {
          digest: 'sha256:list-out-v2',
          schema: {
            type: 'object',
            properties: { items: { type: 'array', items: { $ref: '#/$defs/definition1' } } },
            required: ['items'],
            additionalProperties: false,
            $defs: { definition1: extendedRowWithNullableField },
          },
        },
      },
    ];

    await manager.stage(catalog('r1', r1Ops));
    await manager.activate('chirp', 'r1');
    await repository.putReference('chirp', 'r1', 'envelope', 'task:active-update', [updateId]);

    const staged = await manager.stage(catalog('r2', r2Ops, 'r1'));
    expect(staged.compatibility?.compatible).toBe(true);
    expect(staged.compatibility?.blockingEnvelopeIds).toEqual([]);

    const activated = await manager.activate('chirp', 'r2');
    expect(activated.catalog.state).toBe('active');
    expect(activated.catalog.revision).toBe('r2');
  });

  it('still fails closed on breaking input or output schema changes', () => {
    const updateId = 'archimancy://models/Run/operations/update' as ApplicationOperationId;
    const baseOp: ApplicationOperationDescriptor = {
      ...operation(updateId, {
        digest: 'sha256:in-v1',
        schema: {
          type: 'object',
          properties: { id: { type: 'string' }, status: { type: 'string' } },
          required: ['id'],
          additionalProperties: false,
        },
      }),
      kind: 'model.update',
      name: 'update',
      output: { digest: 'sha256:out-v1', schema: baseRowDefinition },
    };

    // 1. Adding a newly required input property is incompatible.
    const addedRequiredInput = compareApplicationOperationCatalogs(
      { ...catalog('r1', [baseOp]), state: 'active' },
      catalog('r2', [{
        ...baseOp,
        input: {
          digest: 'sha256:in-v2-required',
          schema: {
            type: 'object',
            properties: { id: { type: 'string' }, status: { type: 'string' }, reason: { type: 'string' } },
            required: ['id', 'reason'],
            additionalProperties: false,
          },
        },
      }], 'r1'),
    );
    expect(addedRequiredInput.compatible).toBe(false);

    // 2. Adding a newly required non-nullable output property is incompatible.
    const addedRequiredNonNullableOutput = compareApplicationOperationCatalogs(
      { ...catalog('r1', [baseOp]), state: 'active' },
      catalog('r2', [{
        ...baseOp,
        output: {
          digest: 'sha256:out-v2-non-null',
          schema: {
            type: 'object',
            properties: { id: { type: 'string' }, status: { type: 'string' }, code: { type: 'number' } },
            required: ['id', 'status', 'code'],
            additionalProperties: false,
          },
        },
      }], 'r1'),
    );
    expect(addedRequiredNonNullableOutput.compatible).toBe(false);

    // 3. Removing a property or changing an existing property type is incompatible.
    const changedType = compareApplicationOperationCatalogs(
      { ...catalog('r1', [baseOp]), state: 'active' },
      catalog('r2', [{
        ...baseOp,
        output: {
          digest: 'sha256:out-v2-type',
          schema: {
            type: 'object',
            properties: { id: { type: 'string' }, status: { type: 'number' } },
            required: ['id', 'status'],
            additionalProperties: false,
          },
        },
      }], 'r1'),
    );
    expect(changedType.compatible).toBe(false);
  });
});

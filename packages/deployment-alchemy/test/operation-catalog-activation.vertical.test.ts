import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationOperationCatalog } from '@archimancy/core';
import { applicationOperationCatalogActivationNode } from '@archimancy/deployment-contract';
import {
  type ApplicationAuthorityPostgresSql,
  applicationAuthorityPostgresSchemaStatements,
  applicationOperationalObservationPostgresSchemaStatements,
  createApplicationOperationAuthorityRuntime,
} from '@archimancy/operations';
import * as Effect from 'effect/Effect';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ApplicationOperationCatalogActivation,
  activateApplicationOperationCatalog,
  applicationOperationCatalogActivationProvider,
  operationCatalogActivationProps,
} from '../src/operation-catalog-activation.js';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
});

function pgliteSql(engine: PGlite): ApplicationAuthorityPostgresSql {
  const unsafe = async (query: string, parameters: readonly unknown[] = []) =>
    (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
  return {
    unsafe,
    async begin(work) {
      await engine.exec('BEGIN');
      try {
        const result = await work({ unsafe });
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function catalog(revision: string, outputDigest: string): ApplicationOperationCatalog {
  return {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application: 'activation',
    revision,
    digest: `sha256:${revision}`,
    state: 'proposed',
    operations: [{
      apiVersion: 'archimancy.operation/v1alpha1',
      id: 'archimancy://models/Entry/operations/create',
      version: 'v1',
      name: 'create',
      kind: 'model.create',
      input: { digest: 'sha256:input', schema: {} },
      output: { digest: outputDigest, schema: {} },
      errors: {},
      authority: {
        classification: 'assigned',
        grantable: true,
        delegable: false,
        checks: ['admission', 'execution'],
        defaultScope: { kind: 'all' },
      },
      transports: [{ id: 'Entries.create.v1', transport: 'http' }],
      placement: { nodeId: 'model.entry', runtime: 'server' },
    }],
  };
}

async function compiled(document: ApplicationOperationCatalog) {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-catalog-activation-'));
  directories.push(directory);
  const path = join(directory, 'operation-catalog.json');
  const bytes = `${JSON.stringify(document)}\n`;
  await writeFile(path, bytes);
  const node = applicationOperationCatalogActivationNode({
    revision: document.revision,
    catalog: { path, digest: `sha256:${createHash('sha256').update(bytes).digest('hex')}` },
    databases: ['artifact.migration'],
    connectionDigest: `sha256:${'0'.repeat(64)}`,
  });
  return { node, path };
}

describe('operation catalog activation deploy step', () => {
  it('activates the compiled catalog before the rollout so verifying workloads serve it, and stops the deploy on a refusal', async () => {
    const engine = new PGlite();
    try {
      const sql = pgliteSql(engine);
      // The retained migration this step follows installs the framework schema.
      for (const statement of [...applicationAuthorityPostgresSchemaStatements, ...applicationOperationalObservationPostgresSchemaStatements]) {
        await engine.exec(statement);
      }
      const opened: string[] = [];
      let leaseChecks = 0;
      const activate = async (node: Awaited<ReturnType<typeof compiled>>['node'], sequence: string) =>
        activateApplicationOperationCatalog({
          node,
          props: operationCatalogActivationProps(node, sequence, []),
          openDatabase: async (database) => {
            opened.push(database);
            return { sql, close: async () => {} };
          },
          assertLeaseCurrent: async () => { leaseChecks += 1; },
        });
      const verify = (document: ApplicationOperationCatalog, intent: number) => createApplicationOperationAuthorityRuntime({
        sql, application: 'activation', catalog: document, catalogHeaderCacheTtlMs: 0,
        schemaMode: 'verify', catalogActivation: 'verify', activationIntent: intent,
      }).prepare();

      const first = catalog('activation-r1', 'sha256:output-r1');
      // A workload of the deploy that starts before the step stays unready.
      await expect(verify(first, 1)).rejects.toMatchObject({ code: 'CATALOG_NOT_ACTIVE' });
      const r1 = await compiled(first);
      await activate(r1.node, '1');
      expect(opened).toEqual(['artifact.migration']);
      expect(leaseChecks).toBe(1);
      await expect(verify(first, 1)).resolves.toMatchObject({ revision: 'activation-r1', state: 'active' });
      // Every apply re-enters the step; an active revision activates again as a read.
      await activate(r1.node, '1');

      // A deploy whose intent is older than the active one is refused before any workload starts,
      // and the workloads serving the active revision keep serving it.
      const second = catalog('activation-r2', 'sha256:output-r2');
      const r2 = await compiled(second);
      await expect(activate(r2.node, '0')).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
      await expect(verify(first, 1)).resolves.toMatchObject({ revision: 'activation-r1', state: 'active' });
      await expect(verify(second, 0)).rejects.toMatchObject({ code: 'CATALOG_NOT_ACTIVE' });

      await activate(r2.node, '2');
      await expect(verify(second, 2)).resolves.toMatchObject({ revision: 'activation-r2', state: 'active' });

      // The step activates exactly the document the compile produced.
      await writeFile(r2.path, `${JSON.stringify(catalog('activation-r2', 'sha256:edited'))}\n`);
      await expect(activate(r2.node, '2')).rejects.toThrow('OPERATION_CATALOG_ACTIVATION_DOCUMENT_CHANGED');
    } finally {
      await engine.close();
    }
  });

  it('keeps revision and sequence stable during unchanged update revalidation so downstream workloads stay no-op', async () => {
    const layer = applicationOperationCatalogActivationProvider({
      activate: async () => {},
    });
    const props = {
      revision: 'activation-r1',
      catalogDigest: `sha256:${'a'.repeat(64)}`,
      databases: ['artifact.migration'],
      sequence: '1',
    };
    const output = { revision: 'activation-r1', sequence: '1' };
    const result = await Effect.runPromise(Effect.gen(function* () {
      const provider = yield* ApplicationOperationCatalogActivation.Provider;
      const diff = provider.diff;
      if (!diff) throw new Error('Operation catalog activation provider must define diff.');
      const stable = yield* diff({
        id: 'operations.catalog-activation',
        fqn: 'fixture::operations.catalog-activation',
        instanceId: 'fixture',
        olds: props,
        news: props,
        output,
        oldBindings: [],
        newBindings: [],
      });
      const changed = yield* diff({
        id: 'operations.catalog-activation',
        fqn: 'fixture::operations.catalog-activation',
        instanceId: 'fixture',
        olds: props,
        news: { ...props, revision: 'activation-r2', sequence: '2' },
        output,
        oldBindings: [],
        newBindings: [],
      });
      const revivedStable = yield* diff({
        id: 'operations.catalog-activation',
        fqn: 'fixture::operations.catalog-activation',
        instanceId: 'fixture',
        olds: props,
        news: { ...props, revision: 'activation-r1', sequence: '1' },
        output: { revision: 'activation-r1', sequence: '2' },
        oldBindings: [],
        newBindings: [],
      });
      const higherIntentUpdate = yield* diff({
        id: 'operations.catalog-activation',
        fqn: 'fixture::operations.catalog-activation',
        instanceId: 'fixture',
        olds: props,
        news: { ...props, revision: 'activation-r1', sequence: '3' },
        output: { revision: 'activation-r1', sequence: '2' },
        oldBindings: [],
        newBindings: [],
      });
      return { stable, changed, revivedStable, higherIntentUpdate };
    }).pipe(Effect.provide(layer)));

    expect(result.stable).toEqual({
      action: 'update',
      stables: ['revision', 'sequence'],
    });
    expect(result.changed).toEqual({ action: 'update' });
    expect(result.revivedStable).toEqual({
      action: 'update',
      stables: ['revision', 'sequence'],
    });
    expect(result.higherIntentUpdate).toEqual({ action: 'update' });
  });

  it('revives an equal-intent draining revision automatically while keeping strictly newer active deploys protected unless opted in', async () => {
    const engine = new PGlite();
    try {
      const sql = pgliteSql(engine);
      for (const statement of [...applicationAuthorityPostgresSchemaStatements, ...applicationOperationalObservationPostgresSchemaStatements]) {
        await engine.exec(statement);
      }
      const activate = async (
        node: Awaited<ReturnType<typeof compiled>>['node'],
        sequence: string,
        extra: { readonly reviveSuperseded?: boolean; readonly now?: () => number } = {},
      ) => activateApplicationOperationCatalog({
        node,
        props: operationCatalogActivationProps(node, sequence, []),
        openDatabase: async () => ({ sql, close: async () => {} }),
        assertLeaseCurrent: async () => {},
        ...extra,
      });
      const verify = (document: ApplicationOperationCatalog, intent: number) => createApplicationOperationAuthorityRuntime({
        sql, application: 'activation', catalog: document, catalogHeaderCacheTtlMs: 0,
        schemaMode: 'verify', catalogActivation: 'verify', activationIntent: intent,
      }).prepare();

      const first = catalog('activation-r1', 'sha256:output-r1');
      const second = catalog('activation-r2', 'sha256:output-r2');
      const r1 = await compiled(first);
      const r2 = await compiled(second);

      // 1. r1 activated with intent 1 -> r2 activated without intent (inherits intent 1; r1 becomes draining).
      await expect(activate(r1.node, '1')).resolves.toEqual({ revision: 'activation-r1', sequence: '1' });
      await createApplicationOperationAuthorityRuntime({
        sql, application: 'activation', catalog: second, catalogHeaderCacheTtlMs: 0,
      }).prepare();
      await expect(verify(second, 1)).resolves.toMatchObject({ revision: 'activation-r2', state: 'active', activationIntent: 1 });

      // Direct runtime prepare() with stale intent 1 remains strictly rejected.
      await expect(createApplicationOperationAuthorityRuntime({
        sql, application: 'activation', catalog: first, catalogHeaderCacheTtlMs: 0, activationIntent: 1,
      }).prepare()).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });

      // Declarative activateApplicationOperationCatalog for r1 with sequence '1' revives r1 with intent > 1 (even if clock trails).
      const revived = await activate(r1.node, '1', { now: () => 0 });
      expect(revived).toEqual({ revision: 'activation-r1', sequence: '2' });
      await expect(verify(first, 2)).resolves.toMatchObject({ revision: 'activation-r1', state: 'active', activationIntent: 2 });

      // Subsequent no-op deploy with stale IntentState sequence '1' preserves the active DB intent '2'.
      await expect(activate(r1.node, '1')).resolves.toEqual({ revision: 'activation-r1', sequence: '2' });

      // 2. r2 activated with strictly newer intent 3 -> r1 with sequence '1' (default reviveSuperseded: false) STILL throws CATALOG_SUPERSEDED.
      await expect(activate(r2.node, '3')).resolves.toEqual({ revision: 'activation-r2', sequence: '3' });
      await expect(activate(r1.node, '1')).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
      await expect(verify(second, 3)).resolves.toMatchObject({ revision: 'activation-r2', state: 'active', activationIntent: 3 });

      // 3. Explicit reviveSuperseded: true revives r1 above intent 3 and returns the bumped sequence.
      const rolledBack = await activate(r1.node, '1', { reviveSuperseded: true, now: () => 1 });
      expect(rolledBack).toEqual({ revision: 'activation-r1', sequence: '4' });
      await expect(verify(first, 4)).resolves.toMatchObject({ revision: 'activation-r1', state: 'active', activationIntent: 4 });
    } finally {
      await engine.close();
    }
  });
});

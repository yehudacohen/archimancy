// typecast-file-boundary: PGlite SQL adapter and generated query model handles intentionally bridge erased runtime tables and typed assertions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { emitGeneratedApplicationReactive } from '../../compiler/src/application-reactive/index.js';
import { PGlite } from '@electric-sql/pglite';
import { type } from 'arktype';
import { eq, getTableColumns } from 'drizzle-orm';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { app, applicationGraphFor, postgres, trustedContext } from '../src/index.js';
import {
  applicationPostgresSqlModelReadClients,
  createApplicationQueryModelHandle,
  withApplicationNativeModelReadClients,
} from '../src/query-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import {
  applicationAdmittedContextDigest,
  applicationRelationalChangeScopes,
} from '../src/relational-runtime.js';

function pgliteSql(engine: PGlite): ApplicationPostgresSql {
  return {
    async unsafe(query, parameters = []) {
      return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
    async begin(operation) {
      return engine.transaction(async (tx) => operation({
        async unsafe(query, parameters = []) {
          return (await tx.query<Record<string, unknown>>(query, [...parameters])).rows;
        },
        json: (value) => JSON.stringify(value),
      }));
    },
    json: (value) => JSON.stringify(value),
    async end() {},
  };
}

const emissionArticles = pgTable('view_read_articles', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  category: text('category').notNull(),
});
const emissionApplication = app('view-read-clients', { namespace: 'view-read-clients' });
const emissionDatabase = emissionApplication.database.postgres('articles', {
  schema: { articles: emissionArticles },
});
const EmissionArticle = emissionApplication.model(emissionArticles, {
  name: 'Article',
  database: emissionDatabase,
});

const emissionById = EmissionArticle.view(
  {
    database: emissionDatabase,
    input: type({ id: 'string' }),
    output: type({ id: 'string', title: 'string' }).or('null'),
    authorize: () => true,
  },
  async function byId(input) {
    const found = await EmissionArticle.get(input.id);
    return found ? { id: found.identity, title: found.value.title } : null;
  },
);
const emissionByCategorySql = EmissionArticle.view(
  {
    database: emissionDatabase,
    input: type({ category: 'string' }),
    output: type({ id: 'string', title: 'string' }).array(),
    authorize: () => true,
  },
  async function byCategorySql(input, context) {
    const rows = await context.database(emissionDatabase)
      .select({ id: EmissionArticle.id, title: EmissionArticle.title })
      .from(EmissionArticle)
      .where(eq(EmissionArticle.category, input.category));
    return rows;
  },
);

emissionApplication.gateway('reads', {
  queries: [emissionById, emissionByCategorySql],
  deployment: {
    namespace: 'view-read-clients',
    cursorSecret: { name: 'reads-cursor', key: 'key' },
    authenticate: async () => {
      throw new Error('Neutral emission fixture denies unauthenticated callers.');
    },
  },
});

describe('Model.view native model read clients', () => {
  it('emits withApplicationNativeModelReadClients and createApplicationQueryModelHandle for Model.view while preserving Drizzle SQL views', async () => {
    const graph = applicationGraphFor(emissionApplication);
    if (!graph) throw new Error('Expected compiled application graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-view-read-clients-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({
        graph,
        outDir,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Expected queryGateway artifact.');
      const gatewayDir = dirname(gateway.sourcePath);
      const gatewaySource = await readFile(join(gatewayDir, 'gateway.generated.ts'), 'utf8');
      expect(gatewaySource).toContain('applicationPostgresSqlModelReadClients');
      expect(gatewaySource).toContain('withApplicationNativeModelReadClients');
      expect(gatewaySource).toContain('applicationRelationalChangeScopes');
      expect(gatewaySource).not.toContain('@archimancy/archimancy/managed-model-postgres-runtime');

      // Both views remain wired: Model.get view and Drizzle SQL view coexist cleanly.
      expect(gatewaySource).toContain('"Article.byId"');
      expect(gatewaySource).toContain('"Article.byCategorySql"');

      // The emitted Model.view callback lowers Article via createApplicationQueryModelHandle.
      const runModuleMatches = [
        ...gatewaySource.matchAll(/from '\.\/(run-[a-f0-9]+)\.generated\.js'/gu),
      ];
      const moduleFiles = [...new Set(runModuleMatches.map((match) => `${match[1]}.generated.ts`))];
      expect(moduleFiles.length).toBeGreaterThanOrEqual(2);
      const callbackSources = await Promise.all(
        moduleFiles.map((fileName) => readFile(join(gatewayDir, fileName), 'utf8')),
      );
      expect(callbackSources.some((source) => source.includes('createApplicationQueryModelHandle('))).toBe(true);
    } finally {
      await rm(outDir, { recursive: true, force: true });
    }
  }, 60_000);

  it('executes Model.get, Model.require, Model.find, and Model.findPage through createApplicationQueryModelHandle with RLS enforcement and read-only mutation refusal', async () => {
    const engine = new PGlite();
    try {
      const sql = pgliteSql(engine);
      await engine.exec(`
        CREATE TABLE public.view_items (
          id text PRIMARY KEY,
          tenant_id text NOT NULL,
          title text NOT NULL,
          category text NOT NULL
        );
        INSERT INTO public.view_items (id, tenant_id, title, category) VALUES
          ('item-1', 'tenant-a', 'First Guide', 'docs'),
          ('item-2', 'tenant-a', 'Second Guide', 'docs'),
          ('item-3', 'tenant-a', 'Release Note', 'news'),
          ('item-4', 'tenant-b', 'Other Tenant Doc', 'docs');
      `);

      const tenantId = trustedContext('tenantId', { schema: type('string') });
      const items = pgTable('view_items', {
        id: text('id').primaryKey(),
        tenantId: text('tenant_id').notNull(),
        title: text('title').notNull(),
        category: text('category').notNull(),
      });
      const application = app('view-read-pglite', { namespace: 'view-read-pglite' });
      const database = application.database.postgres('items', {
        schema: { items },
        access: postgres.rls({ context: tenantId, setting: 'app.tenant_id', column: 'tenantId' }),
      });
      application.model(items, { name: 'Item', database });
      const graph = applicationGraphFor(application);
      const modelNode = graph?.nodes.find(
        (node) => node.kind === 'model' && node.name === 'Item',
      );
      if (!modelNode || modelNode.kind !== 'model' || !modelNode.runtime) {
        throw new Error('Expected Item model runtime contract.');
      }

      // Lowered query handle preserves Drizzle columns and defines non-enumerable read methods.
      const rawItemsTable = pgTable('view_items', {
        id: text('id').primaryKey(),
        tenantId: text('tenant_id').notNull(),
        title: text('title').notNull(),
        category: text('category').notNull(),
      });
      const QueryItem = createApplicationQueryModelHandle(rawItemsTable, {
        kind: 'applicationModelFacet',
        name: 'Item',
        provider: 'postgres',
        native: 'drizzle-table',
        database: 'items',
      }) as typeof items & {
        get(id: string): Promise<{ identity: string; value: { id: string; tenantId: string; title: string; category: string } } | undefined>;
        require(id: string): Promise<{ identity: string; value: { id: string; tenantId: string; title: string; category: string } }>;
        find(options: { readonly where?: Partial<{ id: string; tenantId: string; title: string; category: string }>; readonly limit: number }): Promise<readonly { identity: string; value: { id: string; tenantId: string; title: string; category: string } }[]>;
        findPage(options: { readonly where?: Partial<{ id: string; tenantId: string; title: string; category: string }>; readonly limit: number; readonly cursor?: unknown }): Promise<{ readonly items: readonly { identity: string; value: { id: string; tenantId: string; title: string; category: string } }[]; readonly nextCursor?: unknown }>;
      };

      expect(Object.keys(getTableColumns(QueryItem))).toEqual([
        'id',
        'tenantId',
        'title',
        'category',
      ]);
      expect(Object.keys(QueryItem)).not.toContain('get');
      expect('edit' in QueryItem).toBe(false);
      expect('insert' in QueryItem).toBe(false);
      expect('delete' in QueryItem).toBe(false);

      const secret = 'pglite-view-read-context-secret-with-at-least-32-bytes';
      const admittedContext = {
        values: { tenantId: 'tenant-a' },
        digestSecret: secret,
      };
      const readContext = {
        values: admittedContext.values,
        digest: applicationAdmittedContextDigest(admittedContext),
        changeScopes: applicationRelationalChangeScopes(admittedContext),
      };
      const clients = applicationPostgresSqlModelReadClients(
        sql,
        [modelNode.runtime],
        readContext,
      );

      // Mutations through the read client fail closed.
      expect(() => clients.Item?.create({} as never)).toThrow(/archimancy-function-native-read-client-mutation/);

      let escapedCursor: unknown;
      await withApplicationNativeModelReadClients(clients, async () => {
        const fetched = await QueryItem.get('item-1');
        expect(fetched?.identity).toBe('item-1');
        expect(fetched?.value.title).toBe('First Guide');

        const required = await QueryItem.require('item-2');
        expect(required.value.title).toBe('Second Guide');
        await expect(QueryItem.require('missing-id')).rejects.toThrow();

        const docs = await QueryItem.find({ where: { category: 'docs', tenantId: 'tenant-a' }, limit: 10 });
        expect(docs.map((row) => row.identity).sort()).toEqual(['item-1', 'item-2']);

        const page1 = await QueryItem.findPage({ where: { tenantId: 'tenant-a' }, limit: 2 });
        expect(page1.items).toHaveLength(2);
        expect(page1.nextCursor).toBeDefined();
        escapedCursor = page1.nextCursor;

        const page2 = await QueryItem.findPage({
          where: { tenantId: 'tenant-a' },
          limit: 2,
          ...(page1.nextCursor ? { cursor: page1.nextCursor } : {}),
        });
        expect(page2.items).toHaveLength(1);
        expect(page2.nextCursor).toBeUndefined();
      });

      // A findPage continuation cannot outlive its view invocation.
      if (escapedCursor) {
        await expect(
          withApplicationNativeModelReadClients(clients, () =>
            QueryItem.findPage({ where: { tenantId: 'tenant-a' }, limit: 2, cursor: escapedCursor }),
          ),
        ).rejects.toThrow();
      }

      // Missing required trusted context fails closed on RLS-scoped models.
      const missingContext = {
        values: {},
        digestSecret: secret,
      };
      const missingClients = applicationPostgresSqlModelReadClients(
        sql,
        [modelNode.runtime],
        {
          values: missingContext.values,
          digest: applicationAdmittedContextDigest(missingContext),
          changeScopes: applicationRelationalChangeScopes(missingContext),
        },
      );
      await expect(
        withApplicationNativeModelReadClients(missingClients, () => QueryItem.get('item-1')),
      ).rejects.toThrow(/archimancy-command-trusted-context-missing/);
    } finally {
      await engine.close();
    }
  }, 30_000);
});

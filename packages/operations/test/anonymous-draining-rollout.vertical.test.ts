import type { ApplicationOperationCatalog, ApplicationOperationDescriptor } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  ApplicationOperationCatalogManager,
  PostgresApplicationOperationCatalogRepository,
  applicationAuthorityPostgresSchemaStatements,
  applicationOperationalObservationPostgresSchemaStatements,
  createApplicationOperationAuthorityRuntime,
} from '../src/index.js';

function createPgliteSql(engine: PGlite, options: { readonly trackWrites?: string[]; readonly rejectWrites?: boolean } = {}): ApplicationAuthorityPostgresSql {
  const execute = async (query: string, parameters: readonly unknown[] = []) => {
    const normalized = query.trim().toUpperCase();
    const isWrite = /^(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE)\b/u.test(normalized);
    if (isWrite) {
      options.trackWrites?.push(query.trim().slice(0, 80));
      if (options.rejectWrites) {
        throw Object.assign(new Error('cannot execute write in a read-only transaction'), { code: '25006' });
      }
    }
    return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
  };
  return {
    unsafe: execute,
    async begin(work) {
      await engine.exec('BEGIN');
      try {
        const result = await work({ unsafe: execute });
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

async function createSeededDatabase() {
  const engine = new PGlite();
  for (const statement of [...applicationAuthorityPostgresSchemaStatements, ...applicationOperationalObservationPostgresSchemaStatements]) {
    await engine.exec(statement);
  }
  return engine;
}

function publicQueryOperation(overrides: Partial<Omit<ApplicationOperationDescriptor, 'authority'>> & {
  readonly authority?: Partial<ApplicationOperationDescriptor['authority']>;
} = {}): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://queries/items/list',
    version: 'v1',
    name: 'listItems',
    kind: 'query',
    input: { digest: 'sha256:input-r1', schema: { type: 'object' } },
    output: { digest: 'sha256:output-r1', schema: { type: 'object' } },
    errors: {},
    ...overrides,
    authority: {
      classification: 'public',
      anonymousAccess: true,
      grantable: false,
      delegable: false,
      checks: ['admission', 'execution'],
      defaultScope: { kind: 'all' },
      audiences: ['catalog-gateway', 'partner-gateway'],
      transports: ['http', 'mcp'],
      ...overrides.authority,
    },
    transports: overrides.transports ?? [{ id: 'Items.list.v1', transport: 'http' }],
    placement: overrides.placement ?? { nodeId: 'query.items.list', runtime: 'server' },
  };
}

function publicIntakeOperation(overrides: Partial<ApplicationOperationDescriptor> = {}): ApplicationOperationDescriptor {
  return {
    apiVersion: 'archimancy.operation/v1alpha1',
    id: 'archimancy://models/Lead/operations/submit',
    version: 'v1',
    name: 'submit',
    kind: 'model.create',
    input: { digest: 'sha256:intake-r1', schema: { type: 'object' } },
    output: { digest: 'sha256:intake-out-r1', schema: { type: 'object' } },
    errors: {},
    authority: {
      classification: 'public',
      anonymousAccess: true,
      grantable: false,
      delegable: false,
      checks: ['admission', 'execution'],
      defaultScope: { kind: 'all' },
      audiences: ['intake-gateway'],
      transports: ['http'],
    },
    transports: [{ id: 'Lead.submit.v1', transport: 'http' }],
    placement: { nodeId: 'command.lead.submit', runtime: 'server' },
    ...overrides,
  };
}

function makeCatalog(revision: string, operations: readonly ApplicationOperationDescriptor[], predecessor?: string): ApplicationOperationCatalog {
  return {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application: 'storefront',
    revision,
    digest: `sha256:${revision}`,
    state: 'proposed',
    operations,
    ...(predecessor ? { predecessor } : {}),
  };
}

describe('anonymous admission and authorization across draining catalog revisions', () => {
  it('keeps readOnly and read-write incumbent runtimes serving anonymous queries while draining, with zero writes in readOnly mode', async () => {
    const engine = await createSeededDatabase();
    try {
      const rwSql = createPgliteSql(engine);
      const writes: string[] = [];
      const roSql = createPgliteSql(engine, { trackWrites: writes, rejectWrites: true });
      const queryR1 = publicQueryOperation();
      const unchangedR1 = publicQueryOperation({
        id: 'archimancy://queries/items/health',
        name: 'health',
      });
      const r1 = makeCatalog('rev-1', [queryR1, unchangedR1]);
      const r2 = makeCatalog('rev-2', [
        publicQueryOperation({
          version: 'v2',
          input: { digest: 'sha256:input-r2', schema: { type: 'object', properties: { page: { type: 'number' } } } },
          output: { digest: 'sha256:output-r2', schema: { type: 'object', properties: { total: { type: 'number' } } } },
        }),
        unchangedR1,
      ], 'rev-1');

      const deployer = createApplicationOperationAuthorityRuntime({ sql: rwSql, application: 'storefront', catalog: r1, catalogHeaderCacheTtlMs: 0 });
      await deployer.prepare();

      const roIncumbent = createApplicationOperationAuthorityRuntime({
        sql: roSql,
        application: 'storefront',
        catalog: r1,
        schemaMode: 'verify',
        readOnly: true,
        catalogHeaderCacheTtlMs: 0,
      });
      await roIncumbent.prepare();

      const request = {
        operationId: queryR1.id,
        audience: 'catalog-gateway',
        inputDigest: 'sha256:req',
        trustedContextDigest: 'sha256:ctx',
      };
      const unchangedRequest = {
        operationId: unchangedR1.id,
        audience: 'catalog-gateway',
        inputDigest: 'sha256:req-unchanged',
        trustedContextDigest: 'sha256:ctx',
      };

      const preCutoverUnchanged = await roIncumbent.admitAnonymousQuery(unchangedRequest);
      expect(preCutoverUnchanged.catalogRevision).toBe('rev-1');

      // Activate rev-2 so rev-1 moves to draining.
      await createApplicationOperationAuthorityRuntime({ sql: rwSql, application: 'storefront', catalog: r2, catalogHeaderCacheTtlMs: 0 }).prepare();
      writes.length = 0;

      // Both evolved and unchanged operations keep serving seamlessly in readOnly mode without any SQL write.
      const principal = await roIncumbent.admitAnonymousQuery(request);
      expect(principal.catalogRevision).toBe('rev-1');
      await expect(roIncumbent.authorizeAnonymousQuery({
        ...request,
        principal,
        target: { kind: 'all' },
        transport: 'http',
      })).resolves.toMatchObject({ catalogRevision: 'rev-1', principal: { kind: 'anonymous' } });

      // An in-flight principal minted before cutover on an identical operation also remains valid while rev-1 drains.
      await expect(roIncumbent.authorizeAnonymousQuery({
        ...unchangedRequest,
        principal: preCutoverUnchanged,
        target: { kind: 'all' },
        transport: 'http',
      })).resolves.toMatchObject({ catalogRevision: 'rev-1', principal: { kind: 'anonymous' } });
      expect(writes).toEqual([]);

      // Retiring rev-1 closes anonymous admission for the evolved operation.
      const repo = new PostgresApplicationOperationCatalogRepository(rwSql, undefined, undefined, { headerCacheTtlMs: 0 });
      await new ApplicationOperationCatalogManager(repo).retire('storefront', 'rev-1');
      await expect(roIncumbent.admitAnonymousQuery(request)).rejects.toThrow(
        'generated operation contract rev-1/sha256:rev-1 does not match active catalog rev-2/sha256:rev-2',
      );
      await expect(roIncumbent.authorizeAnonymousQuery({
        ...unchangedRequest,
        principal: preCutoverUnchanged,
        target: { kind: 'all' },
        transport: 'http',
      })).resolves.toBe(false);
    } finally {
      await engine.close();
    }
  });

  it('keeps anonymous intake working while draining when the active revision evolves input schema', async () => {
    const engine = await createSeededDatabase();
    try {
      const sql = createPgliteSql(engine);
      const intakeR1 = publicIntakeOperation();
      const r1 = makeCatalog('intake-r1', [intakeR1]);
      const r2 = makeCatalog('intake-r2', [
        publicIntakeOperation({
          version: 'v2',
          input: { digest: 'sha256:intake-r2', schema: { type: 'object', properties: { note: { type: 'string' } } } },
        }),
      ], 'intake-r1');

      const incumbent = createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r1, catalogHeaderCacheTtlMs: 0 });
      await incumbent.prepare();
      await createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r2, catalogHeaderCacheTtlMs: 0 }).prepare();

      const admit = {
        operationId: intakeR1.id,
        audience: 'intake-gateway',
        trustedContextDigest: 'sha256:ctx',
      };
      const principal = await incumbent.admitAnonymousIntake(admit);
      expect(principal.catalogRevision).toBe('intake-r1');
      await expect(incumbent.authorizeAnonymousIntake({
        ...admit,
        principal,
        inputDigest: 'sha256:body',
        target: { kind: 'all' },
        transport: 'http',
      })).resolves.toMatchObject({ allowed: true, receipt: { catalogRevision: 'intake-r1' } });
    } finally {
      await engine.close();
    }
  });

  it('fails closed immediately on draining revisions when the active catalog narrows or revokes anonymous access', async () => {
    const cases: readonly { readonly name: string; readonly nextOps: readonly ApplicationOperationDescriptor[]; readonly audience?: string; readonly transport?: 'http' | 'mcp' }[] = [
      {
        name: 'anonymousAccess disabled',
        nextOps: [{
          ...publicQueryOperation(),
          authority: {
            classification: 'public',
            grantable: false,
            delegable: false,
            checks: ['admission', 'execution'],
            defaultScope: { kind: 'all' },
            audiences: ['catalog-gateway', 'partner-gateway'],
            transports: ['http', 'mcp'],
          },
        }],
      },
      {
        name: 'classification changed away from public',
        nextOps: [{
          ...publicQueryOperation(),
          authority: {
            classification: 'assigned',
            grantable: false,
            delegable: false,
            checks: ['admission', 'execution'],
            defaultScope: { kind: 'all' },
            audiences: ['catalog-gateway', 'partner-gateway'],
            transports: ['http', 'mcp'],
          },
        }],
      },
      {
        name: 'operation removed',
        nextOps: [],
      },
      {
        name: 'audience narrowed',
        nextOps: [publicQueryOperation({ authority: { audiences: ['partner-gateway'] } })],
        audience: 'catalog-gateway',
      },
      {
        name: 'transport narrowed',
        nextOps: [publicQueryOperation({ authority: { transports: ['http'] } })],
        transport: 'mcp',
      },
      {
        name: 'defaultScope changed',
        nextOps: [publicQueryOperation({
          authority: {
            defaultScope: { kind: 'compare', field: 'tenant', operator: 'eq', value: { kind: 'literal', value: 'public' } },
          },
        })],
      },
      {
        name: 'authority check added',
        nextOps: [publicQueryOperation({
          authority: { checks: ['admission', 'execution', 'pre-commit'] },
        })],
      },
      {
        name: 'transport binding removed',
        nextOps: [publicQueryOperation({ transports: [] })],
      },
    ];

    for (const scenario of cases) {
      const engine = await createSeededDatabase();
      try {
        const sql = createPgliteSql(engine);
        const queryR1 = publicQueryOperation();
        const r1 = makeCatalog('rev-1', [queryR1]);
        const r2 = makeCatalog('rev-2', scenario.nextOps, 'rev-1');
        const incumbent = createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r1, catalogHeaderCacheTtlMs: 0 });
        await incumbent.prepare();
        const audience = scenario.audience ?? 'catalog-gateway';
        const request = {
          operationId: queryR1.id,
          audience,
          inputDigest: 'sha256:req',
          trustedContextDigest: 'sha256:ctx',
        };
        const preCutover = await incumbent.admitAnonymousQuery(request);

        await createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r2, catalogHeaderCacheTtlMs: 0 }).prepare();

        if (scenario.transport) {
          await expect(incumbent.authorizeAnonymousQuery({
            ...request,
            principal: preCutover,
            target: { kind: 'all' },
            transport: scenario.transport,
          })).rejects.toThrow('generated operation contract rev-1/sha256:rev-1 does not match active catalog rev-2/sha256:rev-2');
        } else {
          await expect(incumbent.admitAnonymousQuery(request), scenario.name).rejects.toThrow(
            'generated operation contract rev-1/sha256:rev-1 does not match active catalog rev-2/sha256:rev-2',
          );
          await expect(incumbent.authorizeAnonymousQuery({
            ...request,
            principal: preCutover,
            target: { kind: 'all' },
            transport: 'http',
          }), scenario.name).rejects.toThrow(
            'generated operation contract rev-1/sha256:rev-1 does not match active catalog rev-2/sha256:rev-2',
          );
        }
      } finally {
        await engine.close();
      }
    }
  });

  it('fails closed when an active catalog mutates route method or path on a draining transport binding', async () => {
    const mutations: readonly { readonly name: string; readonly route: { readonly name: string; readonly method: 'GET' | 'POST'; readonly path: string } }[] = [
      { name: 'route path changed', route: { name: 'list', method: 'GET', path: '/v2/items' } },
      { name: 'route method changed', route: { name: 'list', method: 'POST', path: '/v1/items' } },
    ];
    for (const mutation of mutations) {
      const engine = await createSeededDatabase();
      try {
        const sql = createPgliteSql(engine);
        const queryR1 = publicQueryOperation({
          transports: [{ id: 'Items.list.v1', transport: 'http', route: { name: 'list', method: 'GET', path: '/v1/items' } }],
        });
        const r1 = makeCatalog('rev-1', [queryR1]);
        const r2 = makeCatalog('rev-2', [publicQueryOperation({
          transports: [{ id: 'Items.list.v1', transport: 'http', route: mutation.route }],
        })], 'rev-1');
        const incumbent = createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r1, catalogHeaderCacheTtlMs: 0 });
        await incumbent.prepare();
        const request = {
          operationId: queryR1.id,
          audience: 'catalog-gateway',
          inputDigest: 'sha256:req',
          trustedContextDigest: 'sha256:ctx',
        };
        const preCutover = await incumbent.admitAnonymousQuery(request);
        await createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r2, catalogHeaderCacheTtlMs: 0 }).prepare();

        await expect(incumbent.admitAnonymousQuery(request), mutation.name).rejects.toThrow(
          'generated operation contract rev-1/sha256:rev-1 does not match active catalog rev-2/sha256:rev-2',
        );
        await expect(incumbent.authorizeAnonymousQuery({
          ...request,
          principal: preCutover,
          target: { kind: 'all' },
          transport: 'http',
        }), mutation.name).rejects.toThrow(
          'generated operation contract rev-1/sha256:rev-1 does not match active catalog rev-2/sha256:rev-2',
        );
      } finally {
        await engine.close();
      }
    }
  });

  it('keeps serving draining revisions when the active catalog adds a transport binding or removes an authority check', async () => {
    const engine = await createSeededDatabase();
    try {
      const sql = createPgliteSql(engine);
      const httpBinding = { id: 'Items.list.v1', transport: 'http' as const, route: { name: 'list', method: 'GET' as const, path: '/v1/items' } };
      const queryR1 = publicQueryOperation({
        authority: { checks: ['admission', 'execution'] },
        transports: [httpBinding],
      });
      const r1 = makeCatalog('rev-1', [queryR1]);
      const r2 = makeCatalog('rev-2', [publicQueryOperation({
        version: 'v2',
        input: { digest: 'sha256:input-r2', schema: { type: 'object', properties: { cursor: { type: 'string' } } } },
        authority: { checks: ['admission'] },
        transports: [
          httpBinding,
          { id: 'Items.list.alias.v2', transport: 'http', route: { name: 'listAlias', method: 'GET', path: '/v2/items' } },
        ],
      })], 'rev-1');

      const incumbent = createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r1, catalogHeaderCacheTtlMs: 0 });
      await incumbent.prepare();
      await createApplicationOperationAuthorityRuntime({ sql, application: 'storefront', catalog: r2, catalogHeaderCacheTtlMs: 0 }).prepare();

      const request = {
        operationId: queryR1.id,
        audience: 'catalog-gateway',
        inputDigest: 'sha256:req',
        trustedContextDigest: 'sha256:ctx',
      };
      const principal = await incumbent.admitAnonymousQuery(request);
      expect(principal.catalogRevision).toBe('rev-1');
      await expect(incumbent.authorizeAnonymousQuery({
        ...request,
        principal,
        target: { kind: 'all' },
        transport: 'http',
      })).resolves.toMatchObject({ catalogRevision: 'rev-1', principal: { kind: 'anonymous' } });
    } finally {
      await engine.close();
    }
  });
});

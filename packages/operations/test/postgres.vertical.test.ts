// typecast-file-boundary: PostgreSQL repository doubles expose erased rows so durable authority decoding and transaction behavior can be verified.
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import type {
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationPermissionRecord,
} from '@archimancy/core';
import {
  ApplicationAuthorityService,
  createApplicationOperationAuthorityRuntime,
  ApplicationOperationCatalogManager,
  PostgresApplicationOperationalObservationRepository,
  PostgresApplicationAuthorityRepository,
  PostgresApplicationOperationCatalogRepository,
  prepareApplicationAuthorityPostgres,
  type ApplicationAuthorityPostgresSql,
} from '../src/index.js';
import {
  cachedCatalogRevisions,
  retainOnlyActiveCachedCatalog,
} from '../src/catalog-cache-control.js';

describe('PostgreSQL operation authority repositories', () => {
  it('serializes authority transitions under an application-scoped advisory transaction lock', async () => {
    const sql = new AuthoritySqlFixture();
    const repository = new PostgresApplicationAuthorityRepository(sql, 'chirp');
    await repository.prepare();
    const authority = new ApplicationAuthorityService(repository);
    const permission: ApplicationPermissionRecord = {
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'permission:post.read',
      name: 'post-read',
      origin: 'runtime',
      catalogRevision: 'r1',
      operationIds: ['archimancy://models/Post/operations/read'],
      scope: { kind: 'all' },
      grantable: true,
      createdAt: '2026-07-29T00:00:00.000Z',
    };

    await authority.createRuntimePermission(permission);

    expect((await repository.snapshot()).permissions).toEqual([permission]);
    expect(sql.queries.some(({ query, parameters }) =>
      query.includes('pg_advisory_xact_lock') && parameters?.[0] === 'archimancy.authority:chirp')).toBe(true);
    expect(sql.queries.filter(({ query }) => query.includes('CREATE TABLE IF NOT EXISTS'))).toHaveLength(5);
    expect(sql.queries.some(({ query }) =>
      query.includes('archimancy_authority_audit_occurred_at_idx'))).toBe(true);
  });

  it('serializes catalog activation and retains explicit durable references', async () => {
    const sql = new AuthoritySqlFixture();
    await prepareApplicationAuthorityPostgres(sql);
    const repository = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, { headerCacheTtlMs: 0 });
    const manager = new ApplicationOperationCatalogManager(repository, {
      now: () => '2026-07-29T00:00:00.000Z',
    });
    const catalog: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'r1',
      digest: 'sha256:r1',
      state: 'proposed',
      operations: [{
        apiVersion: 'archimancy.operation/v1alpha1',
        id: 'archimancy://models/Post/operations/read',
        version: 'v1',
        name: 'read',
        kind: 'model.read',
        input: { digest: 'sha256:input', schema: {} },
        output: { digest: 'sha256:output', schema: {} },
        errors: {},
        authority: {
          classification: 'public',
          grantable: false,
          delegable: false,
          checks: ['execution'],
          defaultScope: { kind: 'all' },
        },
        transports: [],
        placement: { nodeId: 'model.post', runtime: 'server' },
      }],
    };

    await manager.stage(catalog);
    await manager.activate('chirp', 'r1');
    await repository.putReference('chirp', 'r1', 'session', 'session-1');

    expect((await repository.get('chirp', 'r1'))?.state).toBe('active');
    expect(await repository.references('chirp', 'r1')).toEqual({
      grantIds: [],
      envelopeIds: [],
      workflowIds: [],
      sessionIds: ['session-1'],
      operationIdsByReference: {
        'session:session-1': [],
      },
    });
    expect(sql.queries.some(({ query, parameters }) =>
      query.includes('pg_advisory_xact_lock') && parameters?.[0] === 'archimancy.catalog:chirp')).toBe(true);
    expect(sql.queries.some(({ query, parameters }) =>
      query.includes('pg_try_advisory_xact_lock') && parameters?.[0] === 'archimancy.catalog.prepare:chirp')).toBe(true);
  });

  it('admits, authorizes, references, and revalidates protected work through one generated-runtime facade', async () => {
    const sql = new AuthoritySqlFixture();
    const catalog: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'runtime-r1',
      digest: 'sha256:runtime-r1',
      state: 'proposed',
      operations: [{
        apiVersion: 'archimancy.operation/v1alpha1',
        id: 'archimancy://models/Post/operations/publish',
        version: 'v1',
        name: 'publish',
        kind: 'model.operation',
        input: { digest: 'sha256:input', schema: {} },
        output: { digest: 'sha256:output', schema: {} },
        errors: {},
        authority: {
          classification: 'public',
          grantable: false,
          delegable: false,
          checks: ['admission', 'execution', 'pre-commit', 'result-read'],
          defaultScope: { kind: 'all' },
          audiences: ['chirp-api'],
          transports: ['http'],
        },
        transports: [{ id: 'posts.publish.v1', transport: 'http' }],
        placement: { nodeId: 'handler.publish', runtime: 'command-processor' },
      }],
    };
    const runtime = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'chirp',
      catalog,
    });
    const active = await runtime.prepare();
    const verificationStart = sql.queries.length;
    const migratedRuntime = createApplicationOperationAuthorityRuntime({
      sql, application: 'chirp', catalog, schemaMode: 'verify',
    });
    await expect(migratedRuntime.prepare()).resolves.toMatchObject({ revision: active.revision });
    const verification = sql.queries.slice(verificationStart).map(({ query }) => query);
    expect(verification.some(query => query.includes('FROM archimancy_authority_audit LIMIT 0'))).toBe(true);
    expect(verification.some(query => /CREATE TABLE|CREATE INDEX|ALTER TABLE/u.test(query))).toBe(false);
    const principal = await runtime.admitPrincipal({
      id: 'principal:user-1',
      identity: { id: 'identity:user-1', kind: 'human', issuer: 'test', subject: 'user-1' },
      kind: 'human',
      authenticationMethod: 'session',
      audience: ['chirp-api'],
    }, 'sha256:context');
    const authorization = await runtime.authorize({
      principal,
      operationId: 'archimancy://models/Post/operations/publish',
      target: { kind: 'all' },
      audience: 'chirp-api',
      transport: 'http',
      inputDigest: 'sha256:input',
      trustedContextDigest: 'sha256:context',
      commandId: 'command-1',
      idempotencyKey: 'once',
      targetDigest: 'sha256:post-1',
    });

    expect(active.state).toBe('active');
    expect(principal).toMatchObject({
      catalogRevision: 'runtime-r1',
      authorityRevision: '0',
      trustedContextDigest: 'sha256:context',
    });
    expect(authorization).toMatchObject({ allowed: true });
    if (!authorization.allowed) throw new Error('runtime fixture authorization unexpectedly failed');
    await expect(runtime.admitPrincipal({
      id: 'principal:user-1',
      identity: {
        id: 'identity:user-1',
        kind: 'human',
        issuer: 'test',
        subject: 'user-1',
      },
      kind: 'human',
      authenticationMethod: 'session',
      audience: ['chirp-api'],
    }, 'sha256:context')).resolves.toMatchObject({
      authorityRevision: principal.authorityRevision,
    });
    await expect(runtime.revalidate(
      authorization.receipt,
      'pre-commit',
      'sha256:context',
      sql,
    )).resolves.toMatchObject({ allowed: true });
    await expect(runtime.authorize({
      principal,
      operationId: 'archimancy://models/Post/operations/publish',
      target: { kind: 'all' },
      audience: 'chirp-api',
      transport: 'http',
      inputDigest: 'sha256:input-2',
      trustedContextDigest: 'sha256:context',
      commandId: 'command-2',
      idempotencyKey: 'twice',
      targetDigest: 'sha256:post-2',
    })).resolves.toMatchObject({ allowed: true });
    expect((await new PostgresApplicationOperationCatalogRepository(sql).references('chirp', 'runtime-r1')).envelopeIds).toContain('command-1');
    expect([...sql.operationalObservations.values()].filter(({ id }) =>
      id === 'authority:operation:archimancy://models/Post/operations/publish')).toHaveLength(1);
    expect([...sql.operationalObservations.values()]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          application: 'chirp',
          id: 'authority:operation-catalog',
          domain: 'authority',
          authority: 'canonical',
          state: 'ready',
        }),
        expect.objectContaining({
          application: 'chirp',
          id: 'database:transactional-authority',
          domain: 'database',
          subject: 'TransactionalDatabase',
          authority: 'canonical',
          state: 'ready',
        }),
        expect.objectContaining({
          application: 'chirp',
          id: 'authority:operation:archimancy://models/Post/operations/publish',
          domain: 'authority',
          subject: 'archimancy://models/Post/operations/publish',
          authority: 'canonical',
          state: 'succeeded',
        }),
      ]),
    );
    expect(sql.queries.some(({ query, parameters }) =>
      query.includes('pg_advisory_xact_lock') && parameters?.[0] === 'archimancy.authority:chirp')).toBe(true);
  });

  it('keeps canonical operational observations application-scoped and bounded', async () => {
    const sql = new AuthoritySqlFixture();
    const chirp = new PostgresApplicationOperationalObservationRepository(
      sql,
      'chirp',
    );
    const guestbook = new PostgresApplicationOperationalObservationRepository(
      sql,
      'guestbook',
    );
    await chirp.prepare();
    await chirp.upsert({
      id: 'workflow:publish',
      domain: 'workflow',
      subject: 'PublishPost',
      authority: 'canonical',
      state: 'running',
      source: 'workflow-runtime',
      evidence: { runId: 'run-1', privateInput: 'not-browser-visible' },
      observedAt: '2026-08-01T00:00:00.000Z',
    });
    await guestbook.upsert({
      id: 'workflow:publish',
      domain: 'workflow',
      subject: 'PublishEntry',
      authority: 'canonical',
      state: 'ready',
      source: 'workflow-runtime',
      evidence: {},
      observedAt: '2026-08-01T00:00:01.000Z',
    });

    await expect(chirp.list({ domain: 'workflow', limit: 10 })).resolves.toEqual([
      expect.objectContaining({
        application: 'chirp',
        id: 'workflow:publish',
        subject: 'PublishPost',
        state: 'running',
      }),
    ]);
    await expect(chirp.list({ limit: 0 })).rejects.toThrow(
      'integer from 1 through 1000',
    );
  });

  it('retries authority preparation after a transient PostgreSQL failure and caches only success', async () => {
    const sql = new AuthoritySqlFixture();
    sql.failuresRemaining = 1;
    const runtime = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'retryable',
      catalog: {
        apiVersion: 'archimancy.operationCatalog/v1alpha1',
        application: 'retryable',
        revision: 'retryable-r1',
        digest: 'sha256:retryable-r1',
        state: 'proposed',
        operations: [],
      },
    });

    await expect(runtime.prepare()).rejects.toThrow('transient PostgreSQL startup failure');
    const active = await runtime.prepare();
    const queryCountAfterSuccess = sql.queries.length;

    await expect(runtime.prepare()).resolves.toBe(active);
    expect(active.state).toBe('active');
    expect(sql.queries).toHaveLength(queryCountAfterSuccess);
  });

  it('rejects anonymous admission when the live catalog no longer matches the generated contract', async () => {
    const sql = new AuthoritySqlFixture();
    const operation: ApplicationOperationDescriptor = {
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id: 'archimancy://queries/entries/list' as const,
      version: 'v1',
      name: 'listEntries',
      kind: 'query' as const,
      input: { digest: 'sha256:input', schema: {} },
      output: { digest: 'sha256:output', schema: {} },
      errors: {},
      authority: {
        classification: 'public' as const,
        anonymousAccess: true as const,
        grantable: false,
        delegable: false,
        checks: ['admission' as const, 'execution' as const],
        defaultScope: { kind: 'all' as const },
        audiences: ['catalog-query-gateway'],
        transports: ['http' as const],
      },
      transports: [{ id: 'Entries.list.v1', transport: 'http' as const }],
      placement: { nodeId: 'query.entries.list', runtime: 'server' },
    };
    const catalog: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'catalog',
      revision: 'catalog-r1',
      digest: 'sha256:catalog-r1',
      state: 'proposed',
      operations: [operation],
    };
    const runtime = createApplicationOperationAuthorityRuntime({ sql, application: 'catalog', catalog, catalogHeaderCacheTtlMs: 0 });
    const request = {
      operationId: operation.id,
      audience: 'catalog-query-gateway',
      inputDigest: 'sha256:request',
      trustedContextDigest: 'sha256:empty-context',
    };
    const principal = await runtime.admitAnonymousQuery(request);
    await expect(runtime.authorizeAnonymousQuery({
      ...request,
      principal,
      target: { kind: 'all' },
      transport: 'http',
    })).resolves.toMatchObject({ principal: { kind: 'anonymous' } });

    // A corrupt or incorrectly restored row must fail closed when a revision
    // label is reused for different compiled operation bytes.
    const generatedCatalogDocument = sql.catalogs.get('catalog:catalog-r1');
    if (!generatedCatalogDocument) throw new Error('Expected active generated catalog.');
    const generatedCatalog = JSON.parse(String(generatedCatalogDocument)) as ApplicationOperationCatalog;
    sql.catalogs.set('catalog:catalog-r1', JSON.stringify({
      ...generatedCatalog,
      digest: 'sha256:different-compiled-contract',
    }) as unknown as ApplicationOperationCatalog);
    await expect(runtime.admitAnonymousQuery(request)).rejects.toThrow(
      'generated operation contract catalog-r1/sha256:catalog-r1 does not match active catalog catalog-r1/sha256:different-compiled-contract',
    );
    sql.catalogs.set('catalog:catalog-r1', generatedCatalogDocument);

    const repository = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, { headerCacheTtlMs: 0 });
    const manager = new ApplicationOperationCatalogManager(repository);
    await manager.stage({
      ...catalog,
      revision: 'catalog-r2',
      digest: 'sha256:catalog-r2',
      predecessor: 'catalog-r1',
      operations: [{
        ...operation,
        input: {
          digest: 'sha256:input-r2',
          schema: { type: 'object', properties: { cursor: { type: 'string' } } },
        },
      }],
    });
    // When catalog-r2 activates with an evolved input schema while still public/anonymous,
    // the incumbent catalog-r1 runtime keeps serving its draining revision seamlessly.
    await manager.activate('catalog', 'catalog-r2');
    const drainingPrincipal = await runtime.admitAnonymousQuery(request);
    expect(drainingPrincipal.catalogRevision).toBe('catalog-r1');
    await expect(runtime.authorizeAnonymousQuery({
      ...request,
      principal: drainingPrincipal,
      target: { kind: 'all' },
      transport: 'http',
    })).resolves.toMatchObject({ catalogRevision: 'catalog-r1', principal: { kind: 'anonymous' } });

    // A principal minted before cutover also remains valid while catalog-r1 drains.
    await expect(runtime.authorizeAnonymousQuery({
      ...request,
      principal,
      target: { kind: 'all' },
      transport: 'http',
    })).resolves.toMatchObject({ catalogRevision: 'catalog-r1', principal: { kind: 'anonymous' } });

    // A corrupted digest on the draining row must still fail closed.
    const r1Raw = sql.catalogs.get('catalog:catalog-r1');
    if (!r1Raw) throw new Error('Expected draining catalog-r1.');
    const r1Doc = JSON.parse(String(r1Raw)) as ApplicationOperationCatalog;
    sql.catalogs.set('catalog:catalog-r1', JSON.stringify({
      ...r1Doc,
      digest: 'sha256:corrupted-draining-digest',
    }) as unknown as ApplicationOperationCatalog);
    await expect(runtime.admitAnonymousQuery(request)).rejects.toThrow(
      'generated operation contract catalog-r1/sha256:catalog-r1 does not match active catalog catalog-r2/sha256:catalog-r2',
    );
    sql.catalogs.set('catalog:catalog-r1', r1Raw);

    // Once catalog-r1 retires, the incumbent runtime fails closed.
    await manager.retire('catalog', 'catalog-r1');
    await expect(runtime.admitAnonymousQuery(request)).rejects.toThrow(
      'generated operation contract catalog-r1/sha256:catalog-r1 does not match active catalog catalog-r2/sha256:catalog-r2',
    );
    await expect(runtime.authorizeAnonymousQuery({
      ...request,
      principal,
      target: { kind: 'all' },
      transport: 'http',
    })).rejects.toThrow(
      'generated operation contract catalog-r1/sha256:catalog-r1 does not match active catalog catalog-r2/sha256:catalog-r2',
    );
  });

  it('activates catalogs in deploy-intent order and revives a superseded revision only for a newer intent', async () => {
    const sql = new AuthoritySqlFixture();
    const query = (outputDigest: string): ApplicationOperationDescriptor => ({
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id: 'archimancy://queries/entries/list' as const,
      version: 'v1',
      name: 'listEntries',
      kind: 'query' as const,
      input: { digest: 'sha256:input', schema: {} },
      output: { digest: outputDigest, schema: {} },
      errors: {},
      authority: {
        classification: 'public' as const,
        anonymousAccess: true as const,
        grantable: false,
        delegable: false,
        checks: ['admission' as const, 'execution' as const],
        defaultScope: { kind: 'all' as const },
        audiences: ['catalog-query-gateway'],
        transports: ['http' as const],
      },
      transports: [{ id: 'Entries.list.v1', transport: 'http' as const }],
      placement: { nodeId: 'query.entries.list', runtime: 'server' },
    });
    const catalog = (revision: string): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'catalog',
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations: [query(`sha256:${revision}-output`)],
    });
    const start = (revision: string, activationIntent?: number) => createApplicationOperationAuthorityRuntime({
      sql,
      application: 'catalog',
      catalog: catalog(revision),
      catalogHeaderCacheTtlMs: 0,
      ...(activationIntent === undefined ? {} : { activationIntent }),
    }).prepare();
    const repository = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, { headerCacheTtlMs: 0 });
    const active = async () => (await repository.activeHeaders('catalog')).map(header => header.revision);

    await start('catalog-r1', 1);
    await start('catalog-r2', 2);
    // A restarted process of the superseded deploy does not move the
    // application back; neither does a process that carries no deploy intent.
    await expect(start('catalog-r1', 1)).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
    await expect(start('catalog-r1')).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
    expect(await active()).toEqual(['catalog-r2']);

    // A deliberate rollback is a newer deploy of the earlier revision.
    await start('catalog-r1', 3);
    expect(await active()).toEqual(['catalog-r1']);
    await expect(start('catalog-r2', 2)).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
    expect(await active()).toEqual(['catalog-r1']);

    // A deploy step without an intent may still move forward to a new revision.
    await start('catalog-r3');
    expect(await active()).toEqual(['catalog-r3']);
    await expect(start('catalog-r1', 3)).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
  });

  it('leaves the active catalog its static grants when a superseded deploy process stages its own revision', async () => {
    const sql = new AuthoritySqlFixture();
    const write: ApplicationOperationDescriptor = {
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id: 'archimancy://models/Entry/operations/create' as const,
      version: 'v1',
      name: 'create',
      kind: 'model.create' as const,
      input: { digest: 'sha256:input', schema: {} },
      output: { digest: 'sha256:output', schema: {} },
      errors: {},
      authority: {
        classification: 'assigned' as const,
        grantable: false,
        delegable: false,
        checks: ['admission' as const, 'execution' as const],
        defaultScope: { kind: 'all' as const },
      },
      transports: [{ id: 'Entry.create.v1', transport: 'event' as const }],
      placement: { nodeId: 'command.entry.create', runtime: 'server' },
    };
    const catalog = (revision: string): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'ledger',
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations: [write],
    });
    const application = { id: 'identity:ledger:application', kind: 'service' as const, issuer: 'archimancy://ledger', subject: 'application-authority' };
    const writer = { id: 'identity:ledger:service:writer', kind: 'service' as const, issuer: 'archimancy://ledger', subject: 'writer' };
    const authorityManifest = {
      apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
      application: 'ledger',
      revision: 'sha256:ledger-authority',
      identities: [application, writer],
      permissions: [{ id: 'permission:ledger:writer-0', name: 'writer-0', operationIds: [write.id], scope: { kind: 'all' as const }, grantable: false }],
      roles: [],
      grants: [{ id: 'grant:ledger:writer:permission:ledger:writer-0', identity: writer, permissionId: 'permission:ledger:writer-0', operationIds: [write.id], scope: { kind: 'all' as const }, issuedBy: application }],
      roleBootstraps: [],
      outcomes: [],
    };
    const start = (revision: string, activationIntent: number) => createApplicationOperationAuthorityRuntime({
      sql,
      application: 'ledger',
      catalog: catalog(revision),
      authorityManifest,
      catalogHeaderCacheTtlMs: 0,
      activationIntent,
    }).prepare();
    const grantRevisions = async () => (await new PostgresApplicationAuthorityRepository(sql, 'ledger').snapshot())
      .grants.map(grant => grant.catalogRevision);

    await start('ledger-r1', 1);
    await start('ledger-r2', 2);
    expect(await grantRevisions()).toEqual(['ledger-r2']);

    // A process of an older deploy whose revision never became active (for
    // example one still running while the newer deploy rolls out) cannot
    // activate it, so it must not re-point the active revision's grants at it.
    await expect(start('ledger-r3', 1)).rejects.toMatchObject({ code: 'CATALOG_SUPERSEDED' });
    expect(await grantRevisions()).toEqual(['ledger-r2']);
  });

  it('serves a catalog its deploy activated and never stages or activates one itself in verify mode', async () => {
    const sql = new AuthoritySqlFixture();
    const catalog = (revision: string): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'deployed',
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations: [],
    });
    const runtime = (revision: string, catalogActivation: 'activate' | 'verify', activationIntent: number) =>
      createApplicationOperationAuthorityRuntime({
        sql, application: 'deployed', catalog: catalog(revision), catalogHeaderCacheTtlMs: 0, catalogActivation, activationIntent,
      });
    const repository = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, { headerCacheTtlMs: 0 });
    const states = async () => (await repository.list('deployed')).map(({ revision, state }) => `${revision}:${state}`).sort();

    // Before the deploy step ran, a verifying process refuses and writes nothing.
    const early = runtime('deployed-r1', 'verify', 1);
    await expect(early.prepare()).rejects.toMatchObject({ code: 'CATALOG_NOT_ACTIVE' });
    expect(await states()).toEqual([]);

    await runtime('deployed-r1', 'activate', 1).prepare();
    // The same process recovers on its next attempt once the deploy step activated its revision.
    await expect(early.prepare()).resolves.toMatchObject({ revision: 'deployed-r1', state: 'active' });

    // A process of the next deploy that starts before its step refuses instead of moving the application.
    await expect(runtime('deployed-r2', 'verify', 2).prepare()).rejects.toMatchObject({ code: 'CATALOG_NOT_ACTIVE' });
    expect(await states()).toEqual(['deployed-r1:active']);
    await runtime('deployed-r2', 'activate', 2).prepare();
    expect(await states()).toEqual(['deployed-r1:draining', 'deployed-r2:active']);
    // A restarted process of the superseded deploy stays unready instead of crashing on supersession.
    await expect(runtime('deployed-r1', 'verify', 1).prepare()).rejects.toMatchObject({ code: 'CATALOG_NOT_ACTIVE' });
    await expect(runtime('deployed-r2', 'verify', 2).prepare()).resolves.toMatchObject({ revision: 'deployed-r2', state: 'active' });
  });

  it('keeps reverting to an earlier revision when no deploy carries an activation intent', async () => {
    const sql = new AuthoritySqlFixture();
    const catalog = (revision: string): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'local',
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations: [],
    });
    const start = (revision: string) => createApplicationOperationAuthorityRuntime({
      sql, application: 'local', catalog: catalog(revision), catalogHeaderCacheTtlMs: 0,
    }).prepare();
    await start('local-r1');
    await start('local-r2');
    await expect(start('local-r1')).resolves.toMatchObject({ revision: 'local-r1', state: 'active' });
  });

  it('keeps admitting anonymous queries whose contract is unchanged in the catalog another revision activated', async () => {
    const sql = new AuthoritySqlFixture();
    const query = (name: string, outputDigest: string): ApplicationOperationDescriptor => ({
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id: `archimancy://queries/entries/${name}` as const,
      version: 'v1',
      name,
      kind: 'query' as const,
      input: { digest: 'sha256:input', schema: {} },
      output: { digest: outputDigest, schema: {} },
      errors: {},
      authority: {
        classification: 'public' as const,
        anonymousAccess: true as const,
        grantable: false,
        delegable: false,
        checks: ['admission' as const, 'execution' as const],
        defaultScope: { kind: 'all' as const },
        audiences: ['catalog-query-gateway'],
        transports: ['http' as const],
      },
      transports: [{ id: `Entries.${name}.v1`, transport: 'http' as const }],
      placement: { nodeId: `query.entries.${name}`, runtime: 'server' },
    });
    const catalog = (revision: string, changedOutput: string): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'catalog',
      revision,
      digest: `sha256:${revision}`,
      state: 'proposed',
      operations: [query('list', 'sha256:list-output'), query('summary', changedOutput)],
    });
    const earlier = catalog('catalog-r1', 'sha256:summary-r1');
    const later = catalog('catalog-r2', 'sha256:summary-r2');
    const request = (name: string) => ({
      operationId: `archimancy://queries/entries/${name}` as const,
      audience: 'catalog-query-gateway',
      inputDigest: 'sha256:request',
      trustedContextDigest: 'sha256:empty-context',
    });
    const options = { sql, application: 'catalog', catalogHeaderCacheTtlMs: 0 };
    await createApplicationOperationAuthorityRuntime({ ...options, catalog: earlier }).prepare();
    const rolledOut = createApplicationOperationAuthorityRuntime({ ...options, catalog: later });
    await rolledOut.prepare();
    // A restarted process of the superseded revision prepares after the
    // rollout and makes its own revision active again.
    await createApplicationOperationAuthorityRuntime({ ...options, catalog: earlier }).prepare();

    const principal = await rolledOut.admitAnonymousQuery(request('list'));
    expect(principal.catalogRevision).toBe('catalog-r1');
    await expect(rolledOut.authorizeAnonymousQuery({
      ...request('list'),
      principal,
      target: { kind: 'all' },
      transport: 'http',
    })).resolves.toMatchObject({ catalogRevision: 'catalog-r1', principal: { kind: 'anonymous' } });

    // While catalog-r2 is draining with anonymous access still enabled on catalog-r1,
    // rolledOut keeps serving summary on its own draining revision until retired.
    const summaryPrincipal = await rolledOut.admitAnonymousQuery(request('summary'));
    expect(summaryPrincipal.catalogRevision).toBe('catalog-r2');
    await expect(rolledOut.authorizeAnonymousQuery({
      ...request('summary'),
      principal: summaryPrincipal,
      target: { kind: 'all' },
      transport: 'http',
    })).resolves.toMatchObject({ catalogRevision: 'catalog-r2', principal: { kind: 'anonymous' } });

    // Once catalog-r2 retires, serving summary fails closed because the contract differs.
    const repository = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, { headerCacheTtlMs: 0 });
    await new ApplicationOperationCatalogManager(repository).retire('catalog', 'catalog-r2');
    await expect(rolledOut.admitAnonymousQuery(request('summary'))).rejects.toThrow(
      'generated operation contract catalog-r2/sha256:catalog-r2 does not match active catalog catalog-r1/sha256:catalog-r1',
    );
  });

  it('admits a distinct execution principal and enforces its workload envelope before authorization', async () => {
    const sql = new AuthoritySqlFixture();
    const operationId = 'archimancy://models/Post/operations/publish' as const;
    const catalog: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'execution-r1',
      digest: 'sha256:execution-r1',
      state: 'proposed',
      operations: [{
        apiVersion: 'archimancy.operation/v1alpha1',
        id: operationId,
        version: 'v1',
        name: 'publish',
        kind: 'model.operation',
        input: { digest: 'sha256:input', schema: {} },
        output: { digest: 'sha256:output', schema: {} },
        errors: {},
        authority: {
          classification: 'public',
          grantable: false,
          delegable: false,
          checks: ['execution'],
          defaultScope: { kind: 'all' },
          audiences: ['chirp-worker'],
          transports: ['event'],
        },
        transports: [{ id: 'posts.publish.v1', transport: 'event' }],
        placement: { nodeId: 'handler.publish', runtime: 'command-processor' },
      }],
    };
    const runtime = createApplicationOperationAuthorityRuntime({ sql, application: 'chirp', catalog });
    const workloadIdentity = {
      id: 'identity:chirp:workload:task-handler.publish',
      kind: 'workload' as const,
      issuer: 'archimancy://chirp',
      subject: 'task-handler.publish',
    };
    const envelope = {
      apiVersion: 'archimancy.workloadAuthority/v1alpha1' as const,
      id: 'workload-authority:publish',
      workloadIdentity,
      operationId,
      catalogRevision: 'execution-r1',
      restrictions: {
        target: { kind: 'all' as const },
        predicates: [{
          kind: 'compare' as const,
          field: 'state',
          operator: 'eq' as const,
          value: { kind: 'literal' as const, value: 'draft' },
        }],
      },
      inputSchemaDigest: 'sha256:input',
      audiences: ['chirp-worker'],
      transports: ['event' as const],
      delegation: 'forbidden' as const,
      impersonation: 'forbidden' as const,
    };
    const principal = await runtime.admitExecutionPrincipal({
      executionKind: 'agent',
      executionId: 'task-run-1',
      attempt: 1,
      workloadIdentity,
      executionContext: {
        kind: 'agent',
        threadId: 'thread-1',
        runId: 'run-1',
      },
      causalPrincipalId: 'principal:chirp:human:author-1',
      causalPrincipal: {
        id: 'identity:chirp:human:author-1',
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: 'author-1',
      },
      envelopes: [envelope],
      trustedContextDigest: 'sha256:context',
      audience: ['chirp-worker'],
      deadline: '2099-07-29T00:00:00.000Z',
      cancellationRevision: 'cancel-1',
    });

    const authorized = await runtime.authorizeExecution({
      principal,
      envelope,
      target: { kind: 'target', model: 'Post', identity: { id: 'post-1' } },
      audience: 'chirp-worker',
      transport: 'event',
      inputDigest: 'sha256:payload',
      trustedContextDigest: 'sha256:context',
      currentCancellationRevision: 'cancel-1',
    });
    expect(principal).toMatchObject({
      kind: 'execution',
      executionKind: 'agent',
      executionId: 'task-run-1',
      workloadIdentity,
      executionContext: {
        kind: 'agent',
        threadId: 'thread-1',
        runId: 'run-1',
      },
      causalPrincipalId: 'principal:chirp:human:author-1',
      causalPrincipal: {
        id: 'identity:chirp:human:author-1',
        kind: 'human',
        issuer: 'https://identity.example.test',
        subject: 'author-1',
      },
      effectiveAuthority: [],
    });
    expect(authorized).toMatchObject({
      allowed: true,
      principal: {
        effectiveAuthority: [
          expect.objectContaining({
            workloadEnvelopeId: envelope.id,
            operationId,
            scope: expect.objectContaining({ kind: 'and' }),
          }),
        ],
      },
    });
    await expect(runtime.authorizeExecution({
      principal,
      envelope,
      target: { kind: 'all' },
      audience: 'chirp-worker',
      transport: 'event',
      inputDigest: 'sha256:payload',
      trustedContextDigest: 'sha256:context',
      currentCancellationRevision: 'cancel-2',
    })).resolves.toMatchObject({
      allowed: false,
      code: 'AUTHORIZATION_EXECUTION_CANCELLED',
    });
    // A run past its deadline is refused with its own code, not as an expired grant.
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2099-07-29T00:00:00.001Z'));
    try {
      await expect(runtime.authorizeExecution({
        principal,
        envelope,
        target: { kind: 'target', model: 'Post', identity: { id: 'post-1' } },
        audience: 'chirp-worker',
        transport: 'event',
        inputDigest: 'sha256:payload',
        trustedContextDigest: 'sha256:context',
        currentCancellationRevision: 'cancel-1',
      })).resolves.toMatchObject({
        allowed: false,
        code: 'AUTHORIZATION_EXECUTION_DEADLINE_EXCEEDED',
      });
    } finally {
      now.mockRestore();
    }
  });

  it('caches authority snapshots by monotonic revision and deduplicates identical operational observation writes within 30s', async () => {
    const sql = new AuthoritySqlFixture();
    const repository = new PostgresApplicationAuthorityRepository(sql, 'chirp');
    await repository.prepare();
    await repository.putPermission({
      apiVersion: 'archimancy.permission/v1alpha1',
      id: 'perm-1',
      name: 'neutral-read',
      origin: 'application',
      catalogRevision: 'catalog-r1',
      operationIds: ['archimancy://queries/items.list.v1/snapshot'],
      scope: { kind: 'all' },
      grantable: true,
      createdAt: '2026-12-04T00:00:00.000Z',
    });

    const recordQueries = () => sql.queries.filter((entry) => entry.query.trim().startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND kind IN')).length;
    const first = await repository.snapshot();
    expect(first.revision).toBe('1');
    expect(first.permissions).toHaveLength(1);
    expect(recordQueries()).toBe(1);

    // Steady-state reads verify the 1-row revision without rescanning archimancy_authority_records.
    const second = await repository.snapshot();
    const third = await repository.snapshot();
    expect(second).toBe(first);
    expect(third).toBe(first);
    expect(recordQueries()).toBe(1);

    // An external replica bumping archimancy_authority_revisions immediately invalidates the cache.
    sql.revision = 2;
    const reloaded = await repository.snapshot();
    expect(reloaded.revision).toBe('2');
    // It reads only the records written since the cached ones: none here.
    expect(recordQueries()).toBe(1);
    expect(sql.queries.filter((entry) => entry.query.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND change_position >'))).toHaveLength(1);
    expect(reloaded.permissions).toEqual(first.permissions);

    const observations = new PostgresApplicationOperationalObservationRepository(sql, 'chirp');
    const observationWrites = () => sql.queries.filter((entry) => entry.query.trim().startsWith('INSERT INTO archimancy_operational_observations')).length;
    const baseAt = Date.parse('2026-12-04T00:00:00.000Z');
    await observations.upsert({
      id: 'gateway:front-door',
      domain: 'gateway',
      subject: 'front-door',
      authority: 'provider',
      state: 'ready',
      source: 'application-fetch-gateway',
      evidence: {},
      observedAt: new Date(baseAt).toISOString(),
      expiresAt: new Date(baseAt + 90_000).toISOString(),
    });
    expect(observationWrites()).toBe(1);

    // Repeated identical readiness writes within 30s are deduplicated in memory.
    for (const offsetMs of [5_000, 10_000, 15_000, 25_000]) {
      await observations.upsert({
        id: 'gateway:front-door',
        domain: 'gateway',
        subject: 'front-door',
        authority: 'provider',
        state: 'ready',
        source: 'application-fetch-gateway',
        evidence: {},
        observedAt: new Date(baseAt + offsetMs).toISOString(),
        expiresAt: new Date(baseAt + offsetMs + 90_000).toISOString(),
      });
    }
    expect(observationWrites()).toBe(1);

    // Any state transition writes immediately.
    await observations.upsert({
      id: 'gateway:front-door',
      domain: 'gateway',
      subject: 'front-door',
      authority: 'provider',
      state: 'degraded',
      reason: 'upstream-timeout',
      source: 'application-fetch-gateway',
      evidence: {},
      observedAt: new Date(baseAt + 26_000).toISOString(),
      expiresAt: new Date(baseAt + 26_000 + 90_000).toISOString(),
    });
    expect(observationWrites()).toBe(2);

    // Once 30s elapses after the last identical write, the heartbeat refreshes cleanly.
    await observations.upsert({
      id: 'gateway:front-door',
      domain: 'gateway',
      subject: 'front-door',
      authority: 'provider',
      state: 'degraded',
      reason: 'upstream-timeout',
      source: 'application-fetch-gateway',
      evidence: {},
      observedAt: new Date(baseAt + 60_000).toISOString(),
      expiresAt: new Date(baseAt + 60_000 + 90_000).toISOString(),
    });
    expect(observationWrites()).toBe(3);
  });

  it('executes 8 concurrent anonymous queries lock-free without authority record scans, historical catalog scans, or audit writes while keeping authenticated authorization locked and audited', async () => {
    const sql = new AuthoritySqlFixture();
    const publicOp = {
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id: 'archimancy://queries/Directory.list' as const,
      version: 'v1',
      name: 'list',
      kind: 'query' as const,
      input: { digest: 'sha256:input-pub', schema: {} },
      output: { digest: 'sha256:output-pub', schema: {} },
      errors: {},
      authority: {
        classification: 'public' as const,
        anonymousAccess: true as const,
        defaultScope: { kind: 'all' as const },
        grantable: false,
        delegable: false,
        transports: ['http' as const],
        checks: ['admission' as const, 'execution' as const],
      },
      transports: [{ id: 'Directory.list.v1', transport: 'http' as const }],
      placement: { nodeId: 'query.directory.list', runtime: 'server' as const },
    };
    const protectedOp = {
      apiVersion: 'archimancy.operation/v1alpha1' as const,
      id: 'archimancy://models/Item/operations/create' as const,
      version: 'v1',
      name: 'create',
      kind: 'model.operation' as const,
      input: { digest: 'sha256:input-prot', schema: {} },
      output: { digest: 'sha256:output-prot', schema: {} },
      errors: {},
      authority: {
        classification: 'assigned' as const,
        defaultScope: { kind: 'all' as const },
        grantable: true,
        delegable: false,
        transports: ['http' as const],
        checks: ['execution' as const],
      },
      transports: [{ id: 'Item.create.v1', transport: 'http' as const }],
      placement: { nodeId: 'model.item.create', runtime: 'server' as const },
    };
    const catalog: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'directory',
      revision: 'dir-r1',
      digest: 'sha256:dir-r1',
      state: 'proposed',
      operations: [publicOp, protectedOp],
    };
    const runtime = createApplicationOperationAuthorityRuntime({ sql, application: 'directory', catalog });
    await runtime.prepare();

    // Clear startup preparation queries and inject a tiny async yield so all 8
    // concurrent anonymous queries truly overlap in flight.
    sql.queries.length = 0;
    sql.delayMs = 5;

    const baseRequest = {
      operationId: publicOp.id,
      audience: 'directory-gateway',
      inputDigest: 'sha256:req-1',
      trustedContextDigest: 'sha256:empty-context',
    };
    const principals = await Promise.all(
      Array.from({ length: 8 }, () => runtime.admitAnonymousQuery(baseRequest)),
    );
    const receipts = await Promise.all(
      principals.map((principal) => runtime.authorizeAnonymousQuery({
        ...baseRequest,
        principal,
        target: { kind: 'all' },
        transport: 'http',
      })),
    );
    expect(receipts.every((receipt) => receipt !== false && receipt.principal.kind === 'anonymous')).toBe(true);

    const advisoryLocks = sql.queries.filter((entry) => entry.query.includes('pg_advisory_xact_lock'));
    const authorityRecordScans = sql.queries.filter((entry) => entry.query.includes('FROM archimancy_authority_records'));
    const fullCatalogScans = sql.queries.filter((entry) => entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'));
    const activeHeaderReads = sql.queries.filter((entry) => entry.query.startsWith('SELECT revision, digest FROM archimancy_operation_catalogs'));
    const revisionReads = sql.queries.filter((entry) => entry.query.startsWith('SELECT revision FROM archimancy_authority_revisions'));
    const auditWrites = sql.queries.filter((entry) => entry.query.startsWith('INSERT INTO archimancy_authority_audit'));

    expect(advisoryLocks).toHaveLength(0);
    expect(authorityRecordScans).toHaveLength(0);
    expect(fullCatalogScans).toHaveLength(0);
    expect(auditWrites).toHaveLength(0);
    // 8 concurrent admits coalesced to 1 wave + 8 concurrent authorizes coalesced to 1 wave (<= 2 each, never 16).
    expect(activeHeaderReads.length).toBeLessThanOrEqual(2);
    expect(revisionReads.length).toBeLessThanOrEqual(2);

    // Authenticated/protected authorization still acquires the authority lock and writes audit evidence.
    sql.delayMs = 0;
    sql.queries.length = 0;
    const user = await runtime.admitPrincipal({ id: 'user-1', audience: ['directory-gateway'] }, 'sha256:user-ctx');
    const denied = await runtime.authorize({
      principal: user,
      operationId: protectedOp.id,
      target: { kind: 'all' },
      audience: 'directory-gateway',
      transport: 'http',
      inputDigest: 'sha256:req-prot',
      trustedContextDigest: 'sha256:user-ctx',
    });
    expect(denied.allowed).toBe(false);
    expect(sql.queries.some((entry) => entry.query.includes('pg_advisory_xact_lock'))).toBe(true);
    expect(sql.queries.some((entry) => entry.query.startsWith('INSERT INTO archimancy_authority_audit'))).toBe(true);
  });

  it('never moves the shared snapshot back to an older state a slower reader saw', async () => {
    // Neutral regression: a reader whose transaction sees an older committed state (REPEATABLE READ, or simply
    // started earlier) finished after a reader of the newer state and published its older snapshot over the newer
    // one. Each later read caught up again from the older position. Publishing now only moves forward.
    const sql = new AuthoritySqlFixture();
    const repository = new PostgresApplicationAuthorityRepository(sql, 'ledger');
    await repository.prepare();
    const permission = (id: string) => ({
      apiVersion: 'archimancy.permission/v1alpha1' as const,
      id,
      application: 'ledger',
      name: id,
      origin: 'application' as const,
      operationIds: ['archimancy://queries/entries/list' as const],
      scope: { kind: 'all' as const },
      catalogRevision: 'ledger-r1',
      grantable: true,
      createdAt: '2026-12-12T00:00:00.000Z',
    });
    await repository.putPermission(permission('perm-1'));
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    let paused!: () => void;
    const reachedPause = new Promise<void>((resolve) => { paused = resolve; });
    sql.staleView = { revision: sql.revision, position: sql.position, revisionReads: 1, scans: 1, pause: async () => { paused(); await released; } };
    const older = repository.withinTransaction(sql, () => repository.snapshot());
    await reachedPause;
    // A newer state commits and a reader of it publishes.
    await new PostgresApplicationAuthorityRepository(sql, 'ledger').putPermission(permission('perm-2'));
    expect((await repository.snapshot()).permissions.map((entry) => entry.id)).toEqual(['perm-1', 'perm-2']);
    release();
    expect((await older).permissions.map((entry) => entry.id)).toEqual(['perm-1']);
    // The shared snapshot is still the newer one: the next read reuses it without reading a record.
    sql.recordRowsRead = 0;
    expect((await repository.snapshot()).permissions.map((entry) => entry.id)).toEqual(['perm-1', 'perm-2']);
    expect(sql.recordRowsRead).toBe(0);
  });

  it('reuses the cached authority snapshot across non-mutating withinTransaction checks and reloads immediately on mutation', async () => {
    const sql = new AuthoritySqlFixture();
    const repository = new PostgresApplicationAuthorityRepository(sql, 'ledger');
    await repository.prepare();

    const permission = {
      apiVersion: 'archimancy.permission/v1alpha1' as const,
      id: 'perm-1',
      application: 'ledger',
      name: 'read-ledger',
      origin: 'application' as const,
      operationIds: ['archimancy://queries/entries/list' as const],
      scope: { kind: 'all' as const },
      catalogRevision: 'ledger-r1',
      grantable: true,
      createdAt: '2026-12-06T00:00:00.000Z',
    };
    await repository.putPermission(permission);

    sql.queries.length = 0;
    for (let index = 0; index < 20; index += 1) {
      const snap = await repository.withinTransaction(sql, () => repository.snapshot());
      expect(snap.revision).toBe('1');
      expect(snap.permissions).toHaveLength(1);
    }
    const fullScans = sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND kind IN'));
    expect(fullScans.length).toBeLessThanOrEqual(1);

    // A mutation in another replica bumps the revision; the next transactional snapshot reloads immediately.
    sql.queries.length = 0;
    const permission2 = { ...permission, id: 'perm-2', name: 'write-ledger' };
    await new PostgresApplicationAuthorityRepository(sql, 'ledger').putPermission(permission2);
    sql.queries.length = 0;

    const refreshed = await repository.withinTransaction(sql, () => repository.snapshot());
    expect(refreshed.revision).toBe('2');
    expect(refreshed.permissions.map((entry) => entry.id)).toEqual(['perm-1', 'perm-2']);
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND kind IN'))).toHaveLength(0);
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND change_position >'))).toHaveLength(1);

    // An in-transaction write invalidates the cache immediately and reads fresh state inside the same tx.
    const permission3 = { ...permission, id: 'perm-3', name: 'admin-ledger' };
    const inTxSnap = await repository.withinTransaction(sql, async () => {
      await repository.putPermission(permission3);
      return repository.snapshot();
    });
    expect(inTxSnap.revision).toBe('3');
    expect(inTxSnap.permissions.map((entry) => entry.id)).toEqual(['perm-1', 'perm-2', 'perm-3']);
  });

  it('reads only the authority records written since its cached snapshot when the revision moves on every call', async () => {
    const sql = new AuthoritySqlFixture();
    const repository = new PostgresApplicationAuthorityRepository(sql, 'ledger');
    await repository.prepare();
    const permission = (index: number) => ({
      apiVersion: 'archimancy.permission/v1alpha1' as const,
      id: `perm-${String(index).padStart(4, '0')}`,
      application: 'ledger',
      name: `permission-${index}`,
      origin: 'application' as const,
      operationIds: ['archimancy://queries/entries/list' as const],
      scope: { kind: 'all' as const },
      catalogRevision: 'ledger-r1',
      grantable: true,
      createdAt: '2026-12-06T00:00:00.000Z',
    });
    for (let index = 0; index < 300; index += 1) await repository.putPermission(permission(index));
    expect((await repository.snapshot()).permissions).toHaveLength(300);

    // Each call writes one record (as a bounded grant writes its reservation) and then reads the snapshot.
    sql.recordRowsRead = 0;
    sql.queries.length = 0;
    const writer = new PostgresApplicationAuthorityRepository(sql, 'ledger');
    for (let index = 300; index < 350; index += 1) {
      await writer.putPermission(permission(index));
      const snapshot = await repository.snapshot();
      expect(snapshot.permissions).toHaveLength(index + 1);
      expect(snapshot.permissions.at(-1)?.id).toBe(permission(index).id);
    }
    expect(sql.recordRowsRead).toBe(50);
    expect(sql.queries.filter((entry) => entry.query.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND kind IN'))).toHaveLength(0);

    // A second read with an unchanged revision reads no authority record at all.
    sql.queries.length = 0;
    const steady = await repository.snapshot();
    expect(steady).toBe(await repository.snapshot());
    expect(sql.queries.filter((entry) => entry.query.startsWith('SELECT kind, id, document'))).toHaveLength(0);

    // An updated record replaces its cached copy in place.
    await writer.putPermission({ ...permission(7), name: 'renamed' });
    const updated = await repository.snapshot();
    expect(updated.permissions).toHaveLength(350);
    expect(updated.permissions.find((entry) => entry.id === permission(7).id)?.name).toBe('renamed');
  });

  it('caches operation catalog documents by (application, revision) with header validation and invalidates on state/digest change', async () => {
    const sql = new AuthoritySqlFixture();
    const repository = new PostgresApplicationOperationCatalogRepository(sql, undefined, undefined, { headerCacheTtlMs: 0 });
    await repository.prepare();

    const catalogV1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'ledger',
      revision: 'ledger-r1',
      digest: 'sha256:digest-v1',
      state: 'active',
      operations: [],
    };
    await repository.put(catalogV1);

    sql.queries.length = 0;
    for (let index = 0; index < 20; index += 1) {
      const loaded = index % 2 === 0
        ? await repository.get('ledger', 'ledger-r1')
        : await repository.withinTransaction('ledger', sql, () => repository.get('ledger', 'ledger-r1'));
      expect(loaded?.state).toBe('active');
      expect(loaded?.digest).toBe('sha256:digest-v1');
    }
    const fullDocumentReads = sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'));
    const headerReads = sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT state, digest, revision FROM archimancy_operation_catalogs'));
    expect(fullDocumentReads.length).toBeLessThanOrEqual(1);
    expect(headerReads.length).toBe(19);

    // Updating state via put() invalidates immediately and reloads fresh catalog.
    sql.queries.length = 0;
    await repository.put({ ...catalogV1, state: 'draining' });
    const afterPut = await repository.get('ledger', 'ledger-r1');
    expect(afterPut?.state).toBe('draining');
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'))).toHaveLength(1);

    // Out-of-band digest/state update from another replica is detected by the header check and reloads immediately.
    sql.queries.length = 0;
    await new PostgresApplicationOperationCatalogRepository(sql).put({
      ...catalogV1,
      state: 'retired',
      digest: 'sha256:digest-v2',
    });
    sql.queries.length = 0;
    const afterReplicaUpdate = await repository.get('ledger', 'ledger-r1');
    expect(afterReplicaUpdate?.state).toBe('retired');
    expect(afterReplicaUpdate?.digest).toBe('sha256:digest-v2');
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'))).toHaveLength(1);

    // Repeated list()/preparationSnapshot() calls (e.g. startup prepare retries) reuse cached revisions via headers.
    const catalogV2: ApplicationOperationCatalog = {
      ...catalogV1,
      revision: 'ledger-r2',
      digest: 'sha256:digest-r2',
      state: 'active',
    };
    await repository.put(catalogV2);
    const listRepo = new PostgresApplicationOperationCatalogRepository(sql);
    sql.queries.length = 0;
    for (let index = 0; index < 20; index += 1) {
      const listed = await listRepo.preparationSnapshot('ledger');
      expect(listed.map((entry) => entry.revision)).toEqual(['ledger-r1', 'ledger-r2']);
    }
    const listFullReads = sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'));
    const listHeaderReads = sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT state, digest, revision FROM archimancy_operation_catalogs'));
    expect(listFullReads.length).toBeLessThanOrEqual(1);
    expect(listHeaderReads.length).toBe(19);

    // When one revision changes in another replica, list() fetches ONLY that changed revision.
    await new PostgresApplicationOperationCatalogRepository(sql).put({
      ...catalogV2,
      state: 'draining',
    });
    sql.queries.length = 0;
    const afterPartialChange = await listRepo.list('ledger');
    expect(afterPartialChange.find((entry) => entry.revision === 'ledger-r2')?.state).toBe('draining');
    const partialFetches = sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = ANY($2::text[])'));
    expect(partialFetches).toHaveLength(1);
    expect(partialFetches[0]?.parameters).toEqual(['ledger', ['ledger-r2']]);
  });

  it('re-stages and activates a previously draining catalog digest cleanly during runtime preparation and concurrent startup', async () => {
    const sql = new AuthoritySqlFixture();
    const publishOp: ApplicationOperationCatalog['operations'][number] = {
      apiVersion: 'archimancy.operation/v1alpha1',
      id: 'archimancy://models/Post/operations/publish',
      version: '1',
      name: 'publish',
      kind: 'model.operation',
      input: { digest: 'sha256:input', schema: { type: 'object' } },
      output: { digest: 'sha256:output', schema: { type: 'object' } },
      errors: {},
      authority: {
        classification: 'application-policy',
        grantable: false,
        delegable: false,
        checks: ['enqueue', 'execution', 'pre-commit'],
        defaultScope: { kind: 'all' },
        audiences: ['chirp-api'],
        transports: ['http'],
      },
      transports: [],
      placement: { nodeId: 'command-handler.publish', runtime: 'command-processor' },
    };
    const archiveOp: ApplicationOperationCatalog['operations'][number] = {
      ...publishOp,
      id: 'archimancy://models/Post/operations/archive',
      name: 'archive',
      placement: { nodeId: 'command-handler.archive', runtime: 'command-processor' },
    };
    const catalogV1: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'sha256:rev-v1',
      digest: 'sha256:digest-v1-initial',
      state: 'proposed',
      operations: [{ ...publishOp, sourceLocation: { file: '/build-a/app.ts', line: 10, column: 1 } }],
    };
    const catalogV2: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'sha256:rev-v2',
      digest: 'sha256:digest-v2',
      state: 'proposed',
      predecessor: 'sha256:rev-v1',
      operations: [publishOp, archiveOp],
    };
    const catalogV1Reapplied: ApplicationOperationCatalog = {
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision: 'sha256:rev-v1',
      digest: 'sha256:digest-v1-after-v2',
      state: 'proposed',
      predecessor: 'sha256:rev-v2',
      operations: [{ ...publishOp, sourceLocation: { file: '/build-b/app.ts', line: 42, column: 1 } }],
    };

    const initialRuntime = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'chirp',
      catalog: catalogV1,
    });
    expect((await initialRuntime.prepare()).revision).toBe('sha256:rev-v1');

    const successorRuntime = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'chirp',
      catalog: catalogV2,
    });
    expect((await successorRuntime.prepare()).revision).toBe('sha256:rev-v2');
    expect((await new PostgresApplicationOperationCatalogRepository(sql).get('chirp', 'sha256:rev-v1'))?.state).toBe('draining');

    // Rolling back or re-deploying the previously draining revision with a new predecessor digest
    // succeeds cleanly, including across concurrent pods, and updates the active catalog digest.
    const rollbackRuntimeA = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'chirp',
      catalog: catalogV1Reapplied,
    });
    const rollbackRuntimeB = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'chirp',
      catalog: catalogV1Reapplied,
    });
    const [preparedA, preparedB] = await Promise.all([
      rollbackRuntimeA.prepare(),
      rollbackRuntimeB.prepare(),
    ]);
    expect(preparedA.revision).toBe('sha256:rev-v1');
    expect(preparedA.digest).toBe('sha256:digest-v1-after-v2');
    expect(preparedA.state).toBe('active');
    expect(preparedB.revision).toBe('sha256:rev-v1');
    expect(preparedB.digest).toBe('sha256:digest-v1-after-v2');
    expect(preparedB.state).toBe('active');

    const repo = new PostgresApplicationOperationCatalogRepository(sql);
    const activeV1 = await repo.get('chirp', 'sha256:rev-v1');
    expect(activeV1?.state).toBe('active');
    expect(activeV1?.digest).toBe('sha256:digest-v1-after-v2');
    expect(activeV1?.predecessor).toBe('sha256:rev-v2');
    expect((await repo.get('chirp', 'sha256:rev-v2'))?.state).toBe('draining');
  });

  it('evicts historical draining and retired catalogs after prepare() while keeping active reads cache-hot and bounding non-active get() LRU', async () => {
    const sql = new AuthoritySqlFixture();
    const seedRepo = new PostgresApplicationOperationCatalogRepository(sql);
    await seedRepo.prepare();

    const publicReadOp: ApplicationOperationDescriptor = {
      apiVersion: 'archimancy.operation/v1alpha1',
      id: 'archimancy://queries/Feed.list',
      version: '1',
      name: 'list',
      kind: 'query',
      input: { digest: 'sha256:input', schema: { type: 'object' } },
      output: { digest: 'sha256:output', schema: { type: 'object' } },
      errors: {},
      authority: {
        classification: 'public',
        anonymousAccess: true,
        grantable: false,
        delegable: false,
        checks: ['admission', 'execution'],
        defaultScope: { kind: 'all' },
        audiences: ['chirp-public'],
        transports: ['http'],
      },
      transports: [],
      placement: { nodeId: 'query.feed.list', runtime: 'server' },
    };
    const makeCatalog = (revision: string, state: ApplicationOperationCatalog['state']): ApplicationOperationCatalog => ({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      application: 'chirp',
      revision,
      digest: `sha256:digest-${revision}`,
      state,
      operations: [publicReadOp],
    });

    await seedRepo.put(makeCatalog('rev-retired-1', 'retired'));
    await seedRepo.put(makeCatalog('rev-draining-1', 'draining'));
    await seedRepo.put(makeCatalog('rev-draining-2', 'draining'));
    await seedRepo.put(makeCatalog('rev-draining-3', 'draining'));
    const activeCatalog = makeCatalog('rev-active', 'active');
    await seedRepo.put(activeCatalog);

    // Cold runtime prepare() loads all rows via list(), then evicts historical draining/retired rows on ready.
    const runtime = createApplicationOperationAuthorityRuntime({
      sql,
      application: 'chirp',
      catalog: { ...activeCatalog, state: 'proposed' },
    });
    expect((await runtime.prepare()).revision).toBe('rev-active');
    expect(cachedCatalogRevisions(runtime, 'chirp')).toEqual(['rev-active']);

    // Steady-state calls reuse the cached active catalog with zero full-document SELECTs.
    sql.queries.length = 0;
    for (let index = 0; index < 10; index += 1) {
      const anonymous = await runtime.admitAnonymousQuery({
        operationId: publicReadOp.id,
        audience: 'chirp-public',
        inputDigest: 'sha256:in',
        trustedContextDigest: 'sha256:ctx',
      });
      expect(anonymous.catalogRevision).toBe('rev-active');
    }
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'))).toHaveLength(0);

    // Direct repository verification: retainOnlyActiveCachedCatalog drops historical rows, keeps active hot,
    // and steady-state get() bounds non-active cached entries to 2 without evicting active.
    const repo = new PostgresApplicationOperationCatalogRepository(sql);
    await repo.list('chirp');
    expect(cachedCatalogRevisions(repo, 'chirp')).toHaveLength(5);
    retainOnlyActiveCachedCatalog(repo, 'chirp', activeCatalog);
    expect(cachedCatalogRevisions(repo, 'chirp')).toEqual(['rev-active']);

    sql.queries.length = 0;
    for (let index = 0; index < 5; index += 1) {
      expect((await repo.get('chirp', 'rev-active'))?.state).toBe('active');
    }
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'))).toHaveLength(0);

    // Fetching an evicted draining row reloads it from Postgres, and fetching 3 distinct draining rows keeps <= 2 non-active + active.
    sql.queries.length = 0;
    expect((await repo.get('chirp', 'rev-draining-1'))?.state).toBe('draining');
    expect(sql.queries.filter((entry) =>
      entry.query.startsWith('SELECT document FROM archimancy_operation_catalogs'))).toHaveLength(1);
    await repo.get('chirp', 'rev-draining-2');
    await repo.get('chirp', 'rev-draining-3');
    const finalCached = cachedCatalogRevisions(repo, 'chirp');
    expect(finalCached).toContain('rev-active');
    expect(finalCached.filter((revision) => revision !== 'rev-active')).toHaveLength(2);
    expect(finalCached).toEqual(['rev-active', 'rev-draining-2', 'rev-draining-3']);
  });

  it.each([
    [
      'unpartitioned PK (application, id)',
      `CREATE TABLE archimancy_authority_audit (
        application text NOT NULL,
        id text NOT NULL,
        document jsonb NOT NULL,
        occurred_at timestamptz NOT NULL,
        PRIMARY KEY (application, id)
      )`,
    ],
    [
      'partitioned PK (application, id, occurred_at)',
      `CREATE TABLE archimancy_authority_audit (
        application text NOT NULL,
        id text NOT NULL,
        document jsonb NOT NULL,
        occurred_at timestamptz NOT NULL,
        PRIMARY KEY (application, id, occurred_at)
      ) PARTITION BY RANGE (occurred_at);
      CREATE TABLE archimancy_authority_audit_default PARTITION OF archimancy_authority_audit DEFAULT`,
    ],
  ])('appendAudit stays idempotent on duplicate rows with %s', async (_label, ddl) => {
    const engine = new PGlite();
    try {
      await engine.exec(`CREATE TABLE archimancy_authority_revisions (application text PRIMARY KEY, revision bigint NOT NULL DEFAULT 0); ${ddl}`);
      const unsafe = async (query: string, parameters: readonly unknown[] = []) =>
        (await engine.query<Record<string, unknown>>(query, [...parameters])).rows;
      const sql: ApplicationAuthorityPostgresSql = {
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
      const repository = new PostgresApplicationAuthorityRepository(sql, 'chirp');
      const event = {
        apiVersion: 'archimancy.audit/v1alpha1' as const,
        id: 'audit-dup-1',
        kind: 'grant.rejected' as const,
        occurredAt: '2026-12-29T00:00:00.000Z',
        authorityRevision: 'rev-1',
        details: { note: 'first' },
      };
      await repository.appendAudit(event);
      await repository.appendAudit(event);
      const rows = (await engine.query<{ id: string }>('SELECT id FROM archimancy_authority_audit')).rows;
      expect(rows).toEqual([{ id: 'audit-dup-1' }]);
    } finally {
      await engine.close();
    }
  });
});

class AuthoritySqlFixture implements ApplicationAuthorityPostgresSql {
  readonly queries: Array<{ readonly query: string; readonly parameters?: readonly unknown[] }> = [];
  readonly authorityRecords = new Map<string, { readonly kind: string; readonly id: string; document: unknown; readonly position: number }>();
  position = 0;
  recordRowsRead = 0;
  readonly catalogs = new Map<string, ApplicationOperationCatalog>();
  readonly catalogReferences = new Map<string, unknown>();
  readonly operationalObservations = new Map<string, Record<string, unknown>>();
  revision = 0;
  failuresRemaining = 0;
  delayMs = 0;
  /**
   * The next snapshot read sees authority as of an older committed state, as a transaction at REPEATABLE READ or one
   * that started long ago does: one revision read, then one record read that waits on `pause` before it returns.
   */
  staleView: { readonly revision: number; readonly position: number; revisionReads: number; scans: number; readonly pause: () => Promise<void> } | undefined;

  // Writes apply at once; a transaction only records whether it has written, as PostgreSQL's assigned transaction id does.
  #openTransactions = 0;
  #transactionWrote = false;

  async begin<T>(work: (transaction: this) => Promise<T>): Promise<T> {
    if (this.#openTransactions === 0) this.#transactionWrote = false;
    this.#openTransactions += 1;
    try {
      return await work(this);
    } finally {
      this.#openTransactions -= 1;
    }
  }

  json(value: unknown): unknown {
    return value;
  }

  async unsafe(query: string, parameters?: readonly unknown[]): Promise<readonly Record<string, unknown>[]> {
    const normalized = query.replace(/\s+/g, ' ').trim();
    this.queries.push({ query: normalized, ...(parameters ? { parameters } : {}) });
    if (this.#openTransactions > 0 && /^(INSERT|UPDATE|DELETE)\b/u.test(normalized)) this.#transactionWrote = true;
    if (this.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    }
    if (this.failuresRemaining > 0) {
      this.failuresRemaining -= 1;
      throw new Error('transient PostgreSQL startup failure');
    }
    if (normalized === 'SELECT pg_catalog.current_schema() AS schema') return [{ schema: 'public' }];
    if (normalized.startsWith('SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended($1, 0)) AS acquired')) {
      return [{ acquired: true }];
    }
    if (normalized.startsWith('SELECT revision FROM archimancy_authority_revisions')) {
      return [{ revision: this.revision }];
    }
    if (normalized.startsWith('SELECT revision, (SELECT max(change_position) FROM archimancy_authority_records')) {
      if (this.staleView && this.staleView.revisionReads > 0) {
        this.staleView.revisionReads -= 1;
        return [{ revision: this.staleView.revision, position: String(this.staleView.position), unwritten: true }];
      }
      return [{
        revision: this.revision,
        position: this.position === 0 ? null : String(this.position),
        unwritten: !(this.#openTransactions > 0 && this.#transactionWrote),
      }];
    }
    const stale = normalized.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records')
      && this.staleView && this.staleView.scans > 0 ? this.staleView : undefined;
    if (stale) {
      stale.scans -= 1;
      await stale.pause();
      const after = normalized.includes('AND change_position >') ? BigInt(String(parameters?.[1])) : -1n;
      return [...this.authorityRecords.values()]
        .filter((record) => record.position <= stale.position && BigInt(record.position) > after)
        .sort((left, right) => left.position - right.position)
        .map((record) => ({ kind: record.kind, id: record.id, document: record.document, change_position: record.position }));
    }
    if (normalized.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND kind IN')) {
      const rows = [...this.authorityRecords.values()].map((record) => ({ kind: record.kind, id: record.id, document: record.document, change_position: record.position }));
      this.recordRowsRead += rows.length;
      return rows;
    }
    if (normalized.startsWith('SELECT kind, id, document, change_position FROM archimancy_authority_records WHERE application = $1 AND change_position >')) {
      const after = BigInt(String(parameters?.[1]));
      const rows = [...this.authorityRecords.values()]
        .filter((record) => BigInt(record.position) > after)
        .sort((left, right) => left.position - right.position)
        .map((record) => ({ kind: record.kind, id: record.id, document: record.document, change_position: record.position }));
      this.recordRowsRead += rows.length;
      return rows;
    }
    if (normalized.startsWith('INSERT INTO archimancy_authority_records')) {
      // A record write: skipped when identical; reports whether it changed more than the revision stamps.
      const [, kind, id, document] = parameters ?? [];
      const parsed = (value: unknown) => (typeof value === 'string' ? JSON.parse(value) : value) as Record<string, unknown>;
      const content = (value: unknown) => {
        const { catalogRevision: _catalog, authorityRevision: _authority, ...rest } = parsed(value);
        return JSON.stringify(rest, Object.keys(rest).sort());
      };
      const previous = this.authorityRecords.get(`${kind}:${id}`);
      if (previous && JSON.stringify(parsed(previous.document)) === JSON.stringify(parsed(document))) return [];
      this.position += 1;
      this.authorityRecords.set(`${kind}:${id}`, { kind: String(kind), id: String(id), document, position: this.position });
      return [{ written: true, authority_changed: !previous || content(previous.document) !== content(document) }];
    } else if (normalized.startsWith('UPDATE archimancy_authority_revisions')) {
      this.revision += 1;
    } else if (normalized.startsWith('INSERT INTO archimancy_operation_catalogs')) {
      const [application, revision, _state, _digest, document] = parameters ?? [];
      this.catalogs.set(`${application}:${revision}`, document as ApplicationOperationCatalog);
    } else if (normalized.startsWith('INSERT INTO archimancy_operation_catalog_references')) {
      const [application, revision, kind, referenceId, operationIds = []] = parameters ?? [];
      this.catalogReferences.set(
        `${application}:${revision}:${kind}:${referenceId}`,
        operationIds,
      );
    } else if (normalized.startsWith('INSERT INTO archimancy_operational_observations')) {
      const [
        application,
        id,
        domain,
        subject,
        authority,
        state,
        reason,
        source,
        causalId,
        evidence,
        observedAt,
        expiresAt,
      ] = parameters ?? [];
      this.operationalObservations.set(`${application}:${id}`, {
        application,
        id,
        domain,
        subject,
        authority,
        state,
        reason,
        source,
        causal_id: causalId,
        evidence,
        observed_at: observedAt,
        expires_at: expiresAt,
      });
    }
    if (normalized.startsWith("SELECT revision, digest FROM archimancy_operation_catalogs WHERE application = $1 AND state = 'active' ORDER BY revision")) {
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog)
        .filter((doc) => doc.state === 'active')
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((doc) => ({ revision: doc.revision, digest: doc.digest }));
    }
    if (normalized.startsWith("SELECT revision, state, digest FROM archimancy_operation_catalogs WHERE application = $1 AND state IN ('active', 'draining') ORDER BY revision")) {
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog)
        .filter((doc) => doc.state === 'active' || doc.state === 'draining')
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((doc) => ({ revision: doc.revision, state: doc.state, digest: doc.digest }));
    }
    if (normalized.startsWith("SELECT revision, state, digest FROM archimancy_operation_catalogs WHERE application = $1 AND (state = 'active' OR revision = ANY($2::text[])) ORDER BY revision")) {
      const wanted = new Set(Array.isArray(parameters?.[1]) ? (parameters[1] as string[]) : []);
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog)
        .filter((doc) => doc.state === 'active' || wanted.has(doc.revision))
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((doc) => ({ revision: doc.revision, state: doc.state, digest: doc.digest }));
    }
    if (normalized.startsWith('SELECT state, digest, revision FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2')) {
      const raw = this.catalogs.get(`${parameters?.[0]}:${parameters?.[1]}`);
      if (!raw) return [];
      const doc = (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog;
      return [{ revision: doc.revision, state: doc.state, digest: doc.digest }];
    }
    if (normalized.startsWith('SELECT state, digest, revision FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision')) {
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog)
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((doc) => ({ revision: doc.revision, state: doc.state, digest: doc.digest }));
    }
    if (normalized.startsWith("SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND (state = 'active' OR revision = ANY($2::text[])) ORDER BY revision")) {
      const wanted = new Set(Array.isArray(parameters?.[1]) ? (parameters[1] as string[]) : []);
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog)
        .filter((doc) => doc.state === 'active' || wanted.has(doc.revision))
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((doc) => ({ document: doc }));
    }
    if (normalized.startsWith('SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = ANY($2::text[])')) {
      const wanted = new Set(Array.isArray(parameters?.[1]) ? (parameters[1] as string[]) : []);
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, raw]) => (typeof raw === 'string' ? JSON.parse(raw) : raw) as ApplicationOperationCatalog)
        .filter((doc) => wanted.has(doc.revision))
        .sort((left, right) => left.revision.localeCompare(right.revision))
        .map((doc) => ({ document: doc }));
    }
    if (normalized.startsWith('SELECT document FROM archimancy_operation_catalogs WHERE application = $1 AND revision = $2')) {
      const value = this.catalogs.get(`${parameters?.[0]}:${parameters?.[1]}`);
      return value ? [{ document: value }] : [];
    }
    if (normalized.startsWith('SELECT document FROM archimancy_operation_catalogs WHERE application = $1 ORDER BY revision')) {
      return [...this.catalogs.entries()]
        .filter(([key]) => key.startsWith(`${parameters?.[0]}:`))
        .map(([, document]) => ({ document }));
    }
    if (normalized.startsWith('SELECT kind, reference_id, operation_ids FROM archimancy_operation_catalog_references')) {
      const prefix = `${parameters?.[0]}:${parameters?.[1]}:`;
      return [...this.catalogReferences.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, operationIds]) => {
          const [, , kind, referenceId] = key.split(':');
          return { kind, reference_id: referenceId, operation_ids: operationIds };
        });
    }
    if (normalized.startsWith('SELECT application, id, domain, subject, authority, state, reason, source, causal_id, evidence, observed_at, expires_at FROM archimancy_operational_observations')) {
      const [application, domain] = parameters ?? [];
      return [...this.operationalObservations.values()]
        .filter((row) => row.application === application)
        .filter((row) => !normalized.includes('AND domain = $2') || row.domain === domain)
        .sort((left, right) =>
          String(right.observed_at).localeCompare(String(left.observed_at)));
    }
    return [];
  }
}

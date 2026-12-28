import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ApplicationIdentityReference,
  ApplicationOperationCatalog,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationDeploymentEvidenceReceipt,
  createApplicationOperationAuthorityRuntime,
} from '@archimancy/operations';

let activeEngine: PGlite | undefined;
let recordedStatements: string[] = [];

vi.mock('postgres', () => ({
  default: () => {
    const engine = activeEngine;
    if (!engine) throw new Error('Expected active PGlite test database.');
    const wrap = (runner: Pick<PGlite, 'query'>) => async (query: string, parameters: readonly unknown[] = []) => {
      recordedStatements.push(query);
      return (await runner.query<Record<string, unknown>>(query, [...parameters])).rows;
    };
    return {
      unsafe: wrap(engine),
      begin: async (callback: (tx: { unsafe: ReturnType<typeof wrap> }) => Promise<unknown>) =>
        engine.transaction(async (tx) => callback({ unsafe: wrap(tx) })),
      end: async () => {},
    };
  },
}));

import {
  applicationOperatorIdentity,
  bootstrapApplicationOperator,
  breakGlassApplicationOperator,
  publishApplicationDeploymentReceipt,
  revokeApplicationOperator,
} from '../src/application-operator-authority-command.js';

function catalogMutations(statements: readonly string[]): readonly string[] {
  return statements.filter(
    (statement) =>
      /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+archimancy_operation_catalogs\b/iu.test(statement),
  );
}

async function seedLiveAuthorityDatabase(engine: PGlite): Promise<void> {
  const sql: ApplicationAuthorityPostgresSql = {
    unsafe: async (query, parameters = []) => (await engine.query<Record<string, unknown>>(query, [...parameters])).rows,
    begin: async (callback) =>
      engine.transaction(async (tx) =>
        callback({
          unsafe: async (query, parameters = []) => (await tx.query<Record<string, unknown>>(query, [...parameters])).rows,
        })),
  };
  const issuer: ApplicationIdentityReference = {
    id: 'identity:application-authority',
    kind: 'service',
    issuer: 'archimancy',
    subject: 'application-authority',
  };
  const catalog: ApplicationOperationCatalog = {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application: 'guestbook',
    revision: 'rev-prod-live',
    digest: 'sha256:prod-live-digest',
    state: 'proposed',
    operations: [
      {
        apiVersion: 'archimancy.operation/v1alpha1',
        id: 'archimancy://operations/status',
        version: '1',
        name: 'status',
        kind: 'query',
        input: { digest: 'sha256:in', schema: { type: 'object' } },
        output: { digest: 'sha256:out', schema: { type: 'object' } },
        errors: {},
        authority: {
          classification: 'runtime-grantable',
          grantable: true,
          delegable: false,
          checks: ['execution'],
          defaultScope: { kind: 'all' },
          audiences: ['guestbook-api'],
          transports: ['direct'],
        },
        transports: [],
        placement: { nodeId: 'query.status', runtime: 'server' },
      },
    ],
  };
  const manifest: ApplicationStaticAuthorityManifest = {
    apiVersion: 'archimancy.authorityManifest/v1alpha1',
    application: 'guestbook',
    revision: 'auth-prod-1',
    identities: [issuer],
    permissions: [
      {
        id: 'permission:guestbook:ops',
        name: 'ops',
        operationIds: ['archimancy://operations/status'],
        scope: { kind: 'all' },
        transports: ['direct'],
        audiences: ['guestbook-api'],
        grantable: false,
      },
    ],
    roles: [{ id: 'role:guestbook:application-operator', name: 'application-operator', permissionIds: ['permission:guestbook:ops'] }],
    roleBootstraps: [],
    grants: [],
    outcomes: [],
  };
  const runtime = createApplicationOperationAuthorityRuntime({
    sql,
    application: 'guestbook',
    catalog,
    authorityManifest: manifest,
    catalogActivation: 'activate',
  });
  await runtime.prepare();
}

describe('application operator identity', () => {
  const options = {
    issuer: 'https://identity.example.test/',
    subject: 'operator-subject',
    reason: 'initial bootstrap',
  };

  it('uses one canonical URL issuer and identity digest across operator actions', () => {
    const canonical = applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test' });
    const slash = applicationOperatorIdentity(options);
    expect(slash).toEqual(canonical);
    expect(slash.issuer).toBe('https://identity.example.test');
    expect(applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test/team/' }).issuer)
      .toBe('https://identity.example.test/team');
  });

  it('preserves exact opaque issuers and rejects ambiguous URL issuers', () => {
    expect(applicationOperatorIdentity({ ...options, issuer: 'provider:realm/' }).issuer).toBe('provider:realm/');
    expect(() => applicationOperatorIdentity({ ...options, issuer: 'https://user@identity.example.test/' }))
      .toThrow('must not contain credentials');
    expect(() => applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test/?tenant=a' }))
      .toThrow('must not contain credentials');
    expect(() => applicationOperatorIdentity({ ...options, issuer: 'https://identity.example.test/#fragment' }))
      .toThrow('must not contain credentials');
  });
});

describe('application operator CLI catalog safety and artifactless operation', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const tempRoots: string[] = [];

  afterEach(async () => {
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    await activeEngine?.close();
    activeEngine = undefined;
    recordedStatements = [];
    while (tempRoots.length > 0) {
      const root = tempRoots.pop();
      if (root) await rm(root, { recursive: true, force: true });
    }
  });

  it('runs bootstrap, revoke, and break-glass with zero local artifacts and zero catalog mutations', async () => {
    const engine = new PGlite();
    await seedLiveAuthorityDatabase(engine);
    activeEngine = engine;
    recordedStatements = [];
    process.env.DATABASE_URL = 'postgres://unused.local/guestbook';

    const root = await mkdtemp(join(tmpdir(), 'archimancy-operator-no-artifacts-'));
    tempRoots.push(root);
    const outputs: string[] = [];
    const io = { cwd: root, stdout: (msg: string) => { outputs.push(msg); } };

    await bootstrapApplicationOperator({
      issuer: 'https://identity.example.test',
      subject: '2600b694-0000-4000-8000-000000000001',
      reason: 'initial bootstrap',
      json: true,
    }, io);
    await revokeApplicationOperator({
      issuer: 'https://identity.example.test',
      subject: '2600b694-0000-4000-8000-000000000001',
      identityId: 'identity:ory:2600b694-0000-4000-8000-000000000001',
      reason: 'rotation',
      json: true,
    }, io);
    await breakGlassApplicationOperator({
      issuer: 'https://identity.example.test',
      subject: '2600b694-0000-4000-8000-000000000001',
      reason: 'incident mitigation',
      incident: 'inc-42',
      expiresIn: '30m',
      acknowledge: 'ack-inc-42',
      json: true,
    }, io);

    expect(JSON.parse(outputs[0] ?? '{}')).toMatchObject({ action: 'bootstrap', status: 'granted' });
    expect(JSON.parse(outputs[1] ?? '{}')).toMatchObject({ action: 'revoke', status: 'revoked' });
    expect(JSON.parse(outputs[2] ?? '{}')).toMatchObject({ action: 'break-glass', status: 'granted' });
    expect(catalogMutations(recordedStatements)).toEqual([]);

    const catalogs = (
      await engine.query<{ revision: string; state: string }>(
        "SELECT revision, document->>'state' AS state FROM archimancy_operation_catalogs ORDER BY revision",
      )
    ).rows;
    expect(catalogs).toEqual([{ revision: 'rev-prod-live', state: 'active' }]);
  });

  it('never activates a mismatched local operation-catalog.json present in --out-dir', async () => {
    const engine = new PGlite();
    await seedLiveAuthorityDatabase(engine);
    activeEngine = engine;
    recordedStatements = [];
    process.env.DATABASE_URL = 'postgres://unused.local/guestbook';

    const root = await mkdtemp(join(tmpdir(), 'archimancy-operator-stale-catalog-'));
    tempRoots.push(root);
    const typekroDir = join(root, '.archimancy', 'deploy', 'typekro');
    await mkdir(typekroDir, { recursive: true });
    await writeFile(join(typekroDir, 'application-graph.json'), JSON.stringify({
      apiVersion: 'archimancy.appGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'guestbook' },
      nodes: [],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
    }));
    await writeFile(join(typekroDir, 'operation-catalog.json'), JSON.stringify({
      apiVersion: 'archimancy.operationCatalog/v1alpha1',
      revision: 'rev-local-ahead-of-prod',
      digest: 'sha256:local-mismatch',
      operations: [],
    }));

    const outputs: string[] = [];
    await bootstrapApplicationOperator({
      issuer: 'https://identity.example.test',
      subject: 'operator-2',
      reason: 'local checkout test',
      json: true,
    }, { cwd: root, stdout: (msg: string) => { outputs.push(msg); } });

    expect(JSON.parse(outputs[0] ?? '{}')).toMatchObject({ action: 'bootstrap', status: 'granted' });
    expect(catalogMutations(recordedStatements)).toEqual([]);
    const catalogs = (
      await engine.query<{ revision: string; state: string }>(
        "SELECT revision, document->>'state' AS state FROM archimancy_operation_catalogs ORDER BY revision",
      )
    ).rows;
    expect(catalogs).toEqual([{ revision: 'rev-prod-live', state: 'active' }]);
  });

  it('rejects --cluster-namespace, --database-secret, and --secret-key when --context is omitted', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-operator-cluster-ns-'));
    tempRoots.push(root);
    process.env.DATABASE_URL = 'postgres://unused.local/guestbook';
    await expect(
      bootstrapApplicationOperator({
        issuer: 'https://identity.example.test',
        subject: 'operator-3',
        reason: 'validation test',
        clusterNamespace: 'db-shared',
        json: true,
      }, { cwd: root, stdout() {} }),
    ).rejects.toThrow(/--cluster-namespace requires --context/u);
    await expect(
      bootstrapApplicationOperator({
        issuer: 'https://identity.example.test',
        subject: 'operator-3',
        reason: 'validation test',
        databaseSecret: 'custom-db-secret',
        json: true,
      }, { cwd: root, stdout() {} }),
    ).rejects.toThrow(/--database-secret requires --context/u);
    await expect(
      bootstrapApplicationOperator({
        issuer: 'https://identity.example.test',
        subject: 'operator-3',
        reason: 'validation test',
        secretKey: 'url',
        json: true,
      }, { cwd: root, stdout() {} }),
    ).rejects.toThrow(/--secret-key requires --context/u);
  });
});

describe('application operator deployment evidence', () => {
  it('treats an unavailable first-deployment authority store as absent evidence, not deployment failure', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-operator-evidence-'));
    // typecast: this negative-path fixture reaches the missing store before receipt fields are read.
    const receipt = {
      apiVersion: 'archimancy.deploymentEvidence/v1alpha1',
      kind: 'ApplicationDeploymentEvidenceReceipt',
    } as ApplicationDeploymentEvidenceReceipt;

    await expect(publishApplicationDeploymentReceipt(
      receipt,
      '.archimancy/deploy',
      { cwd: root, stdout() {} },
      { context: 'fresh-cluster', installationSpec: {} },
    )).resolves.toBe(false);
  });
});

import type { ApplicationOperationCatalog } from '@archimancy/core';
import { createApplicationAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { applicationInternalOperationInputDigest, createApplicationOperationAuthorityRuntime, encodeApplicationInternalOperationInvocation } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import type { FunctionNativePostgresNestedOperation } from '../src/model-command-postgres-runtime.js';
import { type ApplicationPostgresMigrationPhase, executeApplicationPostgresMigrationPhase } from '../src/postgres-migration-execution.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest } from '../src/relational-runtime.js';

// Refusal-only transport/current-authority prerequisite. No success receipt,
// migration history, original command or phase issuer is fabricated here.
const phase: ApplicationPostgresMigrationPhase = {
  schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1', application: 'records',
  key: 'retained-records', lockScope: 'records:primary', providerNodeId: 'database:primary',
  authorityName: 'primary', artifactDigest: `sha256:${'1'.repeat(64)}`,
  moduleDigest: `sha256:${'2'.repeat(64)}`, mappingDigest: `sha256:${'3'.repeat(64)}`,
  frameworkDigest: `sha256:${'9'.repeat(64)}`,
  preparationSources: [{ key: '0000.sql', digest: `sha256:${'4'.repeat(64)}` }],
  operationId: 'archimancy://models/Record/operations/create', audience: 'records-migration',
  source: { key: '0000.sql', digest: `sha256:${'4'.repeat(64)}`, schema: 'public', table: 'old_records',
    identityColumn: 'id', identity: 'one', rowDigestFormat: 'postgres-jsonb-text/v1', rowDigest: `sha256:${'5'.repeat(64)}` },
};
const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1', application: 'records',
  revision: 'r1', digest: `sha256:${'6'.repeat(64)}`, state: 'proposed',
  operations: [{ apiVersion: 'archimancy.operation/v1alpha1', id: phase.operationId,
    version: 'v1', name: 'create', kind: 'model.create',
    input: { digest: `sha256:${'7'.repeat(64)}`, schema: {} },
    output: { digest: `sha256:${'8'.repeat(64)}`, schema: {} }, errors: {},
    authority: { classification: 'assigned', grantable: true, delegable: false,
      checks: ['execution'], defaultScope: { kind: 'all' } },
    transports: [], placement: { nodeId: 'handler:Record.create', runtime: 'command-processor' },
  }],
};
const operation: FunctionNativePostgresNestedOperation = {
  operationId: phase.operationId, bindingId: 'Record.create', operation: 'create',
  command: { name: 'Record.create', version: 'v1' },
  errors: [], schemas: { input: {}, output: {}, errors: {} }, models: [],
  selfRead: false, historyModels: [], retry: { mode: 'never' }, history: false,
  outbox: [], commands: [], ordering: 'serial',
  model: { name: 'Record', tableName: 'records', provider: 'postgres', database: 'records',
    authorityName: 'primary', providerNodeId: 'database:primary', clusterName: 'records-db',
    secretName: 'records-db', secretKey: 'uri', connectionEnvName: 'DATABASE_URL',
    constraints: [], indexes: [], retention: { mode: 'retain' } },
  handler: () => { throw new Error('Denied migration must never execute this handler.'); },
};

function fixture() {
  let effects = 0;
  const sql: ApplicationPostgresSql = {
    async unsafe() { effects += 1; throw new Error('Denied migration must not issue SQL.'); },
    async begin() { effects += 1; throw new Error('Denied migration must not allocate a transaction.'); },
    async end() {},
  };
  const authority = createApplicationOperationAuthorityRuntime({ application: 'records', catalog, sql, schemaMode: 'verify' });
  return { effects: () => effects, options: {
    phase, catalog, operation, sql, authority,
    admissionToken: '', admissionSecret: 'migration-internal-transport-secret-at-least-32-bytes',
    contextSecret: 'selected-context-secret-distinct-from-invocation-signing',
    input: { id: 'one', label: 'retained' }, targetKey: 'one', idempotencyKey: 'retained-one', attempt: 1,
  } };
}

describe('owning migration phase fail-closed admission', () => {
  it('refuses a missing envelope or raw receipt JSON before transaction allocation', async () => {
    const { options, effects } = fixture();
    await expect(executeApplicationPostgresMigrationPhase(options)).rejects.toThrow('malformed');
    await expect(executeApplicationPostgresMigrationPhase({ ...options,
      admissionToken: JSON.stringify({ authorizationReceipt: { allowed: true } }),
    })).rejects.toThrow('malformed');
    expect(effects()).toBe(0);
  });

  it('refuses a caller-supplied checker on a genuine runtime instance', async () => {
    const { options, effects } = fixture();
    Object.assign(options.authority, { revalidate: async () => ({ allowed: true }) });
    await expect(executeApplicationPostgresMigrationPhase(options)).rejects.toThrow('AUTHORITY_OVERRIDE_FORBIDDEN');
    expect(effects()).toBe(0);
  });

  it('refuses an absent checker instead of taking the ordinary command no-receipt fallback', async () => {
    const { options, effects } = fixture();
    Object.defineProperty(options.authority, 'revalidate', { value: undefined });
    await expect(executeApplicationPostgresMigrationPhase(options)).rejects.toThrow('AUTHORITY_OVERRIDE_FORBIDDEN');
    expect(effects()).toBe(0);
  });

  it('refuses ordinary public/no-receipt authority and a provider mismatch', async () => {
    const { options, effects } = fixture();
    await expect(executeApplicationPostgresMigrationPhase({ ...options, catalog: { ...catalog,
      operations: catalog.operations.map(value => ({ ...value, authority: { ...value.authority, classification: 'public' } })),
    } })).rejects.toThrow('OPERATION_MISMATCH');
    await expect(executeApplicationPostgresMigrationPhase({ ...options,
      phase: { ...phase, providerNodeId: 'foreign-provider' },
    })).rejects.toThrow('OPERATION_MISMATCH');
    expect(effects()).toBe(0);
  });

  it('refuses a framework source table and malformed immutable pins before effects', async () => {
    const { options, effects } = fixture();
    await expect(executeApplicationPostgresMigrationPhase({ ...options,
      phase: { ...phase, source: { ...phase.source, table: 'archimancy_authority_records' } },
    })).rejects.toThrow('SOURCE_IDENTIFIER_INVALID');
    await expect(executeApplicationPostgresMigrationPhase({ ...options,
      phase: { ...phase, moduleDigest: 'moving-module' },
    })).rejects.toThrow('PHASE_INVALID');
    expect(effects()).toBe(0);
  });

  it('withholds plain-data retirement without fabricating a historical occurrence or lossless source archive', async () => {
    const { options, effects } = fixture();
    expect(options.phase.fact).toBeUndefined();
    expect(options.operation.outbox).toEqual([]);
    await expect(executeApplicationPostgresMigrationPhase({ ...options,
      phase: { ...phase, retirement: { policy: 'source-row-after-correspondence/v1' } },
    })).rejects.toThrow('RETIREMENT_MAPPING_INVALID');
    expect(effects()).toBe(0);
  });

  it('checks canonical revocation across an awaited transaction boundary without inventing migration history', async () => {
    const engine = new PGlite();
    let phaseTransactions = 0;
    const sql: ApplicationPostgresSql = {
      async unsafe(query, parameters = []) { return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
      async begin(work) {
        return engine.transaction(async connection => {
          const transaction: ApplicationPostgresTransactionSql = {
            async unsafe(query, parameters = []) { return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows; },
            json: value => JSON.stringify(value),
          };
          return work(transaction);
        });
      },
      json: value => JSON.stringify(value),
      async end() {},
    };
    try {
      const authority = createApplicationOperationAuthorityRuntime({ application: phase.application, catalog, sql });
      const active = await authority.prepare();
      // typecast: fixed identity kind feeds the existing typed canonical administration API, never a fabricated receipt/checker.
      const identity = { id: 'identity:administrator', kind: 'human' as const, issuer: 'unit-identity-provider', subject: 'administrator' };
      const grant = await authority.assignGrant({
        apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:retained-administration', origin: 'application',
        identity, operationIds: [phase.operationId], scope: { kind: 'all' },
        audiences: [phase.audience], transports: ['control-plane'],
        issuedBy: { id: 'identity:owner', kind: 'human', issuer: 'unit-identity-provider', subject: 'owner' },
        catalogRevision: active.revision, authorityRevision: await authority.authorityRevision(),
        createdAt: new Date().toISOString(),
      });
      const trustedContext = {};
      const contextSecret = 'selected-context-secret-distinct-from-invocation-signing';
      const contextDigest = applicationAdmittedContextDigest({ values: trustedContext, digestSecret: contextSecret });
      const principal = await authority.admitPrincipal({ id: 'principal:administrator', identity,
        audience: [phase.audience], authenticationMethod: 'unit-identity-provider',
      }, contextDigest);
      const input = { id: 'one', label: 'retained' };
      const request = { phase: { ...phase, source: { ...phase.source } }, input,
        targetKey: 'one', idempotencyKey: 'retained-one', attempt: 1 };
      const inputDigest = applicationInternalOperationInputDigest(request);
      const authorization = await authority.authorize({ principal, operationId: phase.operationId,
        target: { kind: 'all' }, audience: phase.audience, transport: 'control-plane',
        inputDigest, trustedContextDigest: contextDigest,
      });
      if (!authorization.allowed) throw new Error(authorization.code);
      expect(authorization.receipt.matchedGrantIds).toEqual([grant.id]);
      const now = new Date();
      const expiresAt = new Date(now.getTime() + 30_000).toISOString();
      const admission = { principal, trustedContext };
      const admissionSecret = 'migration-internal-transport-secret-at-least-32-bytes';
      const admissionToken = encodeApplicationInternalOperationInvocation(admissionSecret, {
        apiVersion: 'archimancy.internalOperation/v1alpha1', id: 'current-migration-phase',
        operationId: phase.operationId, operationVersion: authorization.receipt.operationVersion,
        inputDigest, audience: phase.audience, source: { transport: 'control-plane', workloadId: 'selected-migration' },
        admission, authorizationReceipt: authorization.receipt,
        context: withApplicationAdmissionExecutionV1(createApplicationAdmissionContextV1({
          admission, operation: { id: phase.operationId, transport: 'control-plane' }, correlationId: 'current-migration-phase',
        }), { authorizationReceipt: authorization.receipt, deadline: expiresAt,
          delivery: { id: 'current-migration-phase', source: 'archimancy://internal-operation/selected-migration' } }),
        issuedAt: now.toISOString(), expiresAt,
      });
      const phaseSql: ApplicationPostgresSql = { ...sql,
        async begin(work) {
          // Driver scheduling boundary only, not an issuer/checker substitute.
          // This engine has one process; no real PG concurrency is claimed.
          await authority.revokeGrant(grant.id, 'Administrative conversion revoked while execution awaited.');
          phaseTransactions += 1;
          return sql.begin(work);
        },
      };
      const options = { phase, catalog: active, operation, sql: phaseSql, authority,
        input, targetKey: 'one', idempotencyKey: 'retained-one', attempt: 1,
        admissionSecret, admissionToken, contextSecret };
      await expect(executeApplicationPostgresMigrationPhase({ ...options, attempt: 2 })).rejects.toThrow('authority evidence');
      await expect(executeApplicationPostgresMigrationPhase({ ...options,
        phase: { ...phase, mappingDigest: `sha256:${'9'.repeat(64)}` },
      })).rejects.toThrow('authority evidence');
      await expect(executeApplicationPostgresMigrationPhase(options)).rejects.toThrow('AUTHORIZATION_GRANT_REVOKED');
      expect(phaseTransactions).toBe(1);
      // A later retry must refuse before allocating a second transaction.
      await expect(executeApplicationPostgresMigrationPhase(options)).rejects.toThrow('AUTHORIZATION_GRANT_REVOKED');
      expect(phaseTransactions).toBe(1);
      expect((await engine.query("SELECT to_regclass('archimancy_migration_history') AS history")).rows)
        .toEqual([{ history: null }]);
    } finally { await engine.close(); }
  }, 30_000);
});

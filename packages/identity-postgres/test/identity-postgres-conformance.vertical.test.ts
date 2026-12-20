// typecast-file-boundary: the PGlite test harness adapts PGlite's query/exec/transaction API to the narrow postgres.Sql surface used by @archimancy/identity-postgres.
import { PGlite, type Transaction } from '@electric-sql/pglite';
import type {
  ApplicationIdentityAdmissionReceipt,
  ApplicationIdentityProjectionFrontier,
  ApplicationOAuthAuthorizationFlowRecord,
  ApplicationOrphanedProviderSession,
  ApplicationPreAuthenticationFlowRecord,
} from '@archimancy/identity';
import type { Sql } from 'postgres';
import { afterEach, describe, expect, it } from 'vitest';
import { createPostgresApplicationIdentityStores } from '../src/index.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function createPgliteSql(engine: PGlite): Sql {
  const adapt = (database: PGlite | Transaction) => ({
    async unsafe(query: string, parameters?: readonly unknown[]) {
      const trimmed = query.trim();
      if ((!parameters || parameters.length === 0) && trimmed.includes(';')) {
        await database.exec(query);
        return [];
      }
      const normalizedParams = parameters?.map((value) =>
        value !== null && typeof value === 'object' ? JSON.stringify(value) : value,
      );
      const result = await database.query<Record<string, unknown>>(
        query,
        normalizedParams ? [...normalizedParams] : undefined,
      );
      return result.rows;
    },
  });

  return {
    ...adapt(engine),
    begin: <T>(operation: (transaction: unknown) => Promise<T>) =>
      engine.transaction((transaction) => operation(adapt(transaction))),
    end: () => engine.close(),
  } as unknown as Sql;
}

async function openTestDatabase(): Promise<{ engine: PGlite; sql: Sql }> {
  const engine = new PGlite();
  cleanups.push(() => engine.close());
  return { engine, sql: createPgliteSql(engine) };
}

function makeFlow(
  overrides: Partial<ApplicationPreAuthenticationFlowRecord> = {},
): ApplicationPreAuthenticationFlowRecord {
  return {
    apiVersion: 'archimancy.identity/v1alpha1',
    id: 'flow-001',
    kind: 'login',
    provider: 'neutral-idp',
    providerFlowId: 'prov-flow-001',
    browserBindingDigest: `sha256:${'1'.repeat(64)}`,
    csrfBindingDigest: `sha256:${'2'.repeat(64)}`,
    providerContinuityDigest: `sha256:${'3'.repeat(64)}`,
    allowedTransitions: ['submit', 'complete'],
    completedTransitions: [],
    state: 'active',
    attempts: 0,
    maximumAttempts: 5,
    issuedAt: '2026-12-02T00:00:00.000Z',
    expiresAt: '2026-12-02T00:15:00.000Z',
    version: 1,
    ...overrides,
  };
}

function makeReceipt(
  overrides: Partial<ApplicationIdentityAdmissionReceipt> = {},
): ApplicationIdentityAdmissionReceipt {
  return {
    apiVersion: 'archimancy.identityAdmission/v1alpha1',
    id: 'rcpt-001',
    flowId: 'flow-001',
    provider: 'neutral-idp',
    providerCompletionKey: 'comp-key-001',
    providerSessionId: 'sess-001',
    principal: {
      id: 'principal-001',
      kind: 'human',
      identity: {
        id: 'archimancy://identity/human/sub-001',
        kind: 'human',
        issuer: 'https://idp.example.invalid',
        subject: 'sub-001',
      },
      roles: ['member'],
      audience: ['app-gateway'],
      authenticationMethod: 'password',
      trustedContextDigest: `sha256:${'4'.repeat(64)}`,
      authorityRevision: 'rev-1',
      catalogRevision: 'cat-1',
      admittedAt: '2026-12-02T00:01:00.000Z',
      sessionId: 'sess-001',
    },
    authenticationMethod: 'password',
    assurance: ['aal1'],
    trustedContextDigest: `sha256:${'4'.repeat(64)}`,
    issuedAt: '2026-12-02T00:01:00.000Z',
    expiresAt: '2026-12-02T01:01:00.000Z',
    ...overrides,
  };
}

function makeOrphan(
  overrides: Partial<ApplicationOrphanedProviderSession> = {},
): ApplicationOrphanedProviderSession {
  return {
    apiVersion: 'archimancy.identityOrphan/v1alpha1',
    id: 'orphan-001',
    flowId: 'flow-001',
    provider: 'neutral-idp',
    providerSessionId: 'orphan-sess-001',
    providerCompletionKey: 'orphan-comp-001',
    reason: 'flow_expired_after_provider_session',
    state: 'pending',
    createdAt: '2026-12-02T00:05:00.000Z',
    version: 1,
    ...overrides,
  };
}

function makeOAuthFlow(
  overrides: Partial<ApplicationOAuthAuthorizationFlowRecord> = {},
): ApplicationOAuthAuthorizationFlowRecord {
  return {
    apiVersion: 'archimancy.oauth/v1alpha1',
    id: 'oauth-flow-001',
    provider: 'neutral-oauth',
    providerAuthorizationRequestId: 'prov-authz-001',
    authorizationRequestId: 'authz-001',
    clientId: 'client-001',
    clientRevision: 'rev-1',
    redirectUri: 'https://client.example.invalid/callback',
    scopes: ['openid', 'profile'],
    resources: ['https://api.example.invalid'],
    audience: ['api'],
    codeChallenge: 'challenge-001',
    codeChallengeMethod: 'S256',
    resourceOwner: {
      id: 'archimancy://identity/human/sub-001',
      kind: 'human',
      issuer: 'https://idp.example.invalid',
      subject: 'sub-001',
    },
    resourceOwnerPrincipalId: 'principal-001',
    sessionId: 'sess-001',
    authenticationMethod: 'password',
    authorityRevision: 'rev-1',
    browserBindingDigest: `sha256:${'5'.repeat(64)}`,
    csrfBindingDigest: `sha256:${'6'.repeat(64)}`,
    state: 'active',
    issuedAt: '2026-12-02T00:00:00.000Z',
    expiresAt: '2026-12-02T00:10:00.000Z',
    version: 1,
    ...overrides,
  };
}

describe('@archimancy/identity-postgres vertical conformance (PGlite)', () => {
  it('prepares schema idempotently, supports custom schemas, and rejects unsafe schema identifiers', async () => {
    const { engine, sql } = await openTestDatabase();
    expect(() =>
      createPostgresApplicationIdentityStores({ sql, schema: 'bad-schema; DROP TABLE users' }),
    ).toThrow('is not a safe identifier');

    await engine.exec('CREATE SCHEMA identity_custom');
    const stores = createPostgresApplicationIdentityStores({ sql, schema: 'identity_custom' });
    await Promise.all([stores.prepare(), stores.prepare()]);
    await stores.prepare();

    const tables = await engine.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = 'identity_custom'
       ORDER BY table_name`,
    );
    expect(tables.rows.map((row) => row.table_name)).toEqual([
      'archimancy_identity_admission_receipts',
      'archimancy_identity_flows',
      'archimancy_identity_orphans',
      'archimancy_identity_projection_frontiers',
      'archimancy_oauth_authorization_flows',
    ]);
  });

  it('enforces identity flow CRUD, optimistic concurrency, transactional admission commit/replay, and orphan lifecycle', async () => {
    const { sql } = await openTestDatabase();
    const { flows } = createPostgresApplicationIdentityStores({ sql });

    expect(await flows.getFlow('missing-flow')).toBeUndefined();
    expect(await flows.getAdmissionReceipt('missing-key')).toBeUndefined();

    // Create + duplicate rejection
    const created = await flows.createFlow(makeFlow());
    expect(created).toEqual(makeFlow());
    await expect(flows.createFlow(makeFlow())).rejects.toThrow('already exists');
    expect(await flows.getFlow('flow-001')).toEqual(created);

    // Optimistic version progression + stale version / non-unit jump rejections
    const v2 = await flows.replaceFlow(
      makeFlow({ version: 2, attempts: 1, completedTransitions: ['submit'] }),
      1,
    );
    expect(v2.version).toBe(2);
    expect(v2.attempts).toBe(1);
    await expect(flows.replaceFlow(makeFlow({ version: 4 }), 2)).rejects.toThrow(
      'must advance version 2 by exactly one',
    );
    await expect(flows.replaceFlow(makeFlow({ version: 2 }), 1)).rejects.toThrow(
      'changed concurrently or is unavailable',
    );

    // Transactional admission: stale expectedFlowVersion rolls back receipt cleanly
    await expect(
      flows.commitAdmission({
        flow: makeFlow({ version: 2, state: 'consumed', consumedAt: '2026-12-02T00:01:00.000Z' }),
        expectedFlowVersion: 1,
        receipt: makeReceipt({ providerCompletionKey: 'comp-stale' }),
      }),
    ).rejects.toThrow('changed concurrently or is unavailable');
    expect(await flows.getAdmissionReceipt('comp-stale')).toBeUndefined();

    // Transactional admission: first commit succeeds and persists flow + receipt atomically
    const committed = await flows.commitAdmission({
      flow: makeFlow({ version: 3, state: 'consumed', consumedAt: '2026-12-02T00:01:00.000Z' }),
      expectedFlowVersion: 2,
      receipt: makeReceipt(),
    });
    expect(committed.kind).toBe('committed');
    expect(committed.flow.version).toBe(3);
    expect(committed.flow.state).toBe('consumed');
    expect(committed.receipt.id).toBe('rcpt-001');
    expect(await flows.getAdmissionReceipt('comp-key-001')).toEqual(committed.receipt);

    // Idempotent replay with same completion key + same flow returns replayed receipt
    const replayed = await flows.commitAdmission({
      flow: makeFlow({ version: 3, state: 'consumed', consumedAt: '2026-12-02T00:01:00.000Z' }),
      expectedFlowVersion: 2,
      receipt: makeReceipt(),
    });
    expect(replayed.kind).toBe('replayed');
    expect(replayed.flow).toEqual(committed.flow);
    expect(replayed.receipt).toEqual(committed.receipt);

    // Cross-flow completion key collision is rejected
    await flows.createFlow(makeFlow({ id: 'flow-002' }));
    await expect(
      flows.commitAdmission({
        flow: makeFlow({ id: 'flow-002', version: 2, state: 'consumed' }),
        expectedFlowVersion: 1,
        receipt: makeReceipt({ flowId: 'flow-002', providerCompletionKey: 'comp-key-001' }),
      }),
    ).rejects.toThrow('belongs to identity flow flow-001');

    // Orphan deduplication, ordered pending listing, limit validation, and resolution
    const o1 = await flows.recordOrphan(
      makeOrphan({ id: 'orphan-b', createdAt: '2026-12-02T00:06:00.000Z', providerCompletionKey: 'oc-2' }),
    );
    const o2 = await flows.recordOrphan(
      makeOrphan({ id: 'orphan-a', createdAt: '2026-12-02T00:05:00.000Z', providerCompletionKey: 'oc-1' }),
    );
    const dedup = await flows.recordOrphan(
      makeOrphan({ id: 'orphan-a-dup', createdAt: '2026-12-02T00:05:00.000Z', providerCompletionKey: 'oc-1' }),
    );
    expect(dedup.id).toBe(o2.id);

    await expect(flows.listPendingOrphans(0)).rejects.toThrow('between 1 and 10000');
    await expect(flows.listPendingOrphans(10_001)).rejects.toThrow('between 1 and 10000');

    const pending = await flows.listPendingOrphans(10);
    expect(pending.map((item) => item.id)).toEqual([o2.id, o1.id]);

    const resolved = await flows.resolveOrphan(o2.id, 1, {
      state: 'revoked',
      resolvedAt: '2026-12-02T00:07:00.000Z',
      evidence: { revokedBy: 'reconciler', statusCode: 204 },
    });
    expect(resolved.state).toBe('revoked');
    expect(resolved.version).toBe(2);
    expect(resolved.resolvedAt).toBe('2026-12-02T00:07:00.000Z');
    expect(resolved.resolutionEvidence).toEqual({ revokedBy: 'reconciler', statusCode: 204 });

    // Re-resolving a resolved orphan or using a stale version fails closed
    await expect(
      flows.resolveOrphan(o2.id, 2, {
        state: 'expired',
        resolvedAt: '2026-12-02T00:08:00.000Z',
      }),
    ).rejects.toThrow('changed concurrently or is unavailable');
    expect((await flows.listPendingOrphans(10)).map((item) => item.id)).toEqual([o1.id]);
  });

  it('enforces OAuth authorization flow lifecycle and optimistic concurrency', async () => {
    const { sql } = await openTestDatabase();
    const { oauth } = createPostgresApplicationIdentityStores({ sql });

    expect(await oauth.get('missing-oauth')).toBeUndefined();

    const initial = await oauth.create(makeOAuthFlow());
    expect(initial).toEqual(makeOAuthFlow());
    await expect(oauth.create(makeOAuthFlow())).rejects.toThrow('already exists');
    expect(await oauth.get('oauth-flow-001')).toEqual(initial);

    const approving = await oauth.replace(
      makeOAuthFlow({ version: 2, state: 'approving' }),
      1,
    );
    expect(approving.state).toBe('approving');
    expect(approving.version).toBe(2);

    const approved = await oauth.replace(
      makeOAuthFlow({
        version: 3,
        state: 'approved',
        decidedAt: '2026-12-02T00:02:00.000Z',
        providerDecisionId: 'dec-001',
      }),
      2,
    );
    expect(approved.state).toBe('approved');
    expect(approved.providerDecisionId).toBe('dec-001');

    // Stale expectedVersion and non-unit jump both fail closed
    await expect(
      oauth.replace(makeOAuthFlow({ version: 3, state: 'denied' }), 2),
    ).rejects.toThrow('changed concurrently or is unavailable');
    await expect(
      oauth.replace(makeOAuthFlow({ version: 5, state: 'denied' }), 3),
    ).rejects.toThrow('must advance version 3 by exactly one');
  });

  it('enforces monotonic identity projection frontiers with CAS semantics', async () => {
    const { sql } = await openTestDatabase();
    const { frontiers } = createPostgresApplicationIdentityStores({ sql });

    expect(await frontiers.read('directory-members')).toBeUndefined();

    const initialFrontier: ApplicationIdentityProjectionFrontier = {
      projection: 'directory-members',
      sourceAuthorityRevision: 'rev-1',
      sourceSequence: 0,
      projectedAt: '2026-12-02T00:00:00.000Z',
      state: 'current',
    };
    const f0 = await frontiers.commit(initialFrontier, undefined);
    expect(f0).toEqual(initialFrontier);
    expect(await frontiers.read('directory-members')).toEqual(f0);

    // Duplicate initial insert fails closed
    await expect(frontiers.commit(initialFrontier, undefined)).rejects.toThrow(
      'changed concurrently or is unavailable',
    );

    // Advance frontier monotonically
    const f5 = await frontiers.commit(
      {
        projection: 'directory-members',
        sourceAuthorityRevision: 'rev-2',
        sourceSequence: 5,
        projectedAt: '2026-12-02T00:01:00.000Z',
        state: 'current',
      },
      0,
    );
    expect(f5.sourceSequence).toBe(5);
    expect(f5.sourceAuthorityRevision).toBe('rev-2');

    // Same-sequence failure recording is allowed when expectedSourceSequence matches
    const f5Failed = await frontiers.commit(
      {
        projection: 'directory-members',
        sourceAuthorityRevision: 'rev-2',
        sourceSequence: 5,
        projectedAt: '2026-12-02T00:02:00.000Z',
        state: 'failed',
        failure: 'transient sink timeout',
      },
      5,
    );
    expect(f5Failed.state).toBe('failed');
    expect(f5Failed.failure).toBe('transient sink timeout');

    // Backward sequence, stale expected sequence, and invalid negative sequence fail closed
    await expect(
      frontiers.commit({ ...f5Failed, sourceSequence: 4 }, 5),
    ).rejects.toThrow('changed concurrently or is unavailable');
    await expect(
      frontiers.commit({ ...f5Failed, sourceSequence: 6 }, 0),
    ).rejects.toThrow('changed concurrently or is unavailable');
    await expect(
      frontiers.commit({ ...f5Failed, sourceSequence: -1 }, 5),
    ).rejects.toThrow('sequence is invalid');
  });
});

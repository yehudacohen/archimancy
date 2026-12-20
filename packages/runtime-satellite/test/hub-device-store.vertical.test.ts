import { type ApplicationOAuthClient, applicationOAuthDeviceCodeGrantType, createApplicationOAuthDeviceAuthorizationRuntime } from '@archimancy/identity';
import { afterEach, describe, expect, test } from 'vitest';
import {
  createPostgresOAuthDeviceAuthorizationStore,
  satelliteDeviceAuthorizationPostgresSchemaStatements,
} from '../src/hub-device-store.js';
import { openPgliteSatelliteStore } from '../src/pglite-store.js';

const client: ApplicationOAuthClient = {
  apiVersion: 'archimancy.oauth/v1alpha1',
  id: 'neutral-device-installer',
  type: 'public',
  redirectUris: [],
  allowedScopes: ['archimancy.satellite/enroll'],
  allowedResources: [],
  allowedAudience: [],
  grantTypes: [applicationOAuthDeviceCodeGrantType],
  requirePkce: false,
  state: 'active',
  revision: '1',
};

describe('Postgres OAuth device authorization store (Defect #8 / G10)', () => {
  const closers: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (closers.length > 0) await closers.pop()?.();
  });

  test('pending device grants survive a hub restart, enforce compare-and-set on approval, and consume once', async () => {
    const pglite = await openPgliteSatelliteStore({
      migrations: [{
        key: '0000_device_auth',
        kind: 'application',
        sql: satelliteDeviceAuthorizationPostgresSchemaStatements.join(';\n'),
        digest: 'device-auth-test',
      }],
    });
    closers.push(() => pglite.close());

    let clockMs = Date.parse('2026-12-07T18:00:00.000Z');
    const now = () => new Date(clockMs);

    // Instance 1 (before hub restart): device requests a user code.
    const runtimeBeforeRestart = createApplicationOAuthDeviceAuthorizationRuntime({
      store: createPostgresOAuthDeviceAuthorizationStore({ sql: pglite.sql, now }),
      clock: now,
    });
    const issued = await runtimeBeforeRestart.authorize({
      client,
      scopes: ['archimancy.satellite/enroll'],
      binding: { satellite: 'neutral-edge', keyThumbprint: 'thumb-1' },
    });

    // Polling before approval stays pending.
    expect(await runtimeBeforeRestart.poll({ clientId: client.id, deviceCode: issued.deviceCode })).toEqual({ status: 'authorization_pending' });

    // Instance 2 (after hub restart): fresh runtime over the same Postgres database finds the pending grant.
    const runtimeAfterRestart = createApplicationOAuthDeviceAuthorizationRuntime({
      store: createPostgresOAuthDeviceAuthorizationStore({ sql: pglite.sql, now }),
      clock: now,
    });
    const viewed = await runtimeAfterRestart.inspect(issued.userCode);
    expect(viewed.clientId).toBe(client.id);
    expect(viewed.binding).toEqual({ satellite: 'neutral-edge', keyThumbprint: 'thumb-1' });

    // Approver decides after restart.
    await runtimeAfterRestart.decide({
      userCode: issued.userCode,
      decision: 'approve',
      principal: { id: 'operator-1' },
      grant: { install: 'inst-1' },
    });

    // A second decision on the same user code is refused.
    await expect(runtimeAfterRestart.decide({
      userCode: issued.userCode,
      decision: 'deny',
      principal: { id: 'operator-2' },
    })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_ALREADY_DECIDED' });

    // Instance 3 (another hub replica): first poll consumes the grant and returns approved; second returns invalid_grant.
    clockMs += 6_000;
    const runtimeReplica = createApplicationOAuthDeviceAuthorizationRuntime({
      store: createPostgresOAuthDeviceAuthorizationStore({ sql: pglite.sql, now }),
      clock: now,
    });
    const approved = await runtimeReplica.poll({ clientId: client.id, deviceCode: issued.deviceCode });
    expect(approved.status).toBe('approved');
    if (approved.status === 'approved') {
      expect(approved.authorization.decision?.grant).toEqual({ install: 'inst-1' });
    }
    expect(await runtimeReplica.poll({ clientId: client.id, deviceCode: issued.deviceCode })).toEqual({ status: 'invalid_grant' });
  });

  test('compare-and-set rejects stale version replacements directly', async () => {
    const pglite = await openPgliteSatelliteStore({
      migrations: [{
        key: '0000_device_auth',
        kind: 'application',
        sql: satelliteDeviceAuthorizationPostgresSchemaStatements.join(';\n'),
        digest: 'device-auth-cas-test',
      }],
    });
    closers.push(() => pglite.close());

    const store = createPostgresOAuthDeviceAuthorizationStore({ sql: pglite.sql });
    const created = await store.create({
      apiVersion: 'archimancy.oauth/v1alpha1',
      id: 'sha256:device-1',
      userCodeDigest: 'sha256:user-1',
      clientId: client.id,
      scopes: ['archimancy.satellite/enroll'],
      binding: { satellite: 'edge' },
      state: 'pending',
      issuedAt: '2026-12-07T18:00:00.000Z',
      expiresAt: '2026-12-07T18:10:00.000Z',
      intervalSeconds: 5,
      version: 1,
    });
    const updated = await store.replace({ ...created, state: 'approved', version: 2 }, 1);
    expect(updated.version).toBe(2);
    await expect(store.replace({ ...created, state: 'denied', version: 2 }, 1)).rejects.toThrow(/expected version 1/u);
  });
});

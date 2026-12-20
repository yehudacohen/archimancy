import { describe, expect, test } from 'vitest';
import {
  type ApplicationOAuthClient,
  ApplicationOAuthDeviceAuthorizationError,
  applicationOAuthDeviceCodeGrantType,
  createApplicationOAuthDeviceAuthorizationRuntime,
  MemoryApplicationOAuthDeviceAuthorizationStore,
} from '../src/index.js';

const client: ApplicationOAuthClient = {
  apiVersion: 'archimancy.oauth/v1alpha1', id: 'device-client', type: 'public', redirectUris: [],
  allowedScopes: ['enroll'], allowedResources: [], allowedAudience: [], grantTypes: [applicationOAuthDeviceCodeGrantType],
  requirePkce: false, state: 'active', revision: '1',
};

function setup(attempts?: { maxFailures?: number; windowSeconds?: number; lockoutSeconds?: number }) {
  let now = new Date('2026-12-06T00:00:00.000Z');
  const store = new MemoryApplicationOAuthDeviceAuthorizationStore();
  const runtime = createApplicationOAuthDeviceAuthorizationRuntime({ store, clock: () => now, ...(attempts ? { userCodeAttempts: attempts } : {}) });
  return { runtime, store, advance: (seconds: number) => { now = new Date(now.getTime() + seconds * 1_000); } };
}

describe('the OAuth device authorization grant (RFC 8628)', () => {
  test('polls wait until approval, then return the grant once; the codes are stored only as digests', async () => {
    const { runtime, store, advance } = setup();
    const created: unknown[] = [];
    const originalCreate = store.create.bind(store);
    store.create = async record => { created.push(record); return originalCreate(record); };
    const issued = await runtime.authorize({ client, scopes: ['enroll'], binding: { publicKey: 'device-key' } });
    expect(issued).toMatchObject({ expiresIn: 600, interval: 5 });
    expect(issued.userCode).toMatch(/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/u);
    const view = await runtime.inspect(issued.userCode);
    // The approval page's view carries no digests or decision.
    expect(Object.keys(view).sort()).toEqual(['binding', 'clientId', 'expiresAt', 'scopes']);
    expect(view).toMatchObject({ clientId: client.id, scopes: ['enroll'] });
    const stored = JSON.stringify([...created]);
    expect(stored).not.toContain(issued.userCode);
    expect(stored).not.toContain(issued.deviceCode);

    expect(await runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode })).toEqual({ status: 'authorization_pending' });
    // Polling faster than the interval slows the device down.
    advance(1);
    expect(await runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode })).toEqual({ status: 'slow_down' });
    advance(10);
    expect(await runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode })).toEqual({ status: 'authorization_pending' });

    // A person types the code loosely; it still matches.
    const typed = issued.userCode.toLowerCase().replace('-', ' ');
    expect((await runtime.inspect(typed)).binding).toEqual({ publicKey: 'device-key' });
    await runtime.decide({ userCode: typed, decision: 'approve', principal: { id: 'admin-1' }, grant: { install: 'install-1' } });
    advance(10);
    const approved = await runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode });
    expect(approved).toMatchObject({ status: 'approved', authorization: { decision: { principalId: 'admin-1', grant: { install: 'install-1' } }, binding: { publicKey: 'device-key' } } });
    // The device code is spent.
    expect(await runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode })).toEqual({ status: 'invalid_grant' });
  });

  test('the user code is single-use and expires; a denial and a wrong client are answered as the RFC says', async () => {
    const { runtime, advance } = setup();
    const first = await runtime.authorize({ client, scopes: ['enroll'] });
    await runtime.decide({ userCode: first.userCode, decision: 'deny', principal: { id: 'admin-1' } });
    await expect(runtime.decide({ userCode: first.userCode, decision: 'approve', principal: { id: 'admin-2' } }))
      .rejects.toMatchObject({ code: 'OAUTH_DEVICE_ALREADY_DECIDED' });
    expect(await runtime.poll({ clientId: client.id, deviceCode: first.deviceCode })).toEqual({ status: 'access_denied' });
    expect(await runtime.poll({ clientId: 'another-client', deviceCode: first.deviceCode })).toEqual({ status: 'invalid_grant' });

    const second = await runtime.authorize({ client, scopes: ['enroll'] });
    advance(600);
    await expect(runtime.decide({ userCode: second.userCode, decision: 'approve', principal: { id: 'admin-1' } }))
      .rejects.toBeInstanceOf(ApplicationOAuthDeviceAuthorizationError);
    expect(await runtime.poll({ clientId: client.id, deviceCode: second.deviceCode })).toEqual({ status: 'expired_token' });
  });

  test('only a client registered for the device grant, within its scopes, may start one', async () => {
    const { runtime } = setup();
    await expect(runtime.authorize({ client: { ...client, grantTypes: ['authorization_code'] }, scopes: [] })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_CLIENT_INVALID' });
    await expect(runtime.authorize({ client, scopes: ['admin'] })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_CLIENT_INVALID' });
  });

  test('two concurrent polls of an approved code: one gets the grant, the other invalid_grant, neither throws', async () => {
    const { runtime, advance } = setup();
    const issued = await runtime.authorize({ client, scopes: ['enroll'] });
    await runtime.decide({ userCode: issued.userCode, decision: 'approve', principal: { id: 'admin-1' }, grant: { install: 'i' } });
    advance(10);
    const polls = await Promise.all([1, 2, 3].map(() => runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode })));
    expect(polls.map(poll => poll.status).sort()).toEqual(['approved', 'invalid_grant', 'invalid_grant']);
  });

  test('concurrent polls of a pending code answer without a store version error', async () => {
    const { runtime, advance } = setup();
    const issued = await runtime.authorize({ client, scopes: ['enroll'] });
    advance(10);
    const polls = await Promise.all([1, 2, 3, 4].map(() => runtime.poll({ clientId: client.id, deviceCode: issued.deviceCode })));
    expect(polls.every(poll => poll.status === 'authorization_pending' || poll.status === 'slow_down')).toBe(true);
  });

  test('two decisions racing on one code: one wins, the other is told it was already decided', async () => {
    const { runtime } = setup();
    const issued = await runtime.authorize({ client, scopes: ['enroll'] });
    const results = await Promise.allSettled([
      runtime.decide({ userCode: issued.userCode, decision: 'approve', principal: { id: 'a' } }),
      runtime.decide({ userCode: issued.userCode, decision: 'deny', principal: { id: 'b' } }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find(result => result.status === 'rejected');
    expect(lost).toMatchObject({ reason: { code: 'OAUTH_DEVICE_ALREADY_DECIDED' } });
  });

  test('guessing user codes is limited per source and the lockout ends', async () => {
    const { runtime, advance } = setup({ maxFailures: 3, windowSeconds: 60, lockoutSeconds: 120 });
    const issued = await runtime.authorize({ client, scopes: ['enroll'] });
    for (let guess = 0; guess < 3; guess += 1) {
      await expect(runtime.inspect('BBBB-CCCC', { source: 'one' })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_USER_CODE_INVALID' });
    }
    // Locked: even the right code is refused for this source, without asking the store.
    await expect(runtime.inspect(issued.userCode, { source: 'one' })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_USER_CODE_LOCKED' });
    await expect(runtime.decide({ userCode: issued.userCode, decision: 'approve', principal: { id: 'a' }, source: 'one' })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_USER_CODE_LOCKED' });
    // Another source isn't affected.
    expect((await runtime.inspect(issued.userCode, { source: 'two' })).clientId).toBe(client.id);
    advance(121);
    expect((await runtime.inspect(issued.userCode, { source: 'one' })).clientId).toBe(client.id);
  });

  test('failures older than the window are forgotten', async () => {
    const { runtime, advance } = setup({ maxFailures: 3, windowSeconds: 60, lockoutSeconds: 120 });
    for (let guess = 0; guess < 2; guess += 1) await runtime.inspect('BBBB-CCCC').catch(() => undefined);
    advance(61);
    for (let guess = 0; guess < 2; guess += 1) await runtime.inspect('BBBB-CCCC').catch(() => undefined);
    await expect(runtime.inspect('BBBB-CCCC')).rejects.toMatchObject({ code: 'OAUTH_DEVICE_USER_CODE_INVALID' });
  });

  test('running out of unique user codes is a coded refusal', async () => {
    const { runtime, store } = setup();
    let record: Awaited<ReturnType<typeof store.get>>;
    const originalCreate = store.create.bind(store);
    store.create = async created => { record = created; return originalCreate(created); };
    await runtime.authorize({ client, scopes: ['enroll'] });
    store.findByUserCode = async () => record;
    await expect(runtime.authorize({ client, scopes: ['enroll'] })).rejects.toMatchObject({ code: 'OAUTH_DEVICE_CODE_ALLOCATION_FAILED' });
  });
});

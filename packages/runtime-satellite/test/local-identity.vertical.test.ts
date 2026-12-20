import { afterEach, describe, expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import {
  createMemorySatelliteLocalAccountStore,
  createPostgresSatelliteLocalAccountStore,
  createSatelliteLocalIdentity,
  hashSatellitePin,
  type SatelliteLocalAccount,
  type SatelliteLocalAccountStore,
  SatellitePinPolicyError,
  satelliteLocalAccountPostgresSchemaStatements,
  satellitePinAuthenticationMethod,
  satellitePinPolicy,
} from '../src/local-identity.js';
import { satelliteInstallTrustedContext } from '../src/operations.js';
import { closeAll, compose, installIdentity, rows, setCounter } from './support.js';

/** Each test opens embedded PGlite stores, which start slowly on a loaded machine. */
const pgliteTimeout = { timeout: 30_000 };

afterEach(closeAll);

const trustedContext = satelliteInstallTrustedContext(installIdentity);

async function storeOn(kind: 'memory' | 'postgres'): Promise<SatelliteLocalAccountStore> {
  if (kind === 'memory') return createMemorySatelliteLocalAccountStore();
  const runtime = await compose({ uses: { models: true, events: false } });
  if (runtime.store.kind !== 'pglite') throw new Error('Expected the PGlite store.');
  for (const statement of satelliteLocalAccountPostgresSchemaStatements) await runtime.store.sql.unsafe(statement, []);
  return createPostgresSatelliteLocalAccountStore({ sql: runtime.store.sql });
}

/** A staff account as the hub syncs it: the PIN's hash, never the PIN. */
async function staff(id: string, pin: string, pinVersion = 1, roles = ['member']): Promise<SatelliteLocalAccount> {
  return { id, displayName: `Staff ${id}`, roles, pinHash: await hashSatellitePin(pin), pinVersion };
}

function bearer(token: string): Request {
  return new Request('https://install.local/items', { headers: { authorization: `Bearer ${token}` } });
}

describe('the satellite local identity provider (G9)', pgliteTimeout, () => {
  test('the hub hashes a 6-digit PIN with argon2id and refuses any other PIN', async () => {
    const hash = await hashSatellitePin('482913');
    expect(hash).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/u);
    expect(hash).not.toContain('482913');
    for (const pin of ['48291', '4829134', 'abcdef', '']) await expect(hashSatellitePin(pin)).rejects.toBeInstanceOf(SatellitePinPolicyError);
  });

  test.each(['memory', 'postgres'] as const)('%s store: 5 wrong PINs lock the account until the admin resets the PIN on the hub', async kind => {
    const accounts = await storeOn(kind);
    const identity = createSatelliteLocalIdentity({ accounts, trustedContext, audience: ['lan'] });
    await accounts.sync([await staff('ana', '482913')]);
    const signedIn = await identity.signIn({ account: 'ana', pin: '482913' });
    if (!signedIn.ok) throw new Error('expected a session');

    for (let attempt = 1; attempt <= 4; attempt += 1) expect(await identity.signIn({ account: 'ana', pin: '000000' })).toEqual({ ok: false, reason: 'invalid' });
    // A malformed PIN counts too.
    expect(await identity.signIn({ account: 'ana', pin: '12' })).toEqual({ ok: false, reason: 'locked' });
    expect(await identity.signIn({ account: 'ana', pin: '482913' })).toEqual({ ok: false, reason: 'locked' });
    // A lockout ends the open session.
    expect(await identity.authenticate(bearer(signedIn.token))).toBeUndefined();
    // A re-sync of the same PIN version keeps the lockout.
    await accounts.sync([await staff('ana', '482913')]);
    expect(await identity.signIn({ account: 'ana', pin: '482913' })).toEqual({ ok: false, reason: 'locked' });

    // The admin resets the PIN on the hub; the new version syncs down and clears the lockout.
    await accounts.sync([await staff('ana', '730146', 2)]);
    expect(await identity.signIn({ account: 'ana', pin: '482913' })).toEqual({ ok: false, reason: 'invalid' });
    expect(await identity.signIn({ account: 'ana', pin: '730146' })).toMatchObject({ ok: true });
    // A success resets the count, so the earlier failure doesn't carry over.
    expect((await accounts.read('ana'))?.failures).toBe(0);
  });

  test.each(['memory', 'postgres'] as const)('%s store: guesses in flight together get at most the policy\'s attempts, even with the right PIN among them', async kind => {
    const accounts = await storeOn(kind);
    const identity = createSatelliteLocalIdentity({ accounts, trustedContext, audience: ['lan'] });
    await accounts.sync([await staff('ana', '482913')]);
    const guesses = [...Array.from({ length: 9 }, () => identity.signIn({ account: 'ana', pin: '000000' })), identity.signIn({ account: 'ana', pin: '482913' })];
    const results = await Promise.all(guesses);
    expect(results.filter(result => result.ok)).toEqual([]);
    expect(results.filter(result => !result.ok && result.reason === 'locked').length).toBeGreaterThanOrEqual(5);
    expect(await accounts.read('ana')).toMatchObject({ failures: satellitePinPolicy.maximumFailures, lockedAt: expect.any(String) });
  });

  test('a LAN request with a session token is admitted as the local person, and the receipt stamps it', async () => {
    const runtime = await compose({ uses: { models: true, events: false } });
    if (runtime.store.kind !== 'pglite') throw new Error('Expected the PGlite store.');
    for (const statement of satelliteLocalAccountPostgresSchemaStatements) await runtime.store.sql.unsafe(statement, []);
    let now = new Date('2026-12-06T09:00:00.000Z');
    const accounts = createPostgresSatelliteLocalAccountStore({ sql: runtime.store.sql });
    const identity = createSatelliteLocalIdentity({ accounts, trustedContext, audience: ['lan'], sessionSeconds: 3_600, now: () => now });
    // Synced once; sign-in needs no hub from here on.
    await accounts.sync([await staff('ana', '482913')]);
    expect(await identity.signIn({ account: 'nobody', pin: '482913' })).toEqual({ ok: false, reason: 'invalid' });
    const signedIn = await identity.signIn({ account: 'ana', pin: '482913' });
    if (!signedIn.ok) throw new Error('expected a session');
    expect(JSON.stringify(await rows(runtime, 'SELECT * FROM archimancy_satellite_local_sessions'))).not.toContain(signedIn.token);

    const evidence = await identity.authenticate(bearer(signedIn.token));
    expect(evidence).toMatchObject({
      kind: 'provider-identity-evidence',
      principal: {
        id: 'satellite-local:install-1/ana', kind: 'human', roles: ['member'], authenticationMethod: satellitePinAuthenticationMethod,
        identity: { issuer: 'archimancy://satellite-local', subject: 'install-1/ana' },
      },
      trustedContext,
    });
    expect(identity.provider).toBeDefined();
    if (!evidence) throw new Error('expected evidence');
    // The host's canonical admission completes the principal; the operation's receipt stamps the local person.
    await setCounter(runtime, 'op-1', { counterId: 'c-1', value: 3 }, { ...testApplicationPrincipal(evidence.principal.id), ...evidence.principal });
    expect(await rows(runtime, 'SELECT operated_by_principal_id FROM neutral_counter_changes')).toEqual([{ operated_by_principal_id: 'satellite-local:install-1/ana' }]);

    expect(await identity.authenticate(new Request('https://install.local/items'))).toBeUndefined();
    expect(await identity.authenticate(bearer('x'.repeat(43)))).toBeUndefined();
    await identity.signOut(signedIn.token);
    expect(await identity.authenticate(bearer(signedIn.token))).toBeUndefined();

    const again = await identity.signIn({ account: 'ana', pin: '482913' });
    if (!again.ok) throw new Error('expected a session');
    now = new Date(now.getTime() + 3_601_000);
    expect(await identity.authenticate(bearer(again.token))).toBeUndefined();
    // An account the hub stops sending is gone, with its sessions.
    await accounts.sync([]);
    expect(await identity.signIn({ account: 'ana', pin: '482913' })).toEqual({ ok: false, reason: 'invalid' });
  });
});

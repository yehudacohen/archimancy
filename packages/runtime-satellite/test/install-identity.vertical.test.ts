import { type ApplicationOAuthClient, applicationOAuthDeviceCodeGrantType, createApplicationOAuthDeviceAuthorizationRuntime, MemoryApplicationOAuthDeviceAuthorizationStore } from '@archimancy/identity';
import { afterEach, describe, expect, test } from 'vitest';
import { satelliteContextDigestSecretReference } from '../src/credentials.js';
import { createMemorySatelliteNonceStore, createPostgresSatelliteNonceStore, createSatelliteInstallVerifier, type SatelliteNonceStore, satelliteNoncePostgresSchemaStatements } from '../src/install-admission.js';
import { generateSatelliteKeyPair, readSatelliteInstallCertificate, satellitePublicKeyJwk } from '../src/install-certificate.js';
import {
  createSatelliteRequestSigner,
  enrollSatelliteInstall,
  SatelliteEnrollmentFailed,
  satelliteInstallCertificateReference,
  satelliteInstallKeyReference,
} from '../src/install-client.js';
import { createMemorySatelliteInstallRegistry, createSatelliteEnrollments, type SatelliteEnrollmentApproval, SatelliteEnrollmentError, satelliteEnrollmentScope } from '../src/install-enrollment.js';
import type { SatelliteInstallRequest } from '../src/install-request.js';
import { satelliteNextNonceHeader } from '../src/install-signature.js';
import { createSatelliteHttpChannel } from '../src/http-channel.js';
import { satelliteRelayProtocol } from '../src/tether.js';
import { openPgliteSatelliteStore } from '../src/pglite-store.js';
import type { SatelliteRelationalStore } from '../src/store.js';
import { createMemorySatelliteCredentialStore } from '../src/testing.js';

const stores: SatelliteRelationalStore[] = [];
afterEach(async () => { for (const store of stores.splice(0)) await store.close(); });

const client: ApplicationOAuthClient = {
  apiVersion: 'archimancy.oauth/v1alpha1', id: 'satellite-installer', type: 'public', redirectUris: [],
  allowedScopes: [satelliteEnrollmentScope], allowedResources: [], allowedAudience: [], grantTypes: [applicationOAuthDeviceCodeGrantType],
  requirePkce: false, state: 'active', revision: '1',
};

const grant = { emit: ['ItemRecorded'], pull: ['ItemChanged'], call: ['lookupItem'] };
const grantR2 = { emit: ['ItemRecorded', 'ItemRetired'], pull: ['ItemChanged'], call: ['lookupItem'] };

/** A hub with the satellite CA, the device grant and an install registry, and a clock the test moves. */
function hub() {
  const clock = { now: new Date('2026-12-06T00:00:00.000Z') };
  const now = () => clock.now;
  const ca = generateSatelliteKeyPair();
  const installs = createMemorySatelliteInstallRegistry();
  const nonces = createMemorySatelliteNonceStore();
  const roles = new Set(['op-1/site-manager']);
  const enrollments = createSatelliteEnrollments({
    devices: createApplicationOAuthDeviceAuthorizationRuntime({ store: new MemoryApplicationOAuthDeviceAuthorizationStore(), clock: now }),
    client,
    authority: { keyId: 'ca-1', privateKey: ca.privateKey },
    installs,
    nonces,
    roles: { holds: async operator => roles.has(`${operator.id}/${operator.role}`) },
    scopeKeys: ['workspace', 'site'],
    grantFor: (satellite, release) => satellite !== 'field' ? undefined : release === 'r1' ? grant : release === 'r2' ? grantR2 : undefined,
    now,
  });
  const verify = createSatelliteInstallVerifier({ authorities: new Map([['ca-1', ca.publicKey]]), installs, nonces, now });
  return { clock, enrollments, installs, verify, roles, advance: (seconds: number) => { clock.now = new Date(clock.now.getTime() + seconds * 1_000); } };
}

const approval = {
  release: 'r1',
  scope: { workspace: 'w-1', site: 's-1' },
  operator: { id: 'op-1', kind: 'user', role: 'site-manager' },
  labels: { lane: 'front' },
  timeZone: 'America/New_York',
  approvedBy: { id: 'admin-1', trustedContext: { workspace: 'w-1' } },
};

/** Enrolls one install through the installer and the hub, approving the code the installer shows. */
async function enrolled(h = hub()) {
  const credentials = createMemorySatelliteCredentialStore({});
  let shown = '';
  const identity = await enrollSatelliteInstall({
    satellite: 'field',
    credentials,
    channel: h.enrollments,
    onUserCode: async ({ userCode }) => {
      shown = userCode;
      await h.enrollments.approve({ ...approval, userCode });
    },
    sleep: async milliseconds => h.advance(milliseconds / 1_000),
  });
  const signer = await createSatelliteRequestSigner({ credentials, now: () => h.clock.now });
  return { ...h, credentials, identity, signer, shown };
}

async function signed(signer: Awaited<ReturnType<typeof enrolled>>['signer'], body: string, nonce: 'required' | 'absent' = 'required'): Promise<SatelliteInstallRequest> {
  const request = { method: 'POST', path: '/satellite/relay?batch=1', body: new TextEncoder().encode(body) };
  return { ...request, headers: { ...await signer.sign(request, { nonce }) } };
}

async function refill(h: Awaited<ReturnType<typeof enrolled>>) {
  const admitted = await h.verify(await signed(h.signer, '', 'absent'), { nonce: 'absent' });
  if (!admitted.ok) throw new Error(admitted.message);
  h.signer.addNonces(await h.enrollments.issueNonces(admitted, 2));
}

describe('install identity: enrollment, request signing and admission', () => {
  test('the installer enrolls through the device grant and stores its key, certificate and context secret', async () => {
    const h = await enrolled();
    expect(h.shown).toMatch(/^[A-Z]{4}-[A-Z]{4}$/u);
    expect(h.identity).toEqual({ satellite: 'field', install: h.signer.install, scope: { workspace: 'w-1', site: 's-1' } });
    for (const reference of [satelliteInstallKeyReference, satelliteInstallCertificateReference, satelliteContextDigestSecretReference]) {
      expect(await h.credentials.has(reference)).toBe(true);
    }
    const certificate = readSatelliteInstallCertificate(await h.credentials.resolve(satelliteInstallCertificateReference));
    expect(certificate.trustedContext).toEqual({ workspace: 'w-1', site: 's-1', satellite: 'field', install: h.signer.install });
    expect(certificate.claims).toEqual({ release: 'r1', labels: { lane: 'front' }, timeZone: 'America/New_York', operator: approval.operator, grant });
    expect(Date.parse(certificate.expiresAt) - Date.parse(certificate.issuedAt)).toBe(24 * 3_600_000);
    // The private key stays on the satellite: the hub's record holds only the public key.
    expect(JSON.stringify([...h.installs.installs.values()])).not.toContain('PRIVATE KEY');
  });

  test('a signed request with a hub nonce is admitted once, with the certificate\'s context and the install principal', async () => {
    const h = await enrolled();
    await refill(h);
    const request = await signed(h.signer, '{"events":[]}');
    const admitted = await h.verify(request);
    expect(admitted).toMatchObject({
      ok: true, install: h.signer.install, satellite: 'field', lane: 'active',
      trustedContext: { workspace: 'w-1', site: 's-1', satellite: 'field', install: h.signer.install },
      principal: { id: `satellite-install:${h.signer.install}`, kind: 'service', roles: ['satellite:field@r1'], authenticationMethod: 'archimancy-satellite-install/v1' },
      certificate: { expired: false },
    });
    // Replaying the same request spends nothing new.
    expect(await h.verify(request)).toMatchObject({ ok: false, code: 'satellite_nonce_invalid', status: 401 });
    // A response nonce feeds the pool.
    h.signer.accept({ [satelliteNextNonceHeader]: (await h.enrollments.issueNonces(admitted.ok ? admitted : expect.unreachable(), 1))[0]?.nonce ?? '' });
    expect(h.signer.nonceCount).toBe(2);
  });

  test('tampering, missing nonces, nonces on the nonce route and other installs\' nonces are refused', async () => {
    const h = await enrolled();
    await refill(h);
    const request = await signed(h.signer, '{"events":[1]}');
    expect(await h.verify({ ...request, body: new TextEncoder().encode('{"events":[2]}') })).toMatchObject({ ok: false, code: 'satellite_signature_invalid' });
    expect(await h.verify({ ...request, path: '/satellite/pull' })).toMatchObject({ ok: false, code: 'satellite_signature_invalid' });
    const { signature: _signature, ...unsigned } = request.headers;
    expect(await h.verify({ ...request, headers: unsigned })).toMatchObject({ ok: false, code: 'satellite_credential_missing' });
    // A bad request didn't burn the nonce: the untouched request is still admitted.
    expect(await h.verify(request)).toMatchObject({ ok: true });
    expect(await h.verify(await signed(h.signer, ''), { nonce: 'absent' })).toMatchObject({ ok: false, code: 'satellite_nonce_invalid' });
    expect(await h.verify(await signed(h.signer, '', 'absent'))).toMatchObject({ ok: false, code: 'satellite_nonce_invalid' });

    // Another install can't spend this install's nonces, even with a valid signature of its own.
    const other = await enrolled(h);
    const mine = await h.verify(await signed(h.signer, '', 'absent'), { nonce: 'absent' });
    other.signer.addNonces(await h.enrollments.issueNonces(mine.ok ? mine : expect.unreachable(), 1));
    expect(await other.verify(await signed(other.signer, '{}'))).toMatchObject({ ok: false, code: 'satellite_nonce_invalid' });
  });

  test('a nonce expires after 10 minutes of hub time', async () => {
    const h = await enrolled();
    await refill(h);
    const request = await signed(h.signer, '{}');
    h.advance(601);
    expect(await h.verify(request)).toMatchObject({ ok: false, code: 'satellite_nonce_invalid' });
  });

  test('a certificate from another CA, or for a key other than the enrolled one, is refused', async () => {
    const h = await enrolled();
    const foreign = await enrolled(hub());
    await refill(foreign);
    expect(await h.verify(await signed(foreign.signer, '{}'))).toMatchObject({ ok: false, code: 'satellite_certificate_invalid' });
    // The same install's certificate presented with a different install key.
    const stolen = await h.credentials.resolve(satelliteInstallCertificateReference);
    const thief = createMemorySatelliteCredentialStore({});
    await thief.set(satelliteInstallCertificateReference, stolen);
    await thief.set(satelliteInstallKeyReference, await foreign.credentials.resolve(satelliteInstallKeyReference));
    const thiefSigner = await createSatelliteRequestSigner({ credentials: thief, now: () => h.clock.now });
    thiefSigner.addNonces([{ nonce: 'n-1', expiresAt: new Date(h.clock.now.getTime() + 60_000).toISOString() }]);
    const request = { method: 'POST', path: '/satellite/relay', body: new Uint8Array() };
    expect(await h.verify({ ...request, headers: { ...await thiefSigner.sign(request) } })).toMatchObject({ ok: false, code: 'satellite_signature_invalid' });
  });

  test('a revoked install reaches only the quarantine lane and can\'t renew', async () => {
    const h = await enrolled();
    await h.enrollments.revoke(h.signer.install);
    await refill(h);
    const admitted = await h.verify(await signed(h.signer, '{}'));
    expect(admitted).toMatchObject({ ok: true, lane: 'quarantine' });
    expect(await h.enrollments.renew(admitted.ok ? admitted : expect.unreachable())).toEqual({ ok: false, reason: 'install_revoked' });
  });

  test('renewal: an expired certificate renews while the install is active and its operator keeps the role', async () => {
    const h = await enrolled();
    expect(await h.signer.renewalDue()).toBe(false);
    h.advance(17 * 3_600);
    expect(await h.signer.renewalDue()).toBe(true);
    h.advance(8 * 3_600);
    await refill(h);
    const expired = await h.verify(await signed(h.signer, '{}'));
    expect(expired).toMatchObject({ ok: true, lane: 'quarantine', certificate: { expired: true } });
    const renewed = await h.enrollments.renew(expired.ok ? expired : expect.unreachable());
    if (!renewed.ok) throw new Error(renewed.reason);
    await h.signer.replaceCertificate(renewed.certificate);
    expect(await h.verify(await signed(h.signer, '{}'))).toMatchObject({ ok: true, lane: 'active', certificate: { expired: false } });

    // The operator loses the role: the next renewal is refused (B3).
    h.roles.delete('op-1/site-manager');
    await refill(h);
    const again = await h.verify(await signed(h.signer, '{}'));
    expect(await h.enrollments.renew(again.ok ? again : expect.unreachable())).toEqual({ ok: false, reason: 'operator_role_revoked' });
  });

  test('an updated install renews under the release it runs before its next request, and the hub records that release', async () => {
    const h = await enrolled();
    const routes: string[] = [];
    // The hub's renew, nonce and relay routes over the enrollments and the verifier, as the hub server serves them.
    const fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input));
      const route = url.pathname.split('/').at(-1) ?? '';
      routes.push(route);
      const body = init?.body instanceof Uint8Array ? new Uint8Array(init.body) : new Uint8Array();
      const admitted = await h.verify({ method: 'POST', path: url.pathname, headers: Object.fromEntries(new Headers(init?.headers)), body }, { nonce: route === 'nonces' ? 'absent' : 'required' });
      if (!admitted.ok) return Response.json({ error: admitted.code }, { status: admitted.status });
      if (route === 'nonces') return Response.json({ nonces: await h.enrollments.issueNonces(admitted, 4) });
      if (route === 'renew') {
        const renewed = await h.enrollments.renew(admitted, JSON.parse(new TextDecoder().decode(body)));
        return renewed.ok ? Response.json({ certificate: renewed.certificate }) : Response.json({ error: `satellite_renewal_${renewed.reason}` }, { status: 403 });
      }
      return Response.json({ release: admitted.claims.release, grant: admitted.claims.grant, results: [] });
    };
    const updated = createSatelliteHttpChannel({ url: 'https://hub.test', satellite: 'field', signer: h.signer, release: 'r2', fetch });
    const answer = await updated.relay({ protocol: satelliteRelayProtocol, release: 'r2', through: 0, empty: true, sentAt: h.clock.now.toISOString(), events: [] });
    expect(routes).toEqual(['nonces', 'renew', 'relay']);
    expect(answer).toMatchObject({ release: 'r2', grant: grantR2 });
    expect(h.signer.certificateRelease()).toBe('r2');
    expect(h.installs.installs.get(h.signer.install)?.release).toBe('r2');
    // A release the hub doesn't declare isn't taken.
    const unknown = createSatelliteHttpChannel({ url: 'https://hub.test', satellite: 'field', signer: h.signer, release: 'r9', fetch });
    await expect(unknown.relay({ protocol: satelliteRelayProtocol, release: 'r9', through: 0, empty: true, sentAt: h.clock.now.toISOString(), events: [] }))
      .rejects.toMatchObject({ code: 'satellite_renewal_release_unknown' });
    expect(h.installs.installs.get(h.signer.install)?.release).toBe('r2');
  });

  test('approval is bounded by the approver\'s scope, the declared releases, the operator\'s role and real time zones', async () => {
    const h = hub();
    const { privateKey } = generateSatelliteKeyPair();
    const { userCode } = await h.enrollments.requestDevice({ satellite: 'field', key: satellitePublicKeyJwk(privateKey) });
    expect(await h.enrollments.inspect(userCode)).toMatchObject({ satellite: 'field' });
    const refused = async (change: Partial<SatelliteEnrollmentApproval>) => {
      const error = await h.enrollments.approve({ ...approval, ...change, userCode }).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(SatelliteEnrollmentError);
      return error instanceof SatelliteEnrollmentError ? error.code : undefined;
    };
    expect(await refused({ scope: { workspace: 'w-2', site: 's-1' } })).toBe('SATELLITE_ENROLLMENT_SCOPE_INVALID');
    expect(await refused({ scope: { workspace: 'w-1' } })).toBe('SATELLITE_ENROLLMENT_SCOPE_INVALID');
    expect(await refused({ scope: { workspace: 'w-1', site: 's-1', satellite: 'x' } })).toBe('SATELLITE_ENROLLMENT_SCOPE_INVALID');
    expect(await refused({ release: 'r9' })).toBe('SATELLITE_ENROLLMENT_RELEASE_UNKNOWN');
    expect(await refused({ timeZone: 'Mars/Olympus' })).toBe('SATELLITE_ENROLLMENT_TIME_ZONE_INVALID');
    expect(await refused({ operator: { id: 'op-2', kind: 'user', role: 'site-manager' } })).toBe('SATELLITE_ENROLLMENT_OPERATOR_INVALID');
    expect(await h.enrollments.approve({ ...approval, userCode })).toMatchObject({ install: expect.stringMatching(/^inst_/u) });
  });

  test('two approvers racing for one code leave one active install: the loser\'s install is revoked', async () => {
    const h = hub();
    const { privateKey } = generateSatelliteKeyPair();
    const { userCode } = await h.enrollments.requestDevice({ satellite: 'field', key: satellitePublicKeyJwk(privateKey) });
    const settled = await Promise.allSettled([h.enrollments.approve({ ...approval, userCode }), h.enrollments.approve({ ...approval, userCode })]);
    expect(settled.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const records = [...h.installs.installs.values()];
    expect(records.filter(record => record.state === 'active').map(record => record.install))
      .toEqual(settled.flatMap(result => result.status === 'fulfilled' ? [result.value.install] : []));
    expect(records.filter(record => record.state === 'revoked')).toHaveLength(records.length - 1);
  });

  test('a denied code ends the installer with access_denied and stores nothing', async () => {
    const h = hub();
    const credentials = createMemorySatelliteCredentialStore({});
    const failure = await enrollSatelliteInstall({
      satellite: 'field',
      credentials,
      channel: h.enrollments,
      onUserCode: async ({ userCode }) => h.enrollments.deny({ userCode, deniedBy: { id: 'admin-1' } }),
      sleep: async milliseconds => h.advance(milliseconds / 1_000),
    }).catch((caught: unknown) => caught);
    expect(failure).toBeInstanceOf(SatelliteEnrollmentFailed);
    expect(await credentials.has(satelliteInstallKeyReference)).toBe(false);
  });

  test.each([
    ['memory', async () => createMemorySatelliteNonceStore()],
    ['postgres', async () => {
      const store = await openPgliteSatelliteStore({ migrations: [
        { kind: 'framework', key: 'satellite-nonces', digest: 'sha256:satellite-nonces', sql: satelliteNoncePostgresSchemaStatements.join(';\n') },
      ] });
      stores.push(store);
      return createPostgresSatelliteNonceStore({ sql: store.sql });
    }],
  ] as const)('the %s nonce store spends a nonce once, for its own install, before it expires', async (_name, open) => {
    const nonces: SatelliteNonceStore = await open();
    const at = new Date('2026-12-06T00:00:00.000Z');
    const [first, second, third] = await nonces.issue('inst-a', 3, at);
    if (!first || !second || !third) throw new Error('three nonces');
    expect(first.expiresAt).toBe('2026-12-06T00:10:00.000Z');
    expect(new Set([first.nonce, second.nonce, third.nonce]).size).toBe(3);
    expect(await nonces.consume('inst-a', first.nonce, at)).toBe(true);
    expect(await nonces.consume('inst-a', first.nonce, at)).toBe(false);
    // Another install's attempt spends it too, so a leaked nonce can't be retried.
    expect(await nonces.consume('inst-b', second.nonce, at)).toBe(false);
    expect(await nonces.consume('inst-a', second.nonce, at)).toBe(false);
    expect(await nonces.consume('inst-a', third.nonce, new Date('2026-12-06T00:10:00.000Z'))).toBe(false);
    await expect(nonces.issue('inst-a', 17, at)).rejects.toThrow('between 1 and 16');
  }, 30_000); // The postgres case opens an embedded PGlite store, which starts slowly on a loaded machine.
});

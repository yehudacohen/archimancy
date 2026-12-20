// typecast-file-boundary: hub route answers are read as JSON and typed by this test's own shapes.
import { applicationAdmissionInvocationView, createApplicationAdmissionContextV1 } from '@archimancy/core';
import {
  createSatelliteRequestSigner, exportSatellitePrivateKey, generateSatelliteKeyPair, SatelliteNoncePoolEmpty, type SatelliteRequestSigner, satelliteInstallCertificateReference,
  satelliteInstallKeyReference, satelliteRelayProtocol,
} from '@archimancy/runtime-satellite';
import { createMemorySatelliteCredentialStore } from '@archimancy/runtime-satellite/testing';
import { streamProcessorUnit } from '@archimancy/runtime-satellite/units';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { testApplicationAdmission } from '../../../test-support/application-principal.js';
import { type SatelliteHubUnderTest, startSatelliteHubUnderTest } from './satellite-hub-harness.js';

/**
 * The hostile-install test (design 3.7): a modified satellite, holding real
 * install credentials, attacks the hub's satellite routes directly. It covers
 * T1 to T6, T9 and T22 as far as their stages exist; the rest are todo with
 * the stage each needs.
 */

interface Answer {
  readonly status: number;
  readonly body: { readonly error?: string; readonly results?: readonly { readonly id: string; readonly outcome: string; readonly code?: string }[]; readonly deliveries?: readonly Delivery[]; readonly nonces?: readonly { readonly nonce: string; readonly expiresAt: string }[] };
  readonly headers: Readonly<Record<string, string>>;
}
interface Delivery { readonly deliveryId: string; readonly epoch: number; readonly event: { readonly payload: { readonly visitId: string } } }
interface Captured { readonly path: string; readonly body: Uint8Array; readonly headers: Readonly<Record<string, string>> }
interface Install { readonly install: string; readonly signer: SatelliteRequestSigner }

let under: SatelliteHubUnderTest;
let a: Install;
let b: Install;

const admitProcessor = (name: string) => ({ envelope }: { envelope: { id: string } }) => applicationAdmissionInvocationView(createApplicationAdmissionContextV1({
  admission: testApplicationAdmission(`archimancy:processor:${name}`),
  operation: { id: `archimancy://processors/${name}/operations/deliver`, transport: 'broker' },
  correlationId: envelope.id,
}));

/** Signs a request as the install would; `tamper` changes the body after signing. */
async function capture(signer: SatelliteRequestSigner, route: string, value: unknown, options: { readonly nonce?: 'absent'; readonly tamper?: (body: string) => string } = {}): Promise<Captured> {
  const path = `/satellites/field/${route}`;
  const text = JSON.stringify(value);
  const body = new TextEncoder().encode(text);
  const headers = await signer.sign({ method: 'POST', path, body }, options.nonce ? { nonce: 'absent' } : {});
  return { path, body: options.tamper ? new TextEncoder().encode(options.tamper(text)) : body, headers: { 'content-type': 'application/json', ...headers } };
}

async function send(request: Captured, signer?: SatelliteRequestSigner): Promise<Answer> {
  const response = await under.server.fetch(new Request(`http://hub.test${request.path}`, { method: 'POST', body: Buffer.from(request.body), headers: request.headers }));
  if (!response) throw new Error(`no route for ${request.path}`);
  const headers = Object.fromEntries(response.headers);
  signer?.accept(headers);
  return { status: response.status, body: await response.json() as Answer['body'], headers };
}

async function refill(install: Install, count = 1): Promise<void> {
  for (let index = 0; index < count; index += 1) {
    const answer = await send(await capture(install.signer, 'nonces', {}, { nonce: 'absent' }));
    expect(answer.status).toBe(200);
    install.signer.addNonces(answer.body.nonces ?? []);
  }
}

/** Sends as the install's own channel would: refills nonces when its pool is empty. */
async function post(install: Install, route: string, value: unknown): Promise<Answer> {
  try {
    return await send(await capture(install.signer, route, value), install.signer);
  } catch (error) {
    if (!(error instanceof SatelliteNoncePoolEmpty)) throw error;
    await refill(install);
    return send(await capture(install.signer, route, value), install.signer);
  }
}

async function enrolled(options: Parameters<SatelliteHubUnderTest['enroll']>[0] = {}): Promise<Install> {
  const { install, credentials } = await under.enroll(options);
  return { install, signer: await createSatelliteRequestSigner({ credentials, now: under.now }) };
}

const reading = (id: string, localSequence: number, extra: Record<string, unknown> = {}, payload: object = { siteId: 'site-1', value: localSequence }) => ({
  id, localSequence, contract: { name: 'neutral.reading-taken', version: 'v1' }, payload, occurredAt: under.now().toISOString(), ...extra,
});
const batch = (events: readonly ReturnType<typeof reading>[], release = under.release) => ({
  protocol: satelliteRelayProtocol, release, through: Math.max(0, ...events.map(event => event.localSequence)), empty: true, sentAt: under.now().toISOString(), events,
});

beforeAll(async () => {
  under = await startSatelliteHubUnderTest();
  a = await enrolled({ workspaceId: 'ws-1' });
  b = await enrolled({ workspaceId: 'ws-2' });
}, 120_000);

afterAll(async () => {
  await under?.close();
});

describe('hostile installs against the hub satellite routes (design 3.7)', () => {
  test('1. a forged workspace, store or install in the request never reaches the hub: handlers see the certificate\'s values', async () => {
    const { hub, store, query } = under;
    const forged = reading('forged-1', 1, { trustedContext: { workspaceId: 'ws-2' }, install: b.install, partitionKey: b.install });
    expect((await post(a, 'relay', batch([forged]))).body.results).toEqual([{ id: 'forged-1', outcome: 'accepted' }]);
    const processor = streamProcessorUnit({ sql: store.sql } as never, { name: 'applyReading', stream: hub.ApplyReading.source, handle: hub.ApplyReading.handler, admit: admitProcessor('applyReading') as never });
    await processor.tick?.();
    expect(hub.appliedReadings.at(-1)).toMatchObject({ payload: { siteId: 'site-1', value: 1 }, workspaceId: 'ws-1' });
    expect(await query("SELECT partition_key FROM archimancy_public_stream_events WHERE contract_name = 'neutral.reading-taken'")).toEqual([{ partition_key: a.install }]);
  });

  test('1. a hub event with no scope value on a scoped source reaches no install', async () => {
    await under.hubOperation(under.hub.IssueVisit, { id: 'issue-unscoped', request: { siteId: 'site-1', visitId: 'visit-unscoped' } }, {});
    await under.hubOperation(under.hub.IssueVisit, { id: 'issue-scoped', request: { siteId: 'site-1', visitId: 'visit-scoped' } }, { workspaceId: 'ws-1' });
    const pulled = await post(a, 'pull', { subscription: 'field.acceptVisit' });
    expect(pulled.body.deliveries?.map(delivery => delivery.event.payload.visitId)).toEqual(['visit-scoped']);
    expect((await post(b, 'pull', { subscription: 'field.acceptVisit' })).body.deliveries).toEqual([]);
    const [delivery] = pulled.body.deliveries ?? [];
    expect((await post(a, 'acknowledge', { subscription: 'field.acceptVisit', results: [{ deliveryId: delivery!.deliveryId, epoch: delivery!.epoch, outcome: 'acknowledged' }] })).body.results).toEqual([{ deliveryId: delivery!.deliveryId, result: 'ok' }]);
  });

  test('2. an event type outside the grant gets a rejected receipt and no catalog event', async () => {
    const narrowed = await enrolled({ workspaceId: 'ws-1', grant: grant => ({ ...grant, emit: [] }) });
    expect((await post(narrowed, 'relay', batch([reading('ungranted-1', 1)]))).body.results).toEqual([{ id: 'ungranted-1', outcome: 'rejected', code: 'relay_event_not_granted' }]);
    expect(await under.query('SELECT refusal, payload FROM archimancy_satellite_relay_receipts WHERE install = $1', [narrowed.install])).toEqual([{ refusal: 'relay_event_not_granted', payload: null }]);
    expect(await under.query("SELECT count(*)::int AS n FROM archimancy_public_stream_events WHERE partition_key = $1", [narrowed.install])).toEqual([{ n: 0 }]);
  });

  test('3. a payload that doesn\'t match its schema is rejected', async () => {
    expect((await post(a, 'relay', batch([reading('invalid-1', 2, {}, { siteId: 7 })]))).body.results).toEqual([{ id: 'invalid-1', outcome: 'rejected', code: 'relay_payload_invalid' }]);
  });

  test('4. a pull of an ungranted subscription, and a pull carrying a filter, are refused', async () => {
    expect(await post(a, 'pull', { subscription: 'field.somethingElse' })).toMatchObject({ status: 403, body: { error: 'satellite_subscription_not_granted' } });
    expect(await post(a, 'pull', { subscription: 'field.acceptVisit', where: { siteId: 'site-1' } })).toMatchObject({ status: 400, body: { error: 'satellite_pull_invalid' } });
    const narrowed = await enrolled({ workspaceId: 'ws-1', grant: grant => ({ ...grant, pull: [] }) });
    expect(await post(narrowed, 'pull', { subscription: 'field.acceptVisit' })).toMatchObject({ status: 403, body: { error: 'satellite_subscription_not_granted' } });
  });

  test('5. an acknowledgement for another install\'s lease, or with a stale epoch, is SATELLITE_LEASE_LOST', async () => {
    await under.hubOperation(under.hub.IssueVisit, { id: 'issue-lease', request: { siteId: 'site-1', visitId: 'visit-lease' } }, { workspaceId: 'ws-1' });
    const [delivery] = (await post(a, 'pull', { subscription: 'field.acceptVisit' })).body.deliveries ?? [];
    expect(delivery?.event.payload.visitId).toBe('visit-lease');
    const settle = (install: Install, epoch: number) => post(install, 'acknowledge', { subscription: 'field.acceptVisit', results: [{ deliveryId: delivery!.deliveryId, epoch, outcome: 'acknowledged' }] });
    expect((await settle(b, delivery!.epoch)).body.results).toEqual([{ deliveryId: delivery!.deliveryId, result: 'SATELLITE_LEASE_LOST' }]);
    expect((await settle(a, delivery!.epoch + 1)).body.results).toEqual([{ deliveryId: delivery!.deliveryId, result: 'SATELLITE_LEASE_LOST' }]);
    expect((await settle(a, delivery!.epoch)).body.results).toEqual([{ deliveryId: delivery!.deliveryId, result: 'ok' }]);
  });

  test.todo('6. a hub call outside the grant, including one the operator role would allow, is refused by the generated role (needs the hub call route over HTTP)');

  test('7. a replayed batch is all duplicate; a reused or another install\'s nonce is refused; a tampered batch fails the signature', async () => {
    const events = [reading('replay-1', 3), reading('replay-2', 4)];
    await refill(a);
    const captured = await capture(a.signer, 'relay', batch(events));
    expect((await send(captured, a.signer)).body.results?.map(result => result.outcome)).toEqual(['accepted', 'accepted']);
    // A captured request sent again: its nonce is spent.
    expect(await send(captured)).toMatchObject({ status: 401, body: { error: 'satellite_nonce_invalid' } });
    // The same events, signed again with a fresh nonce: every one is a duplicate.
    expect((await post(a, 'relay', batch(events))).body.results?.map(result => result.outcome)).toEqual(['duplicate', 'duplicate']);
    // Another install's nonce.
    const theirs = (await send(await capture(b.signer, 'nonces', {}, { nonce: 'absent' }))).body.nonces ?? [];
    // Spend this install's own nonces without taking new ones, so the next request carries the other install's.
    for (let left = a.signer.nonceCount; left > 0; left -= 1) await send(await capture(a.signer, 'relay', batch([])));
    a.signer.addNonces(theirs.slice(0, 1));
    expect(await send(await capture(a.signer, 'relay', batch([reading('stolen-nonce-1', 5)])))).toMatchObject({ status: 401, body: { error: 'satellite_nonce_invalid' } });
    // A tampered body.
    await refill(a);
    const tampered = await capture(a.signer, 'relay', batch([reading('tampered-1', 6)]), { tamper: body => body.replace('"value":6', '"value":600') });
    expect(await send(tampered)).toMatchObject({ status: 401, body: { error: 'satellite_signature_invalid' } });
  });

  test('8. another install\'s certificate with the attacker\'s key is refused', async () => {
    const { install, credentials } = await under.enroll({ workspaceId: 'ws-1' });
    const attacker = createMemorySatelliteCredentialStore({});
    await attacker.set(satelliteInstallCertificateReference, await credentials.resolve(satelliteInstallCertificateReference));
    await attacker.set(satelliteInstallKeyReference, exportSatellitePrivateKey(generateSatelliteKeyPair().privateKey));
    const forger: Install = { install, signer: await createSatelliteRequestSigner({ credentials: attacker, now: under.now }) };
    expect(await send(await capture(forger.signer, 'nonces', {}, { nonce: 'absent' }))).toMatchObject({ status: 401, body: { error: 'satellite_signature_invalid' } });
  });

  test('9. a revoked install\'s relays go to quarantine, and its pulls are refused', async () => {
    const revoked = await enrolled({ workspaceId: 'ws-1' });
    await refill(revoked, 2);
    await under.server.revoke(revoked.install, { id: 'admin-1' });
    expect((await post(revoked, 'relay', batch([reading('after-revoke-1', 1)]))).body.results).toEqual([{ id: 'after-revoke-1', outcome: 'quarantined' }]);
    expect(await under.query('SELECT count(*)::int AS n FROM archimancy_satellite_relay_receipts WHERE install = $1', [revoked.install])).toEqual([{ n: 0 }]);
    expect(await post(revoked, 'pull', { subscription: 'field.acceptVisit' })).toMatchObject({ status: 403, body: { error: 'satellite_install_revoked' } });
  });

  test.todo('10. a copied key on a second host raises the clone signal (needs the clone signal on the presence row, 3.7 T1)');

  test('11. a local principal named like a hub admin is attribution only, as local:<install>:...', async () => {
    expect((await post(a, 'relay', batch([reading('as-admin-1', 7, { principal: { id: 'admin-1' } })]))).body.results).toEqual([{ id: 'as-admin-1', outcome: 'accepted' }]);
    expect(await under.query('SELECT operated_by_principal_id FROM archimancy_satellite_relay_receipts WHERE envelope_id = $1', ['as-admin-1'])).toEqual([{ operated_by_principal_id: `local:${a.install}:admin-1` }]);
  });

  test('12. a release in the request that differs from the certificate\'s is refused', async () => {
    expect(await post(a, 'relay', batch([reading('other-release-1', 8)], `${under.release}-forged`))).toMatchObject({ status: 403, body: { error: 'satellite_release_mismatch' } });
  });

  test.todo('13. a flood gets 429 with retry-after and nothing is lost (needs the per-route rate limit, 3.6.4 T22)');

  test('an expired certificate reaches only the quarantine lane and renewal; renewal restores it', async () => {
    const expiring = await enrolled({ workspaceId: 'ws-1' });
    under.clock.at += 25 * 60 * 60 * 1_000;
    expect((await post(expiring, 'relay', batch([reading('expired-1', 1)]))).body.results).toEqual([{ id: 'expired-1', outcome: 'quarantined' }]);
    expect(await post(expiring, 'pull', { subscription: 'field.acceptVisit' })).toMatchObject({ status: 403, body: { error: 'satellite_install_revoked' } });
    const renewed = await post(expiring, 'renew', {});
    expect(renewed.status).toBe(200);
    await expiring.signer.replaceCertificate((renewed.body as { certificate: string }).certificate);
    expect((await post(expiring, 'relay', batch([reading('renewed-1', 2)]))).body.results).toEqual([{ id: 'renewed-1', outcome: 'accepted' }]);
  });
});

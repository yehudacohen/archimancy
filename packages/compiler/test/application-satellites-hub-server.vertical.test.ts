// typecast-file-boundary: the generated hub and satellite modules are imported at run time and typed by this test's own interfaces.
import { createServer, type Server } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationAdmissionInvocationView, createApplicationAdmissionContextV1 } from '@archimancy/core';
import {
  createSatelliteHttpChannel, createSatelliteHttpEnrollmentChannel, createSatelliteRequestSigner, enrollSatelliteInstall,
  type SatelliteRelayBatch, satelliteRelayProtocol,
} from '@archimancy/runtime-satellite';
import { createSatelliteHubInstallRegistry, createSatelliteHubServer } from '@archimancy/runtime-satellite/hub-server';
import { createMemorySatelliteCredentialStore, createTestSatelliteInstallVerifier, testSatelliteInstallSigner } from '@archimancy/runtime-satellite/testing';
import { runSatelliteInstall } from '@archimancy/runtime-satellite/main';
import { streamProcessorUnit } from '@archimancy/runtime-satellite/units';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { testApplicationAdmission, testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { buildApplicationSatellite } from '../src/application-satellites/index.js';
import {
  admitSatelliteHubPrincipal as admit, type SatelliteHubUnderTest, satelliteHubDigestSecret as digestSecret, satelliteHubFixture as fixture,
  satelliteHubOperator as operator, startSatelliteHubUnderTest,
} from './satellite-hub-harness.js';

interface Satellite {
  readonly satelliteEntry: Parameters<typeof runSatelliteInstall>[0] & { readonly exports: Record<string, unknown> };
  readonly start: (options: unknown) => Promise<{
    readonly operations?: { execute(request: object): Promise<unknown> };
    readonly executor: { runUntilIdle(): Promise<unknown> };
    close(): Promise<void>;
  }>;
}

const directories: string[] = [];
/** One build per process: a satellite module registers its pulled subscriptions once. */
let built: Promise<{ readonly build: Awaited<ReturnType<typeof buildApplicationSatellite>>; readonly satellite: Satellite }> | undefined;
function builtSatellite() {
  built ??= (async () => {
    const build = await buildApplicationSatellite({ root: fixture, entry: join(fixture, 'satellites/field/satellite.ts'), version: '1.4.0' });
    // static-import-exception: generated modules exist only after this test builds them.
    return { build, satellite: await import(build.bundle) as Satellite };
  })();
  return built;
}
let http: Server;
let url: string;
let under: SatelliteHubUnderTest;
let online = true;

const admitProcessor = (name: string) => ({ envelope }: { envelope: { id: string } }) => applicationAdmissionInvocationView(createApplicationAdmissionContextV1({
  admission: testApplicationAdmission(`archimancy:processor:${name}`),
  operation: { id: `archimancy://processors/${name}/operations/deliver`, transport: 'broker' },
  correlationId: envelope.id,
}));

beforeAll(async () => {
  under = await startSatelliteHubUnderTest();
  const { server } = under;
  http = createServer(async (request, response) => {
    if (!online) { request.socket.destroy(); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const answer = await server.fetch(new Request(`http://hub.test${request.url}`, {
      method: request.method ?? 'GET', headers: request.headers as Record<string, string>, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}),
    })) ?? new Response('not found', { status: 404 });
    response.writeHead(answer.status, Object.fromEntries(answer.headers));
    response.end(Buffer.from(await answer.arrayBuffer()));
  });
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  const address = http.address();
  url = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
}, 120_000);

afterAll(async () => {
  if (http) await new Promise(resolve => http.close(resolve));
  await under?.close();
  for (const directory of directories) await rm(directory, { recursive: true, force: true });
});

describe('the hub satellite server, end to end over HTTP', () => {
  test('relay reaches the hub processor with satellite provenance, pulls deliver hub events, offline backlogs drain in order, and a revoked install is quarantined then decided', async () => {
    const { hub, store, server, clock, now, query, hubOperation } = under;
    const { build, satellite } = await builtSatellite();
    const release = build.manifest.release;
    // Enrollment: the installer shows a user code; an operator-scoped approver approves it; the next poll issues the certificate.
    const credentials = createMemorySatelliteCredentialStore({});
    const identity = await enrollSatelliteInstall({
      satellite: 'field', credentials, channel: createSatelliteHttpEnrollmentChannel({ url, satellite: 'field' }),
      onUserCode: async ({ userCode }) => {
        // A hub route approves through the satellite's handle; the approval is the hub's enroll operation, run as the approver.
        await hub.application.satellite('field').enrollments.approve({ userCode, release, scope: { workspaceId: 'ws-1' }, operator, timeZone: 'UTC', approvedBy: { id: 'admin-1', trustedContext: { workspaceId: 'ws-1' } } });
      },
      sleep: async milliseconds => { clock.at += milliseconds; },
    });
    const install = identity.install;
    expect(identity.scope).toEqual({ workspaceId: 'ws-1' });
    expect(await query('SELECT outcome, operated_by_principal_id, approved_by FROM archimancy_satellite_enrollments')).toEqual([{ outcome: 'enrolled', operated_by_principal_id: 'admin-1', approved_by: 'admin-1' }]);
    expect(await query('SELECT approved_by FROM archimancy_satellite_installs WHERE id = $1', [install])).toEqual([{ approved_by: 'admin-1' }]);

    const channel = createSatelliteHttpChannel({ url, satellite: 'field', signer: await createSatelliteRequestSigner({ credentials, now }) });
    const dataDirectory = await mkdtemp(join(tmpdir(), 'archimancy-satellite-e2e-'));
    directories.push(dataDirectory);
    const reported: { unit: string; error: unknown }[] = [];
    const runtime = await satellite.start({
      install: identity,
      me: { install: { id: install, release, labels: {}, timezone: 'UTC' }, operator, workspace: 'ws-1' },
      credentials,
      hub: { relay: channel, pull: channel },
      dataDirectory,
      onError: (unit: string, error: unknown) => reported.push({ unit, error }),
    });
    const exports = satellite.satelliteEntry.exports;
    const take = (id: string, value: number) => runtime.operations?.execute({
      composition: (exports.field as { composition: object }).composition, operation: exports.TakeReading as object,
      principal: testApplicationPrincipal('clerk-7'), input: { id, request: { siteId: 'site-1', value } }, deliveryId: `delivery:${id}`,
    });
    const hubProcessor = streamProcessorUnit({ sql: store.sql } as never, { name: 'applyReading', stream: hub.ApplyReading.source, handle: hub.ApplyReading.handler, admit: admitProcessor('applyReading') as never });
    try {
      // 1. Relay: the hub processor sees the event with satellite provenance and the install's context.
      await take('reading-1', 7);
      await runtime.executor.runUntilIdle();
      await hubProcessor.tick?.();
      expect(hub.appliedReadings).toEqual([{ payload: { siteId: 'site-1', value: 7 }, source: { kind: 'satellite', id: 'field' }, workspaceId: 'ws-1' }]);
      // Re-emitted on partition <install>, so hub processors see one install's events in local order.
      expect(await query("SELECT partition_key FROM archimancy_public_stream_events WHERE contract_name = 'neutral.reading-taken'")).toEqual([{ partition_key: install }]);
      const [receipt] = await query('SELECT outcome, operated_by_principal_id, payload FROM archimancy_satellite_relay_receipts');
      expect(receipt).toMatchObject({ outcome: 'accepted', operated_by_principal_id: `local:${install}:clerk-7`, payload: { siteId: 'site-1', value: 7 } });

      // 2. Pull: a hub event for this workspace reaches the satellite's subscription; another workspace's doesn't,
      // and neither does one the satellite's where(...) predicate, compiled into the hub, turns down.
      for (const [visitId, workspaceId, siteId] of [['visit-1', 'ws-1', 'site-1'], ['visit-other', 'ws-2', 'site-1'], ['visit-closed', 'ws-1', 'site-closed']] as const) {
        await hubOperation(hub.IssueVisit, { id: `issue-${visitId}`, request: { siteId, visitId } }, { workspaceId });
      }
      await runtime.executor.runUntilIdle();
      expect(exports.acceptedVisits).toEqual(['visit-1']);
      expect(await query("SELECT state FROM archimancy_satellite_deliveries")).toEqual([{ state: 'acknowledged' }]);

      // 3. Offline: readings queue locally, then drain in local order after reconnect.
      online = false;
      await take('reading-2', 8);
      await take('reading-3', 9);
      await runtime.executor.runUntilIdle();
      expect(hub.appliedReadings).toHaveLength(1);
      online = true;
      await runtime.executor.runUntilIdle();
      await hubProcessor.tick?.();
      expect(hub.appliedReadings.map(reading => (reading.payload as { value: number }).value)).toEqual([7, 8, 9]);

      // 4. Revoked: the backlog goes to quarantine, no receipt and no catalog event; then a reviewer decides.
      await server.revoke(install, { id: 'admin-1' });
      await take('reading-4', 10);
      await take('reading-5', 11);
      await runtime.executor.runUntilIdle();
      const quarantined = await query('SELECT envelope_id, principal_id FROM archimancy_satellite_quarantined_events ORDER BY local_sequence');
      expect(quarantined.map(row => row.principal_id)).toEqual(['clerk-7', 'clerk-7']);
      expect(await query('SELECT count(*)::int AS n FROM archimancy_satellite_relay_receipts')).toEqual([{ n: 3 }]);
      const [accept = '', voided = ''] = quarantined.map(row => String(row.envelope_id));
      expect(await server.decideQuarantined({ install, envelopeId: accept, decision: 'accept' }, { id: 'reviewer-1' })).toBe('accepted');
      expect(await server.decideQuarantined({ install, envelopeId: voided, decision: 'void' }, { id: 'reviewer-1' })).toBe('voided');
      // A second decision replays the first.
      expect(await server.decideQuarantined({ install, envelopeId: accept, decision: 'void' }, { id: 'reviewer-1' })).toBe('accepted');
      await hubProcessor.tick?.();
      expect(hub.appliedReadings.map(reading => (reading.payload as { value: number }).value)).toEqual([7, 8, 9, 10]);
      expect(hub.appliedReadings.at(-1)).toMatchObject({ source: { kind: 'satellite', id: 'field' }, workspaceId: 'ws-1' });
      expect(await query('SELECT count(*)::int AS n FROM archimancy_satellite_quarantined_events')).toEqual([{ n: 0 }]);
      expect(await query("SELECT contract_name, payload FROM archimancy_public_stream_events WHERE contract_name = 'archimancy.satellite-relay-voided'"))
        .toEqual([{ contract_name: 'archimancy.satellite-relay-voided', payload: { install, envelopeId: voided, contract: 'neutral.reading-taken', contractVersion: 'v1' } }]);
      const decisions = await query('SELECT decision, outcome, operated_by_principal_id FROM archimancy_satellite_quarantine_decisions ORDER BY decision');
      expect(decisions).toEqual([
        { decision: 'accept', outcome: 'accepted', operated_by_principal_id: 'reviewer-1' },
        { decision: 'void', outcome: 'voided', operated_by_principal_id: 'reviewer-1' },
      ]);
      // A revoked install can't pull: the satellite reports the refusal once and stops pulling.
      expect(reported.map(({ unit, error }) => [unit, (error as { code?: string }).code])).toEqual([['pulled-subscriptions', 'satellite_install_revoked']]);
      await expect(channel.pull({ subscription: 'field.acceptVisit' })).rejects.toMatchObject({ code: 'satellite_install_revoked' });
    } finally {
      await runtime.close();
    }
  }, 180_000);

  test('the install main enrolls on first start, then runs its own loop: a local reading reaches the hub with nobody driving it', async () => {
    const { query, clock, now } = under;
    const { build, satellite } = await builtSatellite();
    const dataDirectory = await mkdtemp(join(tmpdir(), 'archimancy-satellite-main-'));
    directories.push(dataDirectory);
    const running = await runSatelliteInstall(satellite.satelliteEntry, { hub: url, dataDirectory, credentials: { kind: 'file' } }, {
      log: async (line) => {
        const event = JSON.parse(line) as { event: string; userCode?: string };
        if (event.event !== 'archimancy-satellite-enrollment' || !event.userCode) return;
        await under.hub.application.satellite('field').enrollments.approve({ userCode: event.userCode, release: build.manifest.release, scope: { workspaceId: 'ws-1' }, operator, timeZone: 'UTC', approvedBy: { id: 'admin-1', trustedContext: { workspaceId: 'ws-1' } } });
      },
      sleep: async (milliseconds) => { clock.at += milliseconds; },
    }, { now });
    try {
      expect(running.enrolled).toBe(true);
      const exports = satellite.satelliteEntry.exports;
      await running.runtime.operations?.execute({
        composition: (exports.field as { composition: object }).composition, operation: exports.TakeReading as object,
        principal: testApplicationPrincipal('clerk-9'), input: { id: 'main-reading-1', request: { siteId: 'site-1', value: 3 } }, deliveryId: 'delivery:main-reading-1',
      });
      const relayed = async () => (await query('SELECT count(*)::int AS n FROM archimancy_satellite_relay_receipts WHERE operated_by_principal_id = $1', [`local:${running.install}:clerk-9`]))[0]?.n;
      const deadline = Date.now() + 10_000;
      while (await relayed() !== 1 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      expect(await relayed()).toBe(1);
    } finally {
      await running.runtime.close();
    }
  }, 120_000);
});

describe('the hub satellite routes, with the test install verifier', () => {
  test('a relayed id answers duplicate or conflict by digest; a pulled lease is fenced by its epoch, and an expiry is not an attempt; an undeclared release is unsupported', async () => {
    const { hub, store, query, hubOperation } = under;
    const key = 'neutral-static-test-install-key-0001';
    const testClock = { at: Date.parse('2027-01-01T00:00:00.000Z') };
    const release = hub.satelliteReleases.find(candidate => candidate.satellite === 'field')?.release ?? '';
    const routes = createSatelliteHubServer({
      sql: store.sql, application: hub.application, hub: hub.satelliteHub, releases: hub.satelliteReleases,
      // static-import-exception: generated modules exist only after this test prepares or builds them.
      members: await import(join(fixture, 'src/members.ts')) as Record<string, unknown>,
      relayable: hub.satelliteRelayable,
      predicates: hub.satellitePredicates,
      verifyInstallRequest: createTestSatelliteInstallVerifier({ sql: store.sql, keys: { 'install-a': key, 'install-old': key }, releases: hub.satelliteReleases }),
      admitPrincipal: admit as never, digestSecret, now: () => new Date(testClock.at),
      subscriptionPolicy: { 'field.acceptVisit': { leaseMs: 1_000 } },
    });
    const installs = createSatelliteHubInstallRegistry({ sql: store.sql, application: hub.application, hub: hub.satelliteHub, admitPrincipal: admit as never, digestSecret });
    const record = (install: string, at: string) => ({
      install, satellite: 'field', state: 'active' as const, keyThumbprint: `thumbprint-${install}`, key: { kty: 'OKP' as const, crv: 'Ed25519' as const, x: install },
      trustedContext: { workspaceId: 'ws-9' }, release: at, labels: {}, timeZone: 'UTC', operator, approvedBy: 'admin-1',
    });
    await installs.register(record('install-a', release));
    await installs.register(record('install-old', 'retired-release'));
    // Registering the same record again replays; another key for the id is refused.
    await installs.register(record('install-a', release));
    await expect(installs.register({ ...record('install-a', release), key: { kty: 'OKP', crv: 'Ed25519', x: 'another-key' } })).rejects.toMatchObject({ code: 'SATELLITE_INSTALL_EXISTS' });
    const channel = (install: string) => createSatelliteHttpChannel({
      url: 'http://hub.test', satellite: 'field', signer: testSatelliteInstallSigner(install, key),
      fetch: (async (input: string | URL | Request, init?: RequestInit) => await routes.fetch(new Request(input, init)) ?? new Response(null, { status: 404 })) as typeof fetch,
    });
    const a = channel('install-a');

    const batch = (value: number): SatelliteRelayBatch => ({
      protocol: satelliteRelayProtocol, release, through: 1, empty: true, sentAt: new Date(testClock.at).toISOString(),
      events: [{ id: 'event-1', localSequence: 1, contract: { name: 'neutral.reading-taken', version: 'v1' }, payload: { siteId: 'site-1', value }, occurredAt: new Date(testClock.at).toISOString() }],
    });
    expect((await a.relay(batch(1))).results).toEqual([{ id: 'event-1', outcome: 'accepted' }]);
    expect((await a.relay(batch(1))).results).toEqual([{ id: 'event-1', outcome: 'duplicate' }]);
    expect((await a.relay(batch(2))).results).toEqual([{ id: 'event-1', outcome: 'conflict', code: 'relay_payload_conflict' }]);
    expect(await query("SELECT install, envelope_id FROM archimancy_satellite_relay_conflicts WHERE install = 'install-a'")).toEqual([{ install: 'install-a', envelope_id: 'event-1' }]);

    await hubOperation(hub.IssueVisit, { id: 'issue-visit-9', request: { siteId: 'site-1', visitId: 'visit-9' } }, { workspaceId: 'ws-9' });
    const first = (await a.pull({ subscription: 'field.acceptVisit' })).deliveries;
    expect(first.map(delivery => [delivery.event.payload, delivery.attempt, delivery.epoch])).toEqual([[{ siteId: 'site-1', visitId: 'visit-9' }, 1, 1]]);
    const [leased] = first;
    if (!leased) throw new Error('one lease');
    const settle = (epoch: number, outcome: 'acknowledged' | 'failed') => a.acknowledge({ subscription: 'field.acceptVisit', results: [{ deliveryId: leased.deliveryId, epoch, outcome }] });
    expect((await settle(2, 'acknowledged')).results).toEqual([{ deliveryId: leased.deliveryId, result: 'SATELLITE_LEASE_LOST' }]);
    // The lease expires: the event is offered again under a new epoch, and the expiry isn't an attempt.
    testClock.at += 2_000;
    const again = (await a.pull({ subscription: 'field.acceptVisit' })).deliveries;
    expect(again.map(delivery => [delivery.deliveryId, delivery.attempt, delivery.epoch])).toEqual([[leased.deliveryId, 1, 2]]);
    expect((await settle(1, 'acknowledged')).results).toEqual([{ deliveryId: leased.deliveryId, result: 'SATELLITE_LEASE_LOST' }]);
    // A failure is an attempt, offered again after its backoff.
    expect((await settle(2, 'failed')).results).toEqual([{ deliveryId: leased.deliveryId, result: 'ok' }]);
    expect((await a.pull({ subscription: 'field.acceptVisit' })).deliveries).toEqual([]);
    testClock.at += 3_600_000;
    const retried = (await a.pull({ subscription: 'field.acceptVisit' })).deliveries;
    expect(retried.map(delivery => [delivery.deliveryId, delivery.attempt, delivery.epoch])).toEqual([[leased.deliveryId, 2, 3]]);
    expect((await settle(3, 'acknowledged')).results).toEqual([{ deliveryId: leased.deliveryId, result: 'ok' }]);
    expect((await a.pull({ subscription: 'field.acceptVisit' })).deliveries).toEqual([]);

    // An install on a release the hub no longer declares still relays (3.6.5) but can't pull.
    await expect(channel('install-old').pull({ subscription: 'field.acceptVisit' })).rejects.toMatchObject({ status: 409, code: 'satellite_release_unsupported' });
  }, 60_000);
});

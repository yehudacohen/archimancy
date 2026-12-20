// typecast-file-boundary: the compiled hub worker bundle is imported dynamically and typed by this test's interface.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationGraphFor } from '@archimancy/archimancy';
import {
  createSatelliteHttpChannel,
  createSatelliteHttpEnrollmentChannel,
  createSatelliteRequestSigner,
  enrollSatelliteInstall,
  generateSatelliteKeyPair,
} from '@archimancy/runtime-satellite';
import type { SatelliteHubWorker, SatelliteHubWorkerOptions } from '@archimancy/runtime-satellite/hub-server';
import { openPgliteSatelliteStore } from '@archimancy/runtime-satellite/pglite';
import { createMemorySatelliteCredentialStore } from '@archimancy/runtime-satellite/testing';
import { afterAll, describe, expect, test } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { applicationMigrationStepList, frameworkMigrationSql, sha256 } from '../src/application-migrations/script.js';
import { emitGeneratedSatelliteHubWorker } from '../src/application-satellites/index.js';
import {
  admitSatelliteHubPrincipal,
  satelliteHubDigestSecret,
  satelliteHubFixture,
  satelliteHubOperator,
} from './satellite-hub-harness.js';

interface CompiledHubWorkerModule {
  readonly satelliteApplication: { readonly composition: object; satellite(name: string): { enrollments: { approve(input: object): Promise<{ install: string }> } } };
  readonly satelliteMembers: Readonly<Record<string, unknown>>;
  readonly satelliteReleases: readonly { readonly satellite: string; readonly release: string }[];
  readonly createGeneratedSatelliteHubWorker: (options: Omit<SatelliteHubWorkerOptions, 'application' | 'hub' | 'releases' | 'members' | 'relayable' | 'predicates'> & { readonly predicates?: SatelliteHubWorkerOptions['predicates'] }) => SatelliteHubWorker;
}

const tempDirs: string[] = [];

afterAll(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('compiled satellite hub worker (G13 + Defect #8)', () => {
  test('isolates installs across workspaces and me.install.id predicates, enforces stream authorize, records retention-floor gaps, and persists pending enrollments across worker restart', async () => {
    const workerDir = await mkdtemp(join(tmpdir(), 'archimancy-sat-hub-worker-'));
    tempDirs.push(workerDir);

    const artifact = await emitGeneratedSatelliteHubWorker({
      entrypoint: join(satelliteHubFixture, 'src/index.ts'),
      workerOutDir: workerDir,
    });
    expect(artifact).toBeDefined();
    expect(artifact!.sizeBytes).toBeGreaterThan(0);

    // static-import-exception: the compiled worker bundle only exists after emitGeneratedSatelliteHubWorker runs.
    const compiled = await import(artifact!.bundlePath) as CompiledHubWorkerModule;
    // static-import-exception: simulates the hub's app worker executing IssueVisit against the same Postgres database.
    const hubAppProcess = await import(artifact!.entrypoint) as { readonly application: { readonly composition: object }; readonly IssueVisit: object };

    const graph = applicationGraphFor(hubAppProcess.application.composition);
    const framework = frameworkMigrationSql((graph?.nodes ?? []).filter(node => node.kind === 'model') as never);
    const hubSql = await readFile(join(satelliteHubFixture, 'migrations/0000_hub.sql'), 'utf8');
    const store = await openPgliteSatelliteStore({
      migrations: applicationMigrationStepList([{ key: '0000_hub.sql', sql: hubSql, digest: sha256(hubSql) }], framework, sha256(`framework\0${framework}`)),
    });

    const clock = { at: Date.parse('2026-12-07T19:00:00.000Z') };
    const now = () => new Date(clock.at);
    const ca = generateSatelliteKeyPair();
    const release = compiled.satelliteReleases.find(r => r.satellite === 'field')?.release ?? '';
    expect(release.length).toBeGreaterThan(0);

    // Worker #1: verifies /healthz, /readyz, and starts a device enrollment that must survive restart.
    const worker1 = compiled.createGeneratedSatelliteHubWorker({
      sql: store.sql,
      authority: { keyId: 'ca-1', privateKey: ca.privateKey },
      authorities: new Map([['ca-1', ca.publicKey]]),
      digestSecret: satelliteHubDigestSecret,
      roles: { holds: async op => op.role === 'field-operator' },
      admitPrincipal: admitSatelliteHubPrincipal as never,
      now,
    });
    const bound1 = await worker1.listen();
    try {
      const healthz = await fetch(`${bound1.url}/healthz`);
      expect(healthz.status).toBe(200);
      const readyz = await fetch(`${bound1.url}/readyz`);
      expect(readyz.status).toBe(200);

      // Start an enrollment on worker #1, then shut worker #1 down BEFORE approval (Defect #8 restart test).
      const pendingKey = generateSatelliteKeyPair();
      const enrollment1 = createSatelliteHttpEnrollmentChannel({ url: bound1.url, satellite: 'field' });
      const pendingDevice = await enrollment1.requestDevice({
        satellite: 'field',
        key: { kty: 'OKP', crv: 'Ed25519', x: pendingKey.publicKey.export({ format: 'jwk' }).x! },
      });
      await worker1.close();

      // Worker #2 (fresh instance over the same Postgres store): adds stream read authorize + me.install.id predicate check.
      const authorizedCalls: { operatorRole: string; visitId: string }[] = [];
      let denyRole: string | undefined;
      const worker2 = compiled.createGeneratedSatelliteHubWorker({
        sql: store.sql,
        authority: { keyId: 'ca-1', privateKey: ca.privateKey },
        authorities: new Map([['ca-1', ca.publicKey]]),
        digestSecret: satelliteHubDigestSecret,
        roles: { holds: async op => op.role === 'field-operator' },
        admitPrincipal: admitSatelliteHubPrincipal as never,
        now,
        predicates: {
          'field.acceptVisit': {
            [release]: (event, { me }) => {
              const targetInstall = Reflect.get(event.detail, 'siteId');
              if (typeof targetInstall === 'string' && targetInstall.startsWith('only:')) {
                return targetInstall === `only:${me.install.id}`;
              }
              return targetInstall !== 'site-closed';
            },
          },
        },
        authorizeStreamRead: {
          'field.acceptVisit': (event, principal) => {
            const visitId = String(Reflect.get(event.detail, 'visitId') ?? '');
            authorizedCalls.push({ operatorRole: principal.roles[0] ?? '', visitId });
            return denyRole === undefined || !principal.roles.includes(denyRole);
          },
        },
      });
      const bound2 = await worker2.listen();
      try {
        // Defect #8: Approve the pending user code created BEFORE restart, and poll on worker #2!
        const approved = await compiled.satelliteApplication.satellite('field').enrollments.approve({
          userCode: pendingDevice.userCode,
          release,
          scope: { workspaceId: 'ws-1' },
          operator: satelliteHubOperator,
          timeZone: 'UTC',
          approvedBy: { id: 'admin-1', trustedContext: { workspaceId: 'ws-1' } },
        });
        clock.at += 6_000;
        const enrollment2 = createSatelliteHttpEnrollmentChannel({ url: bound2.url, satellite: 'field' });
        const polledAfterRestart = await enrollment2.poll({ deviceCode: pendingDevice.deviceCode });
        expect(polledAfterRestart.status).toBe('approved');
        if (polledAfterRestart.status === 'approved') {
          expect(polledAfterRestart.install).toBe(approved.install);
        }

        // Enroll two fresh installs via HTTP: installA (ws-1), installA2 (ws-1), and installB (ws-2).
        const enrollHttp = async (workspaceId: string) => {
          const creds = createMemorySatelliteCredentialStore({});
          const identity = await enrollSatelliteInstall({
            satellite: 'field',
            credentials: creds,
            channel: enrollment2,
            onUserCode: async ({ userCode }) => {
              await compiled.satelliteApplication.satellite('field').enrollments.approve({
                userCode,
                release,
                scope: { workspaceId },
                operator: satelliteHubOperator,
                timeZone: 'UTC',
                approvedBy: { id: 'admin-1', trustedContext: { workspaceId } },
              });
            },
            sleep: async ms => { clock.at += ms; },
          });
          const channel = createSatelliteHttpChannel({
            url: bound2.url,
            satellite: 'field',
            signer: await createSatelliteRequestSigner({ credentials: creds, now }),
          });
          return { install: identity.install, channel };
        };

        const installA = await enrollHttp('ws-1');
        const installA2 = await enrollHttp('ws-1');
        const installB = await enrollHttp('ws-2');

        // static-import-exception: executes the hub's real IssueVisit operation against the hub Postgres DB.
        const { executeModelOperation } = await import('../../runtime-satellite/src/kernel.js');
        const emitVisit = async (visitId: string, workspaceId: string, siteId: string) => {
          await executeModelOperation(store.sql, {
            composition: hubAppProcess.application.composition,
            operation: hubAppProcess.IssueVisit,
            input: { id: `issue-${visitId}`, request: { siteId, visitId } },
            principal: testApplicationPrincipal('hub-operator'),
            deliveryId: `hub:issue-${visitId}`,
            trustedContext: { workspaceId },
            digestSecret: satelliteHubDigestSecret,
          });
        };

        // Emit events for ws-1 (targeted to installA via me.install.id), ws-1 (targeted to installA2), and ws-2 (installB).
        await emitVisit('visit-for-a', 'ws-1', `only:${installA.install}`);
        await emitVisit('visit-for-a2', 'ws-1', `only:${installA2.install}`);
        await emitVisit('visit-for-b', 'ws-2', 'site-b');

        // Cross-install isolation:
        // - installA receives ONLY visit-for-a (never visit-for-a2 and never ws-2's visit-for-b).
        const pullA = await installA.channel.pull({ subscription: 'field.acceptVisit', max: 10 });
        expect(pullA.deliveries.map(d => Reflect.get(d.event.payload, 'visitId'))).toEqual(['visit-for-a']);
        await installA.channel.acknowledge({
          subscription: 'field.acceptVisit',
          results: pullA.deliveries.map(d => ({ deliveryId: d.deliveryId, epoch: d.epoch, outcome: 'acknowledged' as const })),
        });

        // - installA2 receives ONLY visit-for-a2.
        const pullA2 = await installA2.channel.pull({ subscription: 'field.acceptVisit', max: 10 });
        expect(pullA2.deliveries.map(d => Reflect.get(d.event.payload, 'visitId'))).toEqual(['visit-for-a2']);

        // - installB receives ONLY ws-2's visit-for-b.
        const pullB = await installB.channel.pull({ subscription: 'field.acceptVisit', max: 10 });
        expect(pullB.deliveries.map(d => Reflect.get(d.event.payload, 'visitId'))).toEqual(['visit-for-b']);

        // Derived read principal for stream authorize was invoked with the operator's role.
        expect(authorizedCalls.some(call => call.operatorRole === 'field-operator' && call.visitId === 'visit-for-a')).toBe(true);

        // When stream authorize denies the operator's role, new events are withheld cleanly.
        denyRole = 'field-operator';
        await emitVisit('visit-denied', 'ws-1', `only:${installA.install}`);
        const pullDenied = await installA.channel.pull({ subscription: 'field.acceptVisit', max: 10 });
        expect(pullDenied.deliveries).toEqual([]);
        denyRole = undefined;

        // Retention-floor gap handling through the compiled worker:
        // Advance the public stream retention floor past installA's cursor, then emit a newer visit.
        const [latestRow] = await store.sql.unsafe('SELECT max(sequence)::int AS seq FROM archimancy_public_stream_events', []);
        const floorSeq = Number(latestRow?.seq ?? 0) + 10;
        await store.sql.unsafe(
          `INSERT INTO archimancy_public_stream_retention_floors (contract_name, contract_version, context_digest, deleted_through)
           VALUES ('neutral.visit-issued', 'v1', 'global', $1)
           ON CONFLICT (contract_name, contract_version, context_digest) DO UPDATE SET deleted_through = EXCLUDED.deleted_through`,
          [floorSeq],
        );
        const pullWithGap = await installA.channel.pull({ subscription: 'field.acceptVisit', max: 10 });
        expect(pullWithGap.gap).toBeDefined();
        expect(pullWithGap.gap!.to).toBe(floorSeq);
        const gapRows = await store.sql.unsafe(
          "SELECT error, sequence FROM archimancy_stream_processor_dead_letters WHERE processor = $1 AND error = 'satellite_delivery_gap'",
          [`field.acceptVisit@${installA.install}`],
        );
        expect(gapRows).toHaveLength(1);
        expect(Number(gapRows[0]?.sequence)).toBe(floorSeq);
      } finally {
        await worker2.close();
      }
    } finally {
      await store.close();
    }
  }, 180_000);
});
